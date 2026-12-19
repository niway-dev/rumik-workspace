use std::io::Write;

use bzip2::write::BzEncoder;
use bzip2::Compression;
use tar::{Builder, EntryType, Header};

use super::*;

const PREFIX: &str = "top";

/// A scratch directory with a `dest` inside it, so an escape lands in `base`, where tests look.
struct Scratch {
    base: PathBuf,
    dest: PathBuf,
}

impl Scratch {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!("rumik-stt-archive-{}", uuid::Uuid::new_v4()));
        let dest = base.join("dest");
        fs::create_dir_all(&base).expect("create scratch dir");
        Self { base, dest }
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

/// A header whose path and link fields are written as raw bytes, bypassing the `..` and absolute
/// path checks that `Header::set_path` applies.
fn header(path: &[u8], kind: EntryType, size: u64, mode: u32, link: &[u8]) -> Header {
    let mut header = Header::new_gnu();
    {
        let old = header.as_old_mut();
        old.name[..path.len()].copy_from_slice(path);
        old.linkname[..link.len()].copy_from_slice(link);
    }
    header.set_entry_type(kind);
    header.set_size(size);
    header.set_mode(mode);
    header.set_cksum();
    header
}

fn add_file(builder: &mut Builder<Vec<u8>>, path: &str, mode: u32, data: &[u8]) {
    let header = header(
        path.as_bytes(),
        EntryType::Regular,
        data.len() as u64,
        mode,
        b"",
    );
    builder.append(&header, data).expect("append file");
}

fn add_dir(builder: &mut Builder<Vec<u8>>, path: &str) {
    let header = header(path.as_bytes(), EntryType::Directory, 0, 0o755, b"");
    builder.append(&header, io::empty()).expect("append dir");
}

fn add_special(builder: &mut Builder<Vec<u8>>, path: &str, kind: EntryType, link: &str) {
    let header = header(path.as_bytes(), kind, 0, 0o777, link.as_bytes());
    builder
        .append(&header, io::empty())
        .expect("append special");
}

fn finish(builder: Builder<Vec<u8>>) -> Vec<u8> {
    builder.into_inner().expect("finish tar")
}

fn one_file_archive(path: &str) -> Vec<u8> {
    let mut builder = Builder::new(Vec::new());
    add_file(&mut builder, path, 0o644, b"evil");
    finish(builder)
}

fn assert_rejected(result: SttResult<ExtractReport>, entry_part: &str) {
    match result {
        Err(SttError::ArchiveRejected { entry, reason }) => {
            assert!(
                entry.contains(entry_part),
                "entry {entry:?} vs {entry_part:?} ({reason})"
            );
        }
        other => panic!("expected ArchiveRejected for {entry_part:?}, got {other:?}"),
    }
}

#[test]
fn extracts_a_valid_archive_with_the_prefix_stripped() {
    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    add_dir(&mut builder, "top/");
    add_dir(&mut builder, "top/bin/");
    add_file(&mut builder, "top/bin/server", 0o755, b"#!bin");
    add_dir(&mut builder, "top/lib/");
    add_file(&mut builder, "./top/lib/libonnx.so", 0o644, b"lib");
    let report = extract_tar(finish(builder).as_slice(), &scratch.dest, PREFIX).expect("extract");

    assert_eq!(report, ExtractReport { files: 2, bytes: 8 });
    assert_eq!(
        fs::read(scratch.dest.join("bin/server")).expect("read"),
        b"#!bin"
    );
    assert_eq!(
        fs::read(scratch.dest.join("lib/libonnx.so")).expect("read"),
        b"lib"
    );
    assert!(!scratch.dest.join("top").exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &str| {
            fs::metadata(scratch.dest.join(p))
                .expect("meta")
                .permissions()
                .mode()
                & 0o7777
        };
        assert_eq!(mode("bin/server"), 0o755);
        assert_eq!(mode("lib/libonnx.so"), 0o644);
    }
}

