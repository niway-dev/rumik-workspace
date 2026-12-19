//! Consent is re-read under the state lock: a start must not outlive a revoked setting.

use super::*;

#[test]
fn a_start_that_loses_consent_before_it_registers_is_refused() {
    let r = rig(FakeTranscriber::says(&[]));
    // The member turns dictation off after `start` read the setting and checked the model, and
    // before it registered the session.
    let settings = Arc::clone(&r.service.shared.settings);
    *r.stt.on_model_check.lock().unwrap() = Some(Box::new(move || {
        settings
            .set(DictationSettingsPatch {
                enabled: Some(false),
                ..Default::default()
            })
            .unwrap();
    }));

    assert_eq!(
        r.service.start(NOTE, PROFILE).unwrap_err(),
        "Dictation is off. Turn it on in Settings."
    );
    assert_eq!(r.phase(), DictationPhase::Idle);
    assert!(r.service.session_info().is_none());
    assert_eq!(r.capture.starts(), 0, "no microphone was opened");
    assert!(!r.capture.is_live());
    assert!(r.events.all().is_empty(), "nothing was published");
    assert_eq!(r.service.live_workers(), 0);
}
