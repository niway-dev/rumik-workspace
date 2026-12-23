//! The webview's whole view of saved audio: which parts a note has, a part's waveform, and
//! deleting a note's audio.
//!
//! What they refuse, and why:
//!
//! - **Paths and bytes.** No command returns a filesystem path or audio. Playback goes through the
//!   `rumik-audio:` protocol, which streams a part by its id; here the webview only gets numbers.
//! - **Paths from the webview.** Nothing here takes one. Every file comes from a row the store
//!   holds, and [`files::resolve_existing`] canonicalizes it and checks it sits inside
//!   `<root>/<profile stem>/` (a symlink is refused) before it is read or deleted.
//! - **Deleting under a recorder.** A note with a live dictation session keeps its audio until
//!   the session ends.

use std::io::Read;
use std::sync::Arc;

use serde::Serialize;
use specta::Type;
use tauri::State;

use super::catalog::{replica_key, valid_note_id, AudioPaths};
use super::files::{delete_part_files, peaks_file_name, resolve_existing};
use super::fs::{AudioFileSystem, StdAudioFs};
use super::ogg_opus::decode_ogg_opus_to_pcm16k;
use super::recording::now_ms;
use crate::dictation::events::Transcriber;
use crate::dictation::segmenter::{Segmenter, SegmenterConfig};
use crate::dictation::service::DictationService;
use crate::replica::Replicas;
use crate::stt::service::SttService;

/// The most a peaks file may hold: ten hours of audio is 1.8 MB at 50 peaks a second, so this
/// only stops a file somebody else put there.
const MAX_PEAKS_BYTES: u64 = 1024 * 1024;

/// The largest saved part re-transcription will read from disk.
pub const MAX_RETRANSCRIBE_BYTES: u64 = 128 * 1024 * 1024;

/// One phrase recovered from a saved part by re-transcription.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RetranscribedLine {
    /// `"me"` or `"them"`.
    pub speaker: String,
    pub text: String,
    pub offset_ms: f64,
}

/// One saved part, as the player lists it. Times are milliseconds since the Unix epoch.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NoteAudioDto {
    pub audio_id: String,
    pub part_index: u32,
    pub duration_ms: f64,
    pub bytes: f64,
    pub created_at: f64,
    /// `None` for the `manual` retention.
    pub expires_at: Option<f64>,
    pub has_peaks: bool,
    /// `stereo` for a meeting part (`Me` left, `Them` right), `mono` otherwise.
    pub channel_mode: String,
}

fn store_key(profile_key: &str) -> Result<String, String> {
    replica_key(profile_key).ok_or_else(|| "The profile key is not valid.".to_string())
}

/// The note's live parts, in recording order.
pub fn list_parts(
    replicas: &Replicas,
    paths: &AudioPaths,
    profile_key: &str,
    note_id: &str,
) -> Result<Vec<NoteAudioDto>, String> {
    let key = store_key(profile_key)?;
    let rows = replicas
        .with(&key, |s| s.list_note_audio(note_id))
        .map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let has_peaks = peaks_file_name(&row)
                .and_then(|name| resolve_existing(paths, profile_key, &name).ok().flatten())
                .is_some();
            NoteAudioDto {
                audio_id: row.audio_id,
                part_index: row.part_index,
                duration_ms: row.duration_ms as f64,
                bytes: row.bytes as f64,
                created_at: row.created_at as f64,
                expires_at: row.expires_at.map(|t| t as f64),
                has_peaks,
                channel_mode: row.channel_mode,
            }
        })
        .collect())
}

