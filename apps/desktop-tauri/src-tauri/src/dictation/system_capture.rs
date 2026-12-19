//! Which device carries the system audio ("what the other participants say"), per platform.
//!
//! The capture itself is the one in `cpal_backend` (a `cpal` input stream); this file only picks
//! the device and answers "can this machine capture system audio at all?".
//!
//! - **Linux**: the ALSA host lists no monitor sources, so the pure-Rust PulseAudio host is used
//!   (it also talks to PipeWire through `pipewire-pulse`). The device is `<default sink>.monitor`.
//! - **macOS**: `cpal` loopback (a Core Audio process tap plus an aggregate device) on the default
//!   output device. It needs macOS 14.6 or later; the app itself still runs on 11.0.
//! - **Windows**: WASAPI loopback on the default render device.
//!
//! The version rule and the monitor choice are pure functions, so tests need no device.

use super::meeting::SystemAudioSupport;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
use super::{DictationError, DictationResult};

#[cfg(any(target_os = "linux", test))]
const MSG_NO_SERVER: &str =
    "System audio capture needs PulseAudio or PipeWire, and none is running.";
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
const MSG_NO_OUTPUT: &str = "No system audio output was found.";
#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
const MSG_UNSUPPORTED_OS: &str = "System audio capture is not supported on this system.";
#[cfg(any(target_os = "macos", test))]
const MSG_OLD_MACOS: &str = "System audio capture needs macOS 14.6 or later.";

/// The PulseAudio source id of the monitor of a sink: what that sink plays.
#[cfg(any(target_os = "linux", test))]
pub fn monitor_id(sink: &str) -> String {
    format!("{sink}.monitor")
}

/// Index of the monitor of `default_sink` among the input device ids, or `None`.
///
/// Never falls back to another monitor: capturing the wrong output would record the wrong audio
/// (or a network speaker) without the member knowing.
#[cfg(any(target_os = "linux", test))]
pub fn pick_monitor(ids: &[&str], default_sink: Option<&str>) -> Option<usize> {
    let wanted = monitor_id(default_sink?);
    ids.iter().position(|id| *id == wanted)
}

/// `major.minor.patch` of a `sw_vers -productVersion` answer (`14.6`, `15.1.1`); a missing part is 0.
#[cfg(any(target_os = "macos", test))]
pub fn parse_macos_version(text: &str) -> Option<(u32, u32, u32)> {
    let mut parts = text.trim().split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().map_or(Some(0), |p| p.parse().ok())?;
    let patch = parts.next().map_or(Some(0), |p| p.parse().ok())?;
    Some((major, minor, patch))
}

/// The macOS rule: Core Audio process taps with aggregate devices work from 14.6.
#[cfg(any(target_os = "macos", test))]
pub fn macos_supports_system_audio(version: (u32, u32, u32)) -> bool {
    (version.0, version.1) >= (14, 6)
}

#[cfg(any(target_os = "macos", test))]
fn macos_support(version: Option<(u32, u32, u32)>) -> SystemAudioSupport {
    match version {
        Some(v) if macos_supports_system_audio(v) => SystemAudioSupport::yes(),
        _ => SystemAudioSupport::no(MSG_OLD_MACOS),
    }
}

