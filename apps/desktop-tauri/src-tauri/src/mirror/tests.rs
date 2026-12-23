//! Tests of the mirror's path jail, writer, scanner and root store. They run on temp folders and
//! need no Tauri runtime.

use std::fs;
use std::path::PathBuf;

use super::*;
use crate::replica::manifest::MirrorEntryDto;

fn temp_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("rumik-mirror-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    fs::canonicalize(dir).unwrap()
}

fn jail() -> (Jail, PathBuf) {
    let root = temp_dir();
    (Jail::new(&root).unwrap(), root)
}

fn entry(path: &str, content: &str) -> MirrorEntryDto {
    MirrorEntryDto {
        doc_id: "d1".into(),
        scope_key: "team:t1".into(),
        rel_path: path.into(),
        synced_body_rev: 1.0,
        synced_content_hash: content_hash(content),
        last_file_hash: hash_hex(content.as_bytes()),
        last_synced_at: 1.0,
    }
}

#[test]
fn it_hashes_like_the_classifier_normalizes() {
    // The CRLF and the BOM are not an edit.
    assert_eq!(normalize("\u{feff}a\r\nb\r\n"), "a\nb\n");
    assert_eq!(content_hash("\u{feff}a\r\nb\r\n"), content_hash("a\nb\n"));
    assert_eq!(content_hash("a\nb\n"), hash_hex(b"a\nb\n"));
    // A BOM after a CRLF pair is not at the start: only the leading one goes.
    assert_eq!(normalize("a\r\n\u{feff}b"), "a\n\u{feff}b");
}

#[test]
fn a_path_that_could_leave_the_root_is_refused_before_it_touches_the_disk() {
    let (jail, root) = jail();
    for bad in [
        "",
        "/etc/passwd",
        "../outside.md",
        "workspace/../../outside.md",
        "workspace/./a.md",
        "workspace//a.md",
        "workspace\\a.md",
        "C:/a.md",
        "workspace/a:b.md",
        "workspace/a\0b.md",
        "workspace/a\nb.md",
        "workspace/trailing-dot.",
        "workspace/trailing-space ",
        "workspace/cafe\u{301}.md", // e + combining acute: not NFC
    ] {
        assert!(jail.resolve(bad).is_err(), "{bad:?} must be refused");
        assert!(
            jail.write(bad, "x", None).is_err(),
            "{bad:?} must not write"
        );
    }
    let too_deep = vec!["d"; MAX_DEPTH + 1].join("/");
    assert!(jail.resolve(&too_deep).is_err());
    assert!(jail.resolve(&"a".repeat(MAX_COMPONENT_BYTES + 1)).is_err());
    assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
    assert!(jail.resolve("workspace/Guides/DOC-1-a.md").is_ok());
    assert!(jail.resolve("workspace/caf\u{e9}.md").is_ok());
}

#[cfg(unix)]
#[test]
fn a_symlink_inside_the_root_never_lets_a_path_out() {
    let (jail, root) = jail();
    let outside = temp_dir();
    fs::write(outside.join("secret.md"), "secret").unwrap();
    std::os::unix::fs::symlink(&outside, root.join("workspace")).unwrap();
    // The folder itself is a link to somewhere else.
    assert!(matches!(
        jail.resolve("workspace/secret.md"),
        Err(MirrorError::Escapes(_))
    ));
    assert!(jail.write("workspace/new.md", "x", None).is_err());
    assert!(!outside.join("new.md").exists());
    assert!(jail
        .remove("workspace/secret.md", &hash_hex(b"secret"))
        .is_err());
    assert!(outside.join("secret.md").exists());
    // A scan lists the link as skipped and reads nothing through it.
    let scan = jail.scan().unwrap();
    assert!(scan.files.is_empty());
    assert_eq!(scan.skipped[0].reason, "symlink");
}

#[cfg(unix)]
#[test]
fn a_symlinked_file_is_neither_read_nor_overwritten() {
    let (jail, root) = jail();
    let outside = temp_dir();
    fs::write(outside.join("target.md"), "outside").unwrap();
    fs::create_dir_all(root.join("workspace")).unwrap();
    std::os::unix::fs::symlink(outside.join("target.md"), root.join("workspace/a.md")).unwrap();
    assert!(jail
        .write("workspace/a.md", "x", Some(&hash_hex(b"outside")))
        .is_err());
    assert_eq!(
        fs::read_to_string(outside.join("target.md")).unwrap(),
        "outside"
    );
    assert!(jail.scan().unwrap().files.is_empty());
}

