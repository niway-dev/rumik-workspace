//! The desktop `.md` mirror's filesystem side (Layer 7.6, `docs/features/docs-bank.md`).
//!
//! The webview decides what a file should hold (`@rumik/application/docs`, `syncMirror`, with
//! `classifyMirrorScan` from `@rumik/markdown`); this module is the only code that touches the
//! mirror folder, and it keeps one contract, the **path jail**:
//!
//! - A path from the webview is a *relative*, `/`-separated string of NFC components. It is
//!   rejected when it is empty, absolute, holds `.`, `..`, `\`, `:` or a control character, or is
//!   not NFC, **before** it is joined to the root.
//! - The root is canonicalized once. Every component that exists is checked with
//!   `symlink_metadata` (a symlink anywhere is refused, never followed), and the deepest existing
//!   ancestor of the target is canonicalized and must stay inside the canonical root. So neither
//!   a hostile path nor a symlink planted in the folder can move a read, write or delete outside.
//! - A write never replaces a file that changed since the mirror last saw it: the caller names the
//!   hash it expects, and a different file is refused (`Changed`). A delete is just as
//!   conditional. A write is a temporary file renamed over the target, so a crash leaves the old
//!   file or the new one.
//! - A scan never follows symlinks, reads only `.md` files under `workspace/`, `teams/` and
//!   `drafts/`, and fails (never truncates) when the folder is too big: a partial scan would make
//!   tracked files look deleted.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use specta::Type;
use unicode_normalization::is_nfc;

use crate::replica::manifest::MirrorEntryDto;

/// Largest file the mirror reads or writes: a doc body is at most 512 KiB of JSON.
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// A scan that would hold more files than this fails instead of returning part of the folder.
pub const MAX_FILES: usize = 20_000;
/// Deepest path (components) the mirror accepts or walks.
pub const MAX_DEPTH: usize = 32;
const MAX_PATH_BYTES: usize = 1024;
const MAX_COMPONENT_BYTES: usize = 255;
/// The folders the mirror owns inside its root; files elsewhere are not Rumik's.
pub const TOP_DIRS: [&str; 3] = ["workspace", "teams", "drafts"];
/// Where an edited file goes when its doc leaves the mirror.
pub const CONFLICTS_DIR: &str = "conflicts";
/// The temporary file a write renames into place; hidden, so a scan ignores it.
const TMP_SUFFIX: &str = ".rumik-tmp";
/// Folder inside `conflicts/` that holds a quarantined file whose own path is too deep to mirror.
const DEEP_CONFLICTS_DIR: &str = "deep";
/// A team folder's human-readable name hint, next to the id-keyed path.
pub const TEAM_NAME_HINT: &str = ".team-name";

#[derive(Debug, thiserror::Error)]
pub enum MirrorError {
    #[error("The mirror folder is not set. Choose one in Settings.")]
    NotConfigured,
    #[error("{0}")]
    InvalidRoot(String),
    #[error("{0}")]
    InvalidPath(String),
    /// A path that would leave the root, or pass through a symlink.
    #[error("The path leaves the mirror folder: {0}")]
    Escapes(String),
    /// The file is not the one the caller expected: it changed (or vanished, or appeared).
    #[error("The file changed since it was last mirrored: {0}")]
    Changed(String),
    #[error("The mirror folder holds more than {MAX_FILES} Markdown files.")]
    TooManyFiles,
    #[error("The file is larger than 1 MiB: {0}")]
    TooLarge(String),
    #[error("{0}")]
    Io(String),
}

impl MirrorError {
    fn io(error: std::io::Error) -> Self {
        MirrorError::Io(error.to_string())
    }
}

type Result<T> = std::result::Result<T, MirrorError>;

pub fn hash_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// CRLF to LF and one leading BOM stripped: an editor that rewrites either is not an edit. The
/// twin of `normalize` in `@rumik/markdown`'s `classifyMirrorScan`; both orders match.
pub fn normalize(content: &str) -> String {
    let lf = content.replace("\r\n", "\n");
    lf.strip_prefix('\u{feff}').unwrap_or(&lf).to_string()
}

