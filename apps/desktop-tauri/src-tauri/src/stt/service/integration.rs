//! The one test that runs the real sidecar: `sherpa-onnx-offline-websocket-server` with a real
//! model, spoken to over a real websocket. It is `#[ignore]`d, so CI never needs a runtime, a
//! model or audio; when it is selected (`--ignored`) and any of the three environment variables is
//! missing it panics naming them, because a skip that passes could hide a regression of the
//! `ys_log_probs` field. `apps/desktop-tauri/scripts/verify-stt-real.sh` is the release check that
//! downloads the pinned files and runs it.
//!
//! Run it from `apps/desktop-tauri/src-tauri`:
//!
//! ```text
//! RUMIK_STT_RUNTIME_DIR=... RUMIK_STT_MODEL_DIR=... RUMIK_STT_WAV=... \
//!   cargo test -- --ignored stt_real_sidecar
//! ```
//!
//! - `RUMIK_STT_RUNTIME_DIR`: the extracted sherpa-onnx runtime, the folder that holds `bin/` and
//!   `lib/` (the top-level directory of the release archive).
//! - `RUMIK_STT_MODEL_DIR`: a folder with `encoder.int8.onnx`, `decoder.int8.onnx`,
//!   `joiner.int8.onnx` and `tokens.txt` (the Parakeet TDT 0.6B v3 int8 files).
//! - `RUMIK_STT_WAV`: 16 kHz, mono, 16-bit PCM speech. Anything else is rejected, not converted.
//!
//! What it proves that the fakes cannot: the sidecar starts with the arguments and library path
//! the service builds, answers a real decode, and dies with `stop`. It also fails loudly when the
//! reply carries no `ys_log_probs` on real speech, because then the confidence gate would never
//! see a number and would silently keep every hallucination.
//!
//! It links the runtime and model folders into a scratch app-data directory with symlinks, so it
//! runs on unix only; elsewhere the ignored test prints a skip line (there is nothing to run).

use std::path::Path;

use super::*;

/// A tiny RIFF/WAVE reader for exactly one format: 16 kHz, mono, 16-bit PCM.
fn parse_wav(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("not a RIFF/WAVE file".into());
    }
    let mut format_ok = false;
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let size = u32::from_le_bytes([bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]])
            as usize;
        let body_start = at + 8;
        let body_end = body_start
            .checked_add(size)
            .filter(|end| *end <= bytes.len())
            .ok_or("a chunk runs past the end of the file")?;
        let body = &bytes[body_start..body_end];
        if id == b"fmt " {
            if body.len() < 16 {
                return Err("the fmt chunk is too short".into());
            }
            let tag = u16::from_le_bytes([body[0], body[1]]);
            let channels = u16::from_le_bytes([body[2], body[3]]);
            let rate = u32::from_le_bytes([body[4], body[5], body[6], body[7]]);
            let bits = u16::from_le_bytes([body[14], body[15]]);
            if tag != 1 || channels != 1 || rate != 16_000 || bits != 16 {
                return Err(format!(
                    "need 16 kHz mono 16-bit PCM, got format {tag}, {channels} channel(s), {rate} Hz, {bits} bits"
                ));
            }
            format_ok = true;
        } else if id == b"data" {
            if !format_ok {
                return Err("the data chunk comes before the fmt chunk".into());
            }
            if !body.len().is_multiple_of(2) {
                return Err("the data chunk is not a whole number of samples".into());
            }
            return Ok(body
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| f32::from(i16::from_le_bytes(*pair)) / 32768.0)
                .collect());
        }
        // Chunks are padded to an even size.
        at = body_end + (size % 2);
    }
    Err("no data chunk".into())
}

fn wav_bytes(tag: u16, channels: u16, rate: u32, bits: u16, samples: &[i16]) -> Vec<u8> {
    let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&tag.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * u32::from(channels) * u32::from(bits) / 8).to_le_bytes());
    out.extend_from_slice(&(channels * bits / 8).to_le_bytes());
    out.extend_from_slice(&bits.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&data);
    out
}

