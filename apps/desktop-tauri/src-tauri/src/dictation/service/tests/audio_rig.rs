//! The rig the audio tests share: a flaky file system, a fake catalog and the service around them.

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::*;
use crate::dictation::audio::catalog::fake::FakeCatalog;
use crate::dictation::audio::catalog::AudioPaths;
use crate::dictation::audio::fs::{AudioFileSystem, AudioSink, StdAudioFs};
use crate::dictation::audio::ogg_opus::OggOpusWriter;
use crate::dictation::audio::test_support::decode;
use crate::dictation::events::fake::Recorded;

pub(super) const CREATED_AT: i64 = 1_700_000_000_000;
pub(super) const DAY_MS: i64 = 86_400_000;

/// Counts the `write` calls the two header pages take, so a test can fail or stall what follows.
fn header_writes() -> usize {
    struct Counting(Arc<AtomicUsize>);
    impl Write for Counting {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let count = Arc::new(AtomicUsize::new(0));
    drop(OggOpusWriter::new(Counting(Arc::clone(&count))).unwrap());
    count.load(Ordering::SeqCst)
}

type DirHook = Arc<dyn Fn(&Path) + Send + Sync>;

/// The real file system with a folder that cannot be created, a disk that fails after the
/// headers, or a disk that stalls after them until a gate opens.
#[derive(Default, Clone)]
pub(super) struct FlakyFs {
    pub(super) fail_create_dir: bool,
    pub(super) fail_after_headers: bool,
    pub(super) stall_after_headers: Option<Arc<Gate>>,
    /// A folder whose path contains this text cannot be created.
    pub(super) fail_create_dir_containing: Option<&'static str>,
    /// Called with every folder the recorder is about to create.
    pub(super) on_create_dir: Option<DirHook>,
}

struct FlakySink {
    inner: Box<dyn AudioSink>,
    writes: usize,
    headers: usize,
    fail: bool,
    stall: Option<Arc<Gate>>,
}

impl Write for FlakySink {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.writes += 1;
        if self.writes > self.headers {
            if self.fail {
                return Err(io::Error::other("injected disk write failure"));
            }
            if let Some(gate) = &self.stall {
                gate.wait();
            }
        }
        self.inner.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

impl AudioSink for FlakySink {
    fn sync(&mut self) -> io::Result<()> {
        self.inner.sync()
    }
}

impl AudioFileSystem for FlakyFs {
    fn create_dir_all(&self, dir: &Path) -> io::Result<()> {
        if let Some(hook) = &self.on_create_dir {
            hook(dir);
        }
        if self
            .fail_create_dir_containing
            .is_some_and(|part| dir.to_string_lossy().contains(part))
        {
            return Err(io::Error::other("injected permission failure"));
        }
        if self.fail_create_dir {
            return Err(io::Error::other("injected permission failure"));
        }
        StdAudioFs.create_dir_all(dir)
    }

    fn create_new(&self, path: &Path) -> io::Result<Box<dyn AudioSink>> {
        Ok(Box::new(FlakySink {
            inner: StdAudioFs.create_new(path)?,
            writes: 0,
            headers: header_writes(),
            fail: self.fail_after_headers,
            stall: self.stall_after_headers.clone(),
        }))
    }

    fn write_synced(&self, path: &Path, bytes: &[u8]) -> io::Result<()> {
        StdAudioFs.write_synced(path, bytes)
    }

    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        StdAudioFs.rename(from, to)
    }

    fn sync_dir(&self, dir: &Path) -> io::Result<()> {
        StdAudioFs.sync_dir(dir)
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        StdAudioFs.remove_file(path)
    }
}

pub(super) struct AudioRig {
    pub(super) rig: Rig,
    pub(super) catalog: FakeCatalog,
    pub(super) root: PathBuf,
}

impl std::ops::Deref for AudioRig {
    type Target = Rig;
    fn deref(&self) -> &Rig {
        &self.rig
    }
}

pub(super) struct Options {
    pub(super) fs: FlakyFs,
    /// `None`: the app did not wire an audio store at all.
    pub(super) store: bool,
    pub(super) save_audio: bool,
    pub(super) retention: Retention,
    pub(super) queue_samples: Option<usize>,
    pub(super) texts: Vec<&'static str>,
    /// Holds every decode until opened: a speech engine that is busy.
    pub(super) engine_gate: Option<Arc<Gate>>,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            fs: FlakyFs::default(),
            store: true,
            save_audio: true,
            retention: Retention::Days30,
            queue_samples: None,
            texts: Vec::new(),
            engine_gate: None,
        }
    }
}

pub(super) fn audio_rig(options: Options) -> AudioRig {
    let catalog = FakeCatalog::default();
    let root_slot = Arc::new(Mutex::new(PathBuf::new()));
    let (c, slot, fs) = (catalog.clone(), Arc::clone(&root_slot), options.fs);
    let (store, queue_samples) = (options.store, options.queue_samples);
    let stt = match &options.engine_gate {
        Some(gate) => FakeTranscriber::blocked(&options.texts, gate),
        None => FakeTranscriber::says(&options.texts),
    };
    let rig = rig_build(stt, true, ServiceConfig::default(), move |dir| {
        let root = dir.join("note-audio");
        *slot.lock().unwrap() = root.clone();
        let now = Arc::new(AtomicI64::new(CREATED_AT));
        store.then(|| AudioSaving {
            catalog: Arc::new(c),
            paths: AudioPaths::new(root),
            fs: Arc::new(fs),
            clock: Arc::new(move || now.load(Ordering::SeqCst)),
            queue_samples,
            finish_timeout: Duration::from_secs(5),
        })
    });
    rig.service
        .update_settings(DictationSettingsPatch {
            save_audio: Some(options.save_audio),
            retention: Some(options.retention),
            ..Default::default()
        })
        .unwrap();
    let root = root_slot.lock().unwrap().clone();
    AudioRig { rig, catalog, root }
}

impl AudioRig {
    pub(super) fn part_path(&self, note: &str, part: u32) -> PathBuf {
        self.root
            .join(PROFILE)
            .join(note)
            .join(format!("part-{part}.ogg"))
    }

    pub(super) fn notice_kinds(&self) -> Vec<String> {
        self.events.notices().into_iter().map(|n| n.kind).collect()
    }

    pub(super) fn states(&self) -> Vec<DictationStateChanged> {
        self.events
            .all()
            .into_iter()
            .filter_map(|e| match e {
                Recorded::State(s) => Some(s),
                _ => None,
            })
            .collect()
    }

    pub(super) fn wait_saving(&self, saving: bool) {
        wait_for("the saving flag", || {
            self.service.status().saving_audio == saving
        });
    }

    /// Waits until the encoder flushed a page of audio, i.e. the worker already fed the recorder.
    pub(super) fn wait_audio_written(&self, note: &str, part: u32) {
        wait_for("audio in the part file", || {
            std::fs::metadata(self.part_path(note, part)).is_ok_and(|m| m.len() > 1_000)
        });
    }

    pub(super) fn ends_cleanly(&self, note: &str, part: u32) -> bool {
        let bytes = std::fs::read(self.part_path(note, part)).unwrap();
        let decoded = decode(&bytes);
        decoded.ended && !decoded.pcm.is_empty()
    }
}