/// SHA-256 of the normalized content: what `mirror_manifest.synced_content_hash` holds.
pub fn content_hash(content: &str) -> String {
    hash_hex(normalize(content).as_bytes())
}

/// A folder the mirror reads and writes, with its canonical root.
pub struct Jail {
    root: PathBuf,
}

/// Reads a file, refusing one that grew past the size cap since its metadata was checked.
fn read_capped(path: &Path, rel: &str) -> Result<Vec<u8>> {
    use std::io::Read;
    let file = fs::File::open(path).map_err(MirrorError::io)?;
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(MirrorError::io)?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(MirrorError::TooLarge(rel.to_string()));
    }
    Ok(bytes)
}

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// A short, unique temporary name next to `path`: it never grows with the target's own name (a
/// 250-byte name plus a prefix and suffix would pass the 255-byte limit), and two concurrent
/// writes never share one.
fn tmp_path(path: &Path) -> PathBuf {
    let n = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    path.with_file_name(format!(".rumik-{}-{n}{TMP_SUFFIX}", std::process::id()))
}

/// A Windows device name: reserved with or without an extension, whatever the case.
fn is_windows_reserved(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or("").trim_end();
    let upper = stem.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.len() == 4
            && upper.as_bytes()[3].is_ascii_digit()
            && upper.as_bytes()[3] != b'0')
}

/// The parts of a validated relative path.
fn components(rel: &str) -> Result<Vec<&str>> {
    let bad = |why: &str| MirrorError::InvalidPath(format!("{why}: {rel:?}"));
    if rel.is_empty() || rel.len() > MAX_PATH_BYTES {
        return Err(bad("A path must be 1 to 1024 bytes"));
    }
    if rel.starts_with('/') || rel.contains('\\') {
        return Err(bad("A path must be relative and use `/`"));
    }
    let parts: Vec<&str> = rel.split('/').collect();
    if parts.len() > MAX_DEPTH {
        return Err(bad("A path is too deep"));
    }
    for part in &parts {
        if part.is_empty() || *part == "." || *part == ".." {
            return Err(bad("A path component is empty, `.` or `..`"));
        }
        if part.len() > MAX_COMPONENT_BYTES {
            return Err(bad("A path component is too long"));
        }
        if part.chars().any(|c| c.is_control() || c == ':') {
            return Err(bad("A path component holds a control character or `:`"));
        }
        if part
            .chars()
            .any(|c| matches!(c, '*' | '?' | '"' | '<' | '>' | '|'))
        {
            return Err(bad("A path component holds a character Windows forbids"));
        }
        if part.ends_with('.') || part.ends_with(' ') {
            return Err(bad("A path component ends with a dot or a space"));
        }
        if is_windows_reserved(part) {
            return Err(bad("A path component is a reserved device name"));
        }
        if !is_nfc(part) {
            return Err(bad("A path component is not NFC-normalized"));
        }
    }
    Ok(parts)
}

/// A path a document may have: a Markdown file under one of [`TOP_DIRS`] with nothing hidden.
/// [`Jail::resolve`] alone would also allow `.config/autostart/x.desktop`, so every call that
/// changes a document's file, or records where it is, passes here first.
pub fn check_doc_path(rel: &str) -> Result<()> {
    let parts = components(rel)?;
    if !TOP_DIRS.contains(&parts[0])
        || !rel.ends_with(".md")
        || parts.iter().any(|part| part.starts_with('.'))
    {
        return Err(MirrorError::InvalidPath(format!(
            "Not a document path: {rel:?}"
        )));
    }
    Ok(())
}