/// The waveform of a live part, one value in `0..=127` per 20 ms; empty when there is no peaks
/// file (the player then draws a flat bar).
pub fn read_peaks(
    replicas: &Replicas,
    paths: &AudioPaths,
    profile_key: &str,
    audio_id: &str,
) -> Result<Vec<i32>, String> {
    let key = store_key(profile_key)?;
    let row = replicas
        .with(&key, |s| s.get_note_audio(audio_id))
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "That recording is not available.".to_string())?;
    let Some(name) = peaks_file_name(&row) else {
        return Ok(Vec::new());
    };
    let Some(path) = resolve_existing(paths, profile_key, &name).map_err(|e| e.to_string())? else {
        return Ok(Vec::new());
    };
    let file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if size > MAX_PEAKS_BYTES {
        return Err("The waveform file is too large.".to_string());
    }
    let mut bytes = Vec::new();
    // `take` bounds the read even if the file grows after the size check.
    file.take(MAX_PEAKS_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_PEAKS_BYTES {
        return Err("The waveform file is too large.".to_string());
    }
    Ok(bytes.into_iter().map(|b| i32::from(b as i8)).collect())
}

/// The absolute path of a live part's Ogg file, for the one place a member asks to see it: the
/// "include the audio path" box of an agent handoff. It resolves through the same jail as the
/// player (a row of this profile, a plain file under `note-audio/<profileKey>/`, no symlink), so
/// no other path can be named. `None` when the file is gone. The audio itself never crosses IPC.
pub fn audio_file_path(
    replicas: &Replicas,
    paths: &AudioPaths,
    profile_key: &str,
    audio_id: &str,
) -> Result<Option<String>, String> {
    let key = store_key(profile_key)?;
    let Some(row) = replicas
        .with(&key, |s| s.get_note_audio(audio_id))
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    if row.deleted_at.is_some() {
        return Ok(None);
    }
    Ok(resolve_existing(paths, profile_key, &row.rel_path)
        .map_err(|e| e.to_string())?
        .map(|path| path.to_string_lossy().into_owned()))
}

