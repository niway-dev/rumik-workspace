//! Static checks on the bundle configuration: the webview may reach saved audio only through the
//! `rumik-audio:` scheme, and the macOS bundle asks for the microphone and nothing else.

use std::path::PathBuf;

use serde_json::Value;

const CONFIG: &str = include_str!("../tauri.conf.json");
const INFO_PLIST: &str = include_str!("../Info.plist");
const ENTITLEMENTS: &str = include_str!("../Entitlements.plist");
const SOURCES: [&str; 2] = ["rumik-audio:", "http://rumik-audio.localhost"];

fn config() -> Value {
    serde_json::from_str(CONFIG).expect("tauri.conf.json is JSON")
}

fn directives() -> Vec<(String, Vec<String>)> {
    let csp = config()["app"]["security"]["csp"]
        .as_str()
        .expect("a CSP string")
        .to_string();
    csp.split(';')
        .filter_map(|part| {
            let mut tokens = part.split_whitespace().map(str::to_string);
            let name = tokens.next()?;
            Some((name, tokens.collect()))
        })
        .collect()
}

#[test]
fn the_audio_scheme_is_a_media_source_and_nothing_else() {
    for (name, sources) in directives() {
        for scheme in SOURCES {
            let present = sources.iter().any(|s| s == scheme);
            assert_eq!(present, name == "media-src", "{scheme} in {name}");
        }
    }
    assert!(directives().iter().any(|(name, _)| name == "media-src"));
}

#[test]
fn the_asset_protocol_stays_off() {
    let config = config();
    let asset = &config["app"]["security"]["assetProtocol"];
    assert!(
        asset.is_null() || asset["enable"] == Value::Bool(false),
        "assetProtocol must stay disabled"
    );
}

#[test]
fn the_info_plist_explains_the_microphone_and_the_system_audio() {
    assert!(INFO_PLIST.contains("<key>NSMicrophoneUsageDescription</key>"));
    assert!(INFO_PLIST.contains(
        "<string>Rumik uses the microphone only when you start dictation in a note. \
         Audio is transcribed on this device.</string>"
    ));
    assert!(INFO_PLIST.contains("<key>NSAudioCaptureUsageDescription</key>"));
    assert!(INFO_PLIST.contains("only while a meeting is being transcribed"));
    assert_eq!(INFO_PLIST.matches("<key>").count(), 2);
}

#[test]
fn the_entitlements_hold_audio_input_and_no_other_key() {
    let compact: String = ENTITLEMENTS.split_whitespace().collect();
    assert!(compact.contains("<key>com.apple.security.device.audio-input</key><true/>"));
    assert_eq!(ENTITLEMENTS.matches("<key>").count(), 1);
}

#[test]
fn the_config_points_at_the_entitlements_file() {
    let config = config();
    let path = config["bundle"]["macOS"]["entitlements"]
        .as_str()
        .expect("bundle.macOS.entitlements");
    let full = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(path);
    assert!(full.is_file(), "{} is missing", full.display());
    assert_eq!(
        std::fs::read_to_string(full).unwrap(),
        ENTITLEMENTS,
        "the file the config names is the one checked here"
    );
}
