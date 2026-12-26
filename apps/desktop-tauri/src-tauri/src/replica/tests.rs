//! Tests of the per-profile replica. They call `ReplicaStore` directly on a temp
//! file, so they need no Tauri runtime.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex, OnceLock};

use serde_json::json;

use super::dto::*;
use super::store::{plain_text, ReplicaStore};
use super::{profile_file_name, ReplicaError, Replicas};
use crate::dictation::audio::scheduler::{MaintenanceScheduler, DAILY};

fn temp_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("rumik-replica-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn open() -> ReplicaStore {
    ReplicaStore::open(&temp_dir().join("t.db")).unwrap()
}

fn row(table: &str, id: &str, scope: &str, data: serde_json::Value) -> LocalRowDto {
    LocalRowDto {
        table: table.into(),
        id: id.into(),
        scope_key: scope.into(),
        rev: 1.0,
        data_json: data.to_string(),
    }
}

fn issue(id: &str, scope: &str, title: &str, updated_at: f64) -> LocalRowDto {
    row(
        "issues",
        id,
        scope,
        json!({ "id": id, "scopeKey": scope, "title": title, "updatedAt": updated_at }),
    )
}

fn doc_row(id: &str, scope: &str, title: &str, updated_at: f64) -> LocalRowDto {
    row(
        "docs",
        id,
        scope,
        json!({ "id": id, "scopeKey": scope, "title": title, "updatedAt": updated_at }),
    )
}

fn body(id: &str, scope: &str, content: serde_json::Value) -> LocalRowDto {
    row(
        "bodies",
        id,
        scope,
        json!({ "rootId": id, "rev": 1, "headRev": 1, "schemaVersion": 1, "content": content }),
    )
}

fn doc(text: &str) -> serde_json::Value {
    json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": text }] }] })
}

fn upserts(rows: Vec<LocalRowDto>) -> LocalBatchDto {
    LocalBatchDto {
        upserts: rows,
        ..Default::default()
    }
}

fn cursor(scope: &str, seq: f64) -> Option<CursorDto> {
    Some(CursorDto {
        scope_key: scope.into(),
        seq,
    })
}

fn item(operation_id: &str, scope: &str, created_at: f64) -> OutboxItemDto {
    OutboxItemDto {
        operation_id: operation_id.into(),
        fn_name: "issues:update".into(),
        args_json: json!({ "operationId": operation_id }).to_string(),
        scope_key: scope.into(),
        created_at,
        attempts: 0.0,
    }
}

fn ids(rows: Vec<LocalRowDto>) -> Vec<String> {
    rows.into_iter().map(|r| r.id).collect()
}

fn search_ids(store: &ReplicaStore, text: &str) -> Vec<String> {
    ids(store.search_issues(text).unwrap())
}

/// The raw `issue_search` row of an issue: `(title, body, scope_key)`.
fn fts_row(store: &ReplicaStore, id: &str) -> Option<(String, String, String)> {
    store
        .conn
        .query_row(
            "SELECT title, body, scope_key FROM issue_search WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok()
}

fn count(store: &ReplicaStore, table: &str) -> i64 {
    store
        .conn
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

#[test]
fn purge_scope_empties_rows_search_and_cursor() {
    let mut store = open();
    store
        .apply_batch(&LocalBatchDto {
            upserts: vec![
                issue("a1", "team:A", "Alpha one", 1.0),
                body("a1", "team:A", doc("details")),
                issue("b1", "team:B", "Alpha two", 1.0),
            ],
            cursor: cursor("team:A", 7.0),
            hydrate: vec![
                RootRefDto {
                    root_kind: "issue".into(),
                    root_id: "ha".into(),
                    scope_key: "team:A".into(),
                },
                RootRefDto {
                    root_kind: "issue".into(),
                    root_id: "hb".into(),
                    scope_key: "team:B".into(),
                },
            ],
            child_heads: vec![
                ChildHeadDto {
                    root_id: "a1".into(),
                    child: "body".into(),
                    head_rev: 3.0,
                    scope_key: "team:A".into(),
                },
                ChildHeadDto {
                    root_id: "b1".into(),
                    child: "body".into(),
                    head_rev: 4.0,
                    scope_key: "team:B".into(),
                },
            ],
            ..Default::default()
        })
        .unwrap();
    store
        .apply_batch(&LocalBatchDto {
            cursor: cursor("team:B", 2.0),
            ..Default::default()
        })
        .unwrap();
    store.enqueue(&item("o1", "team:A", 1.0), None).unwrap();
    store.enqueue(&item("o2", "team:A", 2.0), None).unwrap();
    store.enqueue(&item("o3", "team:B", 3.0), None).unwrap();

    store.purge_scope("team:A", 500).unwrap();

    assert_eq!(ids(store.list_rows("issues", None).unwrap()), ["b1"]);
    assert!(store.list_rows("bodies", None).unwrap().is_empty());
    assert_eq!(search_ids(&store, "alpha"), ["b1"]);
    assert!(fts_row(&store, "a1").is_none());
    assert_eq!(count(&store, "issue_search_ids"), 1);
    let cursors = store.get_cursors().unwrap();
    assert_eq!(cursors.len(), 1);
    assert_eq!(cursors[0].scope_key, "team:B");
    let pending = store.list_pending_hydration().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].root_id, "hb");
    assert_eq!(store.get_child_head("a1", "body").unwrap(), None);
    assert_eq!(store.get_child_head("b1", "body").unwrap(), Some(4));
    let outbox: Vec<_> = store
        .list_outbox()
        .unwrap()
        .into_iter()
        .map(|i| i.operation_id)
        .collect();
    assert_eq!(outbox, ["o3"]);
    let rejected = store.list_rejected().unwrap();
    assert_eq!(
        rejected
            .iter()
            .map(|i| i.operation_id.as_str())
            .collect::<Vec<_>>(),
        ["o1", "o2"]
    );
    assert_eq!(rejected[0].code, "ACCESS_LOST");
    assert_eq!(rejected[0].message, "You lost access to this scope.");
    assert_eq!(rejected[0].rejected_at, 500.0);
    assert_eq!(rejected[0].args_json, item("o1", "team:A", 1.0).args_json);
}

#[test]
fn exit_then_enter_and_enter_then_exit_keep_the_row() {
    // Exit first: the engine deletes the row, then the enter upserts it in team:B.
    let mut exit_first = open();
    exit_first
        .apply_batch(&upserts(vec![issue("i1", "team:A", "Moved issue", 1.0)]))
        .unwrap();
    exit_first
        .apply_batch(&LocalBatchDto {
            deletes: vec![RowKeyDto {
                table: "issues".into(),
                id: "i1".into(),
            }],
            cursor: cursor("team:A", 8.0),
            ..Default::default()
        })
        .unwrap();
    exit_first
        .apply_batch(&LocalBatchDto {
            upserts: vec![issue("i1", "team:B", "Moved issue", 2.0)],
            cursor: cursor("team:B", 3.0),
            ..Default::default()
        })
        .unwrap();

    // Enter first: the enter upserts in team:B, and the later exit (whose from-scope no
    // longer matches the row) only advances the cursor.
    let mut enter_first = open();
    enter_first
        .apply_batch(&upserts(vec![issue("i1", "team:A", "Moved issue", 1.0)]))
        .unwrap();
    enter_first
        .apply_batch(&LocalBatchDto {
            upserts: vec![issue("i1", "team:B", "Moved issue", 2.0)],
            cursor: cursor("team:B", 3.0),
            ..Default::default()
        })
        .unwrap();
    enter_first
        .apply_batch(&LocalBatchDto {
            cursor: cursor("team:A", 8.0),
            ..Default::default()
        })
        .unwrap();

    for store in [&exit_first, &enter_first] {
        let kept = store.get_row("issues", "i1").unwrap().unwrap();
        assert_eq!(kept.scope_key, "team:B");
        assert_eq!(search_ids(store, "moved"), ["i1"]);
        assert_eq!(fts_row(store, "i1").unwrap().2, "team:B");
    }
    assert_eq!(count(&exit_first, "issue_search"), 1);
    assert_eq!(count(&enter_first, "issue_search"), 1);
}

#[test]
fn apply_batch_is_atomic() {
    let mut store = open();
    let result = store.apply_batch(&LocalBatchDto {
        upserts: vec![
            issue("i1", "team:A", "Valid", 1.0),
            LocalRowDto {
                data_json: "{".into(),
                ..issue("i2", "team:A", "Broken", 1.0)
            },
        ],
        cursor: cursor("team:A", 4.0),
        ..Default::default()
    });
    assert!(result.is_err());
    assert!(store.get_row("issues", "i1").unwrap().is_none());
    assert!(store.get_cursors().unwrap().is_empty());
    assert_eq!(count(&store, "issue_search"), 0);
    assert_eq!(count(&store, "rows"), 0);
}

#[test]
fn apply_batch_rejects_a_cursor_that_is_not_a_whole_number() {
    let mut store = open();
    for seq in [f64::NAN, -1.0, 1.5] {
        let result = store.apply_batch(&LocalBatchDto {
            upserts: vec![issue("i1", "team:A", "Valid", 1.0)],
            cursor: cursor("team:A", seq),
            ..Default::default()
        });
        assert!(result.is_err(), "seq {seq} must be refused");
    }
    assert!(store.get_row("issues", "i1").unwrap().is_none());
}

fn key(table: &str, id: &str) -> RowKeyDto {
    RowKeyDto {
        table: table.into(),
        id: id.into(),
    }
}

/// The token of the replica right now, read with no keys.
fn token(store: &ReplicaStore) -> String {
    store.get_rows(&[]).unwrap().token
}

fn is_stale(store: &mut ReplicaStore, token: &str) -> bool {
    !store
        .apply_batch_checked(&LocalBatchDto::default(), token)
        .unwrap()
        .committed
}

#[test]
fn get_rows_answers_in_input_order_with_null_for_a_missing_key() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            issue("i1", "team:A", "One", 1.0),
            doc_row("d1", "team:A", "Doc", 1.0),
        ]))
        .unwrap();
    let result = store
        .get_rows(&[
            key("docs", "d1"),
            key("issues", "missing"),
            key("issues", "i1"),
        ])
        .unwrap();
    let found: Vec<Option<String>> = result
        .rows
        .iter()
        .map(|r| r.as_ref().map(|r| format!("{}:{}", r.table, r.id)))
        .collect();
    assert_eq!(
        found,
        vec![
            Some("docs:d1".to_string()),
            None,
            Some("issues:i1".to_string())
        ]
    );
    assert!(store.get_rows(&[]).unwrap().rows.is_empty());
}

#[test]
fn a_write_that_changes_rows_moves_the_token_and_others_do_not() {
    let mut store = open();
    let moved = |store: &mut ReplicaStore, before: &str| is_stale(store, before);

    let t = token(&store);
    store
        .apply_batch(&upserts(vec![issue("i1", "team:A", "One", 1.0)]))
        .unwrap();
    assert!(moved(&mut store, &t), "an upsert moves the token");

    let t = token(&store);
    store
        .apply_batch(&LocalBatchDto {
            deletes: vec![key("issues", "i1")],
            ..Default::default()
        })
        .unwrap();
    assert!(moved(&mut store, &t), "a delete moves the token");

    let t = token(&store);
    store
        .enqueue(
            &item("o1", "team:A", 1.0),
            Some(&issue("i2", "team:A", "Two", 1.0)),
        )
        .unwrap();
    assert!(
        moved(&mut store, &t),
        "an optimistic enqueue moves the token"
    );

    let t = token(&store);
    store.purge_scope("team:A", 1).unwrap();
    assert!(moved(&mut store, &t), "a purge moves the token");

    let t = token(&store);
    store.clear().unwrap();
    assert!(moved(&mut store, &t), "clear moves the token");

    // None of these changes a row.
    let t = token(&store);
    store
        .apply_batch(&LocalBatchDto {
            cursor: cursor("team:A", 1.0),
            hydrate: vec![RootRefDto {
                root_kind: "issue".into(),
                root_id: "i7".into(),
                scope_key: "team:A".into(),
            }],
            ..Default::default()
        })
        .unwrap();
    store.enqueue(&item("o2", "team:A", 2.0), None).unwrap();
    store.bump_attempts("o2").unwrap();
    store.remove_outbox("o2").unwrap();
    store
        .set_access_state(&AccessStateDto {
            access_version: 1.0,
            scopes: vec!["team:A".into()],
        })
        .unwrap();
    store.get_rows(&[key("issues", "i1")]).unwrap();
    assert_eq!(token(&store), t);
}

#[test]
fn apply_batch_checked_commits_only_while_the_token_is_current() {
    let mut store = open();
    let t = token(&store);
    let batch = upserts(vec![issue("i1", "team:A", "One", 1.0)]);
    assert!(store.apply_batch_checked(&batch, &t).unwrap().committed);
    assert!(store.get_row("issues", "i1").unwrap().is_some());

    // The commit changed a row, so the same token is stale now: nothing of this batch lands.
    let stale = LocalBatchDto {
        upserts: vec![issue("i2", "team:A", "Two", 1.0)],
        cursor: cursor("team:A", 9.0),
        hydrate: vec![RootRefDto {
            root_kind: "issue".into(),
            root_id: "x".into(),
            scope_key: "team:A".into(),
        }],
        ..Default::default()
    };
    assert!(!store.apply_batch_checked(&stale, &t).unwrap().committed);
    assert!(store.get_row("issues", "i2").unwrap().is_none());
    assert!(store.get_cursors().unwrap().is_empty());
    assert!(store.list_pending_hydration().unwrap().is_empty());
}

