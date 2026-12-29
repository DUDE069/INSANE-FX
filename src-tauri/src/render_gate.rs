//! Bounded FFmpeg concurrency gate (Spec 008, S3).
//!
//! Every hidden FFmpeg child render takes one permit; at most
//! [`MAX_CONCURRENT_RENDERS`] renders run at once, the rest wait on a
//! `Mutex` + `Condvar`. No new crates: std only.
//!
//! The gate is a plain struct with a process-wide instance so tests can spin
//! up their own isolated gate instead of racing the FFmpeg tests.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex};

/// Maximum simultaneous FFmpeg renders.
pub const MAX_CONCURRENT_RENDERS: usize = 2;

/// Counting semaphore for FFmpeg child processes.
pub struct RenderGate {
    max: usize,
    active: AtomicUsize,
    lock: Mutex<()>,
    freed: Condvar,
}

impl RenderGate {
    /// Create a gate that admits `max` concurrent permits (const for statics).
    pub const fn new(max: usize) -> Self {
        Self {
            max,
            active: AtomicUsize::new(0),
            lock: Mutex::new(()),
            freed: Condvar::new(),
        }
    }

    /// Block until a permit is free, then take it. The permit releases on drop.
    pub fn acquire(&self) -> RenderPermit<'_> {
        let mut guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        while self.active.load(Ordering::SeqCst) >= self.max {
            guard = self.freed.wait(guard).unwrap_or_else(|e| e.into_inner());
        }
        self.active.fetch_add(1, Ordering::SeqCst);
        RenderPermit { gate: self }
    }

    /// Currently held permits (tests/diagnostics).
    pub fn active(&self) -> usize {
        self.active.load(Ordering::SeqCst)
    }

    fn release(&self) {
        self.active.fetch_sub(1, Ordering::SeqCst);
        // Notify while holding the lock so a waiter cannot miss the wakeup.
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.freed.notify_one();
    }
}

/// RAII permit; dropping it frees a render slot.
pub struct RenderPermit<'a> {
    gate: &'a RenderGate,
}

impl Drop for RenderPermit<'_> {
    fn drop(&mut self) {
        self.gate.release();
    }
}

/// Process-wide render gate used by every FFmpeg spawn.
static GLOBAL_GATE: RenderGate = RenderGate::new(MAX_CONCURRENT_RENDERS);

/// Take a permit from the process-wide gate.
pub fn acquire() -> RenderPermit<'static> {
    GLOBAL_GATE.acquire()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn permits_are_capped_and_released() {
        // Isolated gate: never races the real FFmpeg tests.
        let gate = RenderGate::new(2);
        let p1 = gate.acquire();
        let p2 = gate.acquire();
        assert_eq!(gate.active(), 2);

        let (tx, rx) = mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let p3 = gate.acquire();
                tx.send(()).unwrap();
                drop(p3);
            });
            // Third permit must wait while both slots are taken.
            assert!(
                rx.recv_timeout(Duration::from_millis(150)).is_err(),
                "third acquire must block at the cap"
            );
            drop(p1);
            rx.recv_timeout(Duration::from_secs(5))
                .expect("third acquire must proceed after a release");
        });
        drop(p2);
        assert_eq!(gate.active(), 0, "all permits must be returned");
    }

    #[test]
    fn max_is_two() {
        assert_eq!(MAX_CONCURRENT_RENDERS, 2);
    }
}
