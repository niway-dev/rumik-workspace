//! What the dictation service says and what it needs, as types and traits.
//!
//! Everything the webview receives is here, and none of it is audio: a phase, a piece of text, a
//! notice. The service talks to the engine through [`Transcriber`] and to the webview through
//! [`DictationEvents`], so a test drives it with fakes.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_specta::Event;

use super::meeting::{SessionMode, Speaker};

/// Where a dictation session is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DictationPhase {
    Idle,
    /// The device is being opened. Nothing records yet.
    Starting,
    /// The device is open and audio is being captured.
    Listening,
    /// Capture is closed and no audio is being recorded; the session stays alive and resumes on
    /// the same recording block.
    Paused,
    /// Capture ended; the last phrases are still being transcribed.
    Draining,
    Error,
}

/// The state of dictation, as the status call returns it and the event pushes it. `Listening`
/// is only ever reported while a capture stream is running.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct DictationStateChanged {
    pub phase: DictationPhase,
    /// What the session captures: the microphone alone, or a meeting (microphone and system
    /// audio). `dictation` while idle.
    pub mode: SessionMode,
    /// Empty while idle.
    pub session_id: String,
    pub note_id: Option<String>,
    /// The microphone's name, in a meeting too: the system audio has no name of its own here.
    pub device: Option<String>,
    /// A recorder is running and its audio is being saved on this device. True only after the
    /// recorder started, and false again when it ends or fails.
    pub saving_audio: bool,
    pub error: Option<String>,
    /// Active recording time so far in milliseconds, excluding paused time. `0.0` while idle.
    pub elapsed_ms: f64,
    /// The member closed the microphone of this meeting; the call audio keeps recording.
    pub mic_muted: bool,
    /// Set while the prolonged-silence warning stands, `None` otherwise.
    pub silence: Option<SilenceGuard>,
    /// Milliseconds until a paused session stops and saves, counted from this event. `None` while
    /// not paused or with the automatic stop off.
    pub pause_stop_in_ms: Option<f64>,
}

/// The standing prolonged-silence warning, measured when its event was published.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SilenceGuard {
    /// How long no speech was heard.
    pub silent_ms: u32,
    /// Milliseconds until the session stops and saves; `None` with the automatic stop off.
    pub stop_in_ms: Option<u32>,
}

/// How loud each source is right now, from 0 to 1, a few times per second while `Listening`.
/// Numbers only, never samples.
///
/// Mapping: the RMS of the audio received since the previous event, in dBFS, scaled linearly from
/// -54 dBFS (0.0) to -14 dBFS (1.0) and clamped. Ordinary speech at normal gain (about -34 to
/// -20 dBFS) lands around 0.5 to 0.85; a quiet room (below -53.2 dBFS) stays under 0.02.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct DictationLevels {
    pub session_id: String,
    /// `None` while the microphone is closed (muted).
    pub me: Option<f64>,
    /// `None` outside a meeting.
    pub them: Option<f64>,
}

impl DictationStateChanged {
    pub fn idle() -> Self {
        Self {
            phase: DictationPhase::Idle,
            mode: SessionMode::Dictation,
            session_id: String::new(),
            note_id: None,
            device: None,
            saving_audio: false,
            error: None,
            elapsed_ms: 0.0,
            mic_muted: false,
            silence: None,
            pause_stop_in_ms: None,
        }
    }
}

/// One transcribed phrase. Text only: the samples never leave the Rust core.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct SttTranscriptSegment {
    pub session_id: String,
    pub note_id: String,
    /// Increases by one per delivered phrase within a session.
    pub seq: f64,
    pub text: String,
    /// Who said it: always set in a meeting, `None` in plain dictation.
    pub speaker: Option<Speaker>,
    /// Where the phrase began on the recording clock (paused time excluded), in milliseconds.
    /// The same source as the live preview's `start_ms`, so a line keeps its time when it lands.
    pub start_ms: Option<f64>,
}

/// Live interim hypothesis for the phrase currently being spoken. Text only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct SttTranscriptPartial {
    pub session_id: String,
    pub note_id: String,
    /// Empty string clears the active preview for this speaker.
    pub text: String,
    /// Who is speaking: always set in a meeting, `None` in plain dictation.
    pub speaker: Option<Speaker>,
    /// Where the phrase being spoken began on the recording clock (paused time excluded), in
    /// milliseconds. `None` when the preview is cleared.
    pub start_ms: Option<f64>,
}