#[test]
fn an_empty_checked_batch_commits_without_moving_the_token() {
    let mut store = open();
    let t = token(&store);
    assert!(
        store
            .apply_batch_checked(&LocalBatchDto::default(), &t)
            .unwrap()
            .committed
    );
    assert_eq!(token(&store), t);
}

#[test]
fn cursors_commit_every_scope_with_the_rows_or_none() {
    let mut store = open();
    let t = token(&store);
    let batch = LocalBatchDto {
        upserts: vec![issue("i1", "team:A", "One", 1.0)],
        cursor: cursor("team:C", 7.0),
        cursors: vec![
            CursorDto {
                scope_key: "team:A".into(),
                seq: 3.0,
            },
            CursorDto {
                scope_key: "team:B".into(),
                seq: 5.0,
            },
        ],
        ..Default::default()
    };
    assert!(store.apply_batch_checked(&batch, &t).unwrap().committed);
    let stored: Vec<(String, f64)> = store
        .get_cursors()
        .unwrap()
        .into_iter()
        .map(|c| (c.scope_key, c.seq))
        .collect();
    assert_eq!(
        stored,
        vec![
            ("team:A".to_string(), 3.0),
            ("team:B".to_string(), 5.0),
            ("team:C".to_string(), 7.0)
        ]
    );

    // A bad seq in any scope refuses the whole batch and keeps the token.
    let t = token(&store);
    let bad = LocalBatchDto {
        upserts: vec![issue("i2", "team:A", "Two", 1.0)],
        cursors: vec![
            CursorDto {
                scope_key: "team:A".into(),
                seq: 4.0,
            },
            CursorDto {
                scope_key: "team:B".into(),
                seq: f64::NAN,
            },
        ],
        ..Default::default()
    };
    assert!(store.apply_batch_checked(&bad, &t).is_err());
    assert!(store.get_row("issues", "i2").unwrap().is_none());
    assert_eq!(store.get_cursors().unwrap()[0].seq, 3.0);
    assert_eq!(token(&store), t);
}

#[test]
fn a_failed_batch_does_not_move_the_token() {
    let mut store = open();
    let t = token(&store);
    let result = store.apply_batch(&LocalBatchDto {
        upserts: vec![
            issue("i1", "team:A", "Valid", 1.0),
            LocalRowDto {
                data_json: "{".into(),
                ..issue("i2", "team:A", "Broken", 1.0)
            },
        ],
        ..Default::default()
    });
    assert!(result.is_err());
    assert_eq!(token(&store), t);
}

#[test]
fn a_reopened_store_rejects_the_token_of_the_earlier_one() {
    let dir = temp_dir().join("t.db");
    let first = ReplicaStore::open(&dir).unwrap();
    let t = token(&first);
    drop(first);
    let mut second = ReplicaStore::open(&dir).unwrap();
    assert_ne!(token(&second), t);
    assert!(is_stale(&mut second, &t));
}

#[test]
fn search_quotes_user_text() {
    let mut store = open();
    let mut rows = vec![
        issue("q1", "team:A", "Fix quoted bug", 5.0),
        issue("q2", "team:A", "Fix other", 5.0),
        LocalRowDto {
            data_json: json!({ "title": "Fix archived", "updatedAt": 5, "archivedAt": 3 })
                .to_string(),
            ..issue("q3", "team:A", "x", 5.0)
        },
    ];
    // The body column must never match a title query.
    rows.push(body("q2", "team:A", doc("secretword")));
    store.apply_batch(&upserts(rows)).unwrap();

    assert_eq!(search_ids(&store, "fix \"quoted"), ["q1"]);
    assert_eq!(search_ids(&store, "\"fix\" -oth*"), ["q2"]);
    assert_eq!(search_ids(&store, "fix*"), ["q1", "q2"]);
    assert!(search_ids(&store, "\"").is_empty());
    assert!(search_ids(&store, "   ").is_empty());
    assert!(search_ids(&store, "NEAR(").is_empty());
    assert!(search_ids(&store, "secretword").is_empty());
}

#[test]
fn search_orders_and_limits_results() {
    let mut store = open();
    let mut rows = vec![
        issue("b", "team:A", "Task", 5.0),
        issue("a", "team:A", "Task", 5.0),
        issue("c", "team:A", "Task", 9.0),
    ];
    for i in 0..60 {
        rows.push(issue(&format!("z{i:02}"), "team:A", "Task", 1.0));
    }
    store.apply_batch(&upserts(rows)).unwrap();

    let found = search_ids(&store, "task");
    assert_eq!(found.len(), 50);
    assert_eq!(found[..4], ["c", "a", "b", "z00"]);
}

fn workspace(prefix: &str) -> LocalRowDto {
    row(
        "workspaces",
        "w1",
        "ws",
        json!({ "id": "w1", "issuePrefix": prefix }),
    )
}

/// An issue with whatever `number` holds, as the server row or a broken one would.
fn numbered(id: &str, title: &str, number: serde_json::Value, updated_at: f64) -> LocalRowDto {
    row(
        "issues",
        id,
        "team:A",
        json!({ "id": id, "title": title, "number": number, "updatedAt": updated_at }),
    )
}

#[test]
fn search_matches_issue_identifiers_by_prefix() {
    let mut store = open();
    let archived = LocalRowDto {
        data_json: json!({ "title": "Old", "number": 70, "updatedAt": 5, "archivedAt": 3 })
            .to_string(),
        ..issue("i5", "team:A", "x", 5.0)
    };
    store
        .apply_batch(&upserts(vec![
            workspace("RUM"),
            numbered("i1", "Alpha", json!(7), 5.0),
            numbered("i2", "Beta", json!(12), 5.0),
            numbered("i3", "Gamma", json!(1), 5.0),
            issue("i4", "team:A", "Unnumbered draft", 5.0),
            archived,
        ]))
        .unwrap();

    assert_eq!(search_ids(&store, "RUM-7"), ["i1"]);
    assert_eq!(search_ids(&store, "rum-7"), ["i1"]);
    assert_eq!(search_ids(&store, "  Rum-1 "), ["i2", "i3"]);
    assert!(search_ids(&store, "um-7").is_empty());
    assert!(search_ids(&store, "rum-999").is_empty());
}

#[test]
fn search_reads_identifiers_literally() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            workspace("RUM"),
            // `7.0` in the JSON text is still the key `RUM-7`.
            numbered("i1", "Alpha", json!(7.0), 5.0),
            numbered("i2", "Beta", json!("7"), 5.0),
        ]))
        .unwrap();

    assert_eq!(search_ids(&store, "rum-7"), ["i1"]);
    for text in [
        "RUM-%", "RUM-_", "rum%", "rum-\\", "rum-7.0", "-", "---", "\"", "%",
    ] {
        assert!(search_ids(&store, text).is_empty(), "{text:?} matched");
    }
}

#[test]
fn search_lists_a_dual_hit_once_and_orders_and_limits_identifier_hits() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            workspace("RUM"),
            numbered("d", "RUM 1 report", json!(1), 9.0),
        ]))
        .unwrap();
    assert_eq!(search_ids(&store, "rum-1"), ["d"]);

    let mut rows = vec![
        numbered("b", "Task", json!(101), 5.0),
        numbered("a", "Task", json!(102), 5.0),
        issue("c", "team:A", "rum 1 by title", 12.0),
    ];
    for i in 0..60 {
        rows.push(numbered(&format!("z{i:02}"), "Task", json!(103 + i), 1.0));
    }
    store.apply_batch(&upserts(rows)).unwrap();

    let found = search_ids(&store, "rum-1");
    assert_eq!(found.len(), 50);
    assert_eq!(found[..5], ["c", "d", "a", "b", "z00"]);
}

#[test]
fn search_matches_titles_only_without_an_issue_prefix() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![numbered("i1", "Alpha", json!(7), 5.0)]))
        .unwrap();
    assert!(search_ids(&store, "rum-7").is_empty());
    assert_eq!(search_ids(&store, "alpha"), ["i1"]);

    store.apply_batch(&upserts(vec![workspace("")])).unwrap();
    assert!(search_ids(&store, "-7").is_empty());
    assert_eq!(search_ids(&store, "alpha"), ["i1"]);
}

#[test]
fn profiles_use_separate_files() {
    let a = profile_file_name("https://one.convex.cloud", "user-1", "ws-1");
    let again = profile_file_name("https://one.convex.cloud", "user-1", "ws-1");
    let other_workspace = profile_file_name("https://one.convex.cloud", "user-1", "ws-2");
    let other_user = profile_file_name("https://one.convex.cloud", "user-2", "ws-1");
    let other_deployment = profile_file_name("https://two.convex.cloud", "user-1", "ws-1");
    assert_eq!(a, again);
    assert_eq!(a.len(), 32 + ".db".len());
    assert!(a.ends_with(".db"));
    assert!(a[..32].chars().all(|c| c.is_ascii_hexdigit()));
    assert_ne!(a, other_workspace);
    assert_ne!(a, other_user);
    assert_ne!(a, other_deployment);
    // The separator keeps `("ab", "c")` apart from `("a", "bc")`.
    assert_ne!(
        profile_file_name("u", "ab", "c"),
        profile_file_name("u", "a", "bc")
    );

    let dir = temp_dir();
    let mut first = ReplicaStore::open(&dir.join(&a)).unwrap();
    let second = ReplicaStore::open(&dir.join(&other_workspace)).unwrap();
    first
        .apply_batch(&upserts(vec![issue("i1", "team:A", "Only here", 1.0)]))
        .unwrap();
    assert!(second.get_row("issues", "i1").unwrap().is_none());
    assert!(search_ids(&second, "only").is_empty());
}

#[test]
fn replicas_refuse_a_key_that_is_not_open() {
    let dir = temp_dir();
    let replicas = Replicas::default();
    let err = replicas.with("missing", |_| Ok(())).unwrap_err();
    assert_eq!(err.to_string(), "Replica is not open");

    let key = replicas.open("k1", &dir.join("one.db")).unwrap();
    assert_eq!(key, "k1");
    replicas
        .with("k1", |s| {
            s.apply_batch(&upserts(vec![issue("i1", "ws", "Kept", 1.0)]))
        })
        .unwrap();
    // Opening the same key again reuses the connection: the path is not even looked at.
    replicas.open("k1", &dir.join("never-created.db")).unwrap();
    assert!(!dir.join("never-created.db").exists());
    assert!(replicas
        .with("k1", |s| s.get_row("issues", "i1"))
        .unwrap()
        .is_some());
    // Opening another key replaces it: the first key is no longer open.
    replicas.open("k2", &dir.join("two.db")).unwrap();
    assert!(matches!(
        replicas.with("k1", |_| Ok(())),
        Err(ReplicaError::NotOpen)
    ));
    // Closing a key that is not the open one changes nothing.
    replicas.close("k1");
    assert!(replicas.with("k2", |_| Ok(())).is_ok());
    replicas.close("k2");
    assert!(matches!(
        replicas.with("k2", |_| Ok(())),
        Err(ReplicaError::NotOpen)
    ));
    // The first profile's data is still on disk.
    let reopened = ReplicaStore::open(&dir.join("one.db")).unwrap();
    assert!(reopened.get_row("issues", "i1").unwrap().is_some());
}

#[test]
fn refuses_a_newer_schema() {
    let path = temp_dir().join("newer.db");
    let store = ReplicaStore::open(&path).unwrap();
    store
        .conn
        .execute_batch("PRAGMA user_version = 99")
        .unwrap();
    drop(store);
    let err = ReplicaStore::open(&path).err().expect("must refuse");
    assert!(matches!(err, ReplicaError::NewerSchema));
    assert_eq!(err.to_string(), "Replica was written by a newer version");
    // Nothing ran: the version is untouched.
    let conn = rusqlite::Connection::open(&path).unwrap();
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(version, 99);
}

#[test]
fn enqueue_with_optimistic_row_is_atomic() {
    let mut store = open();
    // An optimistic row whose JSON is invalid stores neither side.
    let bad = LocalRowDto {
        data_json: "{".into(),
        ..issue("i1", "team:A", "Draft", 1.0)
    };
    assert!(store
        .enqueue(&item("o1", "team:A", 1.0), Some(&bad))
        .is_err());
    assert!(store.list_outbox().unwrap().is_empty());
    assert!(store.get_row("issues", "i1").unwrap().is_none());

    // A duplicate operation id leaves no optimistic row.
    store.enqueue(&item("o1", "team:A", 1.0), None).unwrap();
    assert!(store
        .enqueue(
            &item("o1", "team:A", 2.0),
            Some(&issue("i2", "team:A", "Second", 1.0))
        )
        .is_err());
    assert!(store.get_row("issues", "i2").unwrap().is_none());
    assert!(search_ids(&store, "second").is_empty());
    assert_eq!(store.list_outbox().unwrap().len(), 1);

    // The happy path stores both, and the optimistic issue is searchable.
    store
        .enqueue(
            &item("o3", "team:A", 3.0),
            Some(&issue("i3", "team:A", "Third draft", 1.0)),
        )
        .unwrap();
    assert_eq!(store.list_outbox().unwrap().len(), 2);
    assert_eq!(search_ids(&store, "third"), ["i3"]);
}

#[test]
fn enqueue_writes_every_row_of_a_batch_item_or_none() {
    let mut store = open();
    let rows = [
        issue("i1", "team:A", "First", 1.0),
        issue("i2", "team:A", "Second", 1.0),
    ];
    store.enqueue(&item("o1", "team:A", 1.0), &rows).unwrap();
    assert!(store.get_row("issues", "i1").unwrap().is_some());
    assert!(store.get_row("issues", "i2").unwrap().is_some());

    let bad = LocalRowDto {
        data_json: "{".into(),
        ..issue("i4", "team:A", "Bad", 1.0)
    };
    let rows = [issue("i3", "team:A", "Third", 1.0), bad];
    assert!(store.enqueue(&item("o2", "team:A", 2.0), &rows).is_err());
    assert!(store.get_row("issues", "i3").unwrap().is_none());
    assert_eq!(store.list_outbox().unwrap().len(), 1);
}