#[test]
fn a_write_creates_parents_and_returns_both_hashes() {
    let (jail, root) = jail();
    let content = "---\nid: x\n---\n\nHello\n";
    let result = jail
        .write("teams/t1/Guides/DOC-1-a.md", content, None)
        .unwrap();
    assert_eq!(
        fs::read_to_string(root.join("teams/t1/Guides/DOC-1-a.md")).unwrap(),
        content
    );
    assert_eq!(result.file_hash, hash_hex(content.as_bytes()));
    assert_eq!(result.content_hash, content_hash(content));
    // No temporary file stays behind.
    let names: Vec<_> = fs::read_dir(root.join("teams/t1/Guides"))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(names, ["DOC-1-a.md"]);
}

#[test]
fn a_write_never_replaces_a_file_that_changed_or_that_it_did_not_expect() {
    let (jail, root) = jail();
    jail.write("workspace/a.md", "one", None).unwrap();
    // A file is there, and the caller said it must not be.
    assert!(matches!(
        jail.write("workspace/a.md", "two", None),
        Err(MirrorError::Changed(_))
    ));
    // The user edited it: the hash the caller holds is stale.
    fs::write(root.join("workspace/a.md"), "edited by the user").unwrap();
    assert!(matches!(
        jail.write("workspace/a.md", "two", Some(&hash_hex(b"one"))),
        Err(MirrorError::Changed(_))
    ));
    assert_eq!(
        fs::read_to_string(root.join("workspace/a.md")).unwrap(),
        "edited by the user"
    );
    // The file vanished while the caller expected it.
    assert!(matches!(
        jail.write("workspace/b.md", "two", Some(&hash_hex(b"one"))),
        Err(MirrorError::Changed(_))
    ));
    // The right hash replaces it.
    jail.write(
        "workspace/a.md",
        "two",
        Some(&hash_hex(b"edited by the user")),
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(root.join("workspace/a.md")).unwrap(),
        "two"
    );
}

#[test]
fn a_file_over_the_size_cap_is_refused() {
    let (jail, _) = jail();
    let big = "x".repeat(MAX_FILE_BYTES as usize + 1);
    assert!(matches!(
        jail.write("workspace/a.md", &big, None),
        Err(MirrorError::TooLarge(_))
    ));
}

#[test]
fn a_remove_is_conditional_and_a_missing_file_is_fine() {
    let (jail, root) = jail();
    jail.write("workspace/a.md", "one", None).unwrap();
    assert!(matches!(
        jail.remove("workspace/a.md", &hash_hex(b"other")),
        Err(MirrorError::Changed(_))
    ));
    assert!(root.join("workspace/a.md").exists());
    jail.remove("workspace/a.md", &hash_hex(b"one")).unwrap();
    assert!(!root.join("workspace/a.md").exists());
    jail.remove("workspace/a.md", &hash_hex(b"one")).unwrap();
}

#[test]
fn a_scan_reads_only_markdown_under_the_three_folders_in_path_order() {
    let (jail, root) = jail();
    jail.write("workspace/b.md", "b", None).unwrap();
    jail.write("workspace/Guides/a.md", "a", None).unwrap();
    jail.write("drafts/c.md", "c", None).unwrap();
    jail.write("teams/t1/d.md", "d", None).unwrap();
    fs::write(root.join("workspace/notes.txt"), "no").unwrap();
    fs::write(root.join("README.md"), "outside the three folders").unwrap();
    fs::write(root.join("workspace/.a.md.rumik-tmp"), "tmp").unwrap();
    fs::write(root.join("workspace/bad.md"), [0xff, 0xfe, 0x00]).unwrap();
    let scan = jail.scan().unwrap();
    let paths: Vec<_> = scan.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(
        paths,
        [
            "drafts/c.md",
            "teams/t1/d.md",
            "workspace/Guides/a.md",
            "workspace/b.md"
        ]
    );
    assert_eq!(scan.files[3].content_hash, content_hash("b"));
    assert_eq!(scan.skipped.len(), 1);
    assert_eq!(scan.skipped[0].path, "workspace/bad.md");
    assert_eq!(scan.skipped[0].reason, "not UTF-8");
}

#[test]
fn a_scan_hashes_the_normalized_content_so_crlf_is_not_an_edit() {
    let (jail, root) = jail();
    fs::create_dir_all(root.join("workspace")).unwrap();
    fs::write(root.join("workspace/a.md"), "\u{feff}line\r\nnext\r\n").unwrap();
    let scan = jail.scan().unwrap();
    assert_eq!(scan.files[0].content_hash, content_hash("line\nnext\n"));
    assert_ne!(scan.files[0].file_hash, scan.files[0].content_hash);
}

