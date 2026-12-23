use std::io::{Cursor, Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use super::*;
use crate::dictation::audio::test_support::{part_row, temp_dir};

const PROFILE: &str = "0123456789abcdef0123456789abcdef";
const OTHER_PROFILE: &str = "fedcba9876543210fedcba9876543210";

fn bytes(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i % 251) as u8).collect()
}

fn get(data: &[u8], range: Option<&str>) -> Reply {
    respond(
        "GET",
        range,
        &mut Cursor::new(data.to_vec()),
        data.len() as u64,
    )
}

/// Counts what was really read, to prove a response never loads more than its slice.
struct Counting {
    inner: Cursor<Vec<u8>>,
    read: Arc<Mutex<u64>>,
}

impl Read for Counting {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        *self.read.lock().unwrap() += n as u64;
        Ok(n)
    }
}

impl Seek for Counting {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        self.inner.seek(pos)
    }
}

#[test]
fn no_range_on_a_small_file_is_a_whole_200_with_the_playback_headers() {
    let data = bytes(1000);
    let reply = get(&data, None);
    assert_eq!(reply.status, 200);
    assert_eq!(reply.body, data);
    assert_eq!(reply.header("Content-Length"), Some("1000"));
    assert_eq!(reply.header("Content-Type"), Some("audio/ogg"));
    assert_eq!(reply.header("Accept-Ranges"), Some("bytes"));
    assert_eq!(reply.header("X-Content-Type-Options"), Some("nosniff"));
    assert_eq!(reply.header("Cache-Control"), Some("no-store"));
    assert_eq!(reply.header("Access-Control-Allow-Origin"), Some("*"));
    assert_eq!(reply.header("Content-Range"), None);
}

#[test]
fn head_has_the_headers_of_a_get_and_no_body() {
    let data = bytes(1000);
    let reads = Arc::new(Mutex::new(0));
    let mut file = Counting {
        inner: Cursor::new(data.clone()),
        read: Arc::clone(&reads),
    };
    let reply = respond("HEAD", Some("bytes=10-19"), &mut file, 1000);
    assert_eq!(reply.status, 206);
    assert!(reply.body.is_empty());
    assert_eq!(reply.header("Content-Length"), Some("10"));
    assert_eq!(reply.header("Content-Range"), Some("bytes 10-19/1000"));
    assert_eq!(*reads.lock().unwrap(), 0, "a HEAD reads nothing");
    let whole = respond("HEAD", None, &mut Cursor::new(data), 1000);
    assert_eq!((whole.status, whole.body.len()), (200, 0));
    assert_eq!(whole.header("Content-Length"), Some("1000"));
}

#[test]
fn only_get_head_and_cors_preflight_are_served_the_rest_get_405_with_allow() {
    for method in ["POST", "PUT", "DELETE", "PATCH", "get"] {
        let reply = respond(method, None, &mut Cursor::new(bytes(10)), 10);
        assert_eq!(reply.status, 405, "{method}");
        assert_eq!(reply.header("Allow"), Some("GET, HEAD"));
        assert!(reply.body.is_empty());
    }
}

#[test]
fn options_is_a_cors_preflight_without_a_body_or_part_lookup() {
    let reply = respond("OPTIONS", None, &mut Cursor::new(bytes(10)), 10);
    assert_eq!(reply.status, 204);
    assert!(reply.body.is_empty());
    assert_eq!(reply.header("Access-Control-Allow-Origin"), Some("*"));
    assert_eq!(
        reply.header("Access-Control-Allow-Methods"),
        Some("GET, HEAD")
    );
    assert_eq!(reply.header("Access-Control-Allow-Headers"), Some("Range"));
}

#[test]
fn an_empty_file_is_a_404_even_with_a_range() {
    assert_eq!(get(&[], None), not_found());
    assert_eq!(get(&[], Some("bytes=0-0")), not_found());
}

