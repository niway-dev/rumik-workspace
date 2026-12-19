//! A tar extractor that treats the archive as hostile, used for the sherpa-onnx runtime
//! (`.tar.bz2`) after its SHA-256 has already been checked.
//!
//! The checksum proves the archive is the one the app pinned, not that unpacking it is safe, so
//! every entry is judged on its own, before anything is written for it. The extractor refuses:
//!
//! - a path with a `..` component, an absolute path, a Windows drive or UNC prefix, a backslash,
//!   a colon or a NUL byte (one rule set for every OS, so an archive that is safe on Linux is not
//!   dangerous on Windows);
//! - an entry outside the single top-level directory the caller names;
//! - a symlink, hardlink, device, fifo, sparse file or any other type that is not a plain file or
//!   directory (links are how an archive plants a path that a later entry writes through);
//! - a write through a symlink that already sits in the destination;
//! - more entries or more uncompressed bytes than [`Limits`] allows (a decompression bomb), where
//!   the byte ceiling also bounds the whole decompressed stream, because `tar` reads GNU
//!   long-name and PAX records in full before this loop sees the entry they belong to.
//!
//! It stops at the first rejected entry and leaves what it already wrote inside `dest`. The
//! caller extracts into a fresh `<x>.extracting` directory and promotes it only on success, so a
//! half-written tree is deleted, never used. Nothing is ever written outside `dest`.

use std::cell::Cell;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::rc::Rc;

use bzip2::read::BzDecoder;
use tar::{Archive, EntryType};

use super::{SttError, SttResult};

/// Ceilings that stop a decompression bomb.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// Total uncompressed bytes of all regular files.
    pub max_bytes: u64,
    /// Total entries of any kind.
    pub max_entries: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_bytes: 512 * 1024 * 1024,
            max_entries: 10_000,
        }
    }
}

/// What an extraction wrote.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ExtractReport {
    pub files: usize,
    pub bytes: u64,
}

/// Extracts a `.tar.bz2` file with the default [`Limits`].
pub fn extract_tar_bz2(
    archive: &Path,
    dest: &Path,
    strip_prefix: &str,
) -> SttResult<ExtractReport> {
    extract_tar_bz2_with(archive, dest, strip_prefix, &Limits::default())
}

pub fn extract_tar_bz2_with(
    archive: &Path,
    dest: &Path,
    strip_prefix: &str,
    limits: &Limits,
) -> SttResult<ExtractReport> {
    let file = File::open(archive)?;
    extract_tar_with(
        BzDecoder::new(io::BufReader::new(file)),
        dest,
        strip_prefix,
        limits,
    )
}

/// Extracts an uncompressed tar stream with the default [`Limits`]. Tests build tar streams in
/// memory; the app only ever reads a compressed file.
#[cfg(test)]
pub fn extract_tar<R: Read>(
    reader: R,
    dest: &Path,
    strip_prefix: &str,
) -> SttResult<ExtractReport> {
    extract_tar_with(reader, dest, strip_prefix, &Limits::default())
}

pub fn extract_tar_with<R: Read>(
    reader: R,
    dest: &Path,
    strip_prefix: &str,
    limits: &Limits,
) -> SttResult<ExtractReport> {
    let tripped = Rc::new(Cell::new(false));
    let reader = LimitedReader::new(reader, stream_bound(limits), Rc::clone(&tripped));
    match extract_entries(reader, dest, strip_prefix, limits) {
        Err(SttError::Io(_)) if tripped.get() => Err(rejected(
            "<stream>",
            "decompressed stream size limit exceeded",
        )),
        other => other,
    }
}

/// Room for the entries' data, a 2 KiB header-and-padding allowance per entry and 1 MiB for
/// extended-header records.
fn stream_bound(limits: &Limits) -> u64 {
    limits
        .max_bytes
        .saturating_add((limits.max_entries as u64).saturating_mul(2048))
        .saturating_add(1024 * 1024)
}