#[test]
fn outbox_lists_in_created_at_order_and_rejects_an_item() {
    let mut store = open();
    store.enqueue(&item("late", "ws", 30.0), None).unwrap();
    store.enqueue(&item("early", "ws", 10.0), None).unwrap();
    store.enqueue(&item("mid", "ws", 20.0), None).unwrap();
    let order: Vec<_> = store
        .list_outbox()
        .unwrap()
        .into_iter()
        .map(|i| i.operation_id)
        .collect();
    assert_eq!(order, ["early", "mid", "late"]);

    let queued = item("mid", "ws", 20.0);
    store
        .reject(&queued, "VALIDATION", "Title is required", 99)
        .unwrap();
    assert_eq!(store.list_outbox().unwrap().len(), 2);
    let rejected = store.list_rejected().unwrap();
    assert_eq!(rejected.len(), 1);
    assert_eq!(rejected[0].code, "VALIDATION");
    assert_eq!(rejected[0].rejected_at, 99.0);
    assert_eq!(rejected[0].args_json, queued.args_json);
    store.dismiss_rejected("mid").unwrap();
    assert!(store.list_rejected().unwrap().is_empty());
    store.remove_outbox("early").unwrap();
    assert_eq!(store.list_outbox().unwrap().len(), 1);
}

#[test]
fn bump_attempts_counts() {
    let mut store = open();
    store.enqueue(&item("o1", "ws", 1.0), None).unwrap();
    store.enqueue(&item("o2", "ws", 2.0), None).unwrap();
    assert_eq!(store.bump_attempts("o1").unwrap(), 1);
    assert_eq!(store.bump_attempts("o1").unwrap(), 2);
    assert_eq!(store.bump_attempts("o2").unwrap(), 1);
    let queue = store.list_outbox().unwrap();
    assert_eq!(queue[0].attempts, 2.0);
    assert_eq!(queue[1].attempts, 1.0);
    assert!(store.bump_attempts("missing").is_err());
}

#[test]
fn list_rows_plans_use_the_scope_index_without_a_temp_b_tree() {
    let store = open();
    let plan = |sql: &str, binds: &[&str]| -> Vec<String> {
        let mut stmt = store
            .conn
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap();
        let rows = stmt
            .query_map(rusqlite::params_from_iter(binds.iter().copied()), |r| {
                r.get::<_, String>(3)
            })
            .unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    let scoped = plan(super::store::LIST_ROWS_SCOPED_SQL, &["issues", "team:A"]);
    assert!(
        scoped.iter().any(|detail| detail.contains("rows_scope")),
        "scoped list_rows must use rows_scope: {scoped:?}"
    );
    assert!(
        !scoped.iter().any(|detail| detail.contains("TEMP B-TREE")),
        "scoped list_rows must not sort into a temp B-tree: {scoped:?}"
    );
    let unscoped = plan(super::store::LIST_ROWS_UNSCOPED_SQL, &["issues"]);
    assert!(
        unscoped
            .iter()
            .any(|detail| detail.contains("sqlite_autoindex_rows_1")),
        "unscoped list_rows must use the rows primary key: {unscoped:?}"
    );
    assert!(
        !unscoped.iter().any(|detail| detail.contains("TEMP B-TREE")),
        "unscoped list_rows must not sort into a temp B-tree: {unscoped:?}"
    );
}

#[test]
fn issue_body_upserts_do_not_write_issue_search_and_title_updates_stay() {
    let mut store = open();
    // The body arrives before its issue: nothing is indexed and no search row is created.
    store
        .apply_batch(&upserts(vec![
            body("i1", "team:A", doc("hello   world")),
            body("i2", "team:A", doc("other body")),
        ]))
        .unwrap();
    assert!(fts_row(&store, "i1").is_none());
    assert_eq!(count(&store, "issue_search"), 0);
    assert_eq!(count(&store, "issue_search_ids"), 0);
    assert!(search_ids(&store, "hello").is_empty());

    // The issue fills the title; the body stays out of `issue_search.body`, matching the web.
    store
        .apply_batch(&upserts(vec![issue("i1", "team:B", "Alpha Café", 1.0)]))
        .unwrap();
    assert_eq!(
        fts_row(&store, "i1").unwrap(),
        ("alpha cafe".into(), "".into(), "team:B".into())
    );
    assert_eq!(search_ids(&store, "alpha"), ["i1"]);
    assert!(search_ids(&store, "hello").is_empty());

    // A new title replaces the title and keeps the body column empty.
    store
        .apply_batch(&upserts(vec![issue("i1", "team:B", "Beta", 2.0)]))
        .unwrap();
    assert_eq!(
        fts_row(&store, "i1").unwrap(),
        ("beta".into(), "".into(), "team:B".into())
    );
    assert!(search_ids(&store, "alpha").is_empty());

    // Deleting the body leaves the issue findable by title.
    store
        .apply_batch(&LocalBatchDto {
            deletes: vec![RowKeyDto {
                table: "bodies".into(),
                id: "i1".into(),
            }],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        fts_row(&store, "i1").unwrap(),
        ("beta".into(), "".into(), "team:B".into())
    );
    assert_eq!(search_ids(&store, "beta"), ["i1"]);

    // Deleting the issue deletes its search row.
    store
        .apply_batch(&LocalBatchDto {
            deletes: vec![RowKeyDto {
                table: "issues".into(),
                id: "i1".into(),
            }],
            ..Default::default()
        })
        .unwrap();
    assert!(fts_row(&store, "i1").is_none());
    assert_eq!(count(&store, "issue_search"), 0);
    assert_eq!(count(&store, "issue_search_ids"), 0);
}

#[test]
fn deleting_a_body_clears_legacy_issue_search_text_on_upgraded_files() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            issue("titled", "team:A", "Legacy title", 1.0),
            body("titled", "team:A", doc("detail")),
            body("orphan", "team:A", doc("detail")),
        ]))
        .unwrap();
    // Simulate a v6 file upgraded from a build that indexed issue bodies: a titled row and an
    // empty-title orphan, both carrying legacy `issue_search.body` text.
    store
        .conn
        .execute_batch(
            "UPDATE issue_search SET body = 'legacy needle' WHERE id = 'titled';
             INSERT INTO issue_search_ids (id) VALUES ('orphan');
             INSERT INTO issue_search (rowid, id, scope_key, title, body)
             SELECT rowid, 'orphan', 'team:A', '', 'orphan needle'
             FROM issue_search_ids WHERE id = 'orphan';",
        )
        .unwrap();
    assert_eq!(
        fts_row(&store, "titled"),
        Some((
            "legacy title".into(),
            "legacy needle".into(),
            "team:A".into()
        ))
    );
    assert_eq!(
        fts_row(&store, "orphan"),
        Some(("".into(), "orphan needle".into(), "team:A".into()))
    );

    store
        .apply_batch(&LocalBatchDto {
            deletes: vec![
                RowKeyDto {
                    table: "bodies".into(),
                    id: "titled".into(),
                },
                RowKeyDto {
                    table: "bodies".into(),
                    id: "orphan".into(),
                },
            ],
            ..Default::default()
        })
        .unwrap();

    // The titled issue keeps its title with an empty body; the orphan is gone from both tables.
    assert_eq!(
        fts_row(&store, "titled"),
        Some(("legacy title".into(), "".into(), "team:A".into()))
    );
    assert_eq!(search_ids(&store, "legacy"), ["titled"]);
    assert!(fts_row(&store, "orphan").is_none());
    assert_eq!(count(&store, "issue_search"), 1);
    assert_eq!(count(&store, "issue_search_ids"), 1);
    let orphan_ids: i64 = store
        .conn
        .query_row(
            "SELECT COUNT(*) FROM issue_search_ids WHERE id = 'orphan'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(orphan_ids, 0);
}

#[test]
fn note_body_upserts_still_feed_search_notes_while_issue_bodies_stay_out() {
    let mut store = open();
    store
        .apply_batch(&LocalBatchDto {
            upserts: vec![
                note_row("n1", "user:m1", "Note one", "short", 1.0),
                note_row("n2", "user:m1", "Note two", "short", 1.0),
                issue("i1", "team:A", "Issue one", 1.0),
            ],
            ..Default::default()
        })
        .unwrap();
    store
        .apply_batch(&upserts(vec![
            body("n1", "user:m1", doc("notewordneedle")),
            body("i1", "team:A", doc("issuewordneedle")),
        ]))
        .unwrap();
    assert_eq!(note_ids(&store, "notewordneedle"), ["n1"]);
    assert!(search_ids(&store, "issuewordneedle").is_empty());
    let issue_body: String = store
        .conn
        .query_row("SELECT body FROM issue_search WHERE id = 'i1'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(issue_body, "");
    let note_body: String = store
        .conn
        .query_row("SELECT body FROM note_search WHERE id = 'n1'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(note_body, "notewordneedle");

    // Deleting the note body clears only its search body; deleting the issue body touches nothing.
    store
        .apply_batch(&LocalBatchDto {
            deletes: vec![
                RowKeyDto {
                    table: "bodies".into(),
                    id: "n1".into(),
                },
                RowKeyDto {
                    table: "bodies".into(),
                    id: "i1".into(),
                },
            ],
            ..Default::default()
        })
        .unwrap();
    assert!(note_ids(&store, "notewordneedle").is_empty());
    assert_eq!(note_ids(&store, "note one"), ["n1"]);
    assert_eq!(fts_row(&store, "i1").unwrap().1, "");
    assert_eq!(search_ids(&store, "issue one"), ["i1"]);
    assert_eq!(count(&store, "note_search"), 2);
    assert_eq!(count(&store, "issue_search"), 1);
}

#[test]
fn a_title_that_is_missing_or_not_text_is_not_searchable() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            row("issues", "n1", "ws", json!({ "updatedAt": 1 })),
            row("issues", "n2", "ws", json!({ "title": 42 })),
            row("issues", "n3", "ws", json!({ "title": null })),
        ]))
        .unwrap();
    assert_eq!(fts_row(&store, "n1").unwrap().0, "");
    assert_eq!(fts_row(&store, "n2").unwrap().0, "");
    assert_eq!(fts_row(&store, "n3").unwrap().0, "");
    assert!(search_ids(&store, "42").is_empty());
}

#[test]
fn search_folds_e_acute_and_n_tilde() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            issue("c1", "team:A", "Café", 3.0),
            issue("c2", "team:A", "Año", 2.0),
            issue("c3", "team:A", "Cafe", 1.0),
        ]))
        .unwrap();
    assert_eq!(search_ids(&store, "cafe"), ["c1", "c3"]);
    assert_eq!(search_ids(&store, "café"), ["c1", "c3"]);
    assert_eq!(search_ids(&store, "CAF"), ["c1", "c3"]);
    assert_eq!(search_ids(&store, "ano"), ["c2"]);
    assert_eq!(search_ids(&store, "año"), ["c2"]);
    assert!(search_ids(&store, "afe").is_empty());
}

#[test]
fn fold_title_matches_the_fixture() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../packages/domain/src/sync/__tests__/titleWords.fixture.json"
    ))
    .unwrap();
    let inputs = fixture["inputs"].as_array().unwrap();
    let expected = fixture["expected"].as_array().unwrap();
    assert_eq!(inputs.len(), expected.len());
    assert!(!inputs.is_empty());
    for (input, want) in inputs.iter().zip(expected) {
        let want: Vec<String> = want
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w.as_str().unwrap().to_string())
            .collect();
        assert_eq!(super::store::fold_title(input.as_str().unwrap()), want);
    }
    assert!(super::store::fold_title("  -- !! ").is_empty());
}

#[test]
fn move_updates_search_scope() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![issue("i1", "team:A", "Portable", 1.0)]))
        .unwrap();
    store
        .apply_batch(&upserts(vec![issue("i1", "team:B", "Portable", 2.0)]))
        .unwrap();
    assert_eq!(fts_row(&store, "i1").unwrap().2, "team:B");
    store.purge_scope("team:A", 1).unwrap();
    assert_eq!(search_ids(&store, "portable"), ["i1"]);
    assert!(store.get_row("issues", "i1").unwrap().is_some());
    store.purge_scope("team:B", 2).unwrap();
    assert!(search_ids(&store, "portable").is_empty());
}