#[test]
fn a_quarantine_moves_the_file_under_conflicts_and_never_overwrites() {
    let (jail, root) = jail();
    jail.write("teams/t1/a.md", "edit one", None).unwrap();
    assert_eq!(
        jail.quarantine("teams/t1/a.md").unwrap().as_deref(),
        Some("conflicts/teams/t1/a.md")
    );
    assert!(!root.join("teams/t1/a.md").exists());
    jail.write("teams/t1/a.md", "edit two", None).unwrap();
    assert_eq!(
        jail.quarantine("teams/t1/a.md").unwrap().as_deref(),
        Some("conflicts/teams/t1/a-2.md")
    );
    assert_eq!(
        fs::read_to_string(root.join("conflicts/teams/t1/a.md")).unwrap(),
        "edit one"
    );
    assert_eq!(jail.quarantine("teams/t1/gone.md").unwrap(), None);
    // `conflicts/` is not scanned, so a quarantined file is not read as a new document.
    assert!(jail.scan().unwrap().files.is_empty());
}

#[test]
fn a_retire_deletes_a_clean_file_and_keeps_an_edited_one() {
    let (jail, root) = jail();
    let exported = "---\nid: x\n---\n\nbody\n";
    jail.write("teams/t1/clean.md", exported, None).unwrap();
    assert_eq!(
        jail.retire(&entry("teams/t1/clean.md", exported)).unwrap(),
        Retired::Removed
    );
    assert!(!root.join("teams/t1/clean.md").exists());

    jail.write("teams/t1/edited.md", "the user rewrote this", None)
        .unwrap();
    assert_eq!(
        jail.retire(&entry("teams/t1/edited.md", exported)).unwrap(),
        Retired::Quarantined("conflicts/teams/t1/edited.md".into())
    );
    assert_eq!(
        fs::read_to_string(root.join("conflicts/teams/t1/edited.md")).unwrap(),
        "the user rewrote this"
    );
    assert_eq!(
        jail.retire(&entry("teams/t1/never.md", exported)).unwrap(),
        Retired::Missing
    );
}

#[test]
fn a_retire_treats_a_crlf_rewrite_as_clean() {
    let (jail, root) = jail();
    let exported = "line\nnext\n";
    jail.write("workspace/a.md", "line\r\nnext\r\n", None)
        .unwrap();
    assert_eq!(
        jail.retire(&entry("workspace/a.md", exported)).unwrap(),
        Retired::Removed
    );
    assert!(!root.join("workspace/a.md").exists());
}

#[test]
fn the_team_hint_is_only_written_at_its_own_path() {
    let (jail, root) = jail();
    jail.write_team_hint("teams/t1/.team-name", "Platform")
        .unwrap();
    jail.write_team_hint("teams/t1/.team-name", "Platform Core")
        .unwrap();
    assert_eq!(
        fs::read_to_string(root.join("teams/t1/.team-name")).unwrap(),
        "Platform Core\n"
    );
    for bad in [
        "teams/t1/other.txt",
        "workspace/.team-name",
        "teams/.team-name",
        "teams/t1/x/.team-name",
        "teams/../.team-name",
    ] {
        assert!(jail.write_team_hint(bad, "x").is_err(), "{bad}");
    }
}

#[test]
fn the_root_must_be_an_existing_folder() {
    assert!(Jail::new(&temp_dir().join("missing")).is_err());
    let file = temp_dir().join("a-file");
    fs::write(&file, "x").unwrap();
    assert!(Jail::new(&file).is_err());
}

#[test]
fn the_store_persists_roots_per_profile_and_refuses_overlap() {
    let config = temp_dir().join("mirror.json");
    let a = temp_dir();
    let b = temp_dir();
    let store = MirrorStore::load(config.clone());
    assert_eq!(store.root_of("p1"), None);
    assert!(matches!(
        store.jail_for("p1"),
        Err(MirrorError::NotConfigured)
    ));

    let root = store.set_root("p1", a.to_str()).unwrap().unwrap();
    assert_eq!(root, a.to_string_lossy());
    assert!(store.jail_for("p1").is_ok());
    // Another profile cannot take the same folder or one inside it.
    fs::create_dir_all(a.join("inner")).unwrap();
    assert!(store.set_root("p2", a.to_str()).is_err());
    assert!(store.set_root("p2", a.join("inner").to_str()).is_err());
    assert!(store.set_root("p2", b.to_str()).is_ok());
    // The same profile may pick the same folder again.
    assert!(store.set_root("p1", a.to_str()).is_ok());

    // It survives a restart.
    let reloaded = MirrorStore::load(config);
    assert_eq!(reloaded.root_of("p1"), Some(root));
    assert!(reloaded.root_of("p2").is_some());
    assert_eq!(reloaded.set_root("p1", None).unwrap(), None);
    assert_eq!(reloaded.root_of("p1"), None);
}

