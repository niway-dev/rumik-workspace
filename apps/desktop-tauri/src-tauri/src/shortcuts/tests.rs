//! Tests of the shortcut bindings and their registration. A fake backend stands in for the OS,
//! so none of them needs a window system.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use super::*;

fn temp_file() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("rumik-shortcuts-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("shortcuts.json")
}

/// Records every call and refuses the combinations (by canonical text) it was told to.
#[derive(Default)]
struct FakeBackend {
    calls: Arc<Mutex<Vec<String>>>,
    refused: Vec<String>,
    unavailable: bool,
}

impl HotkeyBackend for FakeBackend {
    fn unregister_all(&self) -> Result<(), BackendError> {
        self.calls.lock().unwrap().push("clear".to_string());
        Ok(())
    }

    fn register(&self, action: ShortcutAction, shortcut: Shortcut) -> Result<(), BackendError> {
        let (text, _) = canonical(&format!("{shortcut}"), Platform::Other).unwrap();
        self.calls
            .lock()
            .unwrap()
            .push(format!("{} {text}", action.key()));
        if self.unavailable {
            return Err(BackendError::Unavailable("no X11".to_string()));
        }
        if self.refused.contains(&text) {
            return Err(BackendError::Rejected("already taken".to_string()));
        }
        Ok(())
    }
}

fn service(path: PathBuf, backend: FakeBackend) -> ShortcutService {
    ShortcutService::new(path, Platform::Other, false, Box::new(backend))
}

fn entry(report: &ShortcutsReport, action: ShortcutAction) -> &ShortcutEntry {
    report
        .entries
        .iter()
        .find(|entry| entry.action == action)
        .unwrap()
}

#[test]
fn defaults_avoid_the_os_and_new_issue_shortcuts() {
    let mac = Bindings::defaults(Platform::Mac);
    assert_eq!(mac.get(ShortcutAction::NewNote), Some("Cmd+Ctrl+N"));
    // Ctrl+Option+D: `Alt` is the canonical name of Option on every OS.
    assert_eq!(mac.get(ShortcutAction::ToggleRecord), Some("Ctrl+Alt+D"));
    assert_eq!(mac.get(ShortcutAction::OpenNotes), None);
    let other = Bindings::defaults(Platform::Other);
    assert_eq!(other.get(ShortcutAction::NewNote), Some("Ctrl+Alt+N"));
    assert_eq!(other.get(ShortcutAction::ToggleRecord), Some("Alt+Shift+D"));
    assert_eq!(other.get(ShortcutAction::OpenNotes), None);
    // macOS: Look Up in Dictionary, Dock hiding, the screenshot chords.
    for taken in [
        "Cmd+Ctrl+D",
        "Cmd+Alt+D",
        "Cmd+Shift+3",
        "Cmd+Shift+4",
        "Cmd+Shift+5",
    ] {
        for action in ShortcutAction::ALL {
            assert_ne!(mac.get(action), Some(taken));
        }
    }
    // Linux and Windows: Show Desktop on KDE, Xfce and Cinnamon; the in-app New Issue key.
    for taken in ["Ctrl+Alt+D", "Ctrl+N"] {
        for action in ShortcutAction::ALL {
            assert_ne!(other.get(action), Some(taken));
        }
    }
}

#[test]
fn every_default_has_at_most_three_keys() {
    for platform in [Platform::Mac, Platform::Other] {
        let defaults = Bindings::defaults(platform);
        for action in ShortcutAction::ALL {
            if let Some(raw) = defaults.get(action) {
                assert!(
                    raw.split('+').count() <= 3,
                    "{raw} has more than three keys"
                );
            }
        }
    }
}

#[test]
fn a_saved_file_keeps_the_previous_defaults() {
    // A member who saved before the defaults changed keeps what the file says.
    let path = temp_file();
    std::fs::write(
        &path,
        r#"{ "newNote": "Ctrl+Alt+N", "toggleRecord": "Ctrl+Alt+D", "openNotes": null }"#,
    )
    .unwrap();
    let read = read_bindings(&path, Platform::Other);
    assert_eq!(read.get(ShortcutAction::ToggleRecord), Some("Ctrl+Alt+D"));
    assert_eq!(read.get(ShortcutAction::NewNote), Some("Ctrl+Alt+N"));
    assert_eq!(read.get(ShortcutAction::OpenNotes), None);
}

