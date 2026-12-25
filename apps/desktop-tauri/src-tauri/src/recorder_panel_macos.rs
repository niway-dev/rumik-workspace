//! The macOS side of the recorder panel: it turns the panel's window into a non-activating
//! `NSPanel`, shows it at once and fades it out.
//!
//! A plain window had to activate the whole app to take the keyboard, and activating the app
//! brings the main window forward too; when the panel then closed, the main window was left in
//! front, so a second click on the item looked like it opened the app. A non-activating panel
//! takes the keyboard without activating the app, which is how menu bar extras behave.
//!
//! The window is not opaque, so the webview's own rounded corners and border show and the system
//! shadow follows them. The webview background is already off (`set_background_color` in wry), so
//! no private API is needed here.
//!
//! Everything here runs on the main thread (`run_on_main_thread`), in the order it was called.

use std::cell::Cell;
use std::ptr::NonNull;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject};
use objc2::{define_class, ClassType, MainThreadOnly, Message};
use objc2_app_kit::{
    NSAnimatablePropertyContainer, NSAnimationContext, NSColor, NSEvent, NSEventModifierFlags,
    NSPanel, NSPopUpMenuWindowLevel, NSResponder, NSWindow, NSWindowAnimationBehavior,
    NSWindowCollectionBehavior, NSWindowStyleMask,
};
use tauri::WebviewWindow;

/// Seconds of the fade when the panel closes, as in native menu bar panels, which open at once.
const FADE_OUT: f64 = 0.13;

/// Mirrors tao's `WindowState`; see the `NSPanel` decision in docs/features/desktop-tauri.md.
#[allow(dead_code)]
struct TaoWindowState {
    focusable: Cell<bool>,
    maximizable: Cell<bool>,
}

define_class!(
    // Replaces tao's `TaoWindow` with an `NSPanel` subclass of the same instance size; why that is
    // safe: the non-activating `NSPanel` decision in docs/features/desktop-tauri.md.
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "RumikRecorderPanel"]
    #[ivars = TaoWindowState]
    struct RecorderPanel;

    impl RecorderPanel {
        /// Borderless panels refuse the keyboard by default; the panel has a text field.
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            true
        }

        /// The main window stays the app's main window.
        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            false
        }
    }
);

fn on_ns_window(window: &WebviewWindow, run: impl FnOnce(&NSWindow) + Send + 'static) {
    let target = window.clone();
    let queued = window.run_on_main_thread(move || {
        let Ok(pointer) = target.ns_window() else {
            return;
        };
        let Some(pointer) = NonNull::new(pointer.cast::<NSWindow>()) else {
            return;
        };
        // SAFETY: Tauri hands out the live `NSWindow` of this window, and we are on the main
        // thread, the only one AppKit allows.
        run(unsafe { pointer.as_ref() });
    });
    if let Err(error) = queued {
        eprintln!("could not reach the recorder panel window: {error}");
    }
}

/// Turns the freshly built window into the non-activating panel. Call it once, right after the
/// window is built and before it is shown.
pub fn make_panel(window: &WebviewWindow) {
    on_ns_window(window, |ns_window| {
        let object: &AnyObject = ns_window.as_ref();
        let (current, wanted) = (object.class(), RecorderPanel::class());
        if current.instance_size() != wanted.instance_size() {
            eprintln!(
                "the recorder panel stays a plain window: {} is {} bytes and the panel class {}",
                current.name().to_string_lossy(),
                current.instance_size(),
                wanted.instance_size(),
            );
            return;
        }
        // SAFETY: `RecorderPanel` declares the instance variables of tao's window class over
        // `NSPanel`, which adds none to `NSWindow`, and the sizes were just compared.
        unsafe { AnyObject::set_class(object, wanted) };
        ns_window.setStyleMask(ns_window.styleMask() | NSWindowStyleMask::NonactivatingPanel);
        // SAFETY: the class was just set to an `NSPanel` subclass.
        let panel = unsafe { &*(ns_window as *const NSWindow).cast::<NSPanel>() };
        panel.setFloatingPanel(true);
        panel.setBecomesKeyOnlyIfNeeded(false);
        ns_window.setLevel(NSPopUpMenuWindowLevel);
        ns_window.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Transient
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        ns_window.setHidesOnDeactivate(false);
        ns_window.setAnimationBehavior(NSWindowAnimationBehavior::None);
        ns_window.setOpaque(false);
        ns_window.setBackgroundColor(Some(&NSColor::clearColor()));
        ns_window.setHasShadow(true);
    });
}

/// Shows the panel at once and gives it the keyboard without activating the app. The zero-length
/// animation replaces a fade-out that may still be running.
pub fn show(window: &WebviewWindow) {
    on_ns_window(window, |ns_window| {
        NSAnimationContext::beginGrouping();
        NSAnimationContext::currentContext().setDuration(0.0);
        ns_window.animator().setAlphaValue(1.0);
        NSAnimationContext::endGrouping();
        ns_window.setAlphaValue(1.0);
        ns_window.makeKeyAndOrderFront(None);
        ns_window.invalidateShadow();
    });
}

/// Whether Control is down: AppKit treats that click as a request for the menu.
pub fn control_held() -> bool {
    NSEvent::modifierFlags_class().contains(NSEventModifierFlags::Control)
}

/// Fades the panel out, then calls `done`, which decides whether to order it out (a click may have
/// reopened it meanwhile).
pub fn fade_out(window: &WebviewWindow, done: impl Fn() + Send + 'static) {
    on_ns_window(window, move |ns_window| {
        let target: Retained<NSWindow> = ns_window.retain();
        let changes = RcBlock::new(move |context: NonNull<NSAnimationContext>| {
            // SAFETY: AppKit passes the live context of this animation group.
            unsafe { context.as_ref() }.setDuration(FADE_OUT);
            target.animator().setAlphaValue(0.0);
        });
        let completion = RcBlock::new(done);
        NSAnimationContext::runAnimationGroup_completionHandler(&changes, Some(&completion));
    });
}

/// Recomputes the shadow after the panel changed height, so it follows the new corners.
pub fn refresh_shadow(window: &WebviewWindow) {
    on_ns_window(window, |ns_window| ns_window.invalidateShadow());
}
