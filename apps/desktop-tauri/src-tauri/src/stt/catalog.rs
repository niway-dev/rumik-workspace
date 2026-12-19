//! The catalog of speech-to-text models the app may download: weights only, never code.
//!
//! The bundled catalog (`stt-catalog.json`, compiled in) lists the models the app ships support
//! for. The owner may add more by dropping a `stt-catalog.json` in the config directory; that
//! file is hostile input, because a model entry decides which bytes the app downloads and later
//! hands to a native sidecar. What this module refuses, and why:
//!
//! - **Anything that is not a weight file.** A file name is a single plain path component ending
//!   in `.onnx`, `.txt` or `.json`: no separators, no `..`, no leading dot, no drive colon, no
//!   Windows reserved device name, and never `.exe`, `.sh`, `.dylib`, `.so` or any other
//!   extension. A model directory holds data, so it cannot plant something the OS would run.
//! - **A URL, command, binary or path of the entry's choosing.** Entries are parsed with
//!   `deny_unknown_fields`: a `url`, `binary`, `command` or `path` key is an unknown field and
//!   the entry is rejected. The download URL is always built by [`ModelEntry::file_url`] from the
//!   repository, a pinned revision and the file name.
//! - **A mutable source.** The revision is exactly 40 lowercase hex characters (a commit), so a
//!   branch name such as `main` is rejected: its content could change under a pinned hash.
//! - **A size or hash that cannot be checked.** `bytes` is between 1 and 4 GiB and `sha256` is
//!   64 lowercase hex characters; a download is verified against both before it is used.
//! - **Shadowing a bundled model.** A user entry whose id equals a bundled id is rejected; the
//!   bundled entry wins.
//! - **Unbounded input.** At most 64 entries, 64 files per entry and a 1 MiB file.
//! - **Entries that only name an engine the app has not implemented.** `transcribe_rs_sense_voice`
//!   and `transcribe_rs_moonshine` parse, but [`Adapter::is_implemented`] is false and the service
//!   must refuse to start them. An adapter name the app does not know (for example the retired
//!   `sherpa_*` names) is a rejected entry reported as a [`CatalogProblem`], never a crash. A
//!   `task` other than `asr` is a parse error.
//!
//! A bad entry never fails the catalog: [`Catalog::with_user_file`] drops it and reports a
//! [`CatalogProblem`]. A corrupt or missing user file yields the bundled catalog.

use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{SttError, SttResult};

const BUNDLED_JSON: &str = include_str!("stt-catalog.json");

/// Largest user catalog file that is read.
const MAX_USER_FILE_BYTES: u64 = 1024 * 1024;
const MAX_ENTRIES: usize = 64;
const MAX_FILES_PER_ENTRY: usize = 64;
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_LANGUAGES: usize = 200;

/// The engine that runs a model. Only [`Adapter::TranscribeRsParakeet`] is implemented, and only
/// in a build that compiled an engine ([`super::ENGINE_COMPILED`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
// The prefix is the wire name (`transcribe_rs_parakeet`), so it stays.
#[allow(clippy::enum_variant_names)]
pub enum Adapter {
    /// NVIDIA Parakeet TDT, run by the `transcribe-rs` crate.
    TranscribeRsParakeet,
    TranscribeRsSenseVoice,
    TranscribeRsMoonshine,
}

impl Adapter {
    /// Whether this build can run this adapter. The service must refuse the rest.
    pub fn is_implemented(self) -> bool {
        matches!(self, Adapter::TranscribeRsParakeet) && super::ENGINE_COMPILED
    }
}

/// What a model does. Only speech recognition exists; `task` is required in every entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Task {
    Asr,
}

/// Where the weights come from: a Hugging Face repository pinned to a commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelSource {
    pub repository: String,
    pub revision: String,
}

/// One weight file of a model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelFile {
    pub file: String,
    pub bytes: u64,
    pub sha256: String,
}