/// Something the member should see that is not a failure of the whole session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct DictationNotice {
    pub session_id: String,
    /// `"backlog"` (audio or phrases were skipped), `"decode"` (a phrase could not be
    /// transcribed), `"device"`, `"audio"` (the saved audio could not start, stopped or could not
    /// be finished; dictation goes on) or `"gap"` (a stretch of the saved audio is silent).
    /// Prolonged-silence kinds: `"silenceWarning"` (no speech past the warning threshold),
    /// `"silenceCleared"` (speech resumed after a warning) and `"autoStopped"` (the session was
    /// stopped and saved automatically after prolonged silence or too long paused).
    /// Kinds the tray menu publishes when a control was refused: `"pauseFailed"`,
    /// `"resumeFailed"` and `"stopFailed"`; `message` is the reason.
    pub kind: String,
    pub message: String,
}

/// Where the service publishes. Called with the service's lock held, so an implementation must
/// not call back into the service.
pub trait DictationEvents: Send + Sync {
    fn state(&self, event: &DictationStateChanged);
    fn segment(&self, event: &SttTranscriptSegment);
    fn partial(&self, event: &SttTranscriptPartial);
    fn notice(&self, event: &DictationNotice);
    fn levels(&self, event: &DictationLevels);
}

/// A decoded phrase. A `dropped` one was rejected by the silence or minimum-voice gate.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranscriptOut {
    pub text: String,
    pub dropped: bool,
}

/// The speech engine, as the dictation service sees it.
pub trait Transcriber: Send + Sync {
    /// Decodes 16 kHz mono samples. May block for seconds (and start the engine first).
    fn transcribe(&self, model_id: &str, samples: &[f32]) -> Result<TranscriptOut, String>;
    /// Every file of the model is on disk.
    fn model_installed(&self, model_id: &str) -> bool;
}

#[cfg(test)]
pub mod fake {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[derive(Debug, Clone, PartialEq)]
    pub enum Recorded {
        State(DictationStateChanged),
        Segment(SttTranscriptSegment),
        Partial(SttTranscriptPartial),
        Notice(DictationNotice),
    }

    /// Records every event in order. Clones share one log.
    #[derive(Clone, Default)]
    pub struct RecordingEvents {
        log: Arc<Mutex<Vec<Recorded>>>,
        /// Kept apart from `log`: levels arrive on a timer and must not disturb the order
        /// assertions over the other events.
        levels: Arc<Mutex<Vec<DictationLevels>>>,
    }

    impl RecordingEvents {
        pub fn all(&self) -> Vec<Recorded> {
            self.log.lock().unwrap_or_else(|e| e.into_inner()).clone()
        }

        pub fn segments(&self) -> Vec<SttTranscriptSegment> {
            self.all()
                .into_iter()
                .filter_map(|e| match e {
                    Recorded::Segment(s) => Some(s),
                    _ => None,
                })
                .collect()
        }

        pub fn partials(&self) -> Vec<SttTranscriptPartial> {
            self.all()
                .into_iter()
                .filter_map(|e| match e {
                    Recorded::Partial(p) => Some(p),
                    _ => None,
                })
                .collect()
        }

        pub fn notices(&self) -> Vec<DictationNotice> {
            self.all()
                .into_iter()
                .filter_map(|e| match e {
                    Recorded::Notice(n) => Some(n),
                    _ => None,
                })
                .collect()
        }

        pub fn level_events(&self) -> Vec<DictationLevels> {
            self.levels
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        }

        pub fn phases(&self) -> Vec<DictationPhase> {
            self.all()
                .into_iter()
                .filter_map(|e| match e {
                    Recorded::State(s) => Some(s.phase),
                    _ => None,
                })
                .collect()
        }

        fn push(&self, event: Recorded) {
            self.log
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(event);
        }
    }

    impl DictationEvents for RecordingEvents {
        fn state(&self, event: &DictationStateChanged) {
            self.push(Recorded::State(event.clone()));
        }
        fn segment(&self, event: &SttTranscriptSegment) {
            self.push(Recorded::Segment(event.clone()));
        }
        fn partial(&self, event: &SttTranscriptPartial) {
            self.push(Recorded::Partial(event.clone()));
        }
        fn notice(&self, event: &DictationNotice) {
            self.push(Recorded::Notice(event.clone()));
        }
        fn levels(&self, event: &DictationLevels) {
            self.levels
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(event.clone());
        }
    }
}