#[test]
fn the_wav_reader_accepts_only_16khz_mono_16bit_pcm() {
    let good = wav_bytes(1, 1, 16_000, 16, &[0, 16384, -32768]);
    assert_eq!(parse_wav(&good).unwrap(), vec![0.0, 0.5, -1.0]);

    for (name, bytes) in [
        ("stereo", wav_bytes(1, 2, 16_000, 16, &[0, 0])),
        ("44.1 kHz", wav_bytes(1, 1, 44_100, 16, &[0])),
        ("8-bit", wav_bytes(1, 1, 16_000, 8, &[0])),
        ("float", wav_bytes(3, 1, 16_000, 16, &[0])),
        ("not a wav", b"hello world, this is not audio".to_vec()),
        ("empty", Vec::new()),
    ] {
        assert!(parse_wav(&bytes).is_err(), "{name} must be rejected");
    }
    let mut truncated = good.clone();
    truncated.truncate(good.len() - 1);
    assert!(
        parse_wav(&truncated).is_err(),
        "a chunk past the end is rejected"
    );
}

/// Wraps the real connector and keeps every reply, so the test can read the raw JSON.
struct RecordingConnector {
    inner: WsConnector,
    replies: Arc<Mutex<Vec<String>>>,
}

struct RecordingLink {
    inner: Box<dyn SidecarLink>,
    replies: Arc<Mutex<Vec<String>>>,
}

impl LinkConnector for RecordingConnector {
    fn connect(&self, port: u16, timeout: Duration) -> SttResult<Box<dyn SidecarLink>> {
        Ok(Box::new(RecordingLink {
            inner: self.inner.connect(port, timeout)?,
            replies: Arc::clone(&self.replies),
        }))
    }
}

impl SidecarLink for RecordingLink {
    fn exchange(&mut self, frame: &[u8], timeout: Duration) -> SttResult<String> {
        let reply = self.inner.exchange(frame, timeout)?;
        lock(&self.replies).push(reply.clone());
        Ok(reply)
    }
}

/// The integration test never downloads anything.
struct NoNetwork;

impl HttpSource for NoNetwork {
    fn open(&self, _url: &str, _range_from: u64, _cancel: &CancelToken) -> SttResult<HttpBody> {
        Err(SttError::Download(
            "the integration test must not use the network".into(),
        ))
    }
}

#[test]
fn missing_real_sidecar_inputs_are_named_in_the_failure() {
    let only_wav = |name: &str| (name == "RUMIK_STT_WAV").then(|| PathBuf::from("/a.wav"));
    let message = real_inputs(&only_wav).unwrap_err();
    assert!(message.contains("RUMIK_STT_RUNTIME_DIR"), "{message}");
    assert!(message.contains("RUMIK_STT_MODEL_DIR"), "{message}");
    assert!(!message.contains("RUMIK_STT_WAV"), "{message}");
    assert!(message.contains("verify-stt-real.sh"), "{message}");

    let all = |name: &str| Some(PathBuf::from(format!("/{name}")));
    let (runtime, model, wav) = real_inputs(&all).unwrap();
    assert_eq!(runtime, PathBuf::from("/RUMIK_STT_RUNTIME_DIR"));
    assert_eq!(model, PathBuf::from("/RUMIK_STT_MODEL_DIR"));
    assert_eq!(wav, PathBuf::from("/RUMIK_STT_WAV"));
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from)
}

/// The runtime folder, the model folder and the wav that `stt_real_sidecar` needs, or a message
/// naming every missing variable. `lookup` reads one variable.
fn real_inputs(
    lookup: &dyn Fn(&str) -> Option<PathBuf>,
) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    const NAMES: [&str; 3] = [
        "RUMIK_STT_RUNTIME_DIR",
        "RUMIK_STT_MODEL_DIR",
        "RUMIK_STT_WAV",
    ];
    let found = NAMES.map(lookup);
    let missing: Vec<&str> = NAMES
        .iter()
        .zip(&found)
        .filter(|(_, value)| value.is_none())
        .map(|(name, _)| *name)
        .collect();
    if let [Some(runtime), Some(model), Some(wav)] = found {
        return Ok((runtime, model, wav));
    }
    Err(format!(
        "stt_real_sidecar was selected but {} not set. It is the regression test for the \
         `ys_log_probs` reply field, so it must not pass without running. Run \
         apps/desktop-tauri/scripts/verify-stt-real.sh, which downloads the pinned runtime, the \
         Parakeet files and a test wav and sets the three variables, or see the module doc.",
        match missing.as_slice() {
            [one] => format!("{one} is"),
            many => format!("{} are", many.join(", ")),
        }
    ))
}