/// One downloadable model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelEntry {
    pub id: String,
    pub display_name: String,
    pub adapter: Adapter,
    pub task: Task,
    pub license: String,
    pub languages: Vec<String>,
    pub source: ModelSource,
    pub files: Vec<ModelFile>,
}

impl ModelEntry {
    /// The directory name under the models folder. Always the id: an entry cannot name a path.
    pub fn directory(&self) -> &str {
        &self.id
    }

    /// The download URL of `file`, built here and never read from JSON.
    pub fn file_url(&self, file: &ModelFile) -> String {
        format!(
            "https://huggingface.co/{}/resolve/{}/{}",
            self.source.repository, self.source.revision, file.file
        )
    }

    /// Sum of the sizes of every file.
    pub fn total_bytes(&self) -> u64 {
        self.files.iter().map(|f| f.bytes).sum()
    }
}

/// An entry (or the whole file) that was left out, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogProblem {
    /// The entry id, `entry #N` when it has none, or `file` for a problem with the whole file.
    pub entry: String,
    pub message: String,
}

/// The models the app knows about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Catalog {
    models: Vec<ModelEntry>,
    bundled_count: usize,
}

/// A catalog together with what was dropped while building it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogLoad {
    pub catalog: Catalog,
    pub problems: Vec<CatalogProblem>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CatalogFile {
    models: Vec<ModelEntry>,
}

/// The user file is parsed in two steps so one bad entry only drops itself.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UserCatalogFile {
    models: Vec<serde_json::Value>,
}

impl Catalog {
    /// The compiled-in catalog. An error means the bundled JSON is broken (a build bug the tests
    /// catch), never a runtime condition.
    pub fn bundled() -> SttResult<Catalog> {
        let file: CatalogFile = serde_json::from_str(BUNDLED_JSON)
            .map_err(|e| SttError::Catalog(format!("bundled catalog: {e}")))?;
        let mut seen = HashSet::new();
        for entry in &file.models {
            validate_entry(entry)
                .map_err(|e| SttError::Catalog(format!("bundled entry {}: {e}", entry.id)))?;
            if !seen.insert(entry.id.clone()) {
                return Err(SttError::Catalog(format!(
                    "bundled catalog repeats id {}",
                    entry.id
                )));
            }
        }
        let bundled_count = file.models.len();
        Ok(Catalog {
            models: file.models,
            bundled_count,
        })
    }

    /// The bundled catalog plus the valid entries of the user file at `path`. A missing file adds
    /// nothing and reports nothing; an unreadable or corrupt one reports a problem named `file`.
    pub fn with_user_file(path: &Path) -> SttResult<CatalogLoad> {
        let mut catalog = Catalog::bundled()?;
        let mut problems = Vec::new();
        let text = match read_user_file(path) {
            Ok(Some(text)) => text,
            Ok(None) => return Ok(CatalogLoad { catalog, problems }),
            Err(message) => {
                problems.push(CatalogProblem {
                    entry: "file".into(),
                    message,
                });
                return Ok(CatalogLoad { catalog, problems });
            }
        };
        let parsed: UserCatalogFile = match serde_json::from_str(&text) {
            Ok(parsed) => parsed,
            Err(e) => {
                problems.push(CatalogProblem {
                    entry: "file".into(),
                    message: format!("not a valid catalog: {e}"),
                });
                return Ok(CatalogLoad { catalog, problems });
            }
        };
        if parsed.models.len() > MAX_ENTRIES {
            problems.push(CatalogProblem {
                entry: "file".into(),
                message: format!(
                    "{} entries, at most {MAX_ENTRIES} are allowed; the whole file is ignored",
                    parsed.models.len()
                ),
            });
            return Ok(CatalogLoad { catalog, problems });
        }
        let mut taken: HashSet<String> = catalog.models.iter().map(|m| m.id.clone()).collect();
        for (index, value) in parsed.models.into_iter().enumerate() {
            let label = entry_label(&value, index);
            let entry: ModelEntry = match serde_json::from_value(value) {
                Ok(entry) => entry,
                Err(e) => {
                    problems.push(CatalogProblem {
                        entry: label,
                        message: e.to_string(),
                    });
                    continue;
                }
            };
            if let Err(message) = validate_entry(&entry) {
                problems.push(CatalogProblem {
                    entry: label,
                    message,
                });
                continue;
            }
            if !taken.insert(entry.id.clone()) {
                let message = if catalog.models[..catalog.bundled_count]
                    .iter()
                    .any(|m| m.id == entry.id)
                {
                    "id collides with a bundled model; the bundled entry wins".to_string()
                } else {
                    "id repeats an earlier entry".to_string()
                };
                problems.push(CatalogProblem {
                    entry: label,
                    message,
                });
                continue;
            }
            catalog.models.push(entry);
        }
        Ok(CatalogLoad { catalog, problems })
    }