/// Fails with an I/O error once more than `remaining` bytes were read, and records that it did.
struct LimitedReader<R> {
    inner: R,
    remaining: u64,
    tripped: Rc<Cell<bool>>,
}

impl<R> LimitedReader<R> {
    fn new(inner: R, bound: u64, tripped: Rc<Cell<bool>>) -> Self {
        Self {
            inner,
            remaining: bound,
            tripped,
        }
    }
}

impl<R: Read> Read for LimitedReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        // Ask for one byte past the allowance so exceeding it is seen, not silently truncated.
        let want = (buf.len() as u64).min(self.remaining.saturating_add(1)) as usize;
        let read = self.inner.read(&mut buf[..want])?;
        if read as u64 > self.remaining {
            self.tripped.set(true);
            return Err(io::Error::other("decompressed stream size limit exceeded"));
        }
        self.remaining -= read as u64;
        Ok(read)
    }
}

fn extract_entries<R: Read>(
    reader: R,
    dest: &Path,
    strip_prefix: &str,
    limits: &Limits,
) -> SttResult<ExtractReport> {
    let prefix = parse_prefix(strip_prefix)?;
    fs::create_dir_all(dest)?;
    if fs::symlink_metadata(dest)?.file_type().is_symlink() {
        return Err(rejected(
            &dest.to_string_lossy(),
            "destination is a symlink",
        ));
    }

    let mut report = ExtractReport::default();
    let mut seen = 0usize;
    let mut archive = Archive::new(reader);
    for entry in archive.entries()? {
        let mut entry = entry?;
        seen += 1;
        let raw = entry.path_bytes().into_owned();
        let name = String::from_utf8_lossy(&raw).into_owned();
        if seen > limits.max_entries {
            return Err(rejected(&name, "entry count limit exceeded"));
        }

        let kind = entry.header().entry_type();
        let is_dir = match kind {
            EntryType::Regular | EntryType::Continuous => false,
            EntryType::Directory => true,
            // Metadata for later entries; this extractor applies none of it.
            EntryType::XGlobalHeader => continue,
            other => {
                return Err(rejected(
                    &name,
                    &format!("entry type {other:?} is not a regular file or directory"),
                ))
            }
        };

        let relative = relative_path(&raw, &name, prefix.as_deref())?;
        if is_dir {
            if let Some(relative) = relative {
                make_dirs(dest, &relative, &name)?;
            }
            continue;
        }
        let Some(relative) = relative else {
            return Err(rejected(
                &name,
                "a file cannot take the place of the top-level directory",
            ));
        };

        let size = entry.size();
        let total = report.bytes.saturating_add(size);
        if total > limits.max_bytes {
            return Err(rejected(&name, "uncompressed size limit exceeded"));
        }

        let (parent, file_name) = split_parent(&relative);
        let parent_dir = make_dirs(dest, &parent, &name)?;
        let target = parent_dir.join(file_name);
        if !target.starts_with(dest) {
            return Err(rejected(&name, "resolved path leaves the destination"));
        }
        let mode = entry.header().mode().unwrap_or(0o644);
        write_file(&mut entry, &target, size, mode, &name)?;
        report.files += 1;
        report.bytes = total;
    }
    Ok(report)
}

fn rejected(entry: &str, reason: &str) -> SttError {
    SttError::ArchiveRejected {
        entry: entry.to_string(),
        reason: reason.to_string(),
    }
}

/// The caller's prefix must itself be one plain directory name (or empty for "no stripping").
fn parse_prefix(prefix: &str) -> SttResult<Option<String>> {
    if prefix.is_empty() {
        return Ok(None);
    }
    let parts = clean_components(prefix.as_bytes(), prefix)?;
    match parts.as_slice() {
        [single] => Ok(Some(single.clone())),
        _ => Err(rejected(prefix, "strip prefix must be one directory name")),
    }
}