#[cfg(unix)]
#[test]
#[ignore = "needs a real runtime, model and wav: see the module doc"]
fn stt_real_sidecar() {
    // `#[ignore]` means someone selected this test on purpose: a missing input is a failure, never
    // a quiet pass.
    let (runtime_dir, model_dir, wav) = real_inputs(&env_path).unwrap_or_else(|m| panic!("{m}"));
    let samples = parse_wav(&fs::read(&wav).expect("read the wav file")).unwrap_or_else(|reason| {
        panic!("{} is not usable: {reason}", wav.display());
    });
    assert!(!samples.is_empty(), "the wav holds no samples");

    // A scratch app-data directory whose runtime and model folders are links to the real ones.
    let scratch = std::env::temp_dir().join(format!("rumik-stt-real-{}", uuid::Uuid::new_v4()));
    let paths = SttPaths::new(scratch.join("data"));
    let spec = RuntimeSpec {
        version: "integration",
        target: RuntimeTarget::current().expect("a platform with a sherpa-onnx runtime"),
        archive_name: "unused.tar.bz2",
        url: "https://example.invalid/unused.tar.bz2",
        bytes: 1,
        sha256: "0000000000000000000000000000000000000000000000000000000000000000",
        archive_root: "unused",
        binary_relative: if cfg!(windows) {
            "bin/sherpa-onnx-offline-websocket-server.exe"
        } else {
            "bin/sherpa-onnx-offline-websocket-server"
        },
    };
    let link = |target: &Path, at: PathBuf| {
        fs::create_dir_all(at.parent().expect("parent")).expect("create parent");
        std::os::unix::fs::symlink(fs::canonicalize(target).expect("canonical path"), at)
            .expect("link");
    };
    link(&runtime_dir, paths.runtime_dir(spec.version));
    let model_id = "integration-model";
    link(&model_dir, paths.model_dir(model_id).expect("model dir"));

    let files: Vec<_> = [
        "encoder.int8.onnx",
        "decoder.int8.onnx",
        "joiner.int8.onnx",
        "tokens.txt",
    ]
    .iter()
    .map(|name| {
        let bytes = fs::metadata(model_dir.join(name))
            .unwrap_or_else(|e| panic!("{name} is missing from the model folder: {e}"))
            .len();
        serde_json::json!({ "file": name, "bytes": bytes, "sha256": "0".repeat(64) })
    })
    .collect();
    let entry: ModelEntry = serde_json::from_value(serde_json::json!({
        "id": model_id,
        "display_name": "Integration model",
        "adapter": "sherpa_nemo_transducer",
        "task": "asr",
        "license": "CC-BY-4.0",
        "languages": ["en"],
        "source": { "repository": "local/integration", "revision": "0".repeat(40) },
        "files": files,
    }))
    .expect("catalog entry");

    let replies = Arc::new(Mutex::new(Vec::new()));
    let services = Services {
        spawner: Arc::new(process::SystemSpawner),
        inspector: Arc::new(process::SystemInspector),
        connector: Arc::new(RecordingConnector {
            inner: WsConnector,
            replies: Arc::clone(&replies),
        }),
        source: Arc::new(NoNetwork),
        disk: Arc::new(SystemDisk),
        syncer: Arc::new(FsSyncer),
        clock: Arc::new(SystemClock),
        killer: Arc::new(process::kill_process_tree),
    };
    let service = SttService::new(
        paths.clone(),
        Catalog::from_entries(vec![entry]),
        Vec::new(),
        Some(spec),
        services,
        ServiceConfig::default(),
    );

    service
        .start(model_id)
        .unwrap_or_else(|reason| panic!("the real sidecar did not become ready: {reason}"));
    assert_eq!(service.status().engine, EngineState::Ready);
    let pid = process::read_record(&paths.pid_file())
        .expect("a running sidecar has a pid record")
        .pid;

    let transcript = service
        .transcribe(model_id, &samples)
        .unwrap_or_else(|reason| panic!("the real decode failed: {reason}"));

    let last = lock(&replies)
        .last()
        .cloned()
        .expect("the decode produced a reply");
    let decoded = wire::parse_reply(&last).expect("the reply parses");
    match decoded.ys_log_probs.as_deref() {
        None => panic!(
            "the sidecar's reply has NO ys_log_probs on real speech, so the confidence gate would \
             be inert and keep every hallucination. Raw reply: {last}"
        ),
        Some([]) => panic!(
            "the sidecar's reply has an EMPTY ys_log_probs on real speech, so the confidence gate \
             would be inert and keep every hallucination. Raw reply: {last}"
        ),
        Some(_) => {}
    }
    assert!(
        !transcript.dropped,
        "the confidence gate dropped real speech (reply: {last})"
    );
    assert!(
        !transcript.text.trim().is_empty(),
        "the transcript of real speech is empty (reply: {last})"
    );
    println!("transcript: {}", transcript.text);

    service.stop();
    assert!(
        !process::SystemInspector.is_alive(pid),
        "the sidecar (pid {pid}) is still alive after stop"
    );
    assert!(
        process::read_record(&paths.pid_file()).is_none(),
        "the pid record outlived the sidecar"
    );
    let _ = fs::remove_dir_all(scratch);
}