#[test]
fn the_store_refuses_a_relative_a_missing_and_a_root_folder() {
    let store = MirrorStore::load(temp_dir().join("mirror.json"));
    assert!(store.set_root("p", Some("relative/path")).is_err());
    assert!(store
        .set_root("p", Some("/definitely/not/here-xyz"))
        .is_err());
    assert!(store.set_root("p", Some("/")).is_err());
    assert_eq!(store.root_of("p"), None);
}

#[test]
fn a_corrupt_config_file_reads_as_no_mirror() {
    let path = temp_dir().join("mirror.json");
    fs::write(&path, "{ not json").unwrap();
    assert_eq!(MirrorStore::load(path).root_of("p"), None);
}

#[test]
fn a_windows_reserved_or_forbidden_name_is_refused() {
    let (jail, _root) = jail();
    for bad in [
        "workspace/CON.md",
        "workspace/con",
        "workspace/Nul.txt.md",
        "workspace/COM1.md",
        "workspace/lpt9.md",
        "workspace/AUX /a.md",
        "workspace/a*b.md",
        "workspace/a?b.md",
        "workspace/a\"b.md",
        "workspace/a<b.md",
        "workspace/a>b.md",
        "workspace/a|b.md",
    ] {
        assert!(jail.resolve(bad).is_err(), "{bad:?} must be refused");
    }
    // Close to a device name, but not one; and what `mirrorSegment` makes of a device name.
    for ok in [
        "workspace/COM0.md",
        "workspace/CONSOLE.md",
        "workspace/COM10.md",
        "workspace/_CON",
        "workspace/_nul.txt",
        "workspace/_nul .txt",
        "workspace/_COM1",
    ] {
        assert!(jail.resolve(ok).is_ok(), "{ok:?} must be allowed");
    }
}

#[test]
fn the_scan_skips_names_the_jail_would_refuse() {
    let (jail, root) = jail();
    fs::create_dir_all(root.join("workspace")).unwrap();
    fs::write(root.join("workspace/DOC-1-ok.md"), "ok\n").unwrap();
    fs::write(root.join("workspace/CON.md"), "x\n").unwrap();
    fs::write(root.join("workspace/cafe\u{301}.md"), "x\n").unwrap();
    let scan = jail.scan().unwrap();
    let paths: Vec<_> = scan.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, vec!["workspace/DOC-1-ok.md"]);
    assert_eq!(scan.skipped.len(), 2);
}

#[test]
fn the_scan_stops_at_the_depth_limit() {
    let (jail, root) = jail();
    // `workspace` + 31 folders = 32 components: the deepest folder that may exist.
    let deepest = format!("workspace/{}", vec!["d"; MAX_DEPTH - 1].join("/"));
    fs::create_dir_all(root.join(&deepest)).unwrap();
    fs::write(root.join(&deepest).join("a.md"), "x\n").unwrap();
    let too_deep = root.join(&deepest).join("e");
    fs::create_dir_all(&too_deep).unwrap();
    fs::write(too_deep.join("b.md"), "x\n").unwrap();
    let scan = jail.scan().unwrap();
    // The 33rd component is refused, so `a.md` (33 components) is skipped too.
    assert!(scan
        .files
        .iter()
        .all(|f| f.path.split('/').count() <= MAX_DEPTH));
    assert!(!scan.skipped.is_empty());
}

#[test]
fn a_new_file_is_never_written_over_one_that_appeared_in_between() {
    let (jail, root) = jail();
    fs::create_dir_all(root.join("workspace")).unwrap();
    jail.write("workspace/a.md", "first\n", None).unwrap();
    // `expected: None` means "must not exist": the second write refuses and leaves the first.
    assert!(jail.write("workspace/a.md", "second\n", None).is_err());
    assert_eq!(
        fs::read_to_string(root.join("workspace/a.md")).unwrap(),
        "first\n"
    );
    // No temporary file is left behind.
    let leftovers = fs::read_dir(root.join("workspace")).unwrap().count();
    assert_eq!(leftovers, 1);
}