#[test]
fn child_heads_hydration_and_cursors_round_trip() {
    let mut store = open();
    let head = |root: &str, child: &str, rev: f64| ChildHeadDto {
        root_id: root.into(),
        child: child.into(),
        head_rev: rev,
        scope_key: "team:A".into(),
    };
    store
        .apply_batch(&LocalBatchDto {
            child_heads: vec![head("i1", "body", 4.0), head("i1", "comments", 6.0)],
            hydrate: vec![RootRefDto {
                root_kind: "issue".into(),
                root_id: "h1".into(),
                scope_key: "team:A".into(),
            }],
            cursor: cursor("team:A", 4.0),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(store.get_child_head("i1", "body").unwrap(), Some(4));
    assert_eq!(store.get_child_head("i1", "comments").unwrap(), Some(6));
    assert_eq!(store.get_child_head("i2", "body").unwrap(), None);
    // The newest write wins.
    store
        .apply_batch(&LocalBatchDto {
            child_heads: vec![head("i1", "body", 9.0)],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(store.get_child_head("i1", "body").unwrap(), Some(9));
    // A batch that deletes and sets heads of one root keeps the set.
    store
        .apply_batch(&LocalBatchDto {
            child_heads: vec![head("i1", "body", 11.0)],
            child_head_deletes: vec!["i1".into()],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(store.get_child_head("i1", "body").unwrap(), Some(11));
    assert_eq!(store.get_child_head("i1", "comments").unwrap(), None);
    // Hydrated entries leave the pending list.
    store
        .apply_batch(&LocalBatchDto {
            hydrated: vec![RootKeyDto {
                root_kind: "issue".into(),
                root_id: "h1".into(),
            }],
            cursor: cursor("team:A", 5.0),
            ..Default::default()
        })
        .unwrap();
    assert!(store.list_pending_hydration().unwrap().is_empty());
    assert_eq!(store.get_cursors().unwrap()[0].seq, 5.0);
}

#[test]
fn access_state_and_row_filters() {
    let mut store = open();
    assert!(store.get_access_state().unwrap().is_none());
    store
        .set_access_state(&AccessStateDto {
            access_version: 3.0,
            scopes: vec!["ws".into(), "team:A".into()],
        })
        .unwrap();
    store
        .set_access_state(&AccessStateDto {
            access_version: 4.0,
            scopes: vec!["ws".into()],
        })
        .unwrap();
    let state = store.get_access_state().unwrap().unwrap();
    assert_eq!(state.access_version, 4.0);
    assert_eq!(state.scopes, ["ws"]);

    store
        .apply_batch(&upserts(vec![
            issue("i1", "team:A", "One", 1.0),
            issue("i2", "team:B", "Two", 1.0),
        ]))
        .unwrap();
    assert_eq!(store.list_rows("issues", None).unwrap().len(), 2);
    assert_eq!(
        ids(store.list_rows("issues", Some("team:B")).unwrap()),
        ["i2"]
    );
    let fetched = store.get_row("issues", "i1").unwrap().unwrap();
    assert_eq!(fetched.scope_key, "team:A");
    assert_eq!(fetched.rev, 1.0);
    let data: serde_json::Value = serde_json::from_str(&fetched.data_json).unwrap();
    assert_eq!(data["title"], "One");
}

#[test]
fn clear_empties_every_table_and_keeps_the_store_usable() {
    let mut store = open();
    store
        .set_access_state(&AccessStateDto {
            access_version: 1.0,
            scopes: vec!["ws".into()],
        })
        .unwrap();
    store
        .apply_batch(&LocalBatchDto {
            upserts: vec![
                issue("i1", "ws", "Cleared", 1.0),
                body("i1", "ws", doc("text")),
            ],
            cursor: cursor("ws", 1.0),
            hydrate: vec![RootRefDto {
                root_kind: "issue".into(),
                root_id: "x".into(),
                scope_key: "ws".into(),
            }],
            child_heads: vec![ChildHeadDto {
                root_id: "i1".into(),
                child: "body".into(),
                head_rev: 1.0,
                scope_key: "ws".into(),
            }],
            ..Default::default()
        })
        .unwrap();
    store.enqueue(&item("o1", "ws", 1.0), None).unwrap();
    let rejected = item("o2", "ws", 2.0);
    store.enqueue(&rejected, None).unwrap();
    store.reject(&rejected, "VALIDATION", "no", 1).unwrap();
    store
        .put_offline_draft(&draft("d1", "ws", 2.0, 5.0))
        .unwrap();

    store.clear().unwrap();

    for table in [
        "rows",
        "sync_cursors",
        "access_state",
        "outbox",
        "rejected_outbox",
        "pending_hydration",
        "child_heads",
        "issue_search",
        "issue_search_ids",
        "doc_search",
        "doc_search_ids",
        "offline_doc_drafts",
    ] {
        assert_eq!(count(&store, table), 0, "{table} must be empty");
    }
    assert!(search_ids(&store, "cleared").is_empty());
    // The connection stays usable.
    store
        .apply_batch(&upserts(vec![issue("i2", "ws", "After clear", 1.0)]))
        .unwrap();
    assert_eq!(search_ids(&store, "after"), ["i2"]);
}

#[test]
fn plain_text_reads_a_recording_block_title_and_lines() {
    let document = json!({ "type": "doc", "content": [
        { "type": "recordingBlock", "attrs": { "title": "Standup", "lines": [
            { "speaker": "me", "text": "ship it", "offsetMs": 0 },
            { "speaker": "Lucia", "text": "agreed", "offsetMs": 1000 },
        ] } },
        { "type": "paragraph", "content": [{ "type": "text", "text": "after" }] },
    ] });
    assert_eq!(plain_text(&document), "Standup ship it Lucia agreed after");
}

#[test]
fn plain_text_walks_blocks_and_hard_breaks() {
    let document = json!({
        "type": "doc",
        "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "Hello" }] },
            { "type": "paragraph", "content": [
                { "type": "text", "text": "a", "marks": [{ "type": "bold" }] },
                { "type": "hardBreak" },
                { "type": "text", "text": "b" }
            ] },
            { "type": "bulletList", "content": [
                { "type": "listItem", "content": [
                    { "type": "paragraph", "content": [{ "type": "text", "text": "item   one" }] }
                ] }
            ] }
        ]
    });
    assert_eq!(plain_text(&document), "Hello a b item one");
    assert_eq!(plain_text(&json!({ "type": "doc" })), "");
    assert_eq!(plain_text(&json!(null)), "");
}

#[test]
fn a_title_that_is_an_object_or_array_is_not_searchable() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            row(
                "issues",
                "n1",
                "ws",
                json!({ "title": ["alpha"], "updatedAt": 1 }),
            ),
            row(
                "issues",
                "n2",
                "ws",
                json!({ "title": { "x": "alpha" }, "updatedAt": 1 }),
            ),
            row(
                "issues",
                "n3",
                "ws",
                json!({ "title": true, "updatedAt": 1 }),
            ),
        ]))
        .unwrap();
    for id in ["n1", "n2", "n3"] {
        assert_eq!(
            fts_row(&store, id).unwrap().0,
            "",
            "{id} must index no title"
        );
    }
    assert!(search_ids(&store, "alpha").is_empty());
    assert!(search_ids(&store, "true").is_empty());
}

#[test]
fn non_text_titles_and_excerpts_fold_to_empty_for_docs_notes_and_issues() {
    let mut store = open();
    for (n, title) in [
        json!(42),
        json!(true),
        json!(["alpha"]),
        json!({ "x": "alpha" }),
        json!(null),
    ]
    .into_iter()
    .enumerate()
    {
        let doc_id = format!("d{n}");
        let note_id = format!("n{n}");
        let issue_id = format!("i{n}");
        store
            .apply_batch(&upserts(vec![
                row(
                    "docs",
                    &doc_id,
                    "team:A",
                    json!({ "title": title, "updatedAt": 1 }),
                ),
                row(
                    "notes",
                    &note_id,
                    "user:m1",
                    json!({ "title": title, "excerpt": title, "updatedAt": 1 }),
                ),
                row(
                    "issues",
                    &issue_id,
                    "team:A",
                    json!({ "title": title, "updatedAt": 1 }),
                ),
            ]))
            .unwrap();
        let doc_title: String = store
            .conn
            .query_row(
                "SELECT title FROM doc_search WHERE id = ?1",
                [&doc_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(doc_title, "", "{doc_id} must index no title");
        let (note_title, note_excerpt): (String, String) = store
            .conn
            .query_row(
                "SELECT title, excerpt FROM note_search WHERE id = ?1",
                [&note_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            (note_title.as_str(), note_excerpt.as_str()),
            ("", ""),
            "{note_id} must index no title or excerpt"
        );
        assert_eq!(
            fts_row(&store, &issue_id).unwrap().0,
            "",
            "{issue_id} must index no title"
        );
    }
    // Missing fields index empty too.
    store
        .apply_batch(&upserts(vec![
            row("docs", "d-missing", "team:A", json!({ "updatedAt": 1 })),
            row("notes", "n-missing", "user:m1", json!({ "updatedAt": 1 })),
        ]))
        .unwrap();
    let doc_title: String = store
        .conn
        .query_row(
            "SELECT title FROM doc_search WHERE id = 'd-missing'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(doc_title, "");
    let (note_title, note_excerpt): (String, String) = store
        .conn
        .query_row(
            "SELECT title, excerpt FROM note_search WHERE id = 'n-missing'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((note_title.as_str(), note_excerpt.as_str()), ("", ""));
    assert!(doc_ids(&store, "alpha").is_empty());
    assert!(note_ids(&store, "alpha").is_empty());
    assert!(search_ids(&store, "42").is_empty());
    assert!(doc_ids(&store, "42").is_empty());
    assert!(note_ids(&store, "42").is_empty());
}

#[test]
fn duplicate_json_fields_keep_the_first_title_and_excerpt() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            LocalRowDto {
                data_json: r#"{"title":"alpha","title":"beta","updatedAt":1}"#.to_string(),
                ..issue("i-dup", "team:A", "unused", 1.0)
            },
            LocalRowDto {
                data_json: r#"{"title":"good","excerpt":"first","excerpt":"second","updatedAt":1}"#
                    .to_string(),
                ..note_row("n-dup", "user:m1", "unused", "unused", 1.0)
            },
            LocalRowDto {
                data_json: r#"{"title":42,"title":"alpha","updatedAt":1}"#.to_string(),
                ..issue("i-first-non-string", "team:A", "unused", 1.0)
            },
        ]))
        .unwrap();
    assert_eq!(
        fts_row(&store, "i-dup").unwrap().0,
        "alpha",
        "a duplicate title keeps the first value, as SQLite's json_extract does"
    );
    assert_eq!(search_ids(&store, "alpha"), ["i-dup"]);
    assert!(search_ids(&store, "beta").is_empty());
    let (title, excerpt): (String, String) = store
        .conn
        .query_row(
            "SELECT title, excerpt FROM note_search WHERE id = 'n-dup'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((title.as_str(), excerpt.as_str()), ("good", "first"));
    assert_eq!(note_ids(&store, "first"), ["n-dup"]);
    assert!(note_ids(&store, "second").is_empty());
    assert_eq!(fts_row(&store, "i-first-non-string").unwrap().0, "");
}

#[test]
fn body_upserts_reject_a_root_id_that_differs_from_the_row_id() {
    let mut store = open();
    let mismatched = |id: &str| LocalRowDto {
        data_json: json!({
            "rootId": "other",
            "rev": 1,
            "headRev": 1,
            "schemaVersion": 1,
            "content": doc("hidden legacy body"),
        })
        .to_string(),
        ..body(id, "team:A", json!({}))
    };
    let err = store
        .apply_batch(&upserts(vec![
            issue("i1", "team:A", "Alpha", 1.0),
            mismatched("b-bad"),
        ]))
        .expect_err("a mismatched body rootId must be rejected");
    assert!(
        matches!(err, ReplicaError::Invalid(message) if message == "A body row's rootId must match its id")
    );
    assert!(store.get_row("issues", "i1").unwrap().is_none());
    assert!(store.get_row("bodies", "b-bad").unwrap().is_none());
    assert_eq!(count(&store, "issue_search"), 0);

    let err = store
        .enqueue(
            &item("o-bad", "team:A", 1.0),
            Some(&mismatched("b-enqueue")),
        )
        .expect_err("enqueue must reject a mismatched body rootId");
    assert!(
        matches!(err, ReplicaError::Invalid(message) if message == "A body row's rootId must match its id")
    );
    assert!(store.list_outbox().unwrap().is_empty());
    assert!(store.get_row("bodies", "b-enqueue").unwrap().is_none());

    store
        .apply_batch(&upserts(vec![
            body("b-match", "team:A", doc("matching")),
            LocalRowDto {
                data_json: json!({ "content": doc("omitted") }).to_string(),
                ..body("b-omitted", "team:A", json!({}))
            },
        ]))
        .unwrap();
    assert!(store.get_row("bodies", "b-match").unwrap().is_some());
    assert!(store.get_row("bodies", "b-omitted").unwrap().is_some());
}

#[test]
fn non_object_row_json_indexes_no_search_fields() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            LocalRowDto {
                data_json: json!(["alpha", "beta"]).to_string(),
                ..issue("i-array", "team:A", "unused", 1.0)
            },
            LocalRowDto {
                data_json: json!(["alpha"]).to_string(),
                ..doc_row("d-array", "team:A", "unused", 1.0)
            },
            LocalRowDto {
                data_json: json!(["alpha", "beta"]).to_string(),
                ..note_row("n-array", "user:m1", "unused", "unused", 1.0)
            },
            LocalRowDto {
                data_json: "null".to_string(),
                ..issue("i-null", "team:A", "unused", 1.0)
            },
        ]))
        .unwrap();
    assert_eq!(fts_row(&store, "i-array").unwrap().0, "");
    assert_eq!(fts_row(&store, "i-null").unwrap().0, "");
    let doc_title: String = store
        .conn
        .query_row(
            "SELECT title FROM doc_search WHERE id = 'd-array'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(doc_title, "");
    let (note_title, note_excerpt): (String, String) = store
        .conn
        .query_row(
            "SELECT title, excerpt FROM note_search WHERE id = 'n-array'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((note_title.as_str(), note_excerpt.as_str()), ("", ""));
    assert!(search_ids(&store, "alpha").is_empty());
    assert!(doc_ids(&store, "alpha").is_empty());
    assert!(note_ids(&store, "alpha").is_empty());
}

#[test]
fn search_orders_a_missing_or_non_numeric_updated_at_as_zero() {
    let mut store = open();
    let data = |extra: serde_json::Value| {
        let mut base = json!({ "title": "Task" });
        base.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        base
    };
    store
        .apply_batch(&upserts(vec![
            row("issues", "d", "ws", data(json!({ "updatedAt": 5 }))),
            row("issues", "c", "ws", data(json!({ "updatedAt": "zzz" }))),
            row("issues", "b", "ws", data(json!({ "updatedAt": 0 }))),
            row("issues", "a", "ws", data(json!({}))),
        ]))
        .unwrap();
    // The in-memory store sorts anything that is not a number as 0, then by id.
    assert_eq!(search_ids(&store, "task"), ["d", "a", "b", "c"]);
}

#[test]
fn rejected_items_keep_their_attempts() {
    let mut store = open();
    store.enqueue(&item("o1", "ws", 1.0), None).unwrap();
    for _ in 0..3 {
        store.bump_attempts("o1").unwrap();
    }
    let counted = OutboxItemDto {
        attempts: 3.0,
        ..item("o1", "ws", 1.0)
    };
    store.reject(&counted, "INTERNAL", "boom", 100).unwrap();

    store.enqueue(&item("o2", "team:A", 2.0), None).unwrap();
    store.bump_attempts("o2").unwrap();
    store.purge_scope("team:A", 200).unwrap();

    let attempts: Vec<_> = store
        .list_rejected()
        .unwrap()
        .into_iter()
        .map(|i| (i.operation_id, i.attempts))
        .collect();
    assert_eq!(attempts, [("o1".to_string(), 3.0), ("o2".to_string(), 1.0)]);
}

#[test]
fn a_newer_schema_file_is_refused_before_any_pragma_changes_it() {
    let path = temp_dir().join("newer-delete-mode.db");
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        let mode: String = conn
            .pragma_update_and_check(None, "journal_mode", "DELETE", |r| r.get(0))
            .unwrap();
        assert_eq!(mode, "delete");
        conn.pragma_update(None, "user_version", 99).unwrap();
    }
    let err = ReplicaStore::open(&path).err().expect("must refuse");
    assert!(matches!(err, ReplicaError::NewerSchema));
    let conn = rusqlite::Connection::open(&path).unwrap();
    let mode: String = conn
        .pragma_query_value(None, "journal_mode", |r| r.get(0))
        .unwrap();
    assert_eq!(
        mode, "delete",
        "the refused file must keep its journal mode"
    );
}

