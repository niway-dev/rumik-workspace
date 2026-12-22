//! When the maintenance sweep runs: once when a profile is opened, then once a day while the app
//! runs and that profile stays open.
//!
//! One background thread, started the first time a profile opens. It sleeps on a condition
//! variable, so closing a profile or shutting down wakes it at once; the sweep itself runs on
//! that thread, never on a command. A profile that is not open is never swept.

use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// The sweep of one profile, by profile key.
pub type SweepJob = Arc<dyn Fn(&str) + Send + Sync>;

pub const DAILY: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Default)]
struct State {
    /// The open profile, when there is one.
    profile: Option<String>,
    /// The profile that was opened and has not been swept yet.
    fresh: bool,
    stop: bool,
}

struct Shared {
    state: Mutex<State>,
    wake: Condvar,
}

fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
    state.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct MaintenanceScheduler {
    shared: Arc<Shared>,
    job: SweepJob,
    interval: Duration,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl MaintenanceScheduler {
    pub fn new(job: SweepJob, interval: Duration) -> Self {
        Self {
            shared: Arc::new(Shared {
                state: Mutex::new(State::default()),
                wake: Condvar::new(),
            }),
            job,
            interval,
            thread: Mutex::new(None),
        }
    }

    /// A profile was opened. Sweeps it soon, off the caller's thread; opening the same profile
    /// again (the connection is reused) does not sweep again.
    pub fn profile_opened(&self, profile_key: &str) {
        {
            let mut state = lock(&self.shared.state);
            if state.stop {
                return;
            }
            if state.profile.as_deref() != Some(profile_key) {
                state.profile = Some(profile_key.to_string());
                state.fresh = true;
            }
        }
        self.ensure_thread();
        self.shared.wake.notify_all();
    }

    /// The profile was closed: nothing is swept until one opens again.
    pub fn profile_closed(&self, profile_key: &str) {
        let mut state = lock(&self.shared.state);
        if state.profile.as_deref() == Some(profile_key) {
            state.profile = None;
            state.fresh = false;
        }
    }

    fn ensure_thread(&self) {
        let mut thread = self.thread.lock().unwrap_or_else(|e| e.into_inner());
        if thread.is_some() {
            return;
        }
        let shared = Arc::clone(&self.shared);
        let job = Arc::clone(&self.job);
        let interval = self.interval;
        match std::thread::Builder::new()
            .name("audio-maintenance".into())
            .spawn(move || run(&shared, &job, interval))
        {
            Ok(handle) => *thread = Some(handle),
            Err(error) => eprintln!("could not start the audio maintenance thread: {error}"),
        }
    }

    #[cfg(test)]
    pub(crate) fn tracked_profile(&self) -> Option<String> {
        lock(&self.shared.state).profile.clone()
    }

    /// Stops the thread and waits for it, at most two seconds (a sweep in the middle of a slow
    /// disk is left to die with the process).
    pub fn shutdown(&self) {
        lock(&self.shared.state).stop = true;
        self.shared.wake.notify_all();
        let handle = self.thread.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(handle) = handle {
            let deadline = Instant::now() + Duration::from_secs(2);
            while !handle.is_finished() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(5));
            }
            if handle.is_finished() {
                let _ = handle.join();
            }
        }
    }
}

fn run(shared: &Shared, job: &SweepJob, interval: Duration) {
    let mut next_due = Instant::now() + interval;
    let mut state = lock(&shared.state);
    loop {
        if state.stop {
            return;
        }
        let now = Instant::now();
        let due = state.profile.is_some() && (state.fresh || now >= next_due);
        if due {
            let key = state.profile.clone().unwrap_or_default();
            state.fresh = false;
            drop(state);
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| job(&key)));
            if outcome.is_err() {
                eprintln!("the audio maintenance sweep panicked; it will run again");
            }
            next_due = Instant::now() + interval;
            state = lock(&shared.state);
            continue;
        }
        // A closed profile only waits for the next open (or the stop); an open one for the
        // next daily sweep.
        let wait = if state.profile.is_some() {
            next_due.saturating_duration_since(now)
        } else {
            interval
        };
        state = shared
            .wake
            .wait_timeout(state, wait)
            .unwrap_or_else(|e| e.into_inner())
            .0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn wait_for(what: &str, mut condition: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !condition() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    fn counting(interval: Duration) -> (MaintenanceScheduler, Arc<Mutex<Vec<String>>>) {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&calls);
        let job: SweepJob = Arc::new(move |key| log.lock().unwrap().push(key.to_string()));
        (MaintenanceScheduler::new(job, interval), calls)
    }

    #[test]
    fn opening_a_profile_sweeps_it_once_and_the_same_open_again_does_not() {
        let (scheduler, calls) = counting(Duration::from_secs(3600));
        scheduler.profile_opened("p1");
        wait_for("the first sweep", || calls.lock().unwrap().len() == 1);
        scheduler.profile_opened("p1");
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(*calls.lock().unwrap(), ["p1"]);
        scheduler.profile_opened("p2");
        wait_for("the second profile", || calls.lock().unwrap().len() == 2);
        assert_eq!(calls.lock().unwrap()[1], "p2");
        scheduler.shutdown();
    }

    #[test]
    fn the_sweep_repeats_every_interval_while_open_and_stops_when_closed() {
        let (scheduler, calls) = counting(Duration::from_millis(20));
        scheduler.profile_opened("p1");
        wait_for("three sweeps", || calls.lock().unwrap().len() >= 3);
        scheduler.profile_closed("p1");
        std::thread::sleep(Duration::from_millis(60));
        let after_close = calls.lock().unwrap().len();
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(calls.lock().unwrap().len(), after_close, "closed: no sweep");
        scheduler.profile_opened("p1");
        wait_for("a sweep after reopening", || {
            calls.lock().unwrap().len() > after_close
        });
        scheduler.shutdown();
    }

    #[test]
    fn nothing_runs_before_a_profile_opens_and_shutdown_is_prompt() {
        let ran = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&ran);
        let job: SweepJob = Arc::new(move |_| {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        let scheduler = MaintenanceScheduler::new(job, DAILY);
        scheduler.shutdown();
        assert_eq!(ran.load(Ordering::SeqCst), 0);

        let (scheduler, calls) = counting(DAILY);
        scheduler.profile_opened("p1");
        wait_for("the sweep", || calls.lock().unwrap().len() == 1);
        let started = Instant::now();
        scheduler.shutdown();
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "a 24 h sleeper stops at once"
        );
        scheduler.profile_opened("p2");
        std::thread::sleep(Duration::from_millis(30));
        assert_eq!(calls.lock().unwrap().len(), 1, "no sweep after shutdown");
    }

    #[test]
    fn a_panicking_sweep_does_not_end_the_schedule() {
        let runs = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&runs);
        let job: SweepJob = Arc::new(move |_| {
            if counter.fetch_add(1, Ordering::SeqCst) == 0 {
                panic!("injected sweep failure");
            }
        });
        let scheduler = MaintenanceScheduler::new(job, Duration::from_millis(10));
        scheduler.profile_opened("p1");
        wait_for("a sweep after the panic", || {
            runs.load(Ordering::SeqCst) >= 2
        });
        scheduler.shutdown();
    }
}