#[cfg(not(unix))]
#[test]
#[ignore = "needs a real runtime, model and wav: see the module doc"]
fn stt_real_sidecar() {
    println!("stt_real_sidecar skipped: it links the runtime and model with symlinks (unix only)");
}

/// The real download path against GitHub: our `ReqwestSource` fetches the pinned Linux archive,
/// the SHA-256 compiled into the manifest verifies it, the jail extracts it and the binary lands
/// where the service looks for it. Network access, so it is `#[ignore]`d and runs only on request:
/// `cargo test -- --ignored stt_real_runtime_download`. Linux x64 only, the one runtime this
/// environment can execute.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[test]
#[ignore = "downloads the 24 MB sherpa-onnx runtime from GitHub"]
fn stt_real_runtime_download() {
    use crate::stt::download::{
        download_runtime, CancelToken, Deps, FsSyncer, ReqwestSource, SystemDisk,
    };
    use crate::stt::manifest::{runtime_spec, RuntimeTarget};

    let scratch = std::env::temp_dir().join(format!("rumik-stt-dl-{}", std::process::id()));
    let _ = fs::remove_dir_all(&scratch);
    fs::create_dir_all(&scratch).unwrap();
    let spec = runtime_spec(RuntimeTarget::LinuxX64);
    let source = ReqwestSource::new().unwrap();
    let deps = Deps {
        source: &source,
        disk: &SystemDisk,
        syncer: &FsSyncer,
    };
    let runtime_dir = scratch.join("runtime");
    let mut last = 0;
    let path = download_runtime(
        spec,
        &runtime_dir,
        &scratch,
        &deps,
        &CancelToken::new(),
        &mut |progress| last = progress.done_bytes,
    )
    .unwrap();
    assert_eq!(path, runtime_dir);
    assert!(spec.binary_path(&runtime_dir).is_file());
    assert!(runtime_dir.join("lib").is_dir());
    assert!(last > 0, "progress was never reported");
    assert!(!scratch.join(format!("{}.extracting", "runtime")).exists());
    let _ = fs::remove_dir_all(&scratch);
}

/// The real model host: one small pinned file (`tokens.txt`, 94 KB) goes through the same
/// `fetch_verified_file` the 650 MB encoder uses, including the redirect Hugging Face answers with
/// and a resume from a truncated `.part` through a real `Range` request. `#[ignore]`d (network).
#[test]
#[ignore = "downloads a 94 KB file from Hugging Face"]
fn stt_real_model_file_resume() {
    use crate::stt::catalog::Catalog;
    use crate::stt::download::{fetch_verified_file, CancelToken, ReqwestSource};

    let catalog = Catalog::bundled().unwrap();
    let entry = catalog.get("parakeet-tdt-0.6b-v3-int8").unwrap();
    let file = entry.files.iter().find(|f| f.file == "tokens.txt").unwrap();
    let scratch = std::env::temp_dir().join(format!("rumik-stt-hf-{}", std::process::id()));
    let _ = fs::remove_dir_all(&scratch);
    fs::create_dir_all(&scratch).unwrap();
    let source = ReqwestSource::new().unwrap();
    let part = scratch.join("tokens.txt.part");
    let url = entry.file_url(file);

    fetch_verified_file(
        &source,
        &url,
        &part,
        file.bytes,
        &file.sha256,
        &CancelToken::new(),
        &mut |_| {},
    )
    .unwrap();
    let whole = fs::read(&part).unwrap();
    assert_eq!(whole.len() as u64, file.bytes);

    // Truncate to half and resume: the second call must ask for a Range and verify the whole.
    fs::write(&part, &whole[..whole.len() / 2]).unwrap();
    fetch_verified_file(
        &source,
        &url,
        &part,
        file.bytes,
        &file.sha256,
        &CancelToken::new(),
        &mut |_| {},
    )
    .unwrap();
    assert_eq!(fs::read(&part).unwrap(), whole);
    let _ = fs::remove_dir_all(&scratch);
}
