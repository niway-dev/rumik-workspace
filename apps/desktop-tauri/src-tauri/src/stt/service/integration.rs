//! The one test that reaches the real model host. It is `#[ignore]`d (network), so CI never needs
//! it: `cargo test -- --ignored stt_real_model_file_resume`.

use std::fs;

/// The real model host: one small pinned file (`vocab.txt`, 94 KB) goes through the same
/// `fetch_verified_file` the 650 MB encoder uses, including the redirect Hugging Face answers with
/// and a resume from a truncated `.part` through a real `Range` request. `#[ignore]`d (network).
#[test]
#[ignore = "downloads a 94 KB file from Hugging Face"]
fn stt_real_model_file_resume() {
    use crate::stt::catalog::Catalog;
    use crate::stt::download::{fetch_verified_file, CancelToken, ReqwestSource};

    let catalog = Catalog::bundled().unwrap();
    let entry = catalog.get("parakeet-tdt-0.6b-v3-int8").unwrap();
    let file = entry.files.iter().find(|f| f.file == "vocab.txt").unwrap();
    let scratch = std::env::temp_dir().join(format!("rumik-stt-hf-{}", std::process::id()));
    let _ = fs::remove_dir_all(&scratch);
    fs::create_dir_all(&scratch).unwrap();
    let source = ReqwestSource::new().unwrap();
    let part = scratch.join("vocab.txt.part");
    let url = entry.file_url(file);

    fetch_verified_file(
        &source,
        &url,
        &part,
        file.bytes,
        &file.sha256,
        &CancelToken::new(),
        &mut |_| {},
    )
    .unwrap();
    let whole = fs::read(&part).unwrap();
    assert_eq!(whole.len() as u64, file.bytes);

    // Truncate to half and resume: the second call must ask for a Range and verify the whole.
    fs::write(&part, &whole[..whole.len() / 2]).unwrap();
    fetch_verified_file(
        &source,
        &url,
        &part,
        file.bytes,
        &file.sha256,
        &CancelToken::new(),
        &mut |_| {},
    )
    .unwrap();
    assert_eq!(fs::read(&part).unwrap(), whole);
    let _ = fs::remove_dir_all(&scratch);
}