#[test]
fn a_closed_range_an_open_end_and_a_suffix_answer_206_with_exactly_those_bytes() {
    let data = bytes(1000);
    let r = get(&data, Some("bytes=10-19"));
    assert_eq!(r.status, 206);
    assert_eq!(r.body, &data[10..20]);
    assert_eq!(r.header("Content-Range"), Some("bytes 10-19/1000"));
    assert_eq!(r.header("Content-Length"), Some("10"));

    let r = get(&data, Some("bytes=990-"));
    assert_eq!((r.status, r.body.as_slice()), (206, &data[990..]));
    assert_eq!(r.header("Content-Range"), Some("bytes 990-999/1000"));

    let r = get(&data, Some("bytes=-5"));
    assert_eq!((r.status, r.body.as_slice()), (206, &data[995..]));
    assert_eq!(r.header("Content-Range"), Some("bytes 995-999/1000"));

    let r = get(&data, Some("bytes=-5000"));
    assert_eq!((r.status, r.body.len()), (206, 1000));
    assert_eq!(r.header("Content-Range"), Some("bytes 0-999/1000"));
}

#[test]
fn the_exact_end_and_off_by_one_ranges() {
    let data = bytes(1000);
    let last = get(&data, Some("bytes=999-999"));
    assert_eq!((last.status, last.body.as_slice()), (206, &data[999..]));
    let clamped = get(&data, Some("bytes=999-1000"));
    assert_eq!(clamped.header("Content-Range"), Some("bytes 999-999/1000"));
    let past = get(&data, Some("bytes=1000-1000"));
    assert_eq!(past.status, 416);
    assert_eq!(past.header("Content-Range"), Some("bytes */1000"));
    assert!(past.body.is_empty());
    assert_eq!(get(&data, Some("bytes=1000-")).status, 416);
    assert_eq!(get(&data, Some("bytes=999-")).status, 206);
    let first = get(&data, Some("bytes=0-0"));
    assert_eq!((first.status, first.body.as_slice()), (206, &data[..1]));
}

#[test]
fn a_zero_length_suffix_is_unsatisfiable() {
    let r = get(&bytes(10), Some("bytes=-0"));
    assert_eq!(r.status, 416);
    assert_eq!(r.header("Content-Range"), Some("bytes */10"));
}

#[test]
fn huge_numbers_neither_overflow_nor_panic() {
    let data = bytes(100);
    let r = get(&data, Some("bytes=0-99999999999999999999999999"));
    assert_eq!((r.status, r.body.len()), (206, 100));
    assert_eq!(
        get(&data, Some("bytes=99999999999999999999999999-")).status,
        416
    );
    assert_eq!(get(&data, Some("bytes=18446744073709551615-")).status, 416);
    let r = get(&data, Some("bytes=-99999999999999999999999999"));
    assert_eq!((r.status, r.body.len()), (206, 100));
    let r = get(&data, Some("bytes=5-18446744073709551615"));
    assert_eq!(r.header("Content-Range"), Some("bytes 5-99/100"));
}

#[test]
fn multi_range_and_malformed_headers_are_ignored() {
    let data = bytes(100);
    for header in [
        "bytes=0-1,5-6",
        "bytes=abc",
        "bytes=5-2",
        "bytes=",
        "bytes=-",
        "bytes=1-2-3",
        "bytes=a-b",
        "items=0-1",
        "0-1",
        "bytes=+1-2",
        "",
        "\u{e9}\u{e9}\u{e9}\u{e9}",
    ] {
        let r = get(&data, Some(header));
        assert_eq!((r.status, r.body.len()), (200, 100), "{header:?}");
        assert_eq!(r.header("Content-Range"), None);
    }
}

#[test]
fn a_range_never_returns_more_than_one_mib() {
    let data = bytes(3 * 1024 * 1024);
    let r = get(&data, Some("bytes=0-"));
    assert_eq!(r.status, 206);
    assert_eq!(r.body.len() as u64, MAX_RESPONSE_BYTES);
    assert_eq!(r.body, &data[..MAX_RESPONSE_BYTES as usize]);
    assert_eq!(r.header("Content-Range"), Some("bytes 0-1048575/3145728"));
    let r = get(&data, Some("bytes=100-3000000"));
    assert_eq!(r.body.len() as u64, MAX_RESPONSE_BYTES);
    assert_eq!(r.header("Content-Range"), Some("bytes 100-1048675/3145728"));
    let r = get(&data, Some("bytes=-2097152"));
    assert_eq!(
        r.header("Content-Range"),
        Some("bytes 1048576-2097151/3145728")
    );
}

