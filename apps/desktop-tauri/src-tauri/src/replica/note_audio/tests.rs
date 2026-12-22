use super::*;

fn open() -> ReplicaStore {
    let dir = std::env::temp_dir().join(format!("rumik-note-audio-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    ReplicaStore::open(&dir.join("t.db")).unwrap()
}

fn row(audio_id: &str, note_id: &str, part_index: u32) -> NoteAudioRow {
    NoteAudioRow {
        audio_id: audio_id.to_string(),
        note_id: note_id.to_string(),
        part_index,
        rel_path: note_audio_rel_path(note_id, part_index),
        channel_mode: "mono".to_string(),
        duration_ms: 0,
        bytes: 0,
        peaks_rel_path: Some(format!("{note_id}/part-{part_index}.peaks.bin")),
        created_at: 1_000,
        expires_at: Some(5_000),
        deleted_at: None,
    }
}

#[test]
fn a_row_round_trips_and_finishing_it_stores_the_real_size() {
    let mut store = open();
    store.insert_note_audio(&row("a1", "n1", 0)).unwrap();
    let before = store.get_note_audio("a1").unwrap().unwrap();
    assert_eq!(before, row("a1", "n1", 0));
    assert_eq!(before.rel_path, "n1/part-0.ogg");

    store.finish_note_audio("a1", 4_200, 9_999).unwrap();
    let after = store.get_note_audio("a1").unwrap().unwrap();
    assert_eq!((after.duration_ms, after.bytes), (4_200, 9_999));
    assert_eq!(after.expires_at, Some(5_000), "finishing keeps the expiry");
}

#[test]
fn a_row_without_expiry_stores_null() {
    let mut store = open();
    let mut manual = row("a1", "n1", 0);
    manual.expires_at = None;
    store.insert_note_audio(&manual).unwrap();
    assert_eq!(
        store.get_note_audio("a1").unwrap().unwrap().expires_at,
        None
    );
}

#[test]
fn the_next_part_index_counts_soft_deleted_rows_so_a_file_name_is_never_reused() {
    let mut store = open();
    assert_eq!(store.next_note_audio_part_index("n1").unwrap(), 0);
    store.insert_note_audio(&row("a0", "n1", 0)).unwrap();
    store.insert_note_audio(&row("a1", "n1", 1)).unwrap();
    store.insert_note_audio(&row("b0", "n2", 0)).unwrap();
    assert_eq!(store.next_note_audio_part_index("n1").unwrap(), 2);
    assert_eq!(store.next_note_audio_part_index("n2").unwrap(), 1);

    store.mark_note_audio_deleted("a1", 7_000).unwrap();
    assert_eq!(
        store.next_note_audio_part_index("n1").unwrap(),
        2,
        "a deleted part still holds its number"
    );
}

#[test]
fn reads_see_live_rows_only_and_lists_are_ordered_by_part() {
    let mut store = open();
    store.insert_note_audio(&row("a1", "n1", 1)).unwrap();
    store.insert_note_audio(&row("a0", "n1", 0)).unwrap();
    store.insert_note_audio(&row("a2", "n1", 2)).unwrap();
    store.mark_note_audio_deleted("a2", 9_000).unwrap();

    let ids: Vec<_> = store
        .list_note_audio("n1")
        .unwrap()
        .into_iter()
        .map(|r| r.audio_id)
        .collect();
    assert_eq!(ids, ["a0", "a1"]);
    assert!(store.get_note_audio("a2").unwrap().is_none());
    assert!(store.get_note_audio("missing").unwrap().is_none());

    let all: Vec<_> = store
        .list_all_note_audio()
        .unwrap()
        .into_iter()
        .map(|r| (r.audio_id, r.deleted_at))
        .collect();
    assert_eq!(
        all,
        [
            ("a0".to_string(), None),
            ("a1".to_string(), None),
            ("a2".to_string(), Some(9_000))
        ],
        "the sweep sees deleted rows too"
    );
}

#[test]
fn expired_rows_are_live_rows_whose_expiry_has_passed() {
    let mut store = open();
    let mut early = row("early", "n1", 0);
    early.expires_at = Some(100);
    let mut late = row("late", "n1", 1);
    late.expires_at = Some(900);
    let mut manual = row("manual", "n1", 2);
    manual.expires_at = None;
    let mut gone = row("gone", "n1", 3);
    gone.expires_at = Some(50);
    for r in [&early, &late, &manual, &gone] {
        store.insert_note_audio(r).unwrap();
    }
    store.mark_note_audio_deleted("gone", 60).unwrap();

    let expired = |now| -> Vec<String> {
        store
            .list_expired_note_audio(now)
            .unwrap()
            .into_iter()
            .map(|r| r.audio_id)
            .collect()
    };
    assert!(expired(99).is_empty());
    assert_eq!(expired(100), ["early"], "expiry is inclusive");
    assert_eq!(expired(10_000), ["early", "late"], "manual never expires");
}

#[test]
fn marking_deleted_is_idempotent_and_keeps_the_first_time() {
    let mut store = open();
    store.insert_note_audio(&row("a1", "n1", 0)).unwrap();
    store.mark_note_audio_deleted("a1", 10).unwrap();
    store.mark_note_audio_deleted("a1", 20).unwrap();
    let all = store.list_all_note_audio().unwrap();
    assert_eq!(all[0].deleted_at, Some(10));
}

#[test]
fn purging_the_private_scope_deletes_every_row_and_other_scopes_keep_them() {
    let mut store = open();
    store.insert_note_audio(&row("a1", "n1", 0)).unwrap();
    store.insert_note_audio(&row("a2", "n2", 0)).unwrap();
    for scope in ["team:t1", "ws", "users:m1", "workspace:w"] {
        store.purge_scope(scope, 1).unwrap();
    }
    assert_eq!(store.list_all_note_audio().unwrap().len(), 2);
    store.purge_scope("user:m1", 2).unwrap();
    assert!(store.list_all_note_audio().unwrap().is_empty());
    assert_eq!(store.next_note_audio_part_index("n1").unwrap(), 0);
}

#[test]
fn a_duplicate_path_or_id_is_refused_by_the_table() {
    let mut store = open();
    store.insert_note_audio(&row("a1", "n1", 0)).unwrap();
    assert!(store.insert_note_audio(&row("a1", "n1", 1)).is_err());
    assert!(store.insert_note_audio(&row("a2", "n1", 0)).is_err());
}

#[test]
fn a_path_that_could_leave_the_audio_folder_is_refused_before_any_write() {
    let mut store = open();
    for bad in [
        "",
        "/etc/passwd",
        "\\evil\\part-0.ogg",
        "../x/part-0.ogg",
        "n1/../../x.ogg",
        "n1/..",
        "n1\\part-0.ogg",
        "n1/part-0.ogg\0",
        "C:/x/part-0.ogg",
        "c:part-0.ogg",
        "n1//part-0.ogg",
        "./n1/part-0.ogg",
        "n1/",
    ] {
        let mut r = row("a1", "n1", 0);
        r.rel_path = bad.to_string();
        let error = store.insert_note_audio(&r).unwrap_err();
        assert!(
            matches!(error, ReplicaError::UnsafePath(_)),
            "{bad:?} gave {error:?}"
        );
        let mut r = row("a1", "n1", 0);
        r.peaks_rel_path = Some(bad.to_string());
        assert!(
            matches!(
                store.insert_note_audio(&r).unwrap_err(),
                ReplicaError::UnsafePath(_)
            ),
            "peaks path {bad:?}"
        );
    }
    assert!(store.list_all_note_audio().unwrap().is_empty());
    assert!(store.insert_note_audio(&row("ok", "n1", 0)).is_ok());
}

#[test]
fn clearing_the_replica_still_drops_the_audio_rows() {
    let mut store = open();
    store.insert_note_audio(&row("a1", "n1", 0)).unwrap();
    store.clear().unwrap();
    assert!(store.list_all_note_audio().unwrap().is_empty());
}

#[test]
fn audio_writes_restore_synchronous_normal_on_success_and_failure() {
    let synchronous = |store: &ReplicaStore| -> i64 {
        store
            .conn
            .pragma_query_value(None, "synchronous", |r| r.get(0))
            .unwrap()
    };
    let mut store = open();
    assert_eq!(synchronous(&store), 1);
    store.insert_note_audio(&row("a1", "n1", 0)).unwrap();
    assert_eq!(synchronous(&store), 1);
    assert!(store.insert_note_audio(&row("a1", "n1", 0)).is_err());
    assert_eq!(synchronous(&store), 1);
    store.finish_note_audio("a1", 4_200, 9_999).unwrap();
    assert_eq!(synchronous(&store), 1);
}