#[cfg(unix)]
#[test]
fn masks_setuid_and_writable_bits() {
    use std::os::unix::fs::PermissionsExt;
    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    add_file(&mut builder, "top/suid", 0o4777, b"x");
    add_file(&mut builder, "top/loose", 0o666, b"x");
    extract_tar(finish(builder).as_slice(), &scratch.dest, PREFIX).expect("extract");
    let mode = |p: &str| {
        fs::metadata(scratch.dest.join(p))
            .expect("meta")
            .permissions()
            .mode()
            & 0o7777
    };
    assert_eq!(mode("suid"), 0o755);
    assert_eq!(mode("loose"), 0o644);
}

#[test]
fn rejects_unsafe_paths_and_writes_nothing_outside_dest() {
    let absolute = std::env::temp_dir()
        .join(format!("rumik-stt-abs-evil-{}", uuid::Uuid::new_v4()))
        .to_string_lossy()
        .into_owned();
    let cases: Vec<(String, &str)> = vec![
        ("../evil".into(), "../evil"),
        ("top/../../evil".into(), "top/../../evil"),
        ("top/a/../../../evil".into(), "evil"),
        ("/abs/evil".into(), "/abs/evil"),
        (absolute.clone(), "rumik-stt-abs-evil"),
        ("C:\\evil".into(), "C:"),
        ("\\\\server\\share\\evil".into(), "server"),
        ("top\\..\\..\\evil".into(), "evil"),
        ("top/C:/evil".into(), "C:"),
        ("other/file".into(), "other/file"),
        ("topx/file".into(), "topx/file"),
    ];
    for (path, expected) in cases {
        let scratch = Scratch::new();
        let result = extract_tar(one_file_archive(&path).as_slice(), &scratch.dest, PREFIX);
        assert_rejected(result, expected);
        assert!(!scratch.base.join("evil").exists(), "{path}");
        assert!(!Path::new(&absolute).exists(), "{path}");
        let outside: Vec<_> = fs::read_dir(&scratch.base)
            .expect("read base")
            .filter_map(Result::ok)
            .map(|e| e.file_name())
            .collect();
        assert_eq!(outside, vec![std::ffi::OsString::from("dest")], "{path}");
    }
}

#[test]
fn rejects_a_path_that_is_not_utf8() {
    // A NUL byte cannot reach the name check (the field is a C string); it stays for pax paths.
    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    let header = header(b"top/\xff\xfe", EntryType::Regular, 1, 0o644, b"");
    builder.append(&header, &b"x"[..]).expect("append");
    let result = extract_tar(finish(builder).as_slice(), &scratch.dest, PREFIX);
    assert!(
        matches!(result, Err(SttError::ArchiveRejected { .. })),
        "{result:?}"
    );
}

#[test]
fn rejects_links_devices_and_fifos() {
    for (kind, link) in [
        (EntryType::Symlink, "/etc/passwd"),
        (EntryType::Symlink, "../outside"),
        (EntryType::Link, "top/bin/server"),
        (EntryType::Char, ""),
        (EntryType::Block, ""),
        (EntryType::Fifo, ""),
    ] {
        let scratch = Scratch::new();
        let mut builder = Builder::new(Vec::new());
        add_special(&mut builder, "top/special", kind, link);
        let result = extract_tar(finish(builder).as_slice(), &scratch.dest, PREFIX);
        assert_rejected(result, "top/special");
        assert!(!scratch.dest.join("special").exists(), "{kind:?}");
    }
}

#[test]
fn stops_at_the_first_rejected_entry() {
    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    add_file(&mut builder, "top/first", 0o644, b"1");
    add_special(&mut builder, "top/link", EntryType::Symlink, "/etc");
    add_file(&mut builder, "top/after", 0o644, b"2");
    let result = extract_tar(finish(builder).as_slice(), &scratch.dest, PREFIX);
    assert_rejected(result, "top/link");
    assert!(scratch.dest.join("first").exists());
    assert!(!scratch.dest.join("after").exists());
}

#[test]
fn rejects_a_file_in_place_of_the_prefix_and_duplicates() {
    let scratch = Scratch::new();
    let result = extract_tar(one_file_archive("top").as_slice(), &scratch.dest, PREFIX);
    assert_rejected(result, "top");

    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    add_file(&mut builder, "top/a", 0o644, b"1");
    add_file(&mut builder, "top/a", 0o644, b"2");
    let result = extract_tar(finish(builder).as_slice(), &scratch.dest, PREFIX);
    assert_rejected(result, "top/a");
    assert_eq!(fs::read(scratch.dest.join("a")).expect("read"), b"1");
}