#[test]
fn without_a_range_four_mib_is_whole_and_more_starts_at_one_mib() {
    let four = bytes(WHOLE_FILE_LIMIT as usize);
    let r = get(&four, None);
    assert_eq!((r.status, r.body.len()), (200, four.len()));
    let more = bytes(WHOLE_FILE_LIMIT as usize + 1);
    let r = get(&more, None);
    assert_eq!(r.status, 206);
    assert_eq!(r.body.len() as u64, MAX_RESPONSE_BYTES);
    assert_eq!(
        r.header("Content-Range"),
        Some(format!("bytes 0-1048575/{}", more.len()).as_str())
    );
}

#[test]
fn only_the_needed_slice_is_read() {
    let reads = Arc::new(Mutex::new(0));
    let mut file = Counting {
        inner: Cursor::new(bytes(5 * 1024 * 1024)),
        read: Arc::clone(&reads),
    };
    let r = respond("GET", Some("bytes=1000-1999"), &mut file, 5 * 1024 * 1024);
    assert_eq!(r.body.len(), 1000);
    assert_eq!(*reads.lock().unwrap(), 1000);
}

#[test]
fn a_file_that_shrank_below_its_promised_length_is_a_404() {
    let mut file = Cursor::new(bytes(10));
    assert_eq!(respond("GET", None, &mut file, 50), not_found());
}

// --- the protocol over real files ---

struct FakeLookup(Mutex<Vec<NoteAudioRow>>);

impl PartLookup for FakeLookup {
    fn live_part(&self, audio_id: &str) -> Option<(String, NoteAudioRow)> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .find(|row| row.audio_id == audio_id)
            .map(|row| (PROFILE.to_string(), row.clone()))
    }
}

struct Rig {
    root: PathBuf,
    rows: Arc<FakeLookup>,
    now: Arc<AtomicI64>,
    protocol: AudioProtocol,
}

impl Rig {
    fn new() -> Self {
        let root = temp_dir("protocol");
        let rows = Arc::new(FakeLookup(Mutex::new(Vec::new())));
        let now = Arc::new(AtomicI64::new(1_000));
        let clock = Arc::clone(&now);
        let protocol = AudioProtocol::new(
            rows.clone(),
            AudioPaths::new(root.join("note-audio")),
            Arc::new(move || clock.load(Ordering::SeqCst)),
        );
        Self {
            root,
            rows,
            now,
            protocol,
        }
    }

    fn profile_dir(&self) -> PathBuf {
        self.root.join("note-audio").join(PROFILE)
    }

    /// A live part whose file holds `data`; returns its audio id.
    fn add(&self, note: &str, data: &[u8]) -> String {
        let row = part_row(note, 0);
        let path = self.profile_dir().join(&row.rel_path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, data).unwrap();
        let id = row.audio_id.clone();
        self.rows.0.lock().unwrap().push(row);
        id
    }

    fn edit(&self, id: &str, f: impl FnOnce(&mut NoteAudioRow)) {
        let mut rows = self.rows.0.lock().unwrap();
        f(rows.iter_mut().find(|r| r.audio_id == id).unwrap());
    }

    fn get(&self, id: &str, range: Option<&str>) -> Reply {
        self.protocol.handle("GET", &format!("/{id}"), range)
    }
}

#[test]
fn a_live_part_is_served_and_a_part_still_recording_is_served_up_to_now() {
    let rig = Rig::new();
    let id = rig.add("n1", &bytes(100));
    let r = rig.get(&id, None);
    assert_eq!((r.status, r.body.len()), (200, 100));
    let path = rig.profile_dir().join("n1/part-0.ogg");
    let mut grown = std::fs::read(&path).unwrap();
    grown.extend_from_slice(&bytes(50));
    std::fs::write(&path, &grown).unwrap();
    let r = rig.get(&id, None);
    assert_eq!((r.status, r.body), (200, grown));
    assert_eq!(
        rig.get(&id, Some("bytes=100-")).header("Content-Range"),
        Some("bytes 100-149/150")
    );
}