impl Jail {
    /// The jail over `root`, which must be an existing directory.
    pub fn new(root: &Path) -> Result<Self> {
        let root = fs::canonicalize(root)
            .map_err(|_| MirrorError::InvalidRoot("The mirror folder does not exist.".into()))?;
        if !root.is_dir() {
            return Err(MirrorError::InvalidRoot(
                "The mirror folder is not a directory.".into(),
            ));
        }
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The absolute path of `rel`, or an error when it is malformed or would leave the root.
    /// The file need not exist.
    pub fn resolve(&self, rel: &str) -> Result<PathBuf> {
        let parts = components(rel)?;
        let mut current = self.root.clone();
        let mut deepest_existing = self.root.clone();
        let mut missing = false;
        for (index, part) in parts.iter().enumerate() {
            current.push(part);
            if missing {
                continue;
            }
            match fs::symlink_metadata(&current) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        return Err(MirrorError::Escapes(rel.to_string()));
                    }
                    if index + 1 < parts.len() && !meta.is_dir() {
                        return Err(MirrorError::InvalidPath(format!(
                            "A parent of the path is a file: {rel:?}"
                        )));
                    }
                    deepest_existing = current.clone();
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => missing = true,
                Err(e) => return Err(MirrorError::io(e)),
            }
        }
        // The canonical containment check: whatever exists must resolve inside the root.
        let canonical = fs::canonicalize(&deepest_existing).map_err(MirrorError::io)?;
        if !canonical.starts_with(&self.root) {
            return Err(MirrorError::Escapes(rel.to_string()));
        }
        Ok(current)
    }

    /// The raw bytes of a regular file under the jail, or `None` when it does not exist.
    fn read_bytes(&self, rel: &str) -> Result<Option<Vec<u8>>> {
        let path = self.resolve(rel)?;
        match fs::symlink_metadata(&path) {
            Ok(meta) => {
                if !meta.is_file() {
                    return Err(MirrorError::InvalidPath(format!("Not a file: {rel:?}")));
                }
                if meta.len() > MAX_FILE_BYTES {
                    return Err(MirrorError::TooLarge(rel.to_string()));
                }
                Ok(Some(read_capped(&path, rel)?))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(MirrorError::io(e)),
        }
    }

    /// Writes `content` to `rel`. `expected` is the raw-bytes hash the file must have right now,
    /// or `None` when the file must not exist: anything else is `Changed` and nothing is written.
    pub fn write(&self, rel: &str, content: &str, expected: Option<&str>) -> Result<WriteResult> {
        check_doc_path(rel)?;
        if content.len() as u64 > MAX_FILE_BYTES {
            return Err(MirrorError::TooLarge(rel.to_string()));
        }
        let path = self.resolve(rel)?;
        let current = self.read_bytes(rel)?;
        match (&current, expected) {
            (None, None) => {}
            (Some(bytes), Some(hash)) if hash_hex(bytes) == hash => {}
            _ => return Err(MirrorError::Changed(rel.to_string())),
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(MirrorError::io)?;
            // The folders were just created or checked: re-verify nothing became a symlink.
            self.resolve(rel)?;
        }
        let tmp = tmp_path(&path);
        {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp)
                .map_err(MirrorError::io)?;
            file.write_all(content.as_bytes())
                .map_err(MirrorError::io)?;
            file.sync_all().map_err(MirrorError::io)?;
        }
        if expected.is_none() {
            // A new file: `hard_link` fails when something appeared at the path since the check
            // above, where `rename` would silently replace it. A file system without hard links
            // falls back to the rename after the same check.
            match fs::hard_link(&tmp, &path) {
                Ok(()) => {
                    let _ = fs::remove_file(&tmp);
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let _ = fs::remove_file(&tmp);
                    return Err(MirrorError::Changed(rel.to_string()));
                }
                Err(_) => {
                    fs::rename(&tmp, &path).map_err(|e| {
                        let _ = fs::remove_file(&tmp);
                        MirrorError::io(e)
                    })?;
                }
            }
        } else {
            // The window between the hash check and this rename is inherent to a conditional
            // replace on a plain file system: an edit landing inside it is lost.
            fs::rename(&tmp, &path).map_err(|e| {
                let _ = fs::remove_file(&tmp);
                MirrorError::io(e)
            })?;
        }
        Ok(WriteResult {
            file_hash: hash_hex(content.as_bytes()),
            content_hash: content_hash(content),
        })
    }

    /// Deletes `rel` when its raw-bytes hash is `expected`. A file already gone is not an error.
    pub fn remove(&self, rel: &str, expected: &str) -> Result<()> {
        check_doc_path(rel)?;
        let path = self.resolve(rel)?;
        match self.read_bytes(rel)? {
            None => Ok(()),
            Some(bytes) if hash_hex(&bytes) == expected => {
                fs::remove_file(&path).map_err(MirrorError::io)
            }
            Some(_) => Err(MirrorError::Changed(rel.to_string())),
        }
    }

    /// Moves `rel` to `conflicts/<rel>` (a numeric suffix when that exists) and returns the new
    /// relative path. Used when a doc leaves the mirror while its file holds an unpublished edit.
    pub fn quarantine(&self, rel: &str) -> Result<Option<String>> {
        check_doc_path(rel)?;
        let from = self.resolve(rel)?;
        if self.read_bytes(rel)?.is_none() {
            return Ok(None);
        }
        // `conflicts/` adds one component: a file at the deepest allowed path would not fit under
        // it, so it goes to `conflicts/deep/<file name>` instead of being refused (and lost).
        let kept = if rel.split('/').count() + 1 > MAX_DEPTH {
            let file = rel.rsplit('/').next().unwrap_or(rel);
            format!("{DEEP_CONFLICTS_DIR}/{file}")
        } else {
            rel.to_string()
        };
        let mut target = format!("{CONFLICTS_DIR}/{kept}");
        let mut attempt = 1;
        while fs::symlink_metadata(self.resolve(&target)?).is_ok() {
            attempt += 1;
            let (stem, ext) = match kept.rsplit_once('.') {
                Some((stem, ext)) => (stem, format!(".{ext}")),
                None => (kept.as_str(), String::new()),
            };
            target = format!("{CONFLICTS_DIR}/{stem}-{attempt}{ext}");
        }
        let to = self.resolve(&target)?;
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent).map_err(MirrorError::io)?;
        }
        self.resolve(&target)?;
        fs::rename(&from, &to).map_err(MirrorError::io)?;
        Ok(Some(target))
    }

    /// Retires the file of a manifest entry whose scope was purged: a file that still holds the
    /// exported content is deleted, one with an edit moves to `conflicts/` and stays readable.
    pub fn retire(&self, entry: &MirrorEntryDto) -> Result<Retired> {
        check_doc_path(&entry.rel_path)?;
        let Some(bytes) = self.read_bytes(&entry.rel_path)? else {
            return Ok(Retired::Missing);
        };
        let clean = match String::from_utf8(bytes.clone()) {
            Ok(text) => content_hash(&text) == entry.synced_content_hash,
            Err(_) => false,
        };
        if clean {
            self.remove(&entry.rel_path, &hash_hex(&bytes))?;
            Ok(Retired::Removed)
        } else {
            let moved = self.quarantine(&entry.rel_path)?;
            Ok(Retired::Quarantined(moved.unwrap_or_default()))
        }
    }

    /// Writes (or rewrites) the `.team-name` hint of `teams/<teamId>/`. It is a label for people
    /// reading the folder, never user content, so it needs no precondition.
    pub fn write_team_hint(&self, rel: &str, name: &str) -> Result<()> {
        let parts = components(rel)?;
        if parts.len() != 3
            || parts[0] != "teams"
            || parts[1].starts_with('.')
            || parts[2] != TEAM_NAME_HINT
        {
            return Err(MirrorError::InvalidPath(format!(
                "Not a team name hint: {rel:?}"
            )));
        }
        let path = self.resolve(rel)?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(MirrorError::io)?;
        }
        self.resolve(rel)?;
        let body = format!("{}\n", name.trim());
        if let Ok(meta) = fs::symlink_metadata(&path) {
            if !meta.is_file() {
                return Err(MirrorError::InvalidPath(format!("Not a file: {rel:?}")));
            }
        }
        // A temporary file and a rename: a symlink swapped in after the check above is replaced,
        // never followed.
        let tmp = tmp_path(&path);
        {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp)
                .map_err(MirrorError::io)?;
            file.write_all(body.as_bytes()).map_err(MirrorError::io)?;
        }
        fs::rename(&tmp, &path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            MirrorError::io(e)
        })
    }

    /// Every `.md` file under `workspace/`, `teams/` and `drafts/`, sorted by path.
    pub fn scan(&self) -> Result<Scan> {
        let mut files = Vec::new();
        let mut skipped = Vec::new();
        for top in TOP_DIRS {
            let dir = self.root.join(top);
            match fs::symlink_metadata(&dir) {
                Ok(meta) if meta.is_dir() => {}
                Ok(meta) if meta.file_type().is_symlink() => {
                    skipped.push(SkippedFile::new(top, "symlink"));
                    continue;
                }
                _ => continue,
            }
            self.walk(&dir, top, 1, &mut files, &mut skipped)?;
        }
        files.sort_by(|a, b| a.path.cmp(&b.path));
        skipped.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(Scan { files, skipped })
    }

    fn walk(
        &self,
        dir: &Path,
        rel: &str,
        depth: usize,
        files: &mut Vec<ScannedFile>,
        skipped: &mut Vec<SkippedFile>,
    ) -> Result<()> {
        if depth > MAX_DEPTH {
            skipped.push(SkippedFile::new(rel, "too deep"));
            return Ok(());
        }
        let mut entries: Vec<_> = fs::read_dir(dir)
            .map_err(MirrorError::io)?
            .collect::<std::result::Result<_, _>>()
            .map_err(MirrorError::io)?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                skipped.push(SkippedFile::new(rel, "name is not UTF-8"));
                continue;
            };
            // Hidden files and folders are not Rumik's; its own temporary files are hidden too.
            if name.starts_with('.') {
                continue;
            }
            let child_rel = format!("{rel}/{name}");
            // A name the jail would refuse (not NFC, a `:`, too deep) is never offered to the
            // webview: it could not be written, removed or moved back.
            if components(&child_rel).is_err() {
                skipped.push(SkippedFile::new(
                    &child_rel,
                    "name is not allowed in the mirror",
                ));
                continue;
            }
            let meta = fs::symlink_metadata(entry.path()).map_err(MirrorError::io)?;
            if meta.file_type().is_symlink() {
                skipped.push(SkippedFile::new(&child_rel, "symlink"));
            } else if meta.is_dir() {
                self.walk(&entry.path(), &child_rel, depth + 1, files, skipped)?;
            } else if meta.is_file() && name.ends_with(".md") {
                if files.len() >= MAX_FILES {
                    return Err(MirrorError::TooManyFiles);
                }
                if meta.len() > MAX_FILE_BYTES {
                    skipped.push(SkippedFile::new(&child_rel, "too large"));
                    continue;
                }
                let Ok(bytes) = read_capped(&entry.path(), &child_rel) else {
                    skipped.push(SkippedFile::new(&child_rel, "too large"));
                    continue;
                };
                match String::from_utf8(bytes) {
                    Ok(content) => files.push(ScannedFile {
                        file_hash: hash_hex(content.as_bytes()),
                        content_hash: content_hash(&content),
                        path: child_rel,
                        content,
                    }),
                    Err(_) => skipped.push(SkippedFile::new(&child_rel, "not UTF-8")),
                }
            }
        }
        Ok(())
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Retired {
    Missing,
    Removed,
    Quarantined(String),
}