#[test]
fn every_default_is_valid_and_already_canonical() {
    for platform in [Platform::Mac, Platform::Other] {
        let defaults = Bindings::defaults(platform);
        for action in ShortcutAction::ALL {
            if let Some(raw) = defaults.get(action) {
                let (text, _) = canonical(raw, platform).unwrap();
                assert_eq!(text, raw);
            }
        }
    }
}

#[test]
fn canonical_writes_one_form_for_every_spelling() {
    let other = |raw: &str| canonical(raw, Platform::Other).unwrap().0;
    assert_eq!(other("ctrl+alt+n"), "Ctrl+Alt+N");
    assert_eq!(other("Alt+Control+KeyN"), "Ctrl+Alt+N");
    assert_eq!(other("shift+ctrl+Digit5"), "Ctrl+Shift+5");
    assert_eq!(other("Ctrl+ArrowUp"), "Ctrl+ArrowUp");
    assert_eq!(other("Alt+f5"), "Alt+F5");
    assert_eq!(other("Super+ctrl+d"), "Ctrl+Super+D");
    assert_eq!(other("Command+Ctrl+D"), "Ctrl+Super+D");
    let mac = |raw: &str| canonical(raw, Platform::Mac).unwrap().0;
    assert_eq!(mac("Super+ctrl+d"), "Cmd+Ctrl+D");
    assert_eq!(mac("cmd+ctrl+N"), "Cmd+Ctrl+N");
}

#[test]
fn canonical_is_idempotent_and_keeps_the_same_hotkey() {
    for raw in [
        "ctrl+alt+n",
        "Ctrl+Shift+Digit0",
        "Alt+Space",
        "Ctrl+Alt+Backquote",
        "Ctrl+Alt+Minus",
        "Ctrl+Numpad5",
        "Cmd+Shift+F12",
        "Ctrl+Alt+PageDown",
    ] {
        let (text, shortcut) = canonical(raw, Platform::Mac).unwrap();
        let (again, same) = canonical(&text, Platform::Mac).unwrap();
        assert_eq!(text, again, "{raw}");
        assert_eq!(shortcut.id(), same.id(), "{raw}");
    }
}

#[test]
fn canonical_rejects_what_would_hijack_typing_or_is_not_a_key() {
    for raw in [
        "",
        "N",
        "F5",
        "Shift+N",
        "Ctrl+",
        "+N",
        "Ctrl+Alt",
        "Ctrl+Alt+Nope",
        "Ctrl+N+M",
        "not a shortcut",
        &"Ctrl+".repeat(40),
    ] {
        assert!(canonical(raw, Platform::Other).is_err(), "{raw:?}");
    }
}

#[test]
fn a_missing_file_gives_the_defaults() {
    let service = service(temp_file(), FakeBackend::default());
    let report = service.report();
    assert_eq!(
        entry(&report, ShortcutAction::NewNote)
            .accelerator
            .as_deref(),
        Some("Ctrl+Alt+N")
    );
    assert_eq!(
        entry(&report, ShortcutAction::NewNote).state,
        ShortcutRegistration::Active
    );
    assert_eq!(
        entry(&report, ShortcutAction::OpenNotes).state,
        ShortcutRegistration::Unassigned
    );
    assert!(!report.fallback_recommended);
}