#[test]
fn a_file_at_the_deepest_path_is_quarantined_not_lost() {
    let (jail, root) = jail();
    // `workspace` + 30 folders + the file = 32 components, the most the jail accepts.
    let rel = format!("workspace/{}/a.md", vec!["d"; MAX_DEPTH - 2].join("/"));
    assert_eq!(rel.split('/').count(), MAX_DEPTH);
    jail.write(&rel, "edit one", None).unwrap();
    let moved = jail.quarantine(&rel).unwrap().unwrap();
    assert_eq!(moved, "conflicts/deep/a.md");
    assert!(!root.join(&rel).exists());
    assert_eq!(
        fs::read_to_string(root.join("conflicts/deep/a.md")).unwrap(),
        "edit one"
    );
    // A second one with the same name gets a numeric suffix, never overwrites.
    jail.write(&rel, "edit two", None).unwrap();
    assert_eq!(
        jail.quarantine(&rel).unwrap().as_deref(),
        Some("conflicts/deep/a-2.md")
    );
}

#[test]
fn a_file_with_a_250_byte_name_is_written_without_a_name_too_long_temp_file() {
    let (jail, root) = jail();
    let name = format!("{}.md", "a".repeat(247));
    assert_eq!(name.len(), 250);
    let rel = format!("workspace/{name}");
    // A new file (the hard-link path) and then a replace (the rename path).
    jail.write(&rel, "one\n", None).unwrap();
    let hash = hash_hex(b"one\n");
    jail.write(&rel, "two\n", Some(&hash)).unwrap();
    assert_eq!(fs::read_to_string(root.join(&rel)).unwrap(), "two\n");
    assert_eq!(fs::read_dir(root.join("workspace")).unwrap().count(), 1);
}

/// Paths the mirror never owns: outside its folders, hidden, or not Markdown.
const NOT_DOCUMENTS: [&str; 9] = [
    ".config/autostart/x.desktop",
    "workspace/.hidden.md",
    "workspace/.config/x.md",
    "teams/.t1/a.md",
    "teams/t1/.team-name",
    "elsewhere/a.md",
    "conflicts/workspace/a.md",
    "workspace/a.desktop",
    "a.md",
];

#[test]
fn only_a_visible_markdown_file_under_the_mirrors_folders_can_be_changed() {
    let (jail, root) = jail();
    for bad in NOT_DOCUMENTS {
        assert!(jail.write(bad, "x", None).is_err(), "{bad}: write");
        assert!(!root.join(bad).exists(), "{bad}: written");

        let path = root.join(bad);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "keep").unwrap();
        let hash = hash_hex(b"keep");
        assert!(jail.write(bad, "x", Some(&hash)).is_err(), "{bad}: replace");
        assert!(jail.remove(bad, &hash).is_err(), "{bad}: remove");
        assert!(jail.quarantine(bad).is_err(), "{bad}: quarantine");
        assert!(jail.retire(&entry(bad, "keep")).is_err(), "{bad}: retire");
        assert!(jail.retire(&entry(bad, "other")).is_err(), "{bad}: retire");
        assert_eq!(fs::read_to_string(&path).unwrap(), "keep", "{bad}");
    }
    // An ordinary name that only contains one of the words is a document.
    jail.write("workspace/elsewhere.md", "x", None).unwrap();
}

#[test]
fn a_scan_skips_hidden_files_and_folders() {
    let (jail, root) = jail();
    fs::create_dir_all(root.join("workspace/.obsidian")).unwrap();
    fs::create_dir_all(root.join("teams/t1")).unwrap();
    fs::write(root.join("workspace/a.md"), "a").unwrap();
    fs::write(root.join("workspace/.hidden.md"), "x").unwrap();
    fs::write(root.join("workspace/.obsidian/note.md"), "x").unwrap();
    fs::write(root.join("teams/t1/.team-name"), "Platform").unwrap();
    let scan = jail.scan().unwrap();
    let paths: Vec<_> = scan.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, ["workspace/a.md"]);
    assert!(scan.skipped.is_empty(), "{:?}", scan.skipped);
}

#[test]
fn a_hidden_team_folder_takes_no_name_hint() {
    let (jail, root) = jail();
    assert!(jail
        .write_team_hint("teams/.hidden/.team-name", "x")
        .is_err());
    assert!(!root.join("teams").exists());
}