/// The device that carries the system audio.
#[cfg(target_os = "linux")]
pub fn pick_device() -> DictationResult<cpal::Device> {
    use cpal::traits::{DeviceTrait, HostTrait};
    let device_error = |message: &str| DictationError::Device(message.to_string());
    let host =
        cpal::host_from_id(cpal::HostId::PulseAudio).map_err(|_| device_error(MSG_NO_SERVER))?;
    let sink = host
        .default_output_device()
        .and_then(|device| device.id().ok())
        .map(|id| id.id().to_string());
    let mut devices: Vec<cpal::Device> = host
        .input_devices()
        .map_err(|_| device_error(MSG_NO_SERVER))?
        .collect();
    let ids: Vec<String> = devices
        .iter()
        .map(|device| {
            device
                .id()
                .map(|id| id.id().to_string())
                .unwrap_or_default()
        })
        .collect();
    let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
    let index = pick_monitor(&refs, sink.as_deref()).ok_or_else(|| device_error(MSG_NO_OUTPUT))?;
    Ok(devices.swap_remove(index))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn pick_device() -> DictationResult<cpal::Device> {
    use cpal::traits::HostTrait;
    // A loopback stream is an input stream opened on the output device.
    cpal::default_host()
        .default_output_device()
        .ok_or_else(|| DictationError::Device(MSG_NO_OUTPUT.to_string()))
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub fn pick_device() -> super::DictationResult<cpal::Device> {
    Err(super::DictationError::Device(
        MSG_UNSUPPORTED_OS.to_string(),
    ))
}

/// The format the loopback stream is opened with.
pub fn stream_config(device: &cpal::Device) -> Result<cpal::SupportedStreamConfig, cpal::Error> {
    use cpal::traits::DeviceTrait;
    #[cfg(target_os = "linux")]
    {
        device.default_input_config()
    }
    #[cfg(not(target_os = "linux"))]
    {
        device.default_output_config()
    }
}

/// Whether this machine can capture system audio now, and why not when it cannot.
pub fn support() -> SystemAudioSupport {
    #[cfg(target_os = "macos")]
    {
        let version = std::process::Command::new("sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .and_then(|text| parse_macos_version(&text));
        let by_version = macos_support(version);
        if !by_version.supported {
            return by_version;
        }
    }
    match pick_device() {
        Ok(_) => SystemAudioSupport::yes(),
        Err(DictationError::Device(reason)) => SystemAudioSupport::no(reason),
        Err(other) => SystemAudioSupport::no(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_monitor_of_a_sink_is_the_sink_id_with_a_monitor_suffix() {
        assert_eq!(
            monitor_id("alsa_output.pci-0000_00_1f.3.analog-stereo"),
            "alsa_output.pci-0000_00_1f.3.analog-stereo.monitor"
        );
    }

    #[test]
    fn picks_the_monitor_of_the_default_sink_and_no_other() {
        let ids = [
            "raop_sink.speaker.monitor",
            "alsa_output.hdmi.monitor",
            "alsa_input.analog-stereo",
            "alsa_output.analog.monitor",
        ];
        assert_eq!(pick_monitor(&ids, Some("alsa_output.analog")), Some(3));
        assert_eq!(pick_monitor(&ids, Some("alsa_output.hdmi")), Some(1));
    }

    #[test]
    fn does_not_fall_back_to_another_monitor_or_to_a_microphone() {
        let ids = ["alsa_output.hdmi.monitor", "alsa_input.analog-stereo"];
        assert_eq!(pick_monitor(&ids, Some("alsa_output.analog")), None);
        assert_eq!(pick_monitor(&ids, Some("alsa_input.analog-stereo")), None);
        assert_eq!(pick_monitor(&ids, None), None);
        assert_eq!(pick_monitor(&[], Some("a")), None);
    }

    #[test]
    fn parses_macos_versions_with_missing_parts() {
        assert_eq!(parse_macos_version("14.6\n"), Some((14, 6, 0)));
        assert_eq!(parse_macos_version("15.1.1"), Some((15, 1, 1)));
        assert_eq!(parse_macos_version("26"), Some((26, 0, 0)));
        assert_eq!(parse_macos_version("fourteen"), None);
        assert_eq!(parse_macos_version("14.x"), None);
        assert_eq!(parse_macos_version(""), None);
    }

    #[test]
    fn macos_14_6_is_the_first_version_that_can_capture() {
        assert!(!macos_supports_system_audio((13, 6, 0)));
        assert!(!macos_supports_system_audio((14, 5, 9)));
        assert!(macos_supports_system_audio((14, 6, 0)));
        assert!(macos_supports_system_audio((15, 0, 0)));
        assert!(macos_supports_system_audio((26, 0, 0)));
    }

    #[test]
    fn an_unreadable_macos_version_is_reported_as_unsupported() {
        assert!(macos_support(Some((15, 0, 0))).supported);
        let old = macos_support(Some((13, 0, 0)));
        assert!(!old.supported);
        assert_eq!(old.reason.as_deref(), Some(MSG_OLD_MACOS));
        assert!(!macos_support(None).supported);
    }

    #[test]
    fn a_missing_sound_server_has_its_own_message() {
        assert!(MSG_NO_SERVER.contains("PulseAudio or PipeWire"));
    }
}