#[test]
fn rejects_a_file_used_as_a_directory() {
    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    add_file(&mut builder, "top/a", 0o644, b"1");
    add_file(&mut builder, "top/a/b", 0o644, b"2");
    let result = extract_tar(finish(builder).as_slice(), &scratch.dest, PREFIX);
    assert_rejected(result, "top/a/b");
}

#[test]
fn rejects_a_bad_strip_prefix() {
    let scratch = Scratch::new();
    for prefix in ["a/b", "..", "/abs", "C:"] {
        let result = extract_tar(one_file_archive("top/x").as_slice(), &scratch.dest, prefix);
        assert!(
            matches!(result, Err(SttError::ArchiveRejected { .. })),
            "{prefix}"
        );
    }
}

#[cfg(unix)]
#[test]
fn refuses_to_write_through_a_symlinked_directory_in_dest() {
    let scratch = Scratch::new();
    let outside = scratch.base.join("outside");
    fs::create_dir_all(&outside).expect("outside");
    fs::create_dir_all(&scratch.dest).expect("dest");
    std::os::unix::fs::symlink(&outside, scratch.dest.join("bin")).expect("symlink");

    let result = extract_tar(
        one_file_archive("top/bin/payload").as_slice(),
        &scratch.dest,
        PREFIX,
    );
    assert_rejected(result, "top/bin/payload");
    assert!(!outside.join("payload").exists());
}

#[cfg(unix)]
#[test]
fn refuses_to_overwrite_a_symlinked_file_in_dest() {
    let scratch = Scratch::new();
    let victim = scratch.base.join("victim");
    fs::write(&victim, b"original").expect("victim");
    fs::create_dir_all(&scratch.dest).expect("dest");
    std::os::unix::fs::symlink(&victim, scratch.dest.join("payload")).expect("symlink");

    let result = extract_tar(
        one_file_archive("top/payload").as_slice(),
        &scratch.dest,
        PREFIX,
    );
    assert_rejected(result, "top/payload");
    assert_eq!(fs::read(&victim).expect("read"), b"original");
}

#[cfg(unix)]
#[test]
fn refuses_a_symlink_as_the_destination() {
    let scratch = Scratch::new();
    let real = scratch.base.join("real");
    fs::create_dir_all(&real).expect("real");
    std::os::unix::fs::symlink(&real, &scratch.dest).expect("symlink");
    let result = extract_tar(one_file_archive("top/x").as_slice(), &scratch.dest, PREFIX);
    assert!(matches!(result, Err(SttError::ArchiveRejected { .. })));
    assert!(!real.join("x").exists());
}

#[test]
fn caps_total_uncompressed_bytes() {
    let limits = Limits {
        max_bytes: 10,
        max_entries: 100,
    };

    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    add_file(&mut builder, "top/a", 0o644, b"123456");
    add_file(&mut builder, "top/b", 0o644, b"7890");
    let report = extract_tar_with(finish(builder).as_slice(), &scratch.dest, PREFIX, &limits)
        .expect("exactly at the cap");
    assert_eq!(report.bytes, 10);

    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    add_file(&mut builder, "top/a", 0o644, b"123456");
    add_file(&mut builder, "top/b", 0o644, b"78901");
    let result = extract_tar_with(finish(builder).as_slice(), &scratch.dest, PREFIX, &limits);
    assert_rejected(result, "top/b");
    assert!(!scratch.dest.join("b").exists());
}

#[test]
fn rejects_a_header_that_claims_a_huge_size_before_reading_it() {
    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    let header = header(b"top/bomb", EntryType::Regular, u64::MAX / 2, 0o644, b"");
    builder
        .get_mut()
        .write_all(header.as_bytes())
        .expect("write header");
    let result = extract_tar(finish(builder).as_slice(), &scratch.dest, PREFIX);
    assert_rejected(result, "top/bomb");
    assert!(!scratch.dest.join("bomb").exists());
}

