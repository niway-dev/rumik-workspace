//! The file steps of a recording, behind a trait so a test can fail or stall any of them.
//!
//! Everything the recorder creates is private to the member's account where the OS supports it
//! (`0o600` files, `0o700` directories on Unix).

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

/// Where the Ogg stream goes: a writer that can also be flushed to disk.
pub trait AudioSink: Write + Send {
    /// Forces everything written so far onto the disk.
    fn sync(&mut self) -> io::Result<()>;
}

pub trait AudioFileSystem: Send + Sync {
    /// Creates `dir` and its missing parents, private to the user.
    fn create_dir_all(&self, dir: &Path) -> io::Result<()>;
    /// Creates `path` and fails with `AlreadyExists` when it is there: a part is never overwritten.
    fn create_new(&self, path: &Path) -> io::Result<Box<dyn AudioSink>>;
    /// Creates (or truncates) `path` with `bytes` and flushes it to disk.
    fn write_synced(&self, path: &Path, bytes: &[u8]) -> io::Result<()>;
    fn rename(&self, from: &Path, to: &Path) -> io::Result<()>;
    /// Flushes the directory entry, so a new file or a rename survives a power cut.
    fn sync_dir(&self, dir: &Path) -> io::Result<()>;
    fn remove_file(&self, path: &Path) -> io::Result<()>;
}

pub struct StdAudioFs;

struct FileSink(File);

impl Write for FileSink {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}

impl AudioSink for FileSink {
    fn sync(&mut self) -> io::Result<()> {
        self.0.sync_all()
    }
}

fn private_options(options: &mut OpenOptions) -> &mut OpenOptions {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
}

impl AudioFileSystem for StdAudioFs {
    fn create_dir_all(&self, dir: &Path) -> io::Result<()> {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(dir)
    }

    fn create_new(&self, path: &Path) -> io::Result<Box<dyn AudioSink>> {
        let file = private_options(OpenOptions::new().write(true).create_new(true)).open(path)?;
        Ok(Box::new(FileSink(file)))
    }

    fn write_synced(&self, path: &Path, bytes: &[u8]) -> io::Result<()> {
        let mut file = private_options(OpenOptions::new().write(true).create(true).truncate(true))
            .open(path)?;
        file.write_all(bytes)?;
        file.sync_all()
    }

    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        std::fs::rename(from, to)
    }

    #[cfg(unix)]
    fn sync_dir(&self, dir: &Path) -> io::Result<()> {
        File::open(dir)?.sync_all()
    }

    // Windows cannot open a directory as a file; NTFS journals the rename.
    #[cfg(not(unix))]
    fn sync_dir(&self, _dir: &Path) -> io::Result<()> {
        Ok(())
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        std::fs::remove_file(path)
    }
}
