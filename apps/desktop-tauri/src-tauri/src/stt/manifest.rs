//! The compiled manifest of the sherpa-onnx runtime: which archive to download for each OS and
//! CPU, how big it is, and the SHA-256 it must have.
//!
//! The data is `const` on purpose. It is the root of trust for code the app downloads and runs, so
//! no JSON file, environment variable or setting can change a URL or a digest. Only a new app
//! release can. The model catalog is a different thing: it names weights, never code.
//!
//! A platform without an entry (for example Linux on arm64) has no runtime: [`RuntimeTarget::current`]
//! returns `None` and the caller reports the feature as unsupported instead of guessing an asset.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The platforms the sherpa-onnx release ships a shared, no-TTS build for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RuntimeTarget {
    MacosArm64,
    MacosX64,
    LinuxX64,
    WindowsX64,
}

impl RuntimeTarget {
    #[cfg(test)]
    pub const ALL: [RuntimeTarget; 4] = [
        RuntimeTarget::MacosArm64,
        RuntimeTarget::MacosX64,
        RuntimeTarget::LinuxX64,
        RuntimeTarget::WindowsX64,
    ];

    /// The target this binary was compiled for, if the release has a runtime for it.
    pub fn current() -> Option<RuntimeTarget> {
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            Some(RuntimeTarget::MacosArm64)
        } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
            Some(RuntimeTarget::MacosX64)
        } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            Some(RuntimeTarget::LinuxX64)
        } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
            Some(RuntimeTarget::WindowsX64)
        } else {
            None
        }
    }

    fn is_windows(self) -> bool {
        self == RuntimeTarget::WindowsX64
    }

    /// The environment variable the dynamic loader reads on this OS.
    pub fn library_env_var(self) -> &'static str {
        match self {
            RuntimeTarget::MacosArm64 | RuntimeTarget::MacosX64 => "DYLD_LIBRARY_PATH",
            RuntimeTarget::LinuxX64 => "LD_LIBRARY_PATH",
            RuntimeTarget::WindowsX64 => "PATH",
        }
    }
}

/// One downloadable runtime archive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RuntimeSpec {
    pub version: &'static str,
    pub target: RuntimeTarget,
    pub archive_name: &'static str,
    pub url: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
    /// The single top-level directory inside the archive; `bin/` and `lib/` sit under it.
    pub archive_root: &'static str,
    /// The server binary, relative to the runtime directory.
    pub binary_relative: &'static str,
}

pub const RUNTIME_VERSION: &str = "v1.13.8";

const RUNTIMES: [RuntimeSpec; 4] = [
    RuntimeSpec {
        version: RUNTIME_VERSION,
        target: RuntimeTarget::MacosArm64,
        archive_name: "sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts.tar.bz2",
        url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts.tar.bz2",
        bytes: 18_252_168,
        sha256: "91b96512c4fa1960f8a9ed5360a6c8dda53a4b5015d0590244f14086a234557a",
        archive_root: "sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts",
        binary_relative: "bin/sherpa-onnx-offline-websocket-server",
    },
    RuntimeSpec {
        version: RUNTIME_VERSION,
        target: RuntimeTarget::MacosX64,
        archive_name: "sherpa-onnx-v1.13.8-osx-x64-shared-no-tts.tar.bz2",
        url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-osx-x64-shared-no-tts.tar.bz2",
        bytes: 20_646_120,
        sha256: "03fd4cffd98b239d74b9253c270ff637661adb4d51a5a6c9e1f7486e48306db3",
        archive_root: "sherpa-onnx-v1.13.8-osx-x64-shared-no-tts",
        binary_relative: "bin/sherpa-onnx-offline-websocket-server",
    },
    RuntimeSpec {
        version: RUNTIME_VERSION,
        target: RuntimeTarget::LinuxX64,
        archive_name: "sherpa-onnx-v1.13.8-linux-x64-shared-no-tts.tar.bz2",
        url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-linux-x64-shared-no-tts.tar.bz2",
        bytes: 24_802_494,
        sha256: "d0f96c8b65c6cd0974fada22737e337de81bc8cd2abbec2e39caf358b1eec5fc",
        archive_root: "sherpa-onnx-v1.13.8-linux-x64-shared-no-tts",
        binary_relative: "bin/sherpa-onnx-offline-websocket-server",
    },
    RuntimeSpec {
        version: RUNTIME_VERSION,
        target: RuntimeTarget::WindowsX64,
        archive_name: "sherpa-onnx-v1.13.8-win-x64-shared-MD-Release-no-tts.tar.bz2",
        url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-win-x64-shared-MD-Release-no-tts.tar.bz2",
        bytes: 19_164_933,
        sha256: "876e6b89b8cf84a3a1b375a397507f2cfe9c227c2a945411a11a668475fcb5d3",
        archive_root: "sherpa-onnx-v1.13.8-win-x64-shared-MD-Release-no-tts",
        binary_relative: "bin/sherpa-onnx-offline-websocket-server.exe",
    },
];

/// The runtime for `target`.
pub fn runtime_spec(target: RuntimeTarget) -> &'static RuntimeSpec {
    match target {
        RuntimeTarget::MacosArm64 => &RUNTIMES[0],
        RuntimeTarget::MacosX64 => &RUNTIMES[1],
        RuntimeTarget::LinuxX64 => &RUNTIMES[2],
        RuntimeTarget::WindowsX64 => &RUNTIMES[3],
    }
}