#[test]
fn every_way_of_not_finding_a_part_gives_the_same_404() {
    let rig = Rig::new();
    let live = rig.add("n1", &bytes(100));
    let deleted = rig.add("n2", &bytes(100));
    rig.edit(&deleted, |r| r.deleted_at = Some(5));
    let expired = rig.add("n3", &bytes(100));
    rig.edit(&expired, |r| r.expires_at = Some(1_000));
    let vanished = rig.add("n4", &bytes(100));
    std::fs::remove_file(rig.profile_dir().join("n4/part-0.ogg")).unwrap();
    let empty = rig.add("n5", &[]);
    let traversal = rig.add("n6", &bytes(100));
    rig.edit(&traversal, |r| r.rel_path = "../note-audio/../x.ogg".into());

    assert_eq!(rig.get(&live, None).status, 200);
    let long = "a".repeat(65);
    let unknown = [
        "nope", &deleted, &expired, &vanished, &empty, &traversal, "", "a/b", "..", "%2e%2e",
        "a%2Fb", "id.ogg", " ", &long,
    ];
    for id in unknown {
        assert_eq!(rig.get(id, None), not_found(), "{id:?}");
    }
    // A bad shape and a missing part look the same even with a Range.
    assert_eq!(rig.get("nope", Some("bytes=0-1")), not_found());
    // Not yet expired one tick earlier.
    rig.now.store(999, Ordering::SeqCst);
    assert_eq!(rig.get(&expired, None).status, 200);
}

#[test]
fn a_query_a_trailing_segment_and_methods_are_handled_before_any_lookup() {
    let rig = Rig::new();
    let id = rig.add("n1", &bytes(10));
    assert_eq!(
        rig.protocol.handle("GET", &format!("/{id}/"), None),
        not_found()
    );
    assert_eq!(
        rig.protocol.handle("GET", &format!("/{id}/x"), None),
        not_found()
    );
    assert_eq!(
        rig.protocol.handle("POST", &format!("/{id}"), None).status,
        405
    );
    assert_eq!(
        rig.protocol.handle("HEAD", &format!("/{id}"), None).status,
        200
    );
    assert_eq!(rig.protocol.handle("POST", "/nope", None).status, 405);
}

#[cfg(unix)]
#[test]
fn a_symlinked_file_or_a_dotdot_path_never_leaks_content() {
    let rig = Rig::new();
    let secret = rig.root.join("secret.ogg");
    std::fs::write(&secret, b"TOP SECRET").unwrap();

    let linked = rig.add("n1", b"x");
    let part = rig.profile_dir().join("n1/part-0.ogg");
    std::fs::remove_file(&part).unwrap();
    std::os::unix::fs::symlink(&secret, &part).unwrap();
    assert_eq!(rig.get(&linked, None), not_found());
    assert_eq!(rig.get(&linked, Some("bytes=0-3")), not_found());

    let dotdot = rig.add("n2", b"x");
    rig.edit(&dotdot, |r| r.rel_path = "../../secret.ogg".into());
    assert_eq!(rig.get(&dotdot, None), not_found());

    let folder = rig.add("n3", b"x");
    std::fs::remove_dir_all(rig.profile_dir().join("n3")).unwrap();
    std::os::unix::fs::symlink(&rig.root, rig.profile_dir().join("n3")).unwrap();
    rig.edit(&folder, |r| r.rel_path = "n3/secret.ogg".into());
    assert_eq!(rig.get(&folder, None), not_found());
}

fn request(method: &str, uri: &str, range: Option<&str>) -> tauri::http::Request<Vec<u8>> {
    let mut builder = tauri::http::Request::builder().method(method).uri(uri);
    if let Some(range) = range {
        builder = builder.header("Range", range);
    }
    builder.body(Vec::new()).unwrap()
}

#[test]
fn the_registered_handler_reads_the_unix_and_the_windows_url_forms() {
    let rig = Rig::new();
    let id = rig.add("n1", &bytes(100));
    for uri in [
        format!("rumik-audio://localhost/{id}"),
        format!("http://rumik-audio.localhost/{id}"),
        format!("http://rumik-audio.localhost/{id}?t=1"),
    ] {
        let response = serve(Some(&rig.protocol), &request("GET", &uri, None));
        assert_eq!(response.status(), 200, "{uri}");
        assert_eq!(response.body().len(), 100);
        assert_eq!(response.headers()["content-type"], "audio/ogg");
    }
    let ranged = serve(
        Some(&rig.protocol),
        &request(
            "GET",
            &format!("rumik-audio://localhost/{id}"),
            Some("bytes=10-19"),
        ),
    );
    assert_eq!(ranged.status(), 206);
    assert_eq!(ranged.headers()["content-range"], "bytes 10-19/100");
    let head = serve(
        Some(&rig.protocol),
        &request("HEAD", &format!("rumik-audio://localhost/{id}"), None),
    );
    assert_eq!((head.status().as_u16(), head.body().len()), (200, 0));
    assert_eq!(head.headers()["content-length"], "100");
    let post = serve(
        Some(&rig.protocol),
        &request("POST", &format!("rumik-audio://localhost/{id}"), None),
    );
    assert_eq!(post.status(), 405);
    assert_eq!(post.headers()["allow"], "GET, HEAD");
}