// ---- typed errors and the busy timeout --------------------------------------------------------

fn sqlite_failure(code: std::ffi::c_int) -> ReplicaError {
    ReplicaError::Db(rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(code),
        None,
    ))
}

#[test]
fn open_sets_a_five_second_busy_timeout() {
    let store = open();
    let ms: i64 = store
        .conn
        .pragma_query_value(None, "busy_timeout", |r| r.get(0))
        .unwrap();
    assert_eq!(ms, 5_000);
}

#[test]
fn replica_errors_map_to_typed_codes() {
    use rusqlite::ffi;
    let code = |e: ReplicaError| serde_json::to_value(ReplicaErrorDto::from(e)).unwrap();
    let is = |value: serde_json::Value, expected: &str| value["code"] == expected;

    assert!(is(code(ReplicaError::NotOpen), "NOT_OPEN"));
    assert!(is(code(ReplicaError::NewerSchema), "NEWER_SCHEMA"));
    assert!(is(code(sqlite_failure(ffi::SQLITE_BUSY)), "BUSY"));
    assert!(is(code(sqlite_failure(ffi::SQLITE_LOCKED)), "BUSY"));
    assert!(is(code(sqlite_failure(ffi::SQLITE_FULL)), "FULL"));
    assert!(is(code(sqlite_failure(ffi::SQLITE_CORRUPT)), "CORRUPT"));
    assert!(is(code(sqlite_failure(ffi::SQLITE_NOTADB)), "CORRUPT"));
    assert!(is(code(sqlite_failure(ffi::SQLITE_IOERR)), "IO"));
    assert!(is(code(sqlite_failure(ffi::SQLITE_CANTOPEN)), "IO"));
    assert!(is(code(sqlite_failure(ffi::SQLITE_CONSTRAINT)), "DB"));
    assert!(is(
        code(ReplicaError::Db(rusqlite::Error::QueryReturnedNoRows)),
        "DB"
    ));
    assert!(is(code(ReplicaError::Invalid("bad".into())), "INVALID"));
    assert!(is(
        code(ReplicaError::Io(std::io::Error::other("disk"))),
        "IO"
    ));
    let json_error = serde_json::from_str::<serde_json::Value>("{").unwrap_err();
    assert!(is(code(ReplicaError::Json(json_error)), "JSON"));
}

#[test]
fn a_typed_error_carries_its_message() {
    let dto = ReplicaErrorDto::from(ReplicaError::NewerSchema);
    assert_eq!(
        serde_json::to_value(&dto).unwrap(),
        json!({ "code": "NEWER_SCHEMA", "message": "Replica was written by a newer version" })
    );
    assert_eq!(
        ReplicaErrorDto::from(ReplicaError::Invalid("rev too big".into())),
        ReplicaErrorDto::Invalid {
            message: "rev too big".into()
        }
    );
}

// ---- doc_search (Layer 7.2, migration step 2) ----------------------------------------------

fn doc_ids(store: &ReplicaStore, text: &str) -> Vec<String> {
    ids(store.search_docs(text).unwrap())
}

#[test]
fn doc_search_matches_title_prefixes_and_never_returns_issues() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            doc_row("d1", "team:A", "Café guide", 5.0),
            doc_row("d2", "team:A", "Release checklist", 6.0),
            issue("i1", "team:A", "Café issue", 7.0),
        ]))
        .unwrap();
    assert_eq!(doc_ids(&store, "cafe"), ["d1"]);
    assert_eq!(doc_ids(&store, "rel chec"), ["d2"]);
    assert!(doc_ids(&store, "afe").is_empty());
    assert!(doc_ids(&store, "   ").is_empty());
    assert_eq!(search_ids(&store, "cafe"), ["i1"]);
}

#[test]
fn doc_search_skips_archived_docs_and_follows_rename_and_delete() {
    let mut store = open();
    let archived = row(
        "docs",
        "d2",
        "team:A",
        json!({ "id": "d2", "title": "Alpha old", "archivedAt": 3 }),
    );
    store
        .apply_batch(&upserts(vec![
            doc_row("d1", "team:A", "Alpha", 1.0),
            archived,
        ]))
        .unwrap();
    assert_eq!(doc_ids(&store, "alpha"), ["d1"]);
    store
        .apply_batch(&upserts(vec![doc_row("d1", "team:A", "Beta", 2.0)]))
        .unwrap();
    assert!(doc_ids(&store, "alpha").is_empty());
    assert_eq!(doc_ids(&store, "beta"), ["d1"]);
    assert_eq!(count(&store, "doc_search_ids"), 2);
    store
        .apply_batch(&LocalBatchDto {
            deletes: vec![RowKeyDto {
                table: "docs".into(),
                id: "d1".into(),
            }],
            ..Default::default()
        })
        .unwrap();
    assert!(doc_ids(&store, "beta").is_empty());
    assert_eq!(count(&store, "doc_search_ids"), 1);
}

#[test]
fn purge_scope_drops_the_doc_search_rows_of_the_scope_only() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            doc_row("d1", "team:A", "Shared plan", 1.0),
            doc_row("d2", "ws", "Shared plan", 1.0),
        ]))
        .unwrap();
    store.purge_scope("team:A", 1).unwrap();
    assert_eq!(doc_ids(&store, "shared"), ["d2"]);
    assert_eq!(count(&store, "doc_search"), 1);
    assert_eq!(count(&store, "doc_search_ids"), 1);
}

#[test]
fn a_v1_file_upgrades_to_v2_in_place_and_keeps_its_rows() {
    let path = temp_dir().join("v1.db");
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/domain/src/sync/replica-v1.sql"
        ))
        .unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        conn.execute(
            "INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('issues', 'i1', 'ws', 1, '{\"id\":\"i1\",\"title\":\"Kept\"}')",
            [],
        )
        .unwrap();
        // A doc Layer 7.1 already synced: the v2 step must index it.
        conn.execute(
            "INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('docs', 'd0', 'ws', 1, '{\"id\":\"d0\",\"title\":\"Café Handbook\"}')",
            [],
        )
        .unwrap();
    }
    let mut store = ReplicaStore::open(&path).unwrap();
    let version: i64 = store
        .conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(version, 6);
    assert!(store.get_row("issues", "i1").unwrap().is_some());
    assert_eq!(doc_ids(&store, "cafe hand"), ["d0"]);
    store
        .apply_batch(&upserts(vec![doc_row("d1", "ws", "After upgrade", 1.0)]))
        .unwrap();
    assert_eq!(doc_ids(&store, "after"), ["d1"]);
}

fn draft(doc_id: &str, scope: &str, base_rev: f64, updated_at: f64) -> OfflineDraftDto {
    OfflineDraftDto {
        doc_id: doc_id.into(),
        scope_key: scope.into(),
        base_body_rev: base_rev,
        base_content_json: doc("base").to_string(),
        draft_content_json: doc("mine").to_string(),
        updated_at,
    }
}

#[test]
fn offline_drafts_round_trip_list_by_scope_and_delete() {
    let mut store = open();
    assert_eq!(store.get_offline_draft("d1").unwrap(), None);
    store
        .put_offline_draft(&draft("d1", "ws", 2.0, 20.0))
        .unwrap();
    store
        .put_offline_draft(&draft("d2", "team:A", 1.0, 10.0))
        .unwrap();
    assert_eq!(
        store.get_offline_draft("d1").unwrap(),
        Some(draft("d1", "ws", 2.0, 20.0))
    );
    let ids = |d: Vec<OfflineDraftDto>| d.into_iter().map(|d| d.doc_id).collect::<Vec<_>>();
    assert_eq!(ids(store.list_offline_drafts(None).unwrap()), ["d2", "d1"]);
    assert_eq!(
        ids(store.list_offline_drafts(Some("team:A")).unwrap()),
        ["d2"]
    );
    store.delete_offline_draft("d1").unwrap();
    store.delete_offline_draft("missing").unwrap();
    assert_eq!(store.get_offline_draft("d1").unwrap(), None);
}

#[test]
fn a_second_put_keeps_the_base_and_replaces_the_draft() {
    let mut store = open();
    store
        .put_offline_draft(&draft("d1", "ws", 2.0, 20.0))
        .unwrap();
    let mut later = draft("d1", "other", 9.0, 30.0);
    later.base_content_json = doc("other base").to_string();
    later.draft_content_json = doc("later").to_string();
    store.put_offline_draft(&later).unwrap();
    let kept = store.get_offline_draft("d1").unwrap().unwrap();
    assert_eq!(kept.scope_key, "ws");
    assert_eq!(kept.base_body_rev, 2.0);
    assert_eq!(kept.base_content_json, doc("base").to_string());
    assert_eq!(kept.draft_content_json, doc("later").to_string());
    assert_eq!(kept.updated_at, 30.0);
}

#[test]
fn a_rebase_replaces_only_the_base_of_a_draft() {
    let mut store = open();
    store
        .put_offline_draft(&draft("d1", "ws", 2.0, 20.0))
        .unwrap();
    let base = doc("published").to_string();
    store.rebase_offline_draft("d1", &base).unwrap();
    store.rebase_offline_draft("missing", &base).unwrap();
    assert!(store.rebase_offline_draft("d1", "{not json").is_err());
    let mut expected = draft("d1", "ws", 2.0, 20.0);
    expected.base_content_json = base;
    assert_eq!(store.get_offline_draft("d1").unwrap(), Some(expected));
    assert_eq!(store.get_offline_draft("missing").unwrap(), None);
}

#[test]
fn purge_scope_keeps_offline_drafts() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![doc_row("d1", "ws", "Doc", 1.0)]))
        .unwrap();
    store
        .put_offline_draft(&draft("d1", "ws", 1.0, 5.0))
        .unwrap();
    store.purge_scope("ws", 9).unwrap();
    assert!(store.get_row("docs", "d1").unwrap().is_none());
    assert!(store.get_offline_draft("d1").unwrap().is_some());
}

#[test]
fn offline_drafts_reject_invalid_json_and_fractional_numbers() {
    let mut store = open();
    let mut bad = draft("d1", "ws", 1.0, 5.0);
    bad.draft_content_json = "{not json".into();
    assert!(store.put_offline_draft(&bad).is_err());
    assert!(store
        .put_offline_draft(&draft("d1", "ws", 1.5, 5.0))
        .is_err());
    assert_eq!(store.get_offline_draft("d1").unwrap(), None);
}

#[test]
fn a_v2_file_upgrades_to_v3_and_keeps_its_rows() {
    let path = temp_dir().join("v2.db");
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        for sql in [
            include_str!("../../../../../packages/domain/src/sync/replica-v1.sql"),
            include_str!("../../../../../packages/domain/src/sync/replica-v2.sql"),
        ] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 2).unwrap();
        conn.execute(
            "INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('issues', 'i1', 'ws', 1, '{\"id\":\"i1\",\"title\":\"Kept\"}')",
            [],
        )
        .unwrap();
    }
    let mut store = ReplicaStore::open(&path).unwrap();
    let version: i64 = store
        .conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(version, 6);
    assert!(store.get_row("issues", "i1").unwrap().is_some());
    store
        .put_offline_draft(&draft("d1", "ws", 1.0, 5.0))
        .unwrap();
    assert!(store.get_offline_draft("d1").unwrap().is_some());
}

fn entry(doc_id: &str, scope: &str, rel_path: &str) -> super::manifest::MirrorEntryDto {
    super::manifest::MirrorEntryDto {
        doc_id: doc_id.into(),
        scope_key: scope.into(),
        rel_path: rel_path.into(),
        synced_body_rev: 3.0,
        synced_content_hash: "c".repeat(64),
        last_file_hash: "f".repeat(64),
        last_synced_at: 10.0,
    }
}

#[test]
fn a_fresh_file_has_the_mirror_manifest_and_the_note_tables_at_version_6() {
    let store = open();
    let version: i64 = store
        .conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(version, 6);
    assert!(store.list_mirror_entries(None).unwrap().is_empty());
}

