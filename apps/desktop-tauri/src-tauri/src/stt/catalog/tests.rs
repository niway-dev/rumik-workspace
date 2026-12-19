use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};

use super::*;

const SHA: &str = "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247";
const REVISION: &str = "12905fe4f1766394867ef901b8ef4673a1f4fe2b";

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("rumik-stt-catalog-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create scratch dir");
        Scratch(dir)
    }

    /// Writes `text` as the user catalog and loads it.
    fn load(&self, text: &str) -> CatalogLoad {
        let path = self.0.join("stt-catalog.json");
        fs::write(&path, text).expect("write user file");
        Catalog::with_user_file(&path).expect("bundled catalog is valid")
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn user_entry() -> Value {
    json!({
        "id": "my-model",
        "display_name": "My model",
        "adapter": "transcribe_rs_parakeet",
        "task": "asr",
        "license": "MIT",
        "languages": ["en", "es"],
        "source": { "repository": "someone/my-model", "revision": REVISION },
        "files": [
            { "file": "encoder.onnx", "bytes": 1000, "sha256": SHA },
            { "file": "tokens.txt", "bytes": 10, "sha256": SHA }
        ]
    })
}

fn catalog_text(entries: Vec<Value>) -> String {
    json!({ "models": entries }).to_string()
}

/// Loads one user entry and returns the problems; the entry is accepted when there are none.
fn problems_for(entry: Value) -> Vec<CatalogProblem> {
    Scratch::new().load(&catalog_text(vec![entry])).problems
}

fn assert_rejected(entry: Value, needle: &str) {
    let problems = problems_for(entry);
    assert_eq!(problems.len(), 1, "expected one problem, got {problems:?}");
    assert!(
        problems[0].message.contains(needle),
        "message {:?} should contain {needle:?}",
        problems[0].message
    );
}

fn with_file(name: &str) -> Value {
    let mut entry = user_entry();
    entry["files"][0]["file"] = json!(name);
    entry
}

#[test]
fn bundled_catalog_parses_and_holds_parakeet() {
    let catalog = Catalog::bundled().expect("bundled catalog");
    assert_eq!(catalog.models().len(), 1);
    let model = catalog.get("parakeet-tdt-0.6b-v3-int8").expect("parakeet");
    assert_eq!(model.adapter, Adapter::TranscribeRsParakeet);
    assert_eq!(model.adapter.is_implemented(), crate::stt::ENGINE_COMPILED);
    assert_eq!(model.task, Task::Asr);
    assert_eq!(model.license, "CC-BY-4.0");
    assert_eq!(model.languages.len(), 25);
    assert_eq!(model.files.len(), 4);
    assert_eq!(model.directory(), "parakeet-tdt-0.6b-v3-int8");
    assert_eq!(
        model.total_bytes(),
        636_386_400 + 30_045_854 + 138_778 + 93_939
    );
    assert_eq!(model.source.revision, REVISION);
}

#[test]
fn download_url_is_built_from_repository_revision_and_file() {
    let catalog = Catalog::bundled().expect("bundled catalog");
    let model = catalog.get("parakeet-tdt-0.6b-v3-int8").expect("parakeet");
    assert_eq!(
        model.file_url(&model.files[3]),
        format!(
            "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/{REVISION}/vocab.txt"
        )
    );
}

#[test]
fn adapter_names_are_snake_case_and_only_parakeet_is_implemented() {
    let parse = |name: &str| serde_json::from_value::<Adapter>(json!(name));
    assert_eq!(
        parse("transcribe_rs_parakeet").unwrap(),
        Adapter::TranscribeRsParakeet
    );
    for name in ["transcribe_rs_sense_voice", "transcribe_rs_moonshine"] {
        let adapter = parse(name).expect("parses");
        assert!(!adapter.is_implemented(), "{name} must be unavailable");
    }
    for name in [
        "sherpa_nemo_transducer",
        "sherpa_whisper",
        "sherpa_sense_voice",
        "sherpa_moonshine",
        "sherpa_unknown",
    ] {
        assert!(parse(name).is_err(), "{name} must not parse");
    }
}

#[test]
fn a_valid_user_entry_is_added_after_the_bundled_ones() {
    let load = Scratch::new().load(&catalog_text(vec![user_entry()]));
    assert!(load.problems.is_empty(), "{:?}", load.problems);
    assert_eq!(load.catalog.models().len(), 2);
    assert!(load.catalog.get("my-model").is_some());
}

#[test]
fn an_unimplemented_adapter_is_accepted_by_the_parser() {
    let mut entry = user_entry();
    entry["adapter"] = json!("transcribe_rs_moonshine");
    let load = Scratch::new().load(&catalog_text(vec![entry]));
    assert!(load.problems.is_empty(), "{:?}", load.problems);
    let model = load.catalog.get("my-model").expect("added");
    assert!(!model.adapter.is_implemented());
}

#[test]
fn a_user_entry_naming_a_retired_sherpa_adapter_is_a_reported_problem() {
    for name in ["sherpa_nemo_transducer", "sherpa_whisper"] {
        let mut entry = user_entry();
        entry["adapter"] = json!(name);
        let load = Scratch::new().load(&catalog_text(vec![entry]));
        assert_eq!(load.problems.len(), 1, "{:?}", load.problems);
        assert!(load.catalog.get("my-model").is_none());
        assert_eq!(
            load.catalog.models().len(),
            1,
            "only the bundled model stays"
        );
    }
}

#[test]
fn task_is_required_and_only_asr_exists() {
    let mut missing = user_entry();
    missing.as_object_mut().unwrap().remove("task");
    assert_rejected(missing, "task");
    let mut tts = user_entry();
    tts["task"] = json!("tts");
    assert_rejected(tts, "tts");
}

#[test]
fn missing_file_yields_the_bundled_catalog_without_problems() {
    let scratch = Scratch::new();
    let load = Catalog::with_user_file(&scratch.0.join("nope.json")).expect("load");
    assert!(load.problems.is_empty());
    assert_eq!(load.catalog, Catalog::bundled().unwrap());
}

#[test]
fn corrupt_files_yield_the_bundled_catalog_and_a_file_problem() {
    for text in [
        "",
        "not json",
        "[]",
        "{\"models\": 3}",
        "{\"models\": [], \"extra\": 1}",
    ] {
        let load = Scratch::new().load(text);
        assert_eq!(load.catalog, Catalog::bundled().unwrap(), "text {text:?}");
        assert_eq!(load.problems.len(), 1, "text {text:?}");
        assert_eq!(load.problems[0].entry, "file");
    }
}

#[test]
fn a_non_utf8_or_oversized_file_is_a_file_problem() {
    let scratch = Scratch::new();
    let path = scratch.0.join("stt-catalog.json");
    fs::write(&path, [0xff, 0xfe, 0x00]).unwrap();
    let load = Catalog::with_user_file(&path).unwrap();
    assert_eq!(load.problems[0].entry, "file");
    fs::write(&path, vec![b' '; (MAX_USER_FILE_BYTES + 1) as usize]).unwrap();
    let load = Catalog::with_user_file(&path).unwrap();
    assert_eq!(load.problems[0].entry, "file");
    assert_eq!(load.catalog, Catalog::bundled().unwrap());
}

#[test]
fn a_directory_in_place_of_the_file_is_a_file_problem() {
    let scratch = Scratch::new();
    let load = Catalog::with_user_file(&scratch.0).unwrap();
    assert_eq!(load.problems.len(), 1);
    assert_eq!(load.problems[0].entry, "file");
}

#[test]
fn one_bad_entry_does_not_drop_the_good_ones() {
    let mut bad = user_entry();
    bad["id"] = json!("Bad Id");
    let mut good = user_entry();
    good["id"] = json!("good-one");
    let load = Scratch::new().load(&catalog_text(vec![bad, good]));
    assert_eq!(load.problems.len(), 1);
    assert!(load.catalog.get("good-one").is_some());
}

#[test]
fn more_than_64_entries_ignores_the_whole_file() {
    let entries = (0..65)
        .map(|n| {
            let mut entry = user_entry();
            entry["id"] = json!(format!("model-{n}"));
            entry
        })
        .collect();
    let load = Scratch::new().load(&catalog_text(entries));
    assert_eq!(load.catalog, Catalog::bundled().unwrap());
    assert_eq!(load.problems.len(), 1);
    assert_eq!(load.problems[0].entry, "file");
}

#[test]
fn exactly_64_entries_are_accepted() {
    let entries = (0..64)
        .map(|n| {
            let mut entry = user_entry();
            entry["id"] = json!(format!("model-{n}"));
            entry
        })
        .collect();
    let load = Scratch::new().load(&catalog_text(entries));
    assert!(load.problems.is_empty(), "{:?}", load.problems);
    assert_eq!(load.catalog.models().len(), 65);
}

#[test]
fn ids_must_be_plain_slugs() {
    for id in [
        "",
        "Upper",
        "a b",
        "a/b",
        "a\\b",
        ".",
        "..",
        ".hidden",
        "a..b",
        "é",
        "x.partial",
        "x.old",
        "con",
        "nul.v2",
        "foo.",
        &"a".repeat(65),
    ] {
        let mut entry = user_entry();
        entry["id"] = json!(id);
        let problems = problems_for(entry);
        assert_eq!(problems.len(), 1, "id {id:?} should be rejected");
    }
    for id in ["a", "model_1.2-int8", &"a".repeat(64)] {
        let mut entry = user_entry();
        entry["id"] = json!(id);
        assert!(
            problems_for(entry).is_empty(),
            "id {id:?} should be accepted"
        );
    }
}

#[test]
fn a_bundled_id_cannot_be_shadowed() {
    let mut entry = user_entry();
    entry["id"] = json!("parakeet-tdt-0.6b-v3-int8");
    entry["files"][0]["sha256"] = json!("0".repeat(64));
    let load = Scratch::new().load(&catalog_text(vec![entry]));
    assert_eq!(load.problems.len(), 1);
    assert!(load.problems[0].message.contains("bundled"));
    assert_eq!(load.catalog, Catalog::bundled().unwrap());
}

#[test]
fn a_repeated_user_id_is_rejected() {
    let load = Scratch::new().load(&catalog_text(vec![user_entry(), user_entry()]));
    assert_eq!(load.problems.len(), 1);
    assert!(load.problems[0].message.contains("repeats"));
    assert_eq!(load.catalog.models().len(), 2);
}

#[test]
fn file_names_must_be_a_single_plain_component() {
    for name in [
        "",
        "a/b.onnx",
        "a\\b.onnx",
        "../a.onnx",
        "..\\a.onnx",
        "/etc/x.onnx",
        ".hidden.onnx",
        "a..b.onnx",
        "C:x.onnx",
        "c:\\x.onnx",
        "a\0b.onnx",
        "a b.onnx",
        "é.onnx",
        "con.txt",
        "NUL.json",
        "com1.onnx",
        ".onnx",
        "x.ONNX",
    ] {
        let problems = problems_for(with_file(name));
        assert_eq!(problems.len(), 1, "file {name:?} should be rejected");
    }
}

#[test]
fn only_weight_extensions_are_allowed() {
    for name in [
        "x.exe",
        "x.sh",
        "x.dylib",
        "x.so",
        "x.dll",
        "x.bat",
        "x.cmd",
        "x.py",
        "x.bin",
        "x.onnx.sh",
        "x.txt.exe",
        "x",
        "x.onnx.",
        "x.safetensors",
    ] {
        let problems = problems_for(with_file(name));
        assert_eq!(problems.len(), 1, "file {name:?} should be rejected");
    }
    for name in ["x.onnx", "vocab.txt", "config.json", "encoder.int8.onnx"] {
        assert!(
            problems_for(with_file(name)).is_empty(),
            "{name} should be accepted"
        );
    }
}

#[test]
fn sizes_are_between_one_byte_and_four_gib() {
    for bytes in [json!(0), json!(MAX_FILE_BYTES + 1), json!(-1), json!("10")] {
        let mut entry = user_entry();
        entry["files"][0]["bytes"] = bytes.clone();
        assert_eq!(
            problems_for(entry).len(),
            1,
            "bytes {bytes} should be rejected"
        );
    }
    for bytes in [1, MAX_FILE_BYTES] {
        let mut entry = user_entry();
        entry["files"][0]["bytes"] = json!(bytes);
        assert!(
            problems_for(entry).is_empty(),
            "bytes {bytes} should be accepted"
        );
    }
}

#[test]
fn sha256_is_exactly_64_lowercase_hex() {
    for sha in [
        "".to_string(),
        "a".repeat(63),
        "a".repeat(65),
        "A".repeat(64),
        "g".repeat(64),
        format!("{} ", "a".repeat(63)),
    ] {
        let mut entry = user_entry();
        entry["files"][1]["sha256"] = json!(sha);
        assert_eq!(
            problems_for(entry).len(),
            1,
            "sha {sha:?} should be rejected"
        );
    }
}

#[test]
fn repository_must_be_owner_slash_name() {
    for repo in [
        "",
        "x",
        "a/b/c",
        "/b",
        "a/",
        "a b/c",
        "a/b c",
        "../x",
        "a/..",
        "./.",
        "https://x/y",
        "a/b?x=1",
        "a/b#f",
        "é/x",
    ] {
        let mut entry = user_entry();
        entry["source"]["repository"] = json!(repo);
        assert_eq!(
            problems_for(entry).len(),
            1,
            "repo {repo:?} should be rejected"
        );
    }
    let mut entry = user_entry();
    entry["source"]["repository"] = json!("Org-1.x/model_name.v2");
    assert!(problems_for(entry).is_empty());
}

#[test]
fn revision_must_be_a_commit_hash_not_a_branch() {
    for revision in [
        "main".to_string(),
        "refs/heads/main".to_string(),
        "v1.0".to_string(),
        "".to_string(),
        "2BDA32EC70B097A55ADAA07D9A7173915B43CC78".to_string(),
        "2bda32e".to_string(),
        format!("{REVISION}0"),
    ] {
        let mut entry = user_entry();
        entry["source"]["revision"] = json!(revision);
        assert_eq!(
            problems_for(entry).len(),
            1,
            "revision {revision:?} should be rejected"
        );
    }
}

#[test]
fn url_command_binary_and_path_fields_are_rejected() {
    for field in [
        "url",
        "binary",
        "command",
        "path",
        "directory",
        "args",
        "executable",
    ] {
        let mut entry = user_entry();
        entry[field] = json!("https://evil.example/x");
        let problems = problems_for(entry);
        assert_eq!(problems.len(), 1, "field {field} should be rejected");
        assert!(
            problems[0].message.contains(field),
            "{}",
            problems[0].message
        );
    }
    for (place, field) in [("source", "url"), ("source", "branch")] {
        let mut entry = user_entry();
        entry[place][field] = json!("x");
        assert_eq!(
            problems_for(entry).len(),
            1,
            "{place}.{field} should be rejected"
        );
    }
    for field in ["url", "path", "mode"] {
        let mut entry = user_entry();
        entry["files"][0][field] = json!("x");
        assert_eq!(
            problems_for(entry).len(),
            1,
            "files[].{field} should be rejected"
        );
    }
}

#[test]
fn file_count_and_duplicates_are_limited() {
    let file = |n: usize| json!({ "file": format!("f{n}.onnx"), "bytes": 1, "sha256": SHA });
    let mut entry = user_entry();
    entry["files"] = json!((0..64).map(file).collect::<Vec<_>>());
    assert!(problems_for(entry).is_empty());
    let mut entry = user_entry();
    entry["files"] = json!((0..65).map(file).collect::<Vec<_>>());
    assert_rejected(entry, "at most 64");
    let mut entry = user_entry();
    entry["files"] = json!([]);
    assert_rejected(entry, "at least one");
    let mut entry = user_entry();
    entry["files"] = json!([file(1), file(1)]);
    assert_rejected(entry, "duplicate");
    let mut entry = user_entry();
    entry["files"] = json!([
        { "file": "Model.onnx", "bytes": 1, "sha256": SHA },
        { "file": "model.onnx", "bytes": 1, "sha256": SHA }
    ]);
    assert_rejected(entry, "duplicate");
}

#[test]
fn display_fields_are_bounded() {
    let mut entry = user_entry();
    entry["display_name"] = json!("x".repeat(101));
    assert_eq!(problems_for(entry).len(), 1);
    let mut entry = user_entry();
    entry["license"] = json!("");
    assert_eq!(problems_for(entry).len(), 1);
    let mut entry = user_entry();
    entry["languages"] = json!(["en", "not a tag"]);
    assert_eq!(problems_for(entry).len(), 1);
}

#[test]
fn problem_labels_never_echo_control_characters() {
    let mut entry = user_entry();
    entry["id"] = json!("bad\u{1b}[31mid");
    let problems = problems_for(entry);
    assert_eq!(problems.len(), 1);
    assert!(!problems[0].entry.contains('\u{1b}'));
    assert!(!problems[0].message.contains('\u{1b}'));
}

#[test]
fn validate_entry_guards_entries_that_skipped_the_parser() {
    let mut entry: ModelEntry = serde_json::from_value(user_entry()).unwrap();
    assert!(validate_entry(&entry).is_ok());
    entry.files[0].file = "../escape.onnx".into();
    assert!(validate_entry(&entry).is_err());
}
