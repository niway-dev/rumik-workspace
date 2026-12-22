//! The replica's IPC types. They mirror the TypeScript `LocalStore` types: numbers
//! are `f64` (a plain `number` in TypeScript, exact up to 2^53) and JSON documents
//! travel as text, so the Rust side never needs a schema for a synced row.

use rusqlite::ErrorCode;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::ReplicaError;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalRowDto {
    pub table: String,
    pub id: String,
    pub scope_key: String,
    pub rev: f64,
    pub data_json: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RowKeyDto {
    pub table: String,
    pub id: String,
}

/// A root to fetch later (`hydrate`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RootRefDto {
    pub root_kind: String,
    pub root_id: String,
    pub scope_key: String,
}

/// A root whose hydration is done (`hydrated`) or still pending.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RootKeyDto {
    pub root_kind: String,
    pub root_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CursorDto {
    pub scope_key: String,
    pub seq: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChildHeadDto {
    pub root_id: String,
    pub child: String,
    pub head_rev: f64,
    pub scope_key: String,
}

/// One atomic write. Every list may be absent in TypeScript, so each defaults to empty.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalBatchDto {
    #[serde(default)]
    pub upserts: Vec<LocalRowDto>,
    #[serde(default)]
    pub deletes: Vec<RowKeyDto>,
    #[serde(default)]
    pub cursor: Option<CursorDto>,
    /// Cursors of several scopes, committed with `cursor` in the same transaction.
    #[serde(default)]
    pub cursors: Vec<CursorDto>,
    #[serde(default)]
    pub hydrate: Vec<RootRefDto>,
    #[serde(default)]
    pub hydrated: Vec<RootKeyDto>,
    #[serde(default)]
    pub child_heads: Vec<ChildHeadDto>,
    #[serde(default)]
    pub child_head_deletes: Vec<String>,
}

/// The rows `replica_get_rows` read, in the order of the keys, and the token of that moment.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GetRowsResultDto {
    pub rows: Vec<Option<LocalRowDto>>,
    pub token: String,
}

/// Whether `replica_apply_batch_checked` wrote the batch (`false`: the token was stale).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ApplyCheckResultDto {
    pub committed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OutboxItemDto {
    pub operation_id: String,
    #[serde(rename = "fn")]
    pub fn_name: String,
    pub args_json: String,
    pub scope_key: String,
    pub created_at: f64,
    pub attempts: f64,
}

/// How many items the outbox and the rejected list hold (`countQueues`). Counts are `f64`
/// like every other number the webview reads.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QueueCountsDto {
    pub outbox: f64,
    pub rejected: f64,
}

/// An outbox item the server refused or a purge removed. The fields are written out
/// instead of flattened so the generated TypeScript stays a plain object type.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RejectedItemDto {
    pub operation_id: String,
    #[serde(rename = "fn")]
    pub fn_name: String,
    pub args_json: String,
    pub scope_key: String,
    pub created_at: f64,
    pub attempts: f64,
    pub code: String,
    pub message: String,
    pub rejected_at: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccessStateDto {
    pub access_version: f64,
    pub scopes: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RowFilterDto {
    pub scope_key: Option<String>,
}

/// What a failed replica command sends the webview: a stable `code` to branch on and a
/// human `message`. SQLite failures the user can act on (a locked or full disk, a damaged
/// file) get their own code; every other database failure is `DB`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "code", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ReplicaErrorDto {
    NotOpen { message: String },
    NewerSchema { message: String },
    Busy { message: String },
    Full { message: String },
    Corrupt { message: String },
    Db { message: String },
    Io { message: String },
    Json { message: String },
    Invalid { message: String },
}

impl From<ReplicaError> for ReplicaErrorDto {
    fn from(error: ReplicaError) -> Self {
        let message = error.to_string();
        match error {
            ReplicaError::NotOpen => Self::NotOpen { message },
            ReplicaError::NewerSchema => Self::NewerSchema { message },
            ReplicaError::Db(rusqlite::Error::SqliteFailure(failure, _)) => match failure.code {
                ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => Self::Busy { message },
                ErrorCode::DiskFull => Self::Full { message },
                ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase => Self::Corrupt { message },
                ErrorCode::SystemIoFailure | ErrorCode::CannotOpen => Self::Io { message },
                _ => Self::Db { message },
            },
            ReplicaError::Db(_) => Self::Db { message },
            ReplicaError::Io(_) => Self::Io { message },
            ReplicaError::Json(_) => Self::Json { message },
            ReplicaError::Invalid(_) | ReplicaError::UnsafePath(_) => Self::Invalid { message },
        }
    }
}

/// A doc edited offline: the body it started from and the one the user is writing. The
/// two bodies travel as JSON text, like a synced row.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OfflineDraftDto {
    pub doc_id: String,
    pub scope_key: String,
    pub base_body_rev: f64,
    pub base_content_json: String,
    pub draft_content_json: String,
    pub updated_at: f64,
}

/// A note edited offline, the twin of [`OfflineDraftDto`]: the body it started from (`0` and an
/// empty document for a note created offline) and the one the user is writing, as JSON text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OfflineNoteDraftDto {
    pub note_id: String,
    pub scope_key: String,
    pub base_body_rev: f64,
    pub base_content_json: String,
    pub draft_content_json: String,
    pub updated_at: f64,
}