#[test]
fn before_the_protocol_state_exists_every_request_is_a_404() {
    let response = serve(
        None,
        &request("GET", "rumik-audio://localhost/anything", None),
    );
    assert_eq!(response.status(), 404);
    assert!(response.body().is_empty());
}

// --- the replica lookup: the open profile only ---

#[test]
fn the_replica_lookup_serves_the_open_profile_and_nothing_after_it_changes_or_closes() {
    let root = temp_dir("protocol-replica");
    let (key, other_key) = (format!("{PROFILE}.db"), format!("{OTHER_PROFILE}.db"));
    let replicas = Replicas::default();
    let protocol = AudioProtocol::new(
        Arc::new(ReplicaLookup::new(replicas.clone())),
        AudioPaths::new(root.join("note-audio")),
        Arc::new(|| 1_000),
    );
    let row = part_row("n1", 0);
    let get = |id: &str| protocol.handle("GET", &format!("/{id}"), None);

    assert_eq!(get(&row.audio_id), not_found(), "no profile is open");

    replicas
        .open(&key, &root.join("replicas").join(&key))
        .unwrap();
    replicas.with(&key, |s| s.insert_note_audio(&row)).unwrap();
    let file = root.join("note-audio").join(PROFILE).join(&row.rel_path);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, bytes(64)).unwrap();
    assert_eq!(get(&row.audio_id).status, 200);

    // The same id in another profile's folder is not reachable from this one.
    let other = root
        .join("note-audio")
        .join(OTHER_PROFILE)
        .join(&row.rel_path);
    std::fs::create_dir_all(other.parent().unwrap()).unwrap();
    std::fs::write(&other, b"other profile").unwrap();
    assert_eq!(get(&row.audio_id).body.len(), 64);

    replicas
        .with(&key, |s| s.mark_note_audio_deleted(&row.audio_id, 5))
        .unwrap();
    assert_eq!(get(&row.audio_id), not_found(), "deleted");

    replicas
        .open(&other_key, &root.join("replicas").join(&other_key))
        .unwrap();
    assert_eq!(get(&row.audio_id), not_found(), "another profile is open");
    replicas.close(&other_key);
    assert_eq!(get(&row.audio_id), not_found(), "signed out");
}

#[test]
fn the_audio_id_shape_is_strict() {
    assert_eq!(audio_id_from_path("/abc_DEF-123"), Some("abc_DEF-123"));
    for bad in ["", "/", "/a/b", "/a b", "/a.b", "/%41", "//a", "/é"] {
        assert_eq!(audio_id_from_path(bad), None, "{bad:?}");
    }
    assert!(audio_id_from_path(&format!("/{}", "a".repeat(64))).is_some());
    assert!(audio_id_from_path(&format!("/{}", "a".repeat(65))).is_none());
}

/// The response of one [`serve_off_thread`] call; the responder can only run once, so the channel
/// closes after it.
fn answered(
    serve_it: impl FnOnce() -> tauri::http::Response<Vec<u8>> + Send + 'static,
) -> tauri::http::Response<Vec<u8>> {
    let (send, responses) = std::sync::mpsc::channel();
    serve_off_thread(serve_it, move |response| send.send(response).unwrap());
    responses
        .recv_timeout(std::time::Duration::from_secs(5))
        .expect("the request was answered")
}

fn any_request() -> tauri::http::Request<Vec<u8>> {
    tauri::http::Request::builder()
        .uri("rumik-audio://localhost/a1")
        .body(Vec::new())
        .unwrap()
}

#[test]
fn a_request_is_served_on_another_thread() {
    let caller = std::thread::current().id();
    let response = answered(move || {
        assert_ne!(std::thread::current().id(), caller);
        serve(None, &any_request())
    });
    assert_eq!(response.status(), 404, "no state yet is a 404");
}

#[test]
fn a_handler_that_panics_still_answers() {
    let response = answered(|| panic!("the database is gone"));
    assert_eq!(response.status(), 404);
}