impl RuntimeSpec {
    /// The server binary inside an installed runtime directory.
    pub fn binary_path(&self, runtime_dir: &Path) -> PathBuf {
        runtime_dir.join(self.binary_relative)
    }
}

/// The shared libraries of an installed runtime directory.
pub fn lib_dir(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join("lib")
}

/// The loader variable for this OS and its value for the child process: `<runtime>/lib` first
/// (plus `<runtime>/bin` on Windows, where DLLs sit beside the executable), then whatever the
/// variable already held.
pub fn library_env(runtime_dir: &Path) -> (&'static str, OsString) {
    let target = RuntimeTarget::current().unwrap_or(if cfg!(windows) {
        RuntimeTarget::WindowsX64
    } else if cfg!(target_os = "macos") {
        RuntimeTarget::MacosArm64
    } else {
        RuntimeTarget::LinuxX64
    });
    let name = target.library_env_var();
    library_env_for(target, runtime_dir, std::env::var_os(name))
}

/// [`library_env`] with the target and the existing value given, so tests need no real OS.
pub fn library_env_for(
    target: RuntimeTarget,
    runtime_dir: &Path,
    existing: Option<OsString>,
) -> (&'static str, OsString) {
    let separator = if target.is_windows() { ";" } else { ":" };
    let mut value = OsString::new();
    value.push(lib_dir(runtime_dir));
    if target.is_windows() {
        value.push(separator);
        value.push(runtime_dir.join("bin"));
    }
    if let Some(existing) = existing.filter(|v| !v.is_empty()) {
        value.push(separator);
        value.push(existing);
    }
    (target.library_env_var(), value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    const BASE: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/";

    #[test]
    fn every_target_has_one_pinned_https_asset() {
        for target in RuntimeTarget::ALL {
            assert_eq!(
                RUNTIMES.iter().filter(|s| s.target == target).count(),
                1,
                "{target:?}"
            );
            let spec = runtime_spec(target);
            assert_eq!(spec.target, target);
            assert_eq!(spec.version, "v1.13.8");
            assert_eq!(spec.url, format!("{BASE}{}", spec.archive_name));
            assert_eq!(
                spec.archive_name.strip_suffix(".tar.bz2"),
                Some(spec.archive_root)
            );
            assert_eq!(spec.sha256.len(), 64, "{target:?}");
            assert!(spec
                .sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
            assert!(spec.bytes > 0);
        }
    }

    #[test]
    fn digests_and_archives_are_unique() {
        let digests: HashSet<_> = RUNTIMES.iter().map(|s| s.sha256).collect();
        let names: HashSet<_> = RUNTIMES.iter().map(|s| s.archive_name).collect();
        assert_eq!(digests.len(), RUNTIMES.len());
        assert_eq!(names.len(), RUNTIMES.len());
    }

    #[test]
    fn only_the_windows_binary_is_an_exe() {
        for target in RuntimeTarget::ALL {
            let spec = runtime_spec(target);
            assert_eq!(
                spec.binary_relative.ends_with(".exe"),
                target == RuntimeTarget::WindowsX64,
                "{target:?}"
            );
            assert!(spec
                .binary_relative
                .starts_with("bin/sherpa-onnx-offline-websocket-server"));
        }
    }

    #[test]
    fn binary_path_sits_under_the_runtime_dir() {
        let dir = Path::new("/rt");
        assert_eq!(
            runtime_spec(RuntimeTarget::LinuxX64).binary_path(dir),
            Path::new("/rt/bin/sherpa-onnx-offline-websocket-server")
        );
        assert_eq!(lib_dir(dir), Path::new("/rt/lib"));
    }

    #[test]
    fn loader_variable_names_per_os() {
        assert_eq!(
            RuntimeTarget::MacosArm64.library_env_var(),
            "DYLD_LIBRARY_PATH"
        );
        assert_eq!(
            RuntimeTarget::MacosX64.library_env_var(),
            "DYLD_LIBRARY_PATH"
        );
        assert_eq!(RuntimeTarget::LinuxX64.library_env_var(), "LD_LIBRARY_PATH");
        assert_eq!(RuntimeTarget::WindowsX64.library_env_var(), "PATH");
    }

    #[test]
    fn library_env_prefixes_and_preserves_the_existing_value() {
        let dir = Path::new("/rt");
        let (name, value) = library_env_for(RuntimeTarget::LinuxX64, dir, Some("/usr/lib".into()));
        assert_eq!(name, "LD_LIBRARY_PATH");
        assert_eq!(value, OsString::from("/rt/lib:/usr/lib"));

        let (_, value) = library_env_for(RuntimeTarget::MacosArm64, dir, None);
        assert_eq!(value, OsString::from("/rt/lib"));

        // An empty existing value adds no stray separator (an empty entry means "current dir").
        let (_, value) = library_env_for(RuntimeTarget::LinuxX64, dir, Some(OsString::new()));
        assert_eq!(value, OsString::from("/rt/lib"));

        let (name, value) = library_env_for(RuntimeTarget::WindowsX64, dir, Some("C:\\Win".into()));
        assert_eq!(name, "PATH");
        let value = value.to_string_lossy().into_owned();
        assert!(value.starts_with(&format!("{};", lib_dir(dir).display())));
        assert!(value.contains(&format!("{};C:\\Win", dir.join("bin").display())));
    }
}