#[test]
fn the_manifest_keeps_one_entry_per_doc_and_replaces_it_on_a_second_put() {
    let mut store = open();
    store
        .put_mirror_entry(&entry("d1", "ws:w", "workspace/DOC-1-a.md"))
        .unwrap();
    let mut moved = entry("d1", "ws:w", "workspace/Guides/DOC-1-a.md");
    moved.synced_body_rev = 5.0;
    store.put_mirror_entry(&moved).unwrap();
    let all = store.list_mirror_entries(None).unwrap();
    assert_eq!(all, vec![moved]);
}

#[test]
fn two_docs_cannot_share_one_file() {
    let mut store = open();
    store
        .put_mirror_entry(&entry("d1", "ws:w", "workspace/DOC-1-a.md"))
        .unwrap();
    assert!(store
        .put_mirror_entry(&entry("d2", "ws:w", "workspace/DOC-1-a.md"))
        .is_err());
}

#[test]
fn the_manifest_lists_by_scope_and_a_purge_removes_only_that_scope() {
    let mut store = open();
    store
        .put_mirror_entry(&entry("d1", "team:t1", "teams/t1/DOC-1-a.md"))
        .unwrap();
    store
        .put_mirror_entry(&entry("d2", "team:t2", "teams/t2/DOC-2-b.md"))
        .unwrap();
    assert_eq!(store.list_mirror_entries(Some("team:t1")).unwrap().len(), 1);
    store.purge_scope("team:t1", 1).unwrap();
    let left = store.list_mirror_entries(None).unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].doc_id, "d2");
}

#[test]
fn a_purged_scope_cannot_get_its_manifest_row_back_from_a_pass_that_was_running() {
    let mut store = open();
    store
        .set_access_state(&super::dto::AccessStateDto {
            access_version: 1.0,
            scopes: vec!["team:t1".into(), "team:t2".into()],
        })
        .unwrap();
    store
        .put_mirror_entry(&entry("d1", "team:t1", "teams/t1/DOC-1-a.md"))
        .unwrap();
    store.purge_scope("team:t1", 1).unwrap();
    let err = store
        .put_mirror_entry(&entry("d1", "team:t1", "teams/t1/DOC-1-a.md"))
        .unwrap_err();
    assert!(err.to_string().contains("no longer warm"));
    assert!(store.list_mirror_entries(None).unwrap().is_empty());
    // A scope the member still holds is untouched.
    store
        .put_mirror_entry(&entry("d2", "team:t2", "teams/t2/DOC-2-b.md"))
        .unwrap();
    assert_eq!(
        store.get_access_state().unwrap().unwrap().scopes,
        vec!["team:t2".to_string()]
    );
}

#[test]
fn clear_empties_the_manifest_and_a_bad_number_is_refused() {
    let mut store = open();
    store
        .put_mirror_entry(&entry("d1", "ws:w", "workspace/DOC-1-a.md"))
        .unwrap();
    store.clear().unwrap();
    assert!(store.list_mirror_entries(None).unwrap().is_empty());
    let mut bad = entry("d1", "ws:w", "workspace/DOC-1-a.md");
    bad.synced_body_rev = -1.0;
    assert!(store.put_mirror_entry(&bad).is_err());
}

#[test]
fn a_v3_file_upgrades_to_v4_in_place() {
    let path = temp_dir().join("v3.db");
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        for sql in [
            include_str!("../../../../../packages/domain/src/sync/replica-v1.sql"),
            include_str!("../../../../../packages/domain/src/sync/replica-v2.sql"),
            include_str!("../../../../../packages/domain/src/sync/replica-v3.sql"),
        ] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 3).unwrap();
    }
    let mut store = ReplicaStore::open(&path).unwrap();
    store
        .put_mirror_entry(&entry("d1", "ws:w", "workspace/DOC-1-a.md"))
        .unwrap();
    assert_eq!(store.list_mirror_entries(None).unwrap().len(), 1);
}

// ---- notes (Quick Notes Layer 1, migration step 5) ------------------------------------------

fn note_row(id: &str, scope: &str, title: &str, excerpt: &str, updated_at: f64) -> LocalRowDto {
    row(
        "notes",
        id,
        scope,
        json!({ "id": id, "scopeKey": scope, "title": title, "excerpt": excerpt, "updatedAt": updated_at }),
    )
}

fn note_ids(store: &ReplicaStore, text: &str) -> Vec<String> {
    ids(store.search_notes(text).unwrap())
}

fn note_draft(note_id: &str, scope: &str, base_rev: f64, updated_at: f64) -> OfflineNoteDraftDto {
    OfflineNoteDraftDto {
        note_id: note_id.into(),
        scope_key: scope.into(),
        base_body_rev: base_rev,
        base_content_json: doc("base").to_string(),
        draft_content_json: doc("mine").to_string(),
        updated_at,
    }
}

#[test]
fn a_v4_file_upgrades_to_v5_in_place_and_keeps_its_data() {
    let path = temp_dir().join("v4.db");
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        for sql in [
            include_str!("../../../../../packages/domain/src/sync/replica-v1.sql"),
            include_str!("../../../../../packages/domain/src/sync/replica-v2.sql"),
            include_str!("../../../../../packages/domain/src/sync/replica-v3.sql"),
            include_str!("../../../../../packages/domain/src/sync/replica-v4.sql"),
        ] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 4).unwrap();
        conn.execute(
            "INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('docs', 'd1', 'ws', 1, '{\"id\":\"d1\",\"title\":\"Kept\"}')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO offline_doc_drafts VALUES ('d1', 'ws', 1, '{}', '{}', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO mirror_manifest VALUES ('d1', 'ws', 'workspace/DOC-1-a.md', 1, 'h', 'f', 1)",
            [],
        )
        .unwrap();
    }
    let mut store = ReplicaStore::open(&path).unwrap();
    let version: i64 = store
        .conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(version, 6);
    assert!(store.get_row("docs", "d1").unwrap().is_some());
    assert!(store.get_offline_draft("d1").unwrap().is_some());
    assert_eq!(store.list_mirror_entries(None).unwrap().len(), 1);
    assert!(store.list_offline_note_drafts(None).unwrap().is_empty());
    store
        .apply_batch(&upserts(vec![note_row(
            "n1",
            "user:m1",
            "After upgrade",
            "",
            1.0,
        )]))
        .unwrap();
    assert_eq!(note_ids(&store, "after"), ["n1"]);
    let audio: i64 = store
        .conn
        .query_row("SELECT count(*) FROM local_note_audio", [], |r| r.get(0))
        .unwrap();
    assert_eq!(audio, 0);
}

#[test]
fn a_file_from_a_newer_build_than_this_one_is_still_refused() {
    let path = temp_dir().join("v7.db");
    let store = ReplicaStore::open(&path).unwrap();
    store.conn.execute_batch("PRAGMA user_version = 7").unwrap();
    drop(store);
    let err = ReplicaStore::open(&path).err().expect("must refuse");
    assert!(matches!(err, ReplicaError::NewerSchema));
}

#[test]
fn note_search_matches_title_and_excerpt_prefixes_with_diacritics_folded() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            note_row("n1", "user:m1", "Café standup", "Ship the notes layer", 5.0),
            note_row("n2", "user:m1", "", "Reunión semanal con diseño", 6.0),
            doc_row("d1", "team:A", "Café guide", 7.0),
            issue("i1", "team:A", "Café issue", 8.0),
        ]))
        .unwrap();
    assert_eq!(note_ids(&store, "cafe"), ["n1"]);
    assert_eq!(note_ids(&store, "ship lay"), ["n1"]);
    assert_eq!(note_ids(&store, "reunion"), ["n2"]);
    assert!(note_ids(&store, "afe").is_empty());
    assert!(note_ids(&store, "   ").is_empty());
    assert_eq!(doc_ids(&store, "cafe"), ["d1"]);
}

#[test]
fn note_search_skips_archived_notes_and_follows_edit_and_delete() {
    let mut store = open();
    let archived = row(
        "notes",
        "n2",
        "user:m1",
        json!({ "id": "n2", "title": "Alpha old", "excerpt": "x", "archivedAt": 3 }),
    );
    store
        .apply_batch(&upserts(vec![
            note_row("n1", "user:m1", "Alpha", "first", 1.0),
            archived,
        ]))
        .unwrap();
    assert_eq!(note_ids(&store, "alpha"), ["n1"]);
    store
        .apply_batch(&upserts(vec![note_row(
            "n1", "user:m1", "Beta", "second", 2.0,
        )]))
        .unwrap();
    assert!(note_ids(&store, "alpha").is_empty());
    assert!(note_ids(&store, "first").is_empty());
    assert_eq!(note_ids(&store, "second"), ["n1"]);
    assert_eq!(count(&store, "note_search_ids"), 2);
    store
        .apply_batch(&LocalBatchDto {
            deletes: vec![RowKeyDto {
                table: "notes".into(),
                id: "n1".into(),
            }],
            ..Default::default()
        })
        .unwrap();
    assert!(note_ids(&store, "beta").is_empty());
    assert_eq!(count(&store, "note_search_ids"), 1);
}

#[test]
fn a_v5_file_upgrades_to_v6_and_backfills_note_bodies() {
    let path = temp_dir().join("v5.db");
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        for sql in [
            include_str!("../../../../../packages/domain/src/sync/replica-v1.sql"),
            include_str!("../../../../../packages/domain/src/sync/replica-v2.sql"),
            include_str!("../../../../../packages/domain/src/sync/replica-v3.sql"),
            include_str!("../../../../../packages/domain/src/sync/replica-v4.sql"),
            include_str!("../../../../../packages/domain/src/sync/replica-v5.sql"),
        ] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 5).unwrap();
        let note = note_row("n1", "user:m1", "Upgrade note", "short", 1.0);
        let long = format!("{}needle", "filler ".repeat(40));
        let cached = body(
            "n1",
            "user:m1",
            json!({
                "type": "doc",
                "content": [
                    {
                        "type": "paragraph",
                        "content": [
                            { "type": "text", "text": long },
                            { "type": "text", "text": "body", "marks": [{ "type": "bold" }] }
                        ]
                    },
                    {
                        "type": "paragraph",
                        "content": [
                            { "type": "text", "text": "line" },
                            { "type": "hardBreak" },
                            { "type": "text", "text": "two" }
                        ]
                    }
                ]
            }),
        );
        conn.execute(
            "INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('notes', ?1, ?2, 1, ?3)",
            rusqlite::params![note.id, note.scope_key, note.data_json],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('bodies', ?1, ?2, 1, ?3)",
            rusqlite::params![cached.id, cached.scope_key, cached.data_json],
        )
        .unwrap();
    }
    let store = ReplicaStore::open(&path).unwrap();
    let version: i64 = store
        .conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(version, 6);
    assert_eq!(note_ids(&store, "upgrade"), ["n1"]);
    // Adjacent formatted inline text joins like the runtime extractor; blocks and hard breaks separate.
    assert_eq!(note_ids(&store, "needlebody"), ["n1"]);
    assert_eq!(note_ids(&store, "line two"), ["n1"]);
}

#[test]
fn note_search_matches_cached_body_text_past_the_excerpt_limit() {
    let mut store = open();
    let long = format!("{}needleword", "filler ".repeat(40));
    store
        .apply_batch(&upserts(vec![
            note_row("n1", "user:m1", "Short title", "short excerpt", 1.0),
            body("n1", "user:m1", doc(&long)),
        ]))
        .unwrap();
    assert!(long.len() > 240);
    assert_eq!(note_ids(&store, "needleword"), ["n1"]);
    // A metadata edit keeps the cached body searchable.
    store
        .apply_batch(&upserts(vec![note_row(
            "n1", "user:m1", "Renamed", "other", 2.0,
        )]))
        .unwrap();
    assert_eq!(note_ids(&store, "needleword"), ["n1"]);
    assert_eq!(note_ids(&store, "renamed"), ["n1"]);
    // Replacing the cached body reindexes it; deleting the body clears only the body text.
    let replacement = format!("{}replacementword", "x ".repeat(260));
    store
        .apply_batch(&upserts(vec![body("n1", "user:m1", doc(&replacement))]))
        .unwrap();
    assert!(note_ids(&store, "needleword").is_empty());
    assert_eq!(note_ids(&store, "replacementword"), ["n1"]);
    store
        .apply_batch(&LocalBatchDto {
            deletes: vec![RowKeyDto {
                table: "bodies".into(),
                id: "n1".into(),
            }],
            ..Default::default()
        })
        .unwrap();
    assert!(note_ids(&store, "replacementword").is_empty());
    assert_eq!(note_ids(&store, "renamed"), ["n1"]);
}

#[test]
fn offline_note_drafts_round_trip_list_by_scope_and_delete() {
    let mut store = open();
    assert_eq!(store.get_offline_note_draft("n1").unwrap(), None);
    store
        .put_offline_note_draft(&note_draft("n1", "user:m1", 2.0, 20.0))
        .unwrap();
    store
        .put_offline_note_draft(&note_draft("n2", "user:m2", 0.0, 10.0))
        .unwrap();
    assert_eq!(
        store.get_offline_note_draft("n1").unwrap(),
        Some(note_draft("n1", "user:m1", 2.0, 20.0))
    );
    let ids = |d: Vec<OfflineNoteDraftDto>| d.into_iter().map(|d| d.note_id).collect::<Vec<_>>();
    assert_eq!(
        ids(store.list_offline_note_drafts(None).unwrap()),
        ["n2", "n1"]
    );
    assert_eq!(
        ids(store.list_offline_note_drafts(Some("user:m2")).unwrap()),
        ["n2"]
    );
    // A note draft is never a doc draft.
    assert!(store.list_offline_drafts(None).unwrap().is_empty());
    store.delete_offline_note_draft("n1").unwrap();
    store.delete_offline_note_draft("missing").unwrap();
    assert_eq!(store.get_offline_note_draft("n1").unwrap(), None);
}

