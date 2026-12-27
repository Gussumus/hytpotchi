use std::sync::atomic::{AtomicBool, Ordering};
static ENABLED: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
#[path = "overlay_hotkey.rs"]
mod hotkey;

// The generated handler otherwise accepts every local application command. Plugin
// commands are gated separately by capabilities/overlay.json.
fn allowed(label: &str, cmd: &str, action: Option<&str>) -> bool {
    if !label.starts_with("game-overlay-") {
        return true;
    }
    if overlay_pid(label).is_none() {
        return false;
    }
    match cmd {
        "overlay_close" | "instance_list" | "account_list" | "avatar_photo" | "friends_state"
        | "friends_invite" | "cosmetics_catalog" | "cosmetics_mesh" | "cosmetics_get"
        | "cosmetics_set" => true,
        "friends_chat" => matches!(action, Some("list" | "send" | "block" | "report")),
        "referral_call" => action == Some("plus/portrait"),
        _ => false,
    }
}

fn overlay_pid(label: &str) -> Option<u32> {
    let pid = label.strip_prefix("game-overlay-")?.parse::<u32>().ok()?;
    (pid > 0 && label == format!("game-overlay-{pid}")).then_some(pid)
}

pub fn scoped_handler<R: tauri::Runtime>(
    dispatch: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let msg = &invoke.message;
        let action = match msg.payload() {
            tauri::ipc::InvokeBody::Json(v) => v.get("action").and_then(|v| v.as_str()),
            _ => None,
        };
        if !allowed(msg.webview_ref().label(), msg.command(), action) {
            invoke
                .resolver
                .reject("Command unavailable in the game overlay");
            return true;
        }
        dispatch(invoke)
    }
}

#[tauri::command]
pub fn overlay_close(window: tauri::WebviewWindow) -> Result<(), String> {
    if overlay_pid(window.label()).is_none() {
        return Err("Not a game overlay".into());
    }
    window.close().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overlay_scope_preserves_main_and_restricts_game_windows() {
        assert!(allowed("main", "instance_remove", None));
        assert!(allowed("game-overlay-42", "overlay_close", None));
        assert!(allowed("game-overlay-42", "friends_chat", Some("list")));
        assert!(allowed(
            "game-overlay-42",
            "referral_call",
            Some("plus/portrait")
        ));
        for cmd in [
            "account_remove",
            "instance_remove",
            "overlay_enabled",
            "shop_buy",
            "studio_write_file",
            "unknown",
        ] {
            assert!(!allowed("game-overlay-42", cmd, None));
        }
        assert!(!allowed(
            "game-overlay-42",
            "referral_call",
            Some("orders/create")
        ));
        assert!(!allowed("game-overlay-42", "friends_chat", Some("unknown")));
        for label in [
            "game-overlay-other",
            "game-overlay-0",
            "game-overlay-01",
            "game-overlay-+1",
        ] {
            assert!(!allowed(label, "friends_state", None));
        }
    }
}