    /// A catalog with no models: what the service falls back to when even the bundled file is
    /// unusable, so the app still starts and reports the problem instead of failing.
    pub fn empty() -> Catalog {
        Catalog {
            models: Vec::new(),
            bundled_count: 0,
        }
    }

    /// A catalog holding exactly `models`, for tests that need an entry with small, known bytes.
    #[cfg(test)]
    pub fn from_entries(models: Vec<ModelEntry>) -> Catalog {
        let bundled_count = models.len();
        Catalog {
            models,
            bundled_count,
        }
    }

    pub fn models(&self) -> &[ModelEntry] {
        &self.models
    }

    pub fn get(&self, id: &str) -> Option<&ModelEntry> {
        self.models.iter().find(|m| m.id == id)
    }
}

/// `Ok(None)` when the file does not exist.
fn read_user_file(path: &Path) -> Result<Option<String>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("cannot read the file: {e}")),
    };
    let mut bytes = Vec::new();
    file.take(MAX_USER_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("cannot read the file: {e}"))?;
    if bytes.len() as u64 > MAX_USER_FILE_BYTES {
        return Err(format!("larger than {MAX_USER_FILE_BYTES} bytes"));
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| "not valid UTF-8".to_string())
}

/// A printable label for an entry in a problem report; never trusts the id's content.
fn entry_label(value: &serde_json::Value, index: usize) -> String {
    match value.get("id").and_then(|v| v.as_str()) {
        Some(id) if !id.is_empty() => id
            .chars()
            .take(64)
            .map(|c| if c.is_control() { '?' } else { c })
            .collect(),
        _ => format!("entry #{}", index + 1),
    }
}

/// Checks an entry against every rule in the module doc. Also the guard the downloader runs, so an
/// entry that did not come through the parser cannot name a path or a URL either.
pub fn validate_entry(entry: &ModelEntry) -> Result<(), String> {
    validate_id(&entry.id)?;
    if entry.display_name.trim().is_empty()
        || entry.display_name.chars().count() > 100
        || entry.display_name.chars().any(char::is_control)
    {
        return Err("display_name must be 1 to 100 printable characters".into());
    }
    if entry.license.trim().is_empty()
        || entry.license.chars().count() > 64
        || entry.license.chars().any(char::is_control)
    {
        return Err("license must be 1 to 64 printable characters".into());
    }
    if entry.languages.len() > MAX_LANGUAGES {
        return Err(format!("at most {MAX_LANGUAGES} languages are allowed"));
    }
    for tag in &entry.languages {
        let ok = (1..=16).contains(&tag.len())
            && tag.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if !ok {
            return Err(format!("invalid language tag {tag:?}"));
        }
    }
    validate_repository(&entry.source.repository)?;
    validate_revision(&entry.source.revision)?;
    if entry.files.is_empty() {
        return Err("an entry needs at least one file".into());
    }
    if entry.files.len() > MAX_FILES_PER_ENTRY {
        return Err(format!(
            "{} files, at most {MAX_FILES_PER_ENTRY} are allowed",
            entry.files.len()
        ));
    }
    let mut names = HashSet::new();
    for file in &entry.files {
        validate_file_name(&file.file)?;
        // Case-folded: macOS and Windows file systems treat `A.onnx` and `a.onnx` as one file.
        if !names.insert(file.file.to_ascii_lowercase()) {
            return Err(format!("duplicate file name {:?}", file.file));
        }
        if file.bytes == 0 || file.bytes > MAX_FILE_BYTES {
            return Err(format!(
                "file {:?}: bytes must be between 1 and {MAX_FILE_BYTES}",
                file.file
            ));
        }
        validate_sha256(&file.sha256).map_err(|e| format!("file {:?}: {e}", file.file))?;
    }
    Ok(())
}