#[test]
fn a_second_note_put_keeps_the_base_and_replaces_the_draft() {
    let mut store = open();
    store
        .put_offline_note_draft(&note_draft("n1", "user:m1", 2.0, 20.0))
        .unwrap();
    let mut later = note_draft("n1", "other", 9.0, 30.0);
    later.base_content_json = doc("other base").to_string();
    later.draft_content_json = doc("later").to_string();
    store.put_offline_note_draft(&later).unwrap();
    let kept = store.get_offline_note_draft("n1").unwrap().unwrap();
    assert_eq!(kept.scope_key, "user:m1");
    assert_eq!(kept.base_body_rev, 2.0);
    assert_eq!(kept.base_content_json, doc("base").to_string());
    assert_eq!(kept.draft_content_json, doc("later").to_string());
    assert_eq!(kept.updated_at, 30.0);
}

#[test]
fn a_note_rebase_replaces_only_the_base_of_a_draft() {
    let mut store = open();
    store
        .put_offline_note_draft(&note_draft("n1", "user:m1", 2.0, 20.0))
        .unwrap();
    let base = doc("published").to_string();
    store.rebase_offline_note_draft("n1", &base).unwrap();
    store.rebase_offline_note_draft("missing", &base).unwrap();
    assert!(store.rebase_offline_note_draft("n1", "{not json").is_err());
    let mut expected = note_draft("n1", "user:m1", 2.0, 20.0);
    expected.base_content_json = base;
    assert_eq!(store.get_offline_note_draft("n1").unwrap(), Some(expected));
    assert_eq!(store.get_offline_note_draft("missing").unwrap(), None);
}

#[test]
fn offline_note_drafts_reject_invalid_json_and_fractional_numbers() {
    let mut store = open();
    let mut bad = note_draft("n1", "user:m1", 1.0, 5.0);
    bad.draft_content_json = "{not json".into();
    assert!(store.put_offline_note_draft(&bad).is_err());
    assert!(store
        .put_offline_note_draft(&note_draft("n1", "user:m1", 1.5, 5.0))
        .is_err());
    assert_eq!(store.get_offline_note_draft("n1").unwrap(), None);
}

#[test]
fn purge_scope_keeps_note_drafts_and_clears_notes_and_their_search_rows() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![
            note_row("n1", "user:m1", "Shared plan", "", 1.0),
            note_row("n2", "user:m2", "Shared plan", "", 1.0),
        ]))
        .unwrap();
    store
        .put_offline_note_draft(&note_draft("n1", "user:m1", 0.0, 5.0))
        .unwrap();
    store
        .conn
        .execute(
            "INSERT INTO local_note_audio (audio_id, note_id, part_index, rel_path, channel_mode, duration_ms, bytes, created_at)
             VALUES ('a1', 'n1', 0, 'p/a1.ogg', 'mono', 1000, 10, 1)",
            [],
        )
        .unwrap();
    store.purge_scope("user:m1", 9).unwrap();
    assert!(store.get_row("notes", "n1").unwrap().is_none());
    assert_eq!(note_ids(&store, "shared"), ["n2"]);
    assert_eq!(count(&store, "note_search"), 1);
    assert_eq!(count(&store, "note_search_ids"), 1);
    assert!(store.get_offline_note_draft("n1").unwrap().is_some());
    // The private scope takes the recorded parts with it (its caller removes the files).
    assert_eq!(count(&store, "local_note_audio"), 0);
}

#[test]
fn clear_empties_the_note_tables() {
    let mut store = open();
    store
        .apply_batch(&upserts(vec![note_row("n1", "user:m1", "Plan", "", 1.0)]))
        .unwrap();
    store
        .put_offline_note_draft(&note_draft("n1", "user:m1", 0.0, 5.0))
        .unwrap();
    store.clear().unwrap();
    assert!(note_ids(&store, "plan").is_empty());
    assert!(store.list_offline_note_drafts(None).unwrap().is_empty());
    assert_eq!(count(&store, "note_search_ids"), 0);
}

fn head(root: &str, child: &str, scope: &str) -> ChildHeadDto {
    ChildHeadDto {
        root_id: root.into(),
        child: child.into(),
        head_rev: 1.0,
        scope_key: scope.into(),
    }
}

#[test]
fn count_queues_counts_both_lists_without_reading_them() {
    let mut store = open();
    let counts = |store: &ReplicaStore| {
        let c = store.count_queues().unwrap();
        (c.outbox, c.rejected)
    };
    assert_eq!(counts(&store), (0.0, 0.0));
    let first = item("o1", "team:A", 1.0);
    store.enqueue(&first, None).unwrap();
    store.enqueue(&item("o2", "team:A", 2.0), None).unwrap();
    store.enqueue(&item("o3", "team:B", 3.0), None).unwrap();
    assert_eq!(counts(&store), (3.0, 0.0));
    store.reject(&first, "VALIDATION", "No", 9).unwrap();
    assert_eq!(counts(&store), (2.0, 1.0));
    store.remove_outbox("o2").unwrap();
    assert_eq!(counts(&store), (1.0, 1.0));
    store.purge_scope("team:B", 10).unwrap();
    assert_eq!(counts(&store), (0.0, 2.0));
    store.dismiss_rejected("o1").unwrap();
    assert_eq!(counts(&store), (0.0, 1.0));
    // Always the lengths of the two lists.
    assert_eq!(store.list_outbox().unwrap().len(), 0);
    assert_eq!(store.list_rejected().unwrap().len(), 1);
    store.clear().unwrap();
    assert_eq!(counts(&store), (0.0, 0.0));
}

#[test]
fn bodies_to_prefetch_are_issues_with_a_head_and_no_body_newest_first() {
    let mut store = open();
    let issue_without_stamp = row(
        "issues",
        "j",
        "team:B",
        json!({ "id": "j", "scopeKey": "team:B", "title": "no stamp" }),
    );
    let issue_with_text_stamp = row(
        "issues",
        "i",
        "team:A",
        json!({ "id": "i", "scopeKey": "team:A", "title": "text stamp", "updatedAt": "99" }),
    );
    let archived = row(
        "issues",
        "h",
        "team:A",
        json!({ "id": "h", "scopeKey": "team:A", "title": "archived", "updatedAt": 70, "archivedAt": 71 }),
    );
    store
        .apply_batch(&LocalBatchDto {
            upserts: vec![
                issue("a", "team:A", "old", 5.0),
                issue("b", "team:A", "newest", 90.0),
                issue("c", "team:A", "tie one", 50.0),
                issue("d", "team:A", "tie two", 50.0),
                issue("e", "team:A", "stored body", 100.0),
                issue("f", "team:A", "no head", 99.0),
                issue("g", "team:A", "comments head only", 98.0),
                archived,
                issue_with_text_stamp,
                issue_without_stamp,
                doc_row("doc1", "team:A", "a doc", 1000.0),
                body("e", "team:A", json!({})),
            ],
            child_heads: vec![
                head("a", "body", "team:A"),
                head("b", "body", "team:A"),
                head("c", "body", "team:A"),
                head("d", "body", "team:A"),
                head("e", "body", "team:A"),
                head("g", "comments", "team:A"),
                head("h", "body", "team:A"),
                head("i", "body", "team:A"),
                head("j", "body", "team:B"),
                head("doc1", "body", "team:A"),
                head("ghost", "body", "team:A"),
            ],
            ..Default::default()
        })
        .unwrap();
    // `updatedAt` descending (a missing or non-numeric one counts as 0), then `id` ascending.
    assert_eq!(
        store.list_bodies_to_prefetch(20).unwrap(),
        ["b", "h", "c", "d", "a", "i", "j"]
    );
    assert_eq!(store.list_bodies_to_prefetch(3).unwrap(), ["b", "h", "c"]);
    assert!(store.list_bodies_to_prefetch(0).unwrap().is_empty());
}