#[test]
fn caps_the_entry_count() {
    let limits = Limits {
        max_bytes: 1024,
        max_entries: 3,
    };
    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    for name in ["top/a/", "top/b/", "top/c/", "top/d/"] {
        add_dir(&mut builder, name);
    }
    let result = extract_tar_with(finish(builder).as_slice(), &scratch.dest, PREFIX, &limits);
    assert_rejected(result, "top/d");
    assert!(scratch.dest.join("c").exists());
    assert!(!scratch.dest.join("d").exists());
}

#[test]
fn bounds_the_whole_decompressed_stream_including_metadata_records() {
    let limits = Limits {
        max_bytes: 10,
        max_entries: 3,
    };
    // A GNU long-name record is read in full by `tar` before the extraction loop sees the entry,
    // so only a bound on the stream itself can stop its payload.
    let bound = limits.max_bytes + limits.max_entries as u64 * 2048 + 1024 * 1024;
    let payload_len = (bound as usize) * 2;
    let mut name = b"top/".to_vec();
    name.resize(payload_len, b'a');

    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    let long = header(
        b"././@LongLink",
        EntryType::GNULongName,
        payload_len as u64,
        0o644,
        b"",
    );
    builder
        .get_mut()
        .write_all(long.as_bytes())
        .expect("write long-name header");
    builder.get_mut().write_all(&name).expect("write long name");
    let padding = (512 - payload_len % 512) % 512;
    builder
        .get_mut()
        .write_all(&vec![0u8; padding])
        .expect("pad to a block");
    add_file(&mut builder, "top/short", 0o644, b"x");

    let result = extract_tar_with(finish(builder).as_slice(), &scratch.dest, PREFIX, &limits);
    match result {
        Err(SttError::ArchiveRejected { entry, reason }) => {
            assert_eq!(entry, "<stream>");
            assert!(reason.contains("limit"), "{reason}");
        }
        other => panic!("expected the stream bound to reject, got {other:?}"),
    }
    assert_eq!(
        fs::read_dir(&scratch.dest).expect("dest exists").count(),
        0,
        "nothing is written"
    );
}

#[test]
fn a_truncated_entry_is_an_io_error() {
    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    let header = header(b"top/cut", EntryType::Regular, 1000, 0o644, b"");
    builder
        .get_mut()
        .write_all(header.as_bytes())
        .expect("write header");
    builder.get_mut().write_all(b"short").expect("write data");
    let result = extract_tar(builder.get_ref().as_slice(), &scratch.dest, PREFIX);
    assert!(matches!(result, Err(SttError::Io(_))), "{result:?}");
}

#[test]
fn round_trips_a_tar_bz2_file() {
    let scratch = Scratch::new();
    let mut builder = Builder::new(Vec::new());
    add_dir(&mut builder, "top/");
    add_file(&mut builder, "top/bin/server", 0o755, b"binary");
    add_file(&mut builder, "top/lib/libx.so", 0o644, &vec![7u8; 100_000]);
    let tar_bytes = finish(builder);

    let mut encoder = BzEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(&tar_bytes).expect("compress");
    let compressed = encoder.finish().expect("finish bz2");
    assert!(compressed.len() < tar_bytes.len());

    let archive = scratch.base.join("runtime.tar.bz2");
    fs::write(&archive, compressed).expect("write archive");
    let report = extract_tar_bz2(&archive, &scratch.dest, PREFIX).expect("extract");
    assert_eq!(
        report,
        ExtractReport {
            files: 2,
            bytes: 100_006
        }
    );
    assert_eq!(
        fs::read(scratch.dest.join("bin/server")).expect("read"),
        b"binary"
    );
    assert_eq!(
        fs::metadata(scratch.dest.join("lib/libx.so"))
            .expect("meta")
            .len(),
        100_000
    );
}

#[test]
fn a_corrupt_bz2_stream_is_an_error_not_a_panic() {
    let scratch = Scratch::new();
    let archive = scratch.base.join("bad.tar.bz2");
    fs::write(&archive, b"BZh9 this is not a bzip2 stream").expect("write");
    assert!(matches!(
        extract_tar_bz2(&archive, &scratch.dest, PREFIX),
        Err(SttError::Io(_))
    ));
}