/// `[a-z0-9._-]{1,64}`, and also what [`super::SttPaths::model_dir`] accepts (no leading dot, no
/// `..`), plus no `.partial` or `.old` suffix: those name the downloader's staging directories.
fn validate_id(id: &str) -> Result<(), String> {
    let plain = (1..=64).contains(&id.len())
        && id.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
        })
        && !id.starts_with('.')
        && !id.contains("..");
    if !plain {
        return Err(format!("invalid id {:?}", truncate(id)));
    }
    if id.ends_with(".partial") || id.ends_with(".old") {
        return Err("an id cannot end in .partial or .old".into());
    }
    // The id is a directory name: Windows cannot create a device name and drops a trailing dot, so
    // `foo.` and `foo` would be one directory.
    if id.ends_with('.') {
        return Err("an id cannot end in a dot".into());
    }
    let stem = id.split('.').next().unwrap_or("");
    if RESERVED_NAMES.contains(&stem) {
        return Err(format!("id {:?}: reserved device name", truncate(id)));
    }
    Ok(())
}

fn validate_repository(repository: &str) -> Result<(), String> {
    let mut parts = repository.split('/');
    let (Some(owner), Some(name), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err(format!("invalid repository {:?}", truncate(repository)));
    };
    let ok = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
            // `.` and `..` would let the URL path climb out of the repository.
            && !part.bytes().all(|b| b == b'.')
    };
    if ok(owner) && ok(name) {
        Ok(())
    } else {
        Err(format!("invalid repository {:?}", truncate(repository)))
    }
}

fn validate_revision(revision: &str) -> Result<(), String> {
    if is_lower_hex(revision, 40) {
        Ok(())
    } else {
        Err(format!(
            "revision {:?} must be a 40-character lowercase commit hash, not a branch or tag",
            truncate(revision)
        ))
    }
}

fn validate_sha256(sha256: &str) -> Result<(), String> {
    if is_lower_hex(sha256, 64) {
        Ok(())
    } else {
        Err("sha256 must be 64 lowercase hex characters".into())
    }
}

fn is_lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

const ALLOWED_EXTENSIONS: [&str; 3] = [".onnx", ".txt", ".json"];
const RESERVED_NAMES: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// A single plain path component with a weight-file extension.
pub fn validate_file_name(name: &str) -> Result<(), String> {
    let plain = (1..=128).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && !name.starts_with('.')
        && !name.contains("..");
    if !plain {
        return Err(format!("invalid file name {:?}", truncate(name)));
    }
    if !ALLOWED_EXTENSIONS.iter().any(|ext| name.ends_with(ext)) {
        return Err(format!(
            "file {:?}: only .onnx, .txt and .json files are allowed",
            truncate(name)
        ));
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    if RESERVED_NAMES.contains(&stem.as_str()) {
        return Err(format!("file {:?}: reserved device name", truncate(name)));
    }
    Ok(())
}

fn truncate(value: &str) -> String {
    value
        .chars()
        .take(64)
        .map(|c| if c.is_control() { '?' } else { c })
        .collect()
}

#[cfg(test)]
mod tests;