#[tauri::command]
pub fn overlay_enabled(enabled: bool) {
    ENABLED.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
pub fn overlay_chat(app: tauri::AppHandle, friend: String, nick: String, count: u32) -> bool {
    #[cfg(windows)]
    return desktop::notify(&app, friend, nick, count);
    #[cfg(not(windows))]
    {
        let _ = (app, friend, nick, count);
        false
    }
}

#[cfg(windows)]
pub use desktop::watch;

#[cfg(windows)]
mod desktop {
    use super::*;
    use std::sync::{Mutex, atomic::AtomicU32};
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };
    use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
    static ACTIVE: AtomicU32 = AtomicU32::new(0);
    struct Notice {
        pid: u32,
        friend: String,
        nick: String,
        count: u32,
        created: Instant,
    }
    static PENDING: Mutex<Option<Notice>> = Mutex::new(None);

    pub fn notify(app: &tauri::AppHandle, friend: String, nick: String, count: u32) -> bool {
        if !ENABLED.load(Ordering::Relaxed)
            || friend.is_empty()
            || friend.len() > 128
            || nick.len() > 64
            || count == 0
        {
            return false;
        }
        let foreground = unsafe { GetForegroundWindow() };
        for (label, window) in app.webview_windows() {
            if overlay_pid(&label).is_some() && window.hwnd().is_ok_and(|h| h.0 == foreground as _)
            {
                return window
                    .emit_to(
                        tauri::EventTarget::webview_window(&label),
                        "game-chat",
                        serde_json::json!({"friend":friend,"nick":nick,"count":count}),
                    )
                    .is_ok();
            }
        }
        let pid = owner(foreground);
        if pid == 0 || ACTIVE.load(Ordering::Relaxed) != pid {
            return false;
        }
        *PENDING.lock().unwrap() = Some(Notice {
            pid,
            friend,
            nick,
            count,
            created: Instant::now(),
        });
        true
    }

    fn show_notice(app: &tauri::AppHandle, game: HWND, n: &Notice) -> tauri::Result<()> {
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let mut pt = POINT { x: 0, y: 0 };
        unsafe {
            if GetClientRect(game, &mut rect) == 0 || ClientToScreen(game, &mut pt) == 0 {
                return Ok(());
            }
        }
        let label = format!("game-overlay-notice-{}", n.pid);
        let url = format!(
            "index.html?chatNotice={}&count={}",
            urlencoding::encode(&n.nick),
            n.count
        );
        let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
            .visible(false)
            .focused(false)
            .focusable(false)
            .decorations(false)
            .transparent(true)
            .skip_taskbar(true)
            .shadow(false)
            .always_on_top(true)
            .resizable(false)
            .disable_drag_drop_handler()
            .build()?;
        let result = (|| {
            win.set_ignore_cursor_events(true)?;
            let scale = unsafe { windows_sys::Win32::UI::HiDpi::GetDpiForWindow(game) }.max(96)
                as f64
                / 96.;
            let width = (338. * scale) as i32;
            win.set_size(tauri::PhysicalSize::new(width as u32, (92. * scale) as u32))?;
            win.set_position(tauri::PhysicalPosition::new(
                pt.x + (rect.right - width - 18).max(0),
                pt.y + 18,
            ))?;
            if unsafe { GetForegroundWindow() } != game {
                return win.destroy();
            }
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(
                    win.hwnd()?.0 as _,
                    windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNOACTIVATE,
                );
            }
            Ok(())
        })();
        if result.is_err() {
            let _ = win.destroy();
        }
        result
    }
    use windows_sys::Win32::{
        Foundation::{HWND, POINT, RECT},
        Graphics::Gdi::ClientToScreen,
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_SHIFT, VK_TAB},
            WindowsAndMessaging::{
                GetClientRect, GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
            },
        },
    };

    fn owner(hwnd: HWND) -> u32 {
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
        pid
    }

    fn restore_game_focus(overlay: HWND, game: HWND, pid: u32) {
        // Never steal focus after the user deliberately switched to another app.
        if !overlay.is_null()
            && !game.is_null()
            && unsafe { GetForegroundWindow() } == overlay
            && pid != 0
            && owner(game) == pid
        {
            unsafe {
                SetForegroundWindow(game);
            }
        }
    }

    fn open(
        app: &tauri::AppHandle,
        label: &str,
        game: HWND,
        id: &str,
        chat: Option<&str>,
    ) -> tauri::Result<()> {
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let mut point = POINT { x: 0, y: 0 };
        unsafe {
            if GetClientRect(game, &mut rect) == 0 || ClientToScreen(game, &mut point) == 0 {
                return Ok(());
            }
        }
        if rect.right < 360 || rect.bottom < 260 {
            return Ok(());
        }
        let mut url = format!("index.html?gameOverlay={}", urlencoding::encode(id));
        if let Some(friend) = chat {
            url.push_str(&format!("&dialog={}", urlencoding::encode(friend)));
        }
        let win = WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
            .title("Hytpotchi · В игре")
            .visible(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .disable_drag_drop_handler()
            .build()?;
        let result = (|| {
            let overlay_handle = win.hwnd()?.0 as usize;
            let game_handle = game as usize;
            let pid = owner(game);
            win.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                    restore_game_focus(overlay_handle as HWND, game_handle as HWND, pid);
                }
            });
            win.set_position(tauri::PhysicalPosition::new(point.x, point.y))?;
            win.set_size(tauri::PhysicalSize::new(
                rect.right as u32,
                rect.bottom as u32,
            ))?;
            if unsafe { GetForegroundWindow() } != game {
                return win.destroy();
            }
            win.show()?;
            win.set_focus()
        })();
        if result.is_err() {
            let _ = win.destroy();
        }
        result
    }

    // One observer per attached JVM. Dropping the sender stops it even if the
    // launch task was cancelled. No system-wide shortcut registration.
    pub fn watch(app: tauri::AppHandle, id: String, pid: u32) -> mpsc::Sender<()> {
        let (tx, rx) = mpsc::channel();
        if pid == 0 {
            return tx;
        }
        let _=std::thread::Builder::new().name("game-overlay".into()).spawn(move||{
            let label=format!("game-overlay-{pid}");
            let popup=format!("game-overlay-notice-{pid}");
            let mut active_notice:Option<Notice>=None;
            let started=Instant::now();
            let mut last=None;
            let mut key=false;
            let hotkey=hotkey::ScopedHotkey::start(pid);
            if hotkey.is_none(){log::warn!("Game overlay: falling back to keyboard polling");}
            let mut game=std::ptr::null_mut();
            let mut system=sysinfo::System::new();
            let process=sysinfo::Pid::from_u32(pid);
            let mut delay=40;
            while matches!(rx.recv_timeout(Duration::from_millis(delay)),Err(mpsc::RecvTimeoutError::Timeout)){
                let enabled=ENABLED.load(Ordering::Relaxed);
                let foreground=unsafe{GetForegroundWindow()};
                let playing=enabled && owner(foreground)==pid;
                let window=app.get_webview_window(&label);
                let overlay_window=window.as_ref().and_then(|w|w.hwnd().ok()).map_or(std::ptr::null_mut(),|h|h.0 as HWND);
                let focused=!overlay_window.is_null() && overlay_window==foreground;
                delay=if playing||focused {30}else{180};
                let scoped=enabled && (playing||focused);
                let toggle=if let Some(hotkey)=&hotkey {
                    hotkey.take(foreground,overlay_window,scoped)
                }else{
                    let pressed=scoped && unsafe{
                        GetAsyncKeyState(VK_SHIFT.into())<0 && GetAsyncKeyState(VK_TAB.into())<0
                    };
                    let toggle=pressed&&!key;
                    key=pressed;
                    toggle
                };
                if playing {ACTIVE.store(pid,Ordering::Relaxed);}
                else {let _=ACTIVE.compare_exchange(pid,0,Ordering::Relaxed,Ordering::Relaxed);}
                let pending=if playing && !toggle {
                    let mut queue=PENDING.lock().unwrap();
                    if queue.as_ref().is_some_and(|n|n.pid==pid){queue.take()}else{None}
                }else{None};
                let mut dialog=None;
                if active_notice.as_ref().is_some_and(|n|!playing||toggle||pending.is_some()||n.created.elapsed()>Duration::from_secs(7)){
                    if toggle && playing {dialog=active_notice.as_ref().map(|n|n.friend.clone());}
                    if let Some(win)=app.get_webview_window(&popup){let _=win.destroy();}
                    active_notice=None;
                }
                if let Some(n)=pending.filter(|n|n.created.elapsed()<Duration::from_secs(2)){
                    if let Err(e)=show_notice(&app,foreground,&n){log::warn!("Уведомление оверлея: {e}");}
                    else {active_notice=Some(n);}
                }
                if let Some(win)=window {
                    if !focused || !enabled || toggle {
                        if focused { restore_game_focus(foreground, game, pid); }
                        let _=win.destroy();
                        last=None;
                    } else if last.is_none_or(|t:Instant|t.elapsed()>=Duration::from_secs(1)){
                        last=Some(Instant::now());
                        system.refresh_processes_specifics(sysinfo::ProcessesToUpdate::Some(&[process]),true,
                            sysinfo::ProcessRefreshKind::nothing().with_memory().with_cpu());
                        if let Some(p)=system.process(process){
                            let _=win.emit_to(tauri::EventTarget::webview_window(&label),"game-stats",serde_json::json!({
                                "seconds":started.elapsed().as_secs(),"memory":p.memory()/1048576,
                                "cpu":p.cpu_usage()/std::thread::available_parallelism().map_or(1,usize::from) as f32
                            }));
                        }
                    }
                } else if toggle && playing {
                    game=foreground;
                    if let Err(e)=open(&app,&label,game,&id,dialog.as_deref()){log::warn!("Оверлей: {e}");}
                }
            }
            if let Some(win)=app.get_webview_window(&label){let _=win.destroy();}
            if let Some(win)=app.get_webview_window(&popup){let _=win.destroy();}
            let _=ACTIVE.compare_exchange(pid,0,Ordering::Relaxed,Ordering::Relaxed);
        });
        tx
    }
}