/// The hashes of a file just written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    /// SHA-256 of the raw bytes on disk.
    pub file_hash: String,
    /// SHA-256 of the normalized content.
    pub content_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFile {
    pub path: String,
    pub content: String,
    /// SHA-256 of the raw bytes.
    pub file_hash: String,
    /// SHA-256 of the normalized content: what `classifyMirrorScan` compares to the manifest.
    pub content_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SkippedFile {
    pub path: String,
    pub reason: String,
}

impl SkippedFile {
    fn new(path: &str, reason: &str) -> Self {
        Self {
            path: path.to_string(),
            reason: reason.to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    pub files: Vec<ScannedFile>,
    pub skipped: Vec<SkippedFile>,
}

/// Which mirror folder each profile uses, persisted as `mirror.json` in the config dir. One
/// profile has at most one root, and two profiles never share one (their `workspace/` folders
/// would collide).
#[derive(Clone)]
pub struct MirrorStore {
    path: PathBuf,
    roots: Arc<Mutex<HashMap<String, String>>>,
}

#[derive(Default, Serialize, Deserialize)]
struct MirrorFile {
    #[serde(default)]
    roots: HashMap<String, String>,
}

impl MirrorStore {
    pub fn load(path: PathBuf) -> Self {
        let file: MirrorFile = fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        Self {
            path,
            roots: Arc::new(Mutex::new(file.roots)),
        }
    }

    fn roots(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.roots.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn root_of(&self, profile_key: &str) -> Option<String> {
        self.roots().get(profile_key).cloned()
    }

    /// The jail of a profile, or `NotConfigured`.
    pub fn jail_for(&self, profile_key: &str) -> Result<Jail> {
        let root = self
            .root_of(profile_key)
            .ok_or(MirrorError::NotConfigured)?;
        Jail::new(Path::new(&root))
    }

    /// Canonicalizes and validates a proposed root without persisting it: absolute, an existing
    /// directory, not the filesystem root.
    pub(crate) fn canonical_root(root: Option<&str>) -> Result<Option<String>> {
        match root {
            None => Ok(None),
            Some(text) => {
                let path = Path::new(text);
                if !path.is_absolute() {
                    return Err(MirrorError::InvalidRoot(
                        "The mirror folder must be an absolute path.".into(),
                    ));
                }
                let jail = Jail::new(path)?;
                let root = jail.root().to_path_buf();
                if root.parent().is_none() {
                    return Err(MirrorError::InvalidRoot(
                        "The mirror folder cannot be the filesystem root.".into(),
                    ));
                }
                Ok(Some(root.to_string_lossy().into_owned()))
            }
        }
    }

    /// Sets (or, with `None`, clears) the root. The folder must exist, be a directory, not be the
    /// filesystem root and not overlap the root of another profile. Returns the canonical root.
    pub fn set_root(&self, profile_key: &str, root: Option<&str>) -> Result<Option<String>> {
        let canonical = Self::canonical_root(root)?;
        let mut roots = self.roots();
        if let Some(root) = &canonical {
            let root = Path::new(root);
            for (other, other_root) in roots.iter() {
                let other_root = Path::new(other_root);
                if other != profile_key
                    && (root.starts_with(other_root) || other_root.starts_with(root))
                {
                    return Err(MirrorError::InvalidRoot(
                        "Another workspace already mirrors into this folder.".into(),
                    ));
                }
            }
        }
        let mut next = roots.clone();
        match &canonical {
            Some(root) => next.insert(profile_key.to_string(), root.clone()),
            None => next.remove(profile_key),
        };
        write_roots(&self.path, &next).map_err(MirrorError::io)?;
        *roots = next;
        Ok(canonical)
    }
}

fn write_roots(path: &Path, roots: &HashMap<String, String>) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let file = MirrorFile {
        roots: roots.clone(),
    };
    let tmp = path.with_extension("json.tmp");
    fs::write(
        &tmp,
        format!(
            "{}\n",
            serde_json::to_string_pretty(&file).map_err(std::io::Error::other)?
        ),
    )?;
    fs::rename(tmp, path)
}

pub mod commands;

#[cfg(test)]
mod tests;