#[test]
fn bodies_to_prefetch_follow_the_stored_body_the_head_and_a_purge() {
    let mut store = open();
    store
        .apply_batch(&LocalBatchDto {
            upserts: vec![
                issue("a", "team:A", "A", 2.0),
                issue("b", "team:A", "B", 1.0),
            ],
            child_heads: vec![head("a", "body", "team:A"), head("b", "body", "team:A")],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(store.list_bodies_to_prefetch(20).unwrap(), ["a", "b"]);
    store
        .apply_batch(&LocalBatchDto {
            upserts: vec![body("a", "team:A", json!({}))],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(store.list_bodies_to_prefetch(20).unwrap(), ["b"]);
    store
        .apply_batch(&LocalBatchDto {
            deletes: vec![RowKeyDto {
                table: "bodies".into(),
                id: "a".into(),
            }],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(store.list_bodies_to_prefetch(20).unwrap(), ["a", "b"]);
    store
        .apply_batch(&LocalBatchDto {
            child_head_deletes: vec!["a".into()],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(store.list_bodies_to_prefetch(20).unwrap(), ["b"]);
    store.purge_scope("team:A", 1).unwrap();
    assert!(store.list_bodies_to_prefetch(20).unwrap().is_empty());
}

// ---- WAL locking, durability and search-index parity ----------------------------------------

#[test]
fn a_note_and_its_body_in_one_batch_index_the_body_without_orphan_search_rows() {
    for checked in [false, true] {
        let mut store = open();
        let batch = upserts(vec![
            body("n1", "user:m1", doc("xylophone")),
            note_row("n1", "user:m1", "Standup", "", 1.0),
        ]);
        if checked {
            let token = store.get_rows(&[]).unwrap().token;
            assert!(store.apply_batch_checked(&batch, &token).unwrap().committed);
        } else {
            store.apply_batch(&batch).unwrap();
        }
        assert_eq!(note_ids(&store, "xylophone"), ["n1"]);
        assert_eq!(count(&store, "note_search"), 1);
        assert_eq!(count(&store, "note_search_ids"), 1);
        assert_eq!(count(&store, "issue_search"), 0);
        assert_eq!(count(&store, "issue_search_ids"), 0);

        store
            .apply_batch(&LocalBatchDto {
                deletes: vec![RowKeyDto {
                    table: "notes".into(),
                    id: "n1".into(),
                }],
                ..Default::default()
            })
            .unwrap();
        assert!(note_ids(&store, "xylophone").is_empty());
        assert_eq!(count(&store, "note_search"), 0);
        assert_eq!(count(&store, "note_search_ids"), 0);
    }
}

#[test]
fn an_orphan_issue_search_id_does_not_fail_re_upserting_the_issue() {
    let mut store = open();
    store
        .conn
        .execute("INSERT INTO issue_search_ids (id) VALUES ('i1')", [])
        .unwrap();
    store
        .apply_batch(&upserts(vec![issue("i1", "team:A", "Recovered", 1.0)]))
        .unwrap();
    assert_eq!(count(&store, "issue_search_ids"), 1);
    assert_eq!(count(&store, "issue_search"), 1);
    assert_eq!(fts_row(&store, "i1").unwrap().0, "recovered");
    assert_eq!(search_ids(&store, "recovered"), ["i1"]);
}

fn busy_senders() -> &'static Mutex<HashMap<std::thread::ThreadId, mpsc::Sender<()>>> {
    static SENDERS: OnceLock<Mutex<HashMap<std::thread::ThreadId, mpsc::Sender<()>>>> =
        OnceLock::new();
    SENDERS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// SQLite's busy handler on the contender connection: on the first retry it signals that the
/// operation really hit `SQLITE_BUSY` on the held lock, then backs off briefly and keeps waiting.
/// Returns `false` only after a bounded wait so a broken test fails instead of hanging.
fn busy_probe(retries: i32) -> bool {
    if retries == 0 {
        let thread = std::thread::current().id();
        let senders = busy_senders().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(sender) = senders.get(&thread) {
            let _ = sender.send(());
        }
    }
    if retries >= 400 {
        return false;
    }
    std::thread::sleep(std::time::Duration::from_millis(5));
    true
}

/// Registers the current thread's `SQLITE_BUSY` channel until the thread finishes.
struct BusyProbe {
    thread: std::thread::ThreadId,
}

impl BusyProbe {
    fn register(sender: mpsc::Sender<()>) -> Self {
        let thread = std::thread::current().id();
        busy_senders()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(thread, sender);
        Self { thread }
    }
}

impl Drop for BusyProbe {
    fn drop(&mut self) {
        busy_senders()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.thread);
    }
}

fn spawn_contender_waiting_for_busy<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> (
    mpsc::Receiver<()>,
    mpsc::Receiver<T>,
    std::thread::JoinHandle<()>,
) {
    let (hit_tx, hit_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    let handle = std::thread::spawn(move || {
        let _probe = BusyProbe::register(hit_tx);
        let outcome = work();
        done_tx.send(outcome).unwrap();
    });
    (hit_rx, done_rx, handle)
}

fn wait_for_busy(hit: mpsc::Receiver<()>, what: &str) {
    hit.recv_timeout(std::time::Duration::from_secs(5))
        .unwrap_or_else(|_| {
            panic!("{what}: the contender must actually hit SQLITE_BUSY on the held write lock")
        });
}

fn finish_contender<T>(done: mpsc::Receiver<T>, handle: std::thread::JoinHandle<()>) -> T {
    let outcome = done
        .recv_timeout(std::time::Duration::from_secs(5))
        .expect("the contender finishes after the lock is released");
    handle.join().expect("the contender thread finishes");
    outcome
}

fn held_empty_wal_writer(path: &Path) -> rusqlite::Connection {
    let writer = rusqlite::Connection::open(path).unwrap();
    writer
        .busy_timeout(std::time::Duration::from_secs(5))
        .unwrap();
    writer.pragma_update(None, "journal_mode", "WAL").unwrap();
    writer.execute("BEGIN IMMEDIATE", []).unwrap();
    writer
}

#[test]
fn apply_batch_waits_for_a_held_writer_lock_and_writes() {
    let path = temp_dir().join("apply-batch-contention.db");
    let holder = ReplicaStore::open(&path).unwrap();
    let mut contender = ReplicaStore::open(&path).unwrap();
    contender.conn.busy_handler(Some(busy_probe)).unwrap();
    holder.conn.execute("BEGIN IMMEDIATE", []).unwrap();
    holder
        .conn
        .execute(
            "INSERT INTO sync_cursors (scope_key, last_seq) VALUES ('held', 1)",
            [],
        )
        .unwrap();

    let (hit, done, handle) = spawn_contender_waiting_for_busy(move || {
        contender.apply_batch(&upserts(vec![issue("i1", "team:A", "Waited", 1.0)]))
    });
    wait_for_busy(hit, "apply_batch");
    holder.conn.execute("COMMIT", []).unwrap();
    finish_contender(done, handle).expect("apply_batch waits for the lock and writes");
    assert!(holder.get_row("issues", "i1").unwrap().is_some());
}

#[test]
fn enqueue_waits_for_a_held_writer_lock_and_writes() {
    let path = temp_dir().join("enqueue-contention.db");
    let holder = ReplicaStore::open(&path).unwrap();
    let mut contender = ReplicaStore::open(&path).unwrap();
    contender.conn.busy_handler(Some(busy_probe)).unwrap();
    holder.conn.execute("BEGIN IMMEDIATE", []).unwrap();
    holder
        .conn
        .execute(
            "INSERT INTO sync_cursors (scope_key, last_seq) VALUES ('held', 1)",
            [],
        )
        .unwrap();

    let (hit, done, handle) = spawn_contender_waiting_for_busy(move || {
        contender.enqueue(
            &item("o1", "team:A", 1.0),
            Some(&issue("i1", "team:A", "Queued", 1.0)),
        )
    });
    wait_for_busy(hit, "enqueue");
    holder.conn.execute("COMMIT", []).unwrap();
    finish_contender(done, handle).expect("enqueue waits for the lock and writes");
    assert_eq!(holder.list_outbox().unwrap().len(), 1);
    assert!(holder.get_row("issues", "i1").unwrap().is_some());
}

#[test]
fn migrate_waits_for_the_lock_and_skips_steps_another_connection_already_ran() {
    let path = temp_dir().join("migrate-race.db");
    let writer = held_empty_wal_writer(&path);
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    conn.busy_handler(Some(busy_probe)).unwrap();

    let (hit, done, handle) = spawn_contender_waiting_for_busy(move || {
        let result = super::schema::migrate(&mut conn);
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        (result, version)
    });
    wait_for_busy(hit, "migrate");
    for sql in super::schema::REPLICA_MIGRATIONS {
        writer.execute_batch(sql).unwrap();
    }
    writer
        .pragma_update(
            None,
            "user_version",
            super::schema::REPLICA_MIGRATIONS.len() as i64,
        )
        .unwrap();
    writer.execute("COMMIT", []).unwrap();

    let (result, version) = finish_contender(done, handle);
    result.expect("migrate waits and skips the steps the writer already ran");
    assert_eq!(version, super::schema::REPLICA_MIGRATIONS.len() as i64);
    let conn = rusqlite::Connection::open(&path).unwrap();
    let tables: i64 = conn
        .query_row(
            "SELECT count(*) FROM sqlite_master
             WHERE type = 'table' AND name IN ('rows', 'local_note_audio')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tables, 2);
}

#[test]
fn migrate_refuses_a_newer_schema_written_while_it_waits_for_the_lock() {
    let path = temp_dir().join("migrate-newer.db");
    let writer = held_empty_wal_writer(&path);
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    conn.busy_handler(Some(busy_probe)).unwrap();

    let (hit, done, handle) = spawn_contender_waiting_for_busy(move || {
        let result = super::schema::migrate(&mut conn);
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        (result, version)
    });
    wait_for_busy(hit, "migrate");
    let newer = super::schema::REPLICA_MIGRATIONS.len() as i64 + 1;
    writer.pragma_update(None, "user_version", newer).unwrap();
    writer.execute("COMMIT", []).unwrap();

    let (result, version) = finish_contender(done, handle);
    assert!(matches!(result, Err(ReplicaError::NewerSchema)));
    assert_eq!(version, newer, "the newer version is preserved");
    let persisted: i64 = writer
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(persisted, newer);
    let tables: i64 = writer
        .query_row(
            "SELECT count(*) FROM sqlite_master
             WHERE type = 'table' AND name IN ('rows', 'local_note_audio')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tables, 0, "no migration step ran on a newer file");
}

fn synchronous(store: &ReplicaStore) -> i64 {
    store
        .conn
        .pragma_query_value(None, "synchronous", |r| r.get(0))
        .unwrap()
}

#[test]
fn open_leaves_synchronous_normal_and_wal() {
    let store = open();
    assert_eq!(synchronous(&store), 1);
    let mode: String = store
        .conn
        .pragma_query_value(None, "journal_mode", |r| r.get(0))
        .unwrap();
    assert_eq!(mode, "wal");
}

#[test]
fn durable_tx_runs_at_full_and_restores_normal_on_success_error_and_unwind() {
    let mut store = open();
    assert_eq!(synchronous(&store), 1);

    let inside = store
        .with_durable_tx(|tx| {
            let sync: i64 = tx.pragma_query_value(None, "synchronous", |r| r.get(0))?;
            Ok(sync)
        })
        .unwrap();
    assert_eq!(inside, 2, "durable writes run with synchronous = FULL");
    assert_eq!(synchronous(&store), 1);
    assert!(!store.needs_normal_sync);

    let failed: Result<(), ReplicaError> =
        store.with_durable_tx(|_| Err(ReplicaError::Invalid("injected".into())));
    assert!(failed.is_err());
    assert_eq!(synchronous(&store), 1);
    assert!(!store.needs_normal_sync);

    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _: Result<(), ReplicaError> = store.with_durable_tx(|_| panic!("injected unwind"));
    }));
    assert!(panicked.is_err());
    assert_eq!(synchronous(&store), 1);
    assert!(!store.needs_normal_sync);
}

#[test]
fn a_pending_normal_sync_restore_is_completed_before_an_ordinary_write() {
    let mut store = open();
    assert_eq!(synchronous(&store), 1);
    // A connection left at FULL with the restore unconfirmed (a failed restore after a durable
    // write, or an unwind) must not serve an ordinary write at FULL.
    store
        .conn
        .pragma_update(None, "synchronous", "FULL")
        .unwrap();
    store.needs_normal_sync = true;
    store
        .apply_batch(&upserts(vec![issue(
            "i1",
            "team:A",
            "After pending restore",
            1.0,
        )]))
        .unwrap();
    assert_eq!(synchronous(&store), 1);
    assert!(!store.needs_normal_sync);
    assert!(store.get_row("issues", "i1").unwrap().is_some());
}

#[test]
fn a_failed_sync_restore_after_a_durable_commit_keeps_the_write_and_retries_on_the_next_write() {
    let mut store = open();
    assert_eq!(synchronous(&store), 1);
    store.fail_sync_restore = true;
    let committed: std::result::Result<i64, ReplicaError> = store.with_durable_tx(|_| Ok(7));
    assert_eq!(
        committed.unwrap(),
        7,
        "a committed durable write is reported as success even if the restore fails"
    );
    assert!(store.needs_normal_sync);
    assert_eq!(
        synchronous(&store),
        2,
        "the connection is still at FULL until the next write restores NORMAL"
    );
    // The next restore also fails: the ordinary write fails before beginning a transaction and
    // the pending restore stays observable.
    store.fail_sync_restore = true;
    assert!(store
        .apply_batch(&upserts(vec![issue("i1", "team:A", "Never written", 1.0)]))
        .is_err());
    assert!(store.needs_normal_sync);
    assert_eq!(synchronous(&store), 2);
    assert!(store.get_row("issues", "i1").unwrap().is_none());
    // The next restore succeeds before any write transaction starts.
    store
        .apply_batch(&upserts(vec![issue("i2", "team:A", "Written normal", 1.0)]))
        .unwrap();
    assert!(!store.needs_normal_sync);
    assert_eq!(synchronous(&store), 1);
    assert!(store.get_row("issues", "i2").unwrap().is_some());
}

#[test]
fn a_failed_sync_restore_after_a_failed_durable_write_returns_the_transaction_error() {
    let mut store = open();
    store.fail_sync_restore = true;
    let failed: std::result::Result<(), ReplicaError> =
        store.with_durable_tx(|_| Err(ReplicaError::NewerSchema));
    assert!(matches!(failed, Err(ReplicaError::NewerSchema)));
    assert!(store.needs_normal_sync);
    assert_eq!(synchronous(&store), 2);
}

#[test]
fn vital_offline_writes_restore_synchronous_normal_on_success_and_failure() {
    let mut store = open();
    assert_eq!(synchronous(&store), 1);

    store.enqueue(&item("o1", "user:m1", 1.0), None).unwrap();
    assert_eq!(synchronous(&store), 1);
    assert!(store.enqueue(&item("o1", "user:m1", 2.0), None).is_err());
    assert_eq!(synchronous(&store), 1);

    store
        .reject(&item("o1", "user:m1", 1.0), "VALIDATION", "no", 2)
        .unwrap();
    assert_eq!(synchronous(&store), 1);

    store
        .put_offline_draft(&draft("d1", "user:m1", 1.0, 5.0))
        .unwrap();
    assert_eq!(synchronous(&store), 1);
    let mut bad_draft = draft("d2", "user:m1", 1.0, 5.0);
    bad_draft.draft_content_json = "{not json".into();
    assert!(store.put_offline_draft(&bad_draft).is_err());
    assert_eq!(synchronous(&store), 1);

    store
        .put_offline_note_draft(&note_draft("n1", "user:m1", 1.0, 5.0))
        .unwrap();
    assert_eq!(synchronous(&store), 1);
    let mut bad_note = note_draft("n2", "user:m1", 1.0, 5.0);
    bad_note.draft_content_json = "{not json".into();
    assert!(store.put_offline_note_draft(&bad_note).is_err());
    assert_eq!(synchronous(&store), 1);
}

fn maintenance_scheduler() -> Arc<MaintenanceScheduler> {
    Arc::new(MaintenanceScheduler::new(Arc::new(|_| {}), DAILY))
}

fn open_tracked(
    replicas: &Replicas,
    scheduler: &Arc<MaintenanceScheduler>,
    key: &str,
    path: &Path,
) {
    let scheduler = Arc::clone(scheduler);
    replicas
        .open_with(key, path, |opened| scheduler.profile_opened(opened))
        .unwrap();
}

fn close_tracked(replicas: &Replicas, scheduler: &Arc<MaintenanceScheduler>, key: &str) {
    let scheduler = Arc::clone(scheduler);
    replicas.close_with(key, |closed| scheduler.profile_closed(closed));
}

#[test]
fn the_scheduler_tracks_opened_switched_and_closed_profiles() {
    let dir = temp_dir();
    let scheduler = maintenance_scheduler();
    let replicas = Replicas::default();
    assert_eq!(scheduler.tracked_profile(), None);

    open_tracked(&replicas, &scheduler, "a", &dir.join("a.db"));
    assert_eq!(scheduler.tracked_profile().as_deref(), Some("a"));

    // Opening B replaces A and notifies under the same replica lock.
    open_tracked(&replicas, &scheduler, "b", &dir.join("b.db"));
    assert_eq!(scheduler.tracked_profile().as_deref(), Some("b"));

    // Closing a stale key leaves B tracked; closing B clears it.
    close_tracked(&replicas, &scheduler, "a");
    assert_eq!(scheduler.tracked_profile().as_deref(), Some("b"));
    close_tracked(&replicas, &scheduler, "b");
    assert_eq!(scheduler.tracked_profile(), None);

    open_tracked(&replicas, &scheduler, "a", &dir.join("a.db"));
    assert_eq!(scheduler.tracked_profile().as_deref(), Some("a"));
    close_tracked(&replicas, &scheduler, "a");
    assert_eq!(scheduler.tracked_profile(), None);
    scheduler.shutdown();
}

#[test]
fn interleaved_open_close_keeps_the_scheduler_equal_to_the_replica_state() {
    let dir = temp_dir();
    let scheduler = maintenance_scheduler();
    let replicas = Arc::new(Replicas::default());
    let barrier = Arc::new(std::sync::Barrier::new(4));
    let mut handles = Vec::new();
    for worker in 0..4 {
        let scheduler = Arc::clone(&scheduler);
        let replicas = Arc::clone(&replicas);
        let barrier = Arc::clone(&barrier);
        let dir = dir.clone();
        handles.push(std::thread::spawn(move || {
            barrier.wait();
            for step in 0..8 {
                let key = ["a", "b", "c"][(worker + step) % 3];
                let path = dir.join(format!("{key}.db"));
                let sched = Arc::clone(&scheduler);
                let _ = replicas.open_with(key, &path, |opened| sched.profile_opened(opened));
                if (worker + step) % 2 == 0 {
                    let sched = Arc::clone(&scheduler);
                    replicas.close_with(key, |closed| sched.profile_closed(closed));
                }
            }
        }));
    }
    for handle in handles {
        handle.join().unwrap();
    }
    let final_open = replicas.with_open(|key, _| Ok(key.to_string())).ok();
    assert_eq!(scheduler.tracked_profile(), final_open);
    scheduler.shutdown();
}
