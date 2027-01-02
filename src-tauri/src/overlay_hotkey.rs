//! Observe the selected Shift chord while a tracked game or its overlay has focus.
//! Never consume keyboard input or forward text; the hook exists only for a running game.
use std::{
    cell::RefCell,
    ptr::null_mut,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentThreadId},
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_SHIFT, VK_TAB, VK_F8, VK_F9, VK_MENU},
        WindowsAndMessaging::{
            CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, HC_ACTION,
            KBDLLHOOKSTRUCT, MSG, PM_NOREMOVE, PeekMessageW, PostThreadMessageW, SetWindowsHookExW,
            UnhookWindowsHookEx, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN,
            WM_SYSKEYUP,
        },
    },
};

use super::ENABLED;

static SELECTED: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(VK_TAB);

pub(super) fn configure(key: Option<&str>) {
    SELECTED.store(match key {
        Some("F8") => VK_F8,
        Some("F9") => VK_F9,
        _ => VK_TAB,
    }, Ordering::Relaxed);
}

pub(super) fn selected() -> u16 {
    SELECTED.load(Ordering::Relaxed)
}

#[derive(Default)]
struct TabEdge {
    down: bool,
}

impl TabEdge {
    fn transition(&mut self, down: bool, scoped: bool, shift: bool) -> bool {
        if !scoped {
            self.down = false;
            return false;
        }
        let fresh = down && !self.down;
        self.down = down;
        fresh && shift
    }
}

struct Scope {
    pid: u32,
    overlay: AtomicUsize,
    target: AtomicUsize,
}

struct HookContext {
    scope: Arc<Scope>,
    edge: TabEdge,
}

thread_local! {
    static CONTEXT: RefCell<Option<HookContext>> = const { RefCell::new(None) };
}

fn scoped_target(target: usize, foreground: usize, scoped: bool) -> bool {
    scoped && target != 0 && target == foreground
}

unsafe extern "system" fn keyboard(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 && lparam != 0 {
        // Only the configured key is observed.
        let key = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
        if key.vkCode == u32::from(selected()) {
            let down = matches!(wparam as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
            if down || matches!(wparam as u32, WM_KEYUP | WM_SYSKEYUP) {
                CONTEXT.with(|value| {
                    if let Ok(mut value) = value.try_borrow_mut() {
                        if let Some(ctx) = value.as_mut() {
                            let foreground = unsafe { GetForegroundWindow() };
                            let mut owner = 0;
                            let scoped = ENABLED.load(Ordering::Relaxed)
                                && !foreground.is_null()
                                && (foreground as usize
                                    == ctx.scope.overlay.load(Ordering::Relaxed)
                                    || {
                                        unsafe { GetWindowThreadProcessId(foreground, &mut owner) };
                                        owner == ctx.scope.pid
                                    });
                            // In a Tab callback, the previously pressed Shift modifier is
                            // already reflected by GetAsyncKeyState. Do not query Tab here.
                            let shift = scoped && unsafe {
                                GetAsyncKeyState(i32::from(VK_SHIFT)) < 0
                                    && GetAsyncKeyState(i32::from(VK_MENU)) >= 0
                                    && key.flags & 0x20 == 0 // LLKHF_ALTDOWN
                            };
                            if ctx.edge.transition(down, scoped, shift) {
                                ctx.scope
                                    .target
                                    .store(foreground as usize, Ordering::SeqCst);
                            }
                        }
                    }
                });
            }
        }
    }
    unsafe { CallNextHookEx(null_mut(), code, wparam, lparam) }
}

pub(super) struct ScopedHotkey {
    scope: Arc<Scope>,
    thread_id: u32,
    worker: Option<thread::JoinHandle<()>>,
}

impl ScopedHotkey {
    pub(super) fn start(pid: u32) -> Option<Self> {
        let scope = Arc::new(Scope {
            pid,
            overlay: AtomicUsize::new(0),
            target: AtomicUsize::new(0),
        });
        let (ready, rx) = mpsc::sync_channel(0);
        let hook_scope = scope.clone();
        let worker = thread::Builder::new()
            .name("game-overlay-hotkey".into())
            .spawn(move || {
                // Create this thread's message queue before announcing readiness.
                let mut msg: MSG = unsafe { std::mem::zeroed() };
                unsafe {
                    PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE);
                }
                CONTEXT.with(|ctx| {
                    *ctx.borrow_mut() = Some(HookContext {
                        scope: hook_scope,
                        edge: TabEdge::default(),
                    })
                });
                let hook = unsafe {
                    SetWindowsHookExW(
                        WH_KEYBOARD_LL,
                        Some(keyboard),
                        GetModuleHandleW(std::ptr::null()),
                        0,
                    )
                };
                if hook.is_null() {
                    let _ = ready.send(None);
                    return;
                }
                if ready.send(Some(unsafe { GetCurrentThreadId() })).is_ok() {
                    while unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) } > 0 {}
                }
                unsafe {
                    UnhookWindowsHookEx(hook);
                }
            })
            .ok()?;
        let thread_id = rx.recv_timeout(Duration::from_secs(3)).ok().flatten()?;
        Some(Self {
            scope,
            thread_id,
            worker: Some(worker),
        })
    }

    pub(super) fn set_overlay(&self, overlay: HWND) {
        self.scope
            .overlay
            .store(overlay as usize, Ordering::Relaxed);
    }

    pub(super) fn take(&self, foreground: HWND, overlay: HWND, scoped: bool) -> bool {
        self.set_overlay(overlay);
        let target = self.scope.target.swap(0, Ordering::SeqCst);
        // Reject queued input if focus moved to another HWND before the watcher woke.
        scoped_target(target, foreground as usize, scoped)
    }
}

impl Drop for ScopedHotkey {
    fn drop(&mut self) {
        let posted = unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0) != 0 };
        if let Some(worker) = self.worker.take() {
            if posted || worker.is_finished() {
                let _ = worker.join();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_toggle_per_tab_down_even_when_pressed_and_released_between_watcher_ticks() {
        let mut edge = TabEdge::default();
        assert!(edge.transition(true, true, true));
        assert!(!edge.transition(true, true, true)); // autorepeat
        assert!(!edge.transition(false, true, true));
        assert!(edge.transition(true, true, true));
    }

    #[test]
    fn ignores_plain_tab_other_windows_and_stale_focus() {
        let mut edge = TabEdge::default();
        assert!(!edge.transition(true, false, true));
        assert!(!edge.down); // do not retain Tab state outside the game
        assert!(!edge.transition(false, true, true));
        assert!(!edge.transition(true, true, false));
        assert!(!edge.transition(false, true, false));
        assert!(edge.transition(true, true, true));
        assert!(!scoped_target(1, 2, true));
        assert!(!scoped_target(1, 1, false));
        assert!(!scoped_target(0, 0, true));
        assert!(scoped_target(1, 1, true));
    }
}