/// Re-transcribes a saved Ogg Opus part with the current speech model. The decoded audio is cut
/// into speech phrases and each phrase goes to `transcriber`; a stereo meeting part is split
/// into its left (`Me`) and right (`Them`) channels. Lines are ordered by their offset in the
/// part. Refused while a session is live, when the model is not installed, or when the row is
/// missing or deleted; the file is reached only through the same path jail as playback.
pub fn retranscribe_part(
    replicas: &Replicas,
    paths: &AudioPaths,
    transcriber: &dyn Transcriber,
    model_id: &str,
    profile_key: &str,
    audio_id: &str,
    active_session: bool,
) -> Result<Vec<RetranscribedLine>, String> {
    if active_session {
        return Err("Stop recording before regenerating a transcript.".to_string());
    }
    if !transcriber.model_installed(model_id) {
        return Err("Install the speech model in Settings first.".to_string());
    }
    let key = store_key(profile_key)?;
    let row = replicas
        .with(&key, |s| s.get_note_audio(audio_id))
        .map_err(|e| e.to_string())?
        .filter(|row| row.deleted_at.is_none())
        .ok_or_else(|| "That recording is not available.".to_string())?;
    let path = resolve_existing(paths, profile_key, &row.rel_path)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "That recording is not available.".to_string())?;
    let file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if size > MAX_RETRANSCRIBE_BYTES {
        return Err("The recording is too large to regenerate.".to_string());
    }
    let decoded = decode_ogg_opus_to_pcm16k(file).map_err(|e| e.to_string())?;
    let mut lines = Vec::new();
    match decoded.channels {
        1 => transcribe_channel(transcriber, model_id, "me", &decoded.samples, &mut lines)?,
        2 => {
            let frames = decoded.samples.len() / 2;
            let (mut left, mut right) = (Vec::with_capacity(frames), Vec::with_capacity(frames));
            for pair in decoded.samples.as_chunks::<2>().0 {
                left.push(pair[0]);
                right.push(pair[1]);
            }
            transcribe_channel(transcriber, model_id, "me", &left, &mut lines)?;
            transcribe_channel(transcriber, model_id, "them", &right, &mut lines)?;
        }
        other => return Err(format!("Unsupported channel count {other}.")),
    }
    lines.sort_by(|a, b| {
        a.offset_ms
            .partial_cmp(&b.offset_ms)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(lines)
}

fn transcribe_channel(
    transcriber: &dyn Transcriber,
    model_id: &str,
    speaker: &str,
    samples: &[f32],
    out: &mut Vec<RetranscribedLine>,
) -> Result<(), String> {
    let mut segmenter = Segmenter::new(SegmenterConfig::default());
    let mut segments = Vec::new();
    for chunk in samples.chunks(16_000) {
        segments.extend(segmenter.push(chunk));
    }
    if let Some(last) = segmenter.flush() {
        segments.push(last);
    }
    for segment in segments {
        let outcome = transcriber
            .transcribe(model_id, &segment.samples)
            .map_err(|e| e.to_string())?;
        if outcome.dropped {
            continue;
        }
        let text = outcome.text.trim();
        if text.is_empty() {
            continue;
        }
        out.push(RetranscribedLine {
            speaker: speaker.to_string(),
            text: text.to_string(),
            offset_ms: (segment.start_sample as f64 / 16.0).round(),
        });
    }
    Ok(())
}

/// Deletes the files of every live part of the note and then marks each row deleted, so a part
/// whose files could not be removed stays listed and the next attempt (or sweep) retries it.
/// Returns how many parts went. `live_note` is the note a dictation session is running on.
pub fn delete_parts(
    replicas: &Replicas,
    paths: &AudioPaths,
    fs: &dyn AudioFileSystem,
    profile_key: &str,
    note_id: &str,
    live_note: Option<&str>,
    now: i64,
) -> Result<f64, String> {
    let key = store_key(profile_key)?;
    if !valid_note_id(note_id) {
        return Err("The note id is not valid.".to_string());
    }
    if live_note == Some(note_id) {
        return Err("Stop dictating to this note before deleting its audio.".to_string());
    }
    let rows = replicas
        .with(&key, |s| s.list_note_audio(note_id))
        .map_err(|e| e.to_string())?;
    let mut deleted = Vec::new();
    let mut failed = 0u32;
    for row in &rows {
        match delete_part_files(fs, paths, profile_key, row) {
            Ok(()) => deleted.push(row.audio_id.clone()),
            Err(error) => {
                eprintln!("could not delete the audio {}: {error}", row.audio_id);
                failed += 1;
            }
        }
    }
    replicas
        .with(&key, |s| {
            deleted
                .iter()
                .try_for_each(|id| s.mark_note_audio_deleted(id, now))
        })
        .map_err(|e| e.to_string())?;
    if failed > 0 {
        return Err(format!(
            "{failed} recording(s) could not be deleted; try again later."
        ));
    }
    Ok(deleted.len() as f64)
}

#[tauri::command]
#[specta::specta]
pub async fn note_audio_list(
    replicas: State<'_, Replicas>,
    paths: State<'_, AudioPaths>,
    profile_key: String,
    note_id: String,
) -> Result<Vec<NoteAudioDto>, String> {
    list_parts(&replicas, &paths, &profile_key, &note_id)
}

#[tauri::command]
#[specta::specta]
pub async fn note_audio_peaks(
    replicas: State<'_, Replicas>,
    paths: State<'_, AudioPaths>,
    profile_key: String,
    audio_id: String,
) -> Result<Vec<i32>, String> {
    read_peaks(&replicas, &paths, &profile_key, &audio_id)
}

#[tauri::command]
#[specta::specta]
pub async fn note_audio_path(
    replicas: State<'_, Replicas>,
    paths: State<'_, AudioPaths>,
    profile_key: String,
    audio_id: String,
) -> Result<Option<String>, String> {
    audio_file_path(&replicas, &paths, &profile_key, &audio_id)
}

#[tauri::command]
#[specta::specta]
pub async fn note_audio_delete(
    replicas: State<'_, Replicas>,
    paths: State<'_, AudioPaths>,
    service: State<'_, Arc<DictationService>>,
    profile_key: String,
    note_id: String,
) -> Result<f64, String> {
    let live = service.session_info().map(|info| info.note_id);
    delete_parts(
        &replicas,
        &paths,
        &StdAudioFs,
        &profile_key,
        &note_id,
        live.as_deref(),
        now_ms(),
    )
}

#[tauri::command]
#[specta::specta]
pub async fn note_audio_retranscribe(
    replicas: State<'_, Replicas>,
    paths: State<'_, AudioPaths>,
    dictation: State<'_, Arc<DictationService>>,
    stt: State<'_, Arc<SttService>>,
    profile_key: String,
    audio_id: String,
) -> Result<Vec<RetranscribedLine>, String> {
    let active_session = dictation.is_active();
    let model_id = dictation.settings().model_id;
    let replicas = replicas.inner().clone();
    let paths = paths.inner().clone();
    let stt = Arc::clone(&stt);
    tauri::async_runtime::spawn_blocking(move || {
        let transcriber: &dyn Transcriber = &*stt;
        retranscribe_part(
            &replicas,
            &paths,
            transcriber,
            &model_id,
            &profile_key,
            &audio_id,
            active_session,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::audio::files::part_file_names;
    use crate::dictation::audio::ogg_opus::{AudioChannels, OggOpusWriter};
    use crate::dictation::audio::test_support::{interleave, part_row, temp_dir, tone};
    use crate::dictation::events::TranscriptOut;
    use crate::replica::note_audio::NoteAudioRow;

    const PROFILE: &str = "0123456789abcdef0123456789abcdef";

    struct Rig {
        root: std::path::PathBuf,
        replicas: Replicas,
        paths: AudioPaths,
    }

    impl Rig {
        fn new() -> Self {
            let root = temp_dir("audio-commands");
            let replicas = Replicas::default();
            let key = format!("{PROFILE}.db");
            replicas
                .open(&key, &root.join("replicas").join(&key))
                .unwrap();
            Self {
                paths: AudioPaths::new(root.join("note-audio")),
                root,
                replicas,
            }
        }

        fn part(&self, note: &str, index: u32, peaks: Option<&[u8]>) -> NoteAudioRow {
            let row = part_row(note, index);
            self.replicas
                .with(&format!("{PROFILE}.db"), |s| s.insert_note_audio(&row))
                .unwrap();
            let dir = self.root.join("note-audio").join(PROFILE).join(note);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(format!("part-{index}.ogg")), b"ogg").unwrap();
            if let Some(peaks) = peaks {
                std::fs::write(dir.join(format!("part-{index}.peaks.bin")), peaks).unwrap();
            }
            row
        }

        fn file(&self, rel: &str) -> std::path::PathBuf {
            self.root.join("note-audio").join(PROFILE).join(rel)
        }
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn the_list_has_live_parts_in_order_with_their_peaks_flag() {
        let rig = Rig::new();
        rig.part("n1", 1, None);
        let first = rig.part("n1", 0, Some(&[1, 2]));
        rig.part("n2", 0, None);
        let gone = rig.part("n1", 2, None);
        rig.replicas
            .with(&format!("{PROFILE}.db"), |s| {
                s.mark_note_audio_deleted(&gone.audio_id, 5)
            })
            .unwrap();

        let parts = list_parts(&rig.replicas, &rig.paths, PROFILE, "n1").unwrap();

        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].audio_id, first.audio_id);
        assert_eq!((parts[0].part_index, parts[0].has_peaks), (0, true));
        assert_eq!((parts[1].part_index, parts[1].has_peaks), (1, false));
        assert_eq!(parts[0].duration_ms, 1_000.0);
        assert_eq!(parts[0].expires_at, None);
        assert!(list_parts(&rig.replicas, &rig.paths, "../x", "n1").is_err());
        assert!(list_parts(
            &rig.replicas,
            &rig.paths,
            "fedcba9876543210fedcba9876543210",
            "n1"
        )
        .is_err());
    }

    #[test]
    fn peaks_are_widened_missing_ones_are_empty_and_a_huge_file_is_refused() {
        let rig = Rig::new();
        let with = rig.part("n1", 0, Some(&[0, 5, 127, 0x80]));
        let without = rig.part("n1", 1, None);
        let huge = rig.part("n1", 2, Some(&vec![1u8; 1024 * 1024 + 1]));
        let read = |id: &str| read_peaks(&rig.replicas, &rig.paths, PROFILE, id);

        assert_eq!(read(&with.audio_id).unwrap(), [0, 5, 127, -128]);
        assert!(read(&without.audio_id).unwrap().is_empty());
        assert!(read(&huge.audio_id).is_err());
        assert!(read("nope").is_err());
    }

    #[test]
    fn the_audio_path_names_only_a_live_plain_file_of_the_profile() {
        let rig = Rig::new();
        let row = rig.part("n1", 0, None);
        let path = audio_file_path(&rig.replicas, &rig.paths, PROFILE, &row.audio_id)
            .unwrap()
            .unwrap();
        assert!(path.contains("note-audio"), "{path}");
        assert!(path.ends_with("part-0.ogg"), "{path}");
        assert_eq!(std::fs::read(&path).unwrap(), b"ogg");

        // An unknown id, another profile and a removed file answer nothing or an error, never a path.
        assert_eq!(
            audio_file_path(&rig.replicas, &rig.paths, PROFILE, "nope").unwrap(),
            None
        );
        assert!(audio_file_path(&rig.replicas, &rig.paths, "../x", &row.audio_id).is_err());
        std::fs::remove_file(rig.file("n1/part-0.ogg")).unwrap();
        assert_eq!(
            audio_file_path(&rig.replicas, &rig.paths, PROFILE, &row.audio_id).unwrap(),
            None
        );
    }

    #[test]
    fn a_deleted_part_has_no_audio_path() {
        let rig = Rig::new();
        let row = rig.part("n1", 0, None);
        rig.replicas
            .with(&format!("{PROFILE}.db"), |s| {
                s.mark_note_audio_deleted(&row.audio_id, 5)
            })
            .unwrap();
        assert_eq!(
            audio_file_path(&rig.replicas, &rig.paths, PROFILE, &row.audio_id).unwrap(),
            None
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_audio_file_has_no_path() {
        let rig = Rig::new();
        let row = rig.part("n1", 0, None);
        let secret = rig.root.join("secret.ogg");
        std::fs::write(&secret, b"secret").unwrap();
        std::fs::remove_file(rig.file("n1/part-0.ogg")).unwrap();
        std::os::unix::fs::symlink(&secret, rig.file("n1/part-0.ogg")).unwrap();
        assert!(audio_file_path(&rig.replicas, &rig.paths, PROFILE, &row.audio_id).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_peaks_file_is_refused() {
        let rig = Rig::new();
        let row = rig.part("n1", 0, None);
        let secret = rig.root.join("secret.bin");
        std::fs::write(&secret, [9u8; 4]).unwrap();
        std::os::unix::fs::symlink(&secret, rig.file("n1/part-0.peaks.bin")).unwrap();
        assert!(read_peaks(&rig.replicas, &rig.paths, PROFILE, &row.audio_id).is_err());
        let parts = list_parts(&rig.replicas, &rig.paths, PROFILE, "n1").unwrap();
        assert!(!parts[0].has_peaks, "a link is not reported as a waveform");
    }

    #[test]
    fn deleting_a_notes_audio_removes_files_then_rows_and_counts_parts() {
        let rig = Rig::new();
        let a = rig.part("n1", 0, Some(&[1]));
        rig.part("n1", 1, None);
        let other = rig.part("n2", 0, None);

        let count = delete_parts(
            &rig.replicas,
            &rig.paths,
            &StdAudioFs,
            PROFILE,
            "n1",
            None,
            77,
        )
        .unwrap();

        assert_eq!(count, 2.0);
        assert!(list_parts(&rig.replicas, &rig.paths, PROFILE, "n1")
            .unwrap()
            .is_empty());
        for name in part_file_names(&a) {
            assert!(!rig.file(&name).exists());
        }
        assert!(
            rig.file(&other.rel_path).exists(),
            "another note keeps its audio"
        );
        assert_eq!(
            delete_parts(
                &rig.replicas,
                &rig.paths,
                &StdAudioFs,
                PROFILE,
                "n1",
                None,
                78
            )
            .unwrap(),
            0.0,
            "deleting again is a no-op"
        );
    }

    #[test]
    fn a_note_being_dictated_to_keeps_its_audio() {
        let rig = Rig::new();
        let row = rig.part("n1", 0, None);
        let result = delete_parts(
            &rig.replicas,
            &rig.paths,
            &StdAudioFs,
            PROFILE,
            "n1",
            Some("n1"),
            1,
        );
        assert!(result.is_err());
        assert!(rig.file(&row.rel_path).exists());
        assert_eq!(
            list_parts(&rig.replicas, &rig.paths, PROFILE, "n1")
                .unwrap()
                .len(),
            1
        );
        // Another note's session does not block it.
        assert!(delete_parts(
            &rig.replicas,
            &rig.paths,
            &StdAudioFs,
            PROFILE,
            "n1",
            Some("n2"),
            1
        )
        .is_ok());
    }

    #[test]
    fn a_bad_note_id_or_profile_is_refused() {
        let rig = Rig::new();
        for note in ["", "../n1", "a/b"] {
            assert!(delete_parts(
                &rig.replicas,
                &rig.paths,
                &StdAudioFs,
                PROFILE,
                note,
                None,
                1
            )
            .is_err());
        }
        assert!(delete_parts(&rig.replicas, &rig.paths, &StdAudioFs, "..", "n1", None, 1).is_err());
    }

    struct RetranscribeFake {
        installed: bool,
        replies: std::sync::Mutex<std::collections::VecDeque<Result<TranscriptOut, String>>>,
        calls: std::sync::Mutex<Vec<usize>>,
    }

    impl RetranscribeFake {
        fn new(installed: bool, texts: &[&str]) -> Self {
            Self {
                installed,
                replies: std::sync::Mutex::new(
                    texts
                        .iter()
                        .map(|text| {
                            Ok(TranscriptOut {
                                text: (*text).to_string(),
                                dropped: false,
                            })
                        })
                        .collect(),
                ),
                calls: std::sync::Mutex::new(Vec::new()),
            }
        }
    }

    impl Transcriber for RetranscribeFake {
        fn transcribe(&self, _model_id: &str, samples: &[f32]) -> Result<TranscriptOut, String> {
            self.calls.lock().unwrap().push(samples.len());
            self.replies.lock().unwrap().pop_front().unwrap_or_else(|| {
                Ok(TranscriptOut {
                    text: "more".to_string(),
                    dropped: false,
                })
            })
        }

        fn model_installed(&self, _model_id: &str) -> bool {
            self.installed
        }
    }

    fn write_ogg(rig: &Rig, row: &NoteAudioRow, channels: AudioChannels, samples: &[f32]) {
        let mut bytes = Vec::new();
        let mut writer = OggOpusWriter::with_channels(&mut bytes, 7, channels).unwrap();
        writer.write(samples).unwrap();
        writer.finish().unwrap();
        std::fs::write(rig.file(&row.rel_path), bytes).unwrap();
    }

    fn mono_two_phrases() -> Vec<f32> {
        let mut samples = tone(440.0, 0.6, 0.5);
        samples.extend(vec![0.0; 16_000]);
        samples.extend(tone(440.0, 0.6, 0.5));
        samples.extend(vec![0.0; 16_000]);
        samples
    }

    #[test]
    fn mono_retranscribe_returns_phrases_with_offsets() {
        let rig = Rig::new();
        let row = rig.part("n1", 0, None);
        write_ogg(&rig, &row, AudioChannels::Mono, &mono_two_phrases());
        let fake = RetranscribeFake::new(true, &["first phrase", "second phrase"]);

        let lines = retranscribe_part(
            &rig.replicas,
            &rig.paths,
            &fake,
            "model",
            PROFILE,
            &row.audio_id,
            false,
        )
        .unwrap();

        assert_eq!(
            lines,
            vec![
                RetranscribedLine {
                    speaker: "me".to_string(),
                    text: "first phrase".to_string(),
                    offset_ms: 0.0,
                },
                RetranscribedLine {
                    speaker: "me".to_string(),
                    text: "second phrase".to_string(),
                    offset_ms: 1_400.0,
                },
            ]
        );
        assert_eq!(fake.calls.lock().unwrap().len(), 2);
    }

    #[test]
    fn stereo_retranscribe_splits_channels_and_sorts_by_offset() {
        let rig = Rig::new();
        let row = rig.part("n1", 0, None);
        // The system side (`Them`, right) speaks first; the microphone (`Me`, left) speaks at 1 s.
        let mut left = vec![0.0; 16_000];
        left.extend(tone(440.0, 0.6, 0.5));
        left.extend(vec![0.0; 6_400]);
        let mut right = tone(880.0, 0.6, 0.5);
        right.extend(vec![0.0; 22_400]);
        assert_eq!(left.len(), right.len());
        let interleaved = interleave(&left, &right);
        write_ogg(&rig, &row, AudioChannels::Stereo, &interleaved);
        let fake = RetranscribeFake::new(true, &["me late", "them early"]);

        let lines = retranscribe_part(
            &rig.replicas,
            &rig.paths,
            &fake,
            "model",
            PROFILE,
            &row.audio_id,
            false,
        )
        .unwrap();

        assert_eq!(
            lines,
            vec![
                RetranscribedLine {
                    speaker: "them".to_string(),
                    text: "them early".to_string(),
                    offset_ms: 0.0,
                },
                RetranscribedLine {
                    speaker: "me".to_string(),
                    text: "me late".to_string(),
                    offset_ms: 800.0,
                },
            ]
        );
    }

    #[test]
    fn retranscribe_refuses_while_recording_or_without_a_model() {
        let rig = Rig::new();
        let row = rig.part("n1", 0, None);
        let fake = RetranscribeFake::new(true, &[]);
        assert_eq!(
            retranscribe_part(
                &rig.replicas,
                &rig.paths,
                &fake,
                "model",
                PROFILE,
                &row.audio_id,
                true,
            )
            .unwrap_err(),
            "Stop recording before regenerating a transcript."
        );

        let missing = RetranscribeFake::new(false, &[]);
        assert_eq!(
            retranscribe_part(
                &rig.replicas,
                &rig.paths,
                &missing,
                "model",
                PROFILE,
                &row.audio_id,
                false,
            )
            .unwrap_err(),
            "Install the speech model in Settings first."
        );
    }

    #[test]
    fn retranscribe_refuses_missing_deleted_or_foreign_parts() {
        let rig = Rig::new();
        let row = rig.part("n1", 0, None);
        let fake = RetranscribeFake::new(true, &[]);
        let call = |profile: &str, audio_id: &str| {
            retranscribe_part(
                &rig.replicas,
                &rig.paths,
                &fake,
                "model",
                profile,
                audio_id,
                false,
            )
        };

        assert_eq!(
            call(PROFILE, "nope").unwrap_err(),
            "That recording is not available."
        );
        assert_eq!(
            call("../escape", &row.audio_id).unwrap_err(),
            "The profile key is not valid."
        );
        std::fs::remove_file(rig.file(&row.rel_path)).unwrap();
        assert_eq!(
            call(PROFILE, &row.audio_id).unwrap_err(),
            "That recording is not available."
        );

        write_ogg(&rig, &row, AudioChannels::Mono, &mono_two_phrases());
        rig.replicas
            .with(&format!("{PROFILE}.db"), |s| {
                s.mark_note_audio_deleted(&row.audio_id, 5)
            })
            .unwrap();
        assert_eq!(
            call(PROFILE, &row.audio_id).unwrap_err(),
            "That recording is not available."
        );
    }
}