/// Splits an entry path into plain components, or says why it is unsafe. Empty and `.` components
/// are dropped, as `tar` writes `./top/x`.
fn clean_components(raw: &[u8], name: &str) -> SttResult<Vec<String>> {
    let text = std::str::from_utf8(raw).map_err(|_| rejected(name, "path is not valid UTF-8"))?;
    if text.contains('\0') {
        return Err(rejected(name, "path contains a NUL byte"));
    }
    if text.contains('\\') {
        return Err(rejected(name, "path contains a backslash"));
    }
    if text.contains(':') {
        return Err(rejected(
            name,
            "path contains a colon (drive prefix or stream name)",
        ));
    }
    if text.starts_with('/') {
        return Err(rejected(name, "path is absolute"));
    }
    let mut parts = Vec::new();
    for piece in text.split('/') {
        match piece {
            "" | "." => {}
            ".." => return Err(rejected(name, "path contains a `..` component")),
            piece => parts.push(piece.to_string()),
        }
    }
    // A second opinion from std on the same string: whatever it calls non-normal is refused.
    if Path::new(text).components().any(|c| {
        matches!(
            c,
            Component::Prefix(_) | Component::RootDir | Component::ParentDir
        )
    }) {
        return Err(rejected(name, "path is not a plain relative path"));
    }
    Ok(parts)
}

/// The entry path below the stripped prefix; `None` for the prefix directory itself or an empty
/// path.
fn relative_path(raw: &[u8], name: &str, prefix: Option<&str>) -> SttResult<Option<PathBuf>> {
    let parts = clean_components(raw, name)?;
    let rest: &[String] = match prefix {
        Some(prefix) => match parts.split_first() {
            None => return Ok(None),
            Some((first, rest)) if first == prefix => rest,
            Some(_) => {
                return Err(rejected(
                    name,
                    &format!("entry is outside the top-level directory {prefix:?}"),
                ))
            }
        },
        None => &parts,
    };
    if rest.is_empty() {
        return Ok(None);
    }
    Ok(Some(rest.iter().collect()))
}

fn split_parent(relative: &Path) -> (PathBuf, &std::ffi::OsStr) {
    let file_name = relative.file_name().unwrap_or_default();
    let parent = relative.parent().map(Path::to_path_buf).unwrap_or_default();
    (parent, file_name)
}

/// Creates `relative` under `dest` one component at a time, refusing to step through a symlink
/// or over a file. Returns the final directory.
fn make_dirs(dest: &Path, relative: &Path, name: &str) -> SttResult<PathBuf> {
    let mut current = dest.to_path_buf();
    for component in relative.components() {
        let Component::Normal(part) = component else {
            return Err(rejected(name, "path is not a plain relative path"));
        };
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(rejected(name, "path goes through a symlink"))
            }
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Err(rejected(name, "path goes through a file")),
            Err(e) if e.kind() == io::ErrorKind::NotFound => fs::create_dir(&current)?,
            Err(e) => return Err(e.into()),
        }
    }
    Ok(current)
}

fn write_file<R: Read>(
    entry: &mut R,
    target: &Path,
    size: u64,
    mode: u32,
    name: &str,
) -> SttResult<()> {
    let mut options = OpenOptions::new();
    // `create_new` fails on anything already there, a symlink included, and never follows one.
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(masked_mode(mode));
    }
    let mut file = match options.open(target) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            return Err(rejected(name, "entry would overwrite an existing path"))
        }
        Err(e) => return Err(e.into()),
    };
    let copied = io::copy(&mut entry.by_ref().take(size), &mut file)?;
    if copied != size {
        return Err(SttError::Io(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            format!("archive entry {name:?} is truncated"),
        )));
    }
    #[cfg(unix)]
    {
        // The open mode is filtered by the umask; set it again so an executable keeps `+x`.
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(masked_mode(mode)))?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    file.sync_all()?;
    Ok(())
}

/// Only the executable bit of the archive survives: files are `0o755` or `0o644`, never setuid,
/// setgid, sticky or group/world writable.
#[cfg(unix)]
fn masked_mode(mode: u32) -> u32 {
    if mode & 0o111 != 0 {
        0o755
    } else {
        0o644
    }
}

#[cfg(test)]
mod tests;