#[test]
fn a_corrupt_or_hand_edited_file_never_stops_the_launch() {
    let path = temp_file();
    std::fs::write(&path, "{ not json").unwrap();
    assert_eq!(
        read_bindings(&path, Platform::Other),
        Bindings::defaults(Platform::Other)
    );
    std::fs::write(&path, "[1, 2]").unwrap();
    assert_eq!(
        read_bindings(&path, Platform::Other),
        Bindings::defaults(Platform::Other)
    );
    // A wrong type falls back per field; `null` is a choice; text is kept for the card to flag.
    std::fs::write(
        &path,
        r#"{ "newNote": 7, "toggleRecord": null, "openNotes": " Ctrl+Alt+O " }"#,
    )
    .unwrap();
    let read = read_bindings(&path, Platform::Other);
    assert_eq!(read.get(ShortcutAction::NewNote), Some("Ctrl+Alt+N"));
    assert_eq!(read.get(ShortcutAction::ToggleRecord), None);
    assert_eq!(read.get(ShortcutAction::OpenNotes), Some("Ctrl+Alt+O"));
}

#[test]
fn an_invalid_stored_combination_is_shown_not_replaced() {
    let path = temp_file();
    std::fs::write(&path, r#"{ "newNote": "Ctrl+Alt+Nope" }"#).unwrap();
    let service = service(path, FakeBackend::default());
    let report = service.report();
    let new_note = entry(&report, ShortcutAction::NewNote);
    assert_eq!(new_note.state, ShortcutRegistration::Invalid);
    assert_eq!(new_note.accelerator.as_deref(), Some("Ctrl+Alt+Nope"));
    // The other actions still register.
    assert_eq!(
        entry(&report, ShortcutAction::ToggleRecord).state,
        ShortcutRegistration::Active
    );
}

#[test]
fn a_duplicate_in_a_hand_edited_file_registers_once() {
    let path = temp_file();
    std::fs::write(
        &path,
        r#"{ "newNote": "Ctrl+Alt+K", "toggleRecord": "alt+ctrl+k" }"#,
    )
    .unwrap();
    let backend = FakeBackend::default();
    let calls = backend.calls.clone();
    let service = service(path, backend);
    let report = service.report();
    assert_eq!(
        entry(&report, ShortcutAction::NewNote).state,
        ShortcutRegistration::Active
    );
    assert_eq!(
        entry(&report, ShortcutAction::ToggleRecord).state,
        ShortcutRegistration::Duplicate
    );
    let registered = calls
        .lock()
        .unwrap()
        .iter()
        .filter(|call| call.ends_with("Ctrl+Alt+K"))
        .count();
    assert_eq!(registered, 1);
}

#[test]
fn an_os_conflict_is_a_status_and_the_other_actions_still_register() {
    let backend = FakeBackend {
        refused: vec!["Ctrl+Alt+N".to_string()],
        ..Default::default()
    };
    let service = service(temp_file(), backend);
    let report = service.report();
    let new_note = entry(&report, ShortcutAction::NewNote);
    assert_eq!(new_note.state, ShortcutRegistration::Conflict);
    assert_eq!(new_note.detail.as_deref(), Some("already taken"));
    assert_eq!(
        entry(&report, ShortcutAction::ToggleRecord).state,
        ShortcutRegistration::Active
    );
    assert!(report.fallback_recommended);
    assert!(!report.wayland);
}

#[test]
fn a_session_without_global_shortcuts_is_reported_unavailable() {
    let backend = FakeBackend {
        unavailable: true,
        ..Default::default()
    };
    let service = service(temp_file(), backend);
    let report = service.report();
    for action in [ShortcutAction::NewNote, ShortcutAction::ToggleRecord] {
        assert_eq!(
            entry(&report, action).state,
            ShortcutRegistration::Unavailable
        );
    }
    assert_eq!(
        entry(&report, ShortcutAction::OpenNotes).state,
        ShortcutRegistration::Unassigned
    );
    assert!(report.fallback_recommended);
}

#[test]
fn wayland_registers_nothing_and_recommends_the_link_fallback() {
    let backend = FakeBackend::default();
    let calls = backend.calls.clone();
    let service = ShortcutService::new(temp_file(), Platform::Other, true, Box::new(backend));
    let report = service.report();
    assert!(report.wayland);
    assert!(report.fallback_recommended);
    assert_eq!(
        entry(&report, ShortcutAction::NewNote).state,
        ShortcutRegistration::Unavailable
    );
    assert_eq!(*calls.lock().unwrap(), vec!["clear".to_string()]);
}

#[test]
fn wayland_is_read_from_the_session_type_or_the_display() {
    let linux = cfg!(target_os = "linux");
    assert_eq!(is_wayland_session(Some("wayland"), None), linux);
    assert_eq!(is_wayland_session(Some("Wayland\n"), None), linux);
    assert_eq!(is_wayland_session(Some("tty"), Some("wayland-0")), linux);
    assert_eq!(is_wayland_session(None, Some("wayland-0")), linux);
    assert!(!is_wayland_session(Some("x11"), Some("wayland-0")));
    assert!(!is_wayland_session(Some(""), Some("")));
    assert!(!is_wayland_session(None, None));
}

#[test]
fn set_persists_registers_again_and_survives_a_restart() {
    let path = temp_file();
    let backend = FakeBackend::default();
    let calls = backend.calls.clone();
    let service = service(path.clone(), backend);
    calls.lock().unwrap().clear();

    let report = service
        .set(ShortcutAction::OpenNotes, Some("ctrl+alt+o"))
        .unwrap();
    let open = entry(&report, ShortcutAction::OpenNotes);
    assert_eq!(open.accelerator.as_deref(), Some("Ctrl+Alt+O"));
    assert_eq!(open.state, ShortcutRegistration::Active);
    // Everything is cleared, then registered again: no stale registration survives a rebind.
    let log = calls.lock().unwrap().clone();
    assert_eq!(log.first().map(String::as_str), Some("clear"));
    assert_eq!(log.len(), 4);

    let restarted = ShortcutService::new(
        path,
        Platform::Other,
        false,
        Box::new(FakeBackend::default()),
    );
    assert_eq!(
        entry(&restarted.report(), ShortcutAction::OpenNotes)
            .accelerator
            .as_deref(),
        Some("Ctrl+Alt+O")
    );
}

#[test]
fn set_rejects_a_bad_or_duplicate_combination_without_writing() {
    let path = temp_file();
    let service = service(path.clone(), FakeBackend::default());
    assert!(service.set(ShortcutAction::NewNote, Some("N")).is_err());
    assert!(service
        .set(ShortcutAction::NewNote, Some("shift+ALT+d"))
        .unwrap_err()
        .contains("already used"));
    assert!(!path.exists(), "a refused change must not create the file");
    assert_eq!(
        entry(&service.report(), ShortcutAction::NewNote)
            .accelerator
            .as_deref(),
        Some("Ctrl+Alt+N")
    );
}

#[test]
fn rebinding_an_action_to_its_own_combination_is_not_a_duplicate() {
    let service = service(temp_file(), FakeBackend::default());
    assert!(service
        .set(ShortcutAction::NewNote, Some("alt+ctrl+n"))
        .is_ok());
}

#[test]
fn clearing_an_action_keeps_it_cleared_after_a_restart() {
    let path = temp_file();
    let service = service(path.clone(), FakeBackend::default());
    let report = service.set(ShortcutAction::NewNote, None).unwrap();
    assert_eq!(
        entry(&report, ShortcutAction::NewNote).state,
        ShortcutRegistration::Unassigned
    );
    // `null` in the file is a choice; it must not turn back into the default on load.
    let restarted = ShortcutService::new(
        path,
        Platform::Other,
        false,
        Box::new(FakeBackend::default()),
    );
    assert_eq!(
        entry(&restarted.report(), ShortcutAction::NewNote).state,
        ShortcutRegistration::Unassigned
    );
}

#[test]
fn reset_restores_the_default_and_reports_a_clash_with_it() {
    let service = service(temp_file(), FakeBackend::default());
    service
        .set(ShortcutAction::NewNote, Some("Ctrl+Alt+K"))
        .unwrap();
    let report = service.reset(ShortcutAction::NewNote).unwrap();
    assert_eq!(
        entry(&report, ShortcutAction::NewNote)
            .accelerator
            .as_deref(),
        Some("Ctrl+Alt+N")
    );
    // Another action sits on that default: the reset is refused, not silently doubled.
    service
        .set(ShortcutAction::OpenNotes, Some("Ctrl+Alt+N"))
        .unwrap_err();
    service.set(ShortcutAction::NewNote, None).unwrap();
    service
        .set(ShortcutAction::OpenNotes, Some("Ctrl+Alt+N"))
        .unwrap();
    assert!(service.reset(ShortcutAction::NewNote).is_err());
    // Resetting an action with no default clears it.
    let report = service.reset(ShortcutAction::OpenNotes).unwrap();
    assert_eq!(
        entry(&report, ShortcutAction::OpenNotes).state,
        ShortcutRegistration::Unassigned
    );
}

#[test]
fn the_file_lists_every_action_with_null_for_unassigned() {
    let path = temp_file();
    let service = service(path.clone(), FakeBackend::default());
    service
        .set(ShortcutAction::ToggleRecord, Some("Ctrl+Alt+R"))
        .unwrap();
    let written: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(written["newNote"], "Ctrl+Alt+N");
    assert_eq!(written["toggleRecord"], "Ctrl+Alt+R");
    assert!(written["openNotes"].is_null());
    assert!(written.get("openNotes").is_some());
}

#[test]
fn every_action_links_to_a_relayable_notes_deep_link() {
    for action in ShortcutAction::ALL {
        let url = action.deep_link_url();
        assert!(crate::deep_link::is_relayable(url), "{url}");
        assert!(url.starts_with("rumik://notes/"));
    }
    assert_eq!(ShortcutAction::NewNote.deep_link_url(), "rumik://notes/new");
}

#[test]
fn the_webview_is_granted_no_shortcut_permission() {
    // Shortcuts are registered from Rust: a compromised renderer cannot grab a key combination.
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../../capabilities/default.json")).unwrap();
    let permissions = capability["permissions"].as_array().unwrap();
    assert!(permissions
        .iter()
        .filter_map(|permission| permission.as_str())
        .all(|permission| !permission.contains("global-shortcut")));
}

#[test]
fn pause_hands_the_combinations_back_and_resume_registers_them_again() {
    let backend = FakeBackend::default();
    let calls = backend.calls.clone();
    let service = service(temp_file(), backend);
    calls.lock().unwrap().clear();

    service.pause();
    assert_eq!(*calls.lock().unwrap(), vec!["clear".to_string()]);

    calls.lock().unwrap().clear();
    let report = service.resume();
    assert_eq!(
        *calls.lock().unwrap(),
        vec![
            "clear".to_string(),
            "newNote Ctrl+Alt+N".to_string(),
            "toggleRecord Alt+Shift+D".to_string(),
        ]
    );
    assert_eq!(
        entry(&report, ShortcutAction::NewNote).state,
        ShortcutRegistration::Active
    );
}

#[test]
fn asking_for_the_report_ends_a_pause_nobody_resumed() {
    let backend = FakeBackend::default();
    let calls = backend.calls.clone();
    let service = service(temp_file(), backend);
    service.pause();
    calls.lock().unwrap().clear();

    let report = service.report();
    assert_eq!(
        calls.lock().unwrap().first().map(String::as_str),
        Some("clear")
    );
    assert!(calls.lock().unwrap().len() > 1);
    assert_eq!(
        entry(&report, ShortcutAction::NewNote).state,
        ShortcutRegistration::Active
    );

    calls.lock().unwrap().clear();
    service.report();
    assert!(
        calls.lock().unwrap().is_empty(),
        "a plain report must not re-register"
    );
}

#[test]
fn end_pause_registers_again_only_when_a_pause_is_open() {
    let backend = FakeBackend::default();
    let calls = backend.calls.clone();
    let service = service(temp_file(), backend);
    calls.lock().unwrap().clear();
    service.end_pause();
    assert!(calls.lock().unwrap().is_empty());

    service.pause();
    calls.lock().unwrap().clear();
    service.end_pause();
    assert_eq!(
        calls.lock().unwrap().first().map(String::as_str),
        Some("clear")
    );
    assert!(calls.lock().unwrap().len() > 1);
}
