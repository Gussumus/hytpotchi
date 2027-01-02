//! Windows presentation for one tracked JVM. The loading surface is a child
//! of the game client, never a desktop-wide topmost window.
use crate::engine::{
    game::{pipeline::GameWatcher, splash::Presentation},
    profiles::store,
};
use std::time::{Duration, Instant};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use windows_sys::Win32::{
    Foundation::{HWND, RECT},
    Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST},
    UI::WindowsAndMessaging::*,
};

fn phase(line: &str) -> u8 {
    let s = line.to_ascii_lowercase();
    if s.contains("crash report")
        || s.contains("mod loading has failed")
        || s.contains("failed to start minecraft")
        || s.contains("joining world")
        || s.contains("connecting to ")
        || s.contains("realms client")
        || s.contains("created:") && s.contains("atlas")
    {
        4
    } else if s.contains("sound engine started")
        || s.contains("sound system started")
        || s.contains("openal initialized")
    {
        3
    } else if s.contains("reloading resourcemanager") || s.contains("reloading resource packs") {
        2
    } else if s.contains("backend library") || s.contains("lwjgl version") {
        1
    } else {
        0
    }
}

fn icon(bytes: &[u8], size: i32) -> HICON {
    unsafe {
        CreateIconFromResourceEx(
            bytes.as_ptr(),
            bytes.len() as u32,
            1,
            0x30000,
            size,
            size,
            0,
        )
    }
}

fn borderless(hwnd: HWND) {
    unsafe {
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        if style & WS_CAPTION == 0 || IsIconic(hwnd) != 0 {
            return;
        }
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info) == 0 {
            return;
        }
        let r = info.rcMonitor;
        let next = (style & !(WS_CAPTION | WS_THICKFRAME | WS_MAXIMIZE)) | WS_POPUP;
        if SetWindowLongW(hwnd, GWL_STYLE, next as i32) == 0 {
            return;
        }
        if SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            r.left,
            r.top,
            r.right - r.left,
            r.bottom - r.top,
            SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED,
        ) == 0
        {
            SetWindowLongW(hwnd, GWL_STYLE, style as i32);
        }
    }
}

pub(super) struct Display {
    app: tauri::AppHandle,
    id: String,
    pid: u32,
    title: Vec<u16>,
    url: String,
    handle: HWND,
    icons: [HICON; 2],
    expand: bool,
    intro: bool,
    started: Option<Instant>,
    panel: Option<tauri::WebviewWindow>,
    size: (i32, i32),
    last: Option<Instant>,
    stage: u8,
    ending: Option<Instant>,
}

impl Display {
    pub(super) fn new(app: &tauri::AppHandle, id: &str, pid: u32, p: Presentation) -> Option<Self> {
        let inst = store::get(id).ok()?;
        let title = inst
            .name
            .replace('\0', "")
            .encode_utf16()
            .chain([0])
            .collect();
        let cover = if p.custom {
            store::cover_path(&inst)
        } else {
            None
        };
        let url = format!(
            "index.html?gameIntro={}&scene={}&version={}&cover={}",
            urlencoding::encode(&inst.name),
            urlencoding::encode(&p.scene),
            urlencoding::encode(&inst.game_version),
            urlencoding::encode(cover.as_deref().unwrap_or(""))
        );
        Some(Self {
            app: app.clone(),
            id: id.into(),
            pid,
            title,
            url,
            handle: std::ptr::null_mut(),
            icons: [
                icon(include_bytes!("../icons/32x32.png"), 16),
                icon(include_bytes!("../icons/64x64.png"), 48),
            ],
            expand: p.borderless,
            intro: p.intro,
            started: None,
            panel: None,
            size: (0, 0),
            last: None,
            stage: 0,
            ending: None,
        })
    }
    pub(super) fn finish(&mut self) {
        self.intro = false;
        if let Some(win) = self.panel.take() {
            let _ = win.destroy();
        }
    }
    pub(super) fn tick(&mut self, hwnd: HWND, owned: bool) {
        if self
            .ending
            .is_some_and(|t| t.elapsed() >= Duration::from_millis(440))
        {
            self.finish();
            self.ending = None;
        }
        if !owned
            || hwnd.is_null()
            || self.last.is_some_and(|t| {
                t.elapsed() < Duration::from_millis(if self.intro { 250 } else { 1600 })
            })
        {
            return;
        }
        self.last = Some(Instant::now());
        let mut buf = [0u16; 128];
        let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), 128) };
        let class = String::from_utf16_lossy(&buf[..len as usize]);
        if !class.starts_with("GLFW") && !class.starts_with("LWJGL") {
            return;
        }
        let mut rect: RECT = unsafe { std::mem::zeroed() };
        if unsafe { GetClientRect(hwnd, &mut rect) } == 0 || rect.right < 360 || rect.bottom < 240 {
            return;
        }
        if self.handle != hwnd {
            self.handle = hwnd;
            if self.expand {
                borderless(hwnd);
            }
            if let Some(old) = self.panel.take() {
                let _ = old.destroy();
            }
            self.size = (0, 0);
        }
        unsafe {
            let mut actual = vec![0u16; self.title.len() + 1];
            let n = GetWindowTextW(hwnd, actual.as_mut_ptr(), actual.len() as i32);
            if actual[..n as usize] != self.title[..self.title.len() - 1] {
                SendMessageTimeoutW(
                    hwnd,
                    WM_SETTEXT,
                    0,
                    self.title.as_ptr() as isize,
                    SMTO_ABORTIFHUNG,
                    100,
                    std::ptr::null_mut(),
                );
            }
            for (kind, &image) in self.icons.iter().enumerate() {
                if image.is_null() {
                    continue;
                }
                let mut current = 0;
                if SendMessageTimeoutW(
                    hwnd,
                    WM_GETICON,
                    kind,
                    0,
                    SMTO_ABORTIFHUNG,
                    80,
                    &mut current,
                ) != 0
                    && current != image as usize
                {
                    SendMessageTimeoutW(
                        hwnd,
                        WM_SETICON,
                        kind,
                        image as isize,
                        SMTO_ABORTIFHUNG,
                        80,
                        std::ptr::null_mut(),
                    );
                }
            }
        }
        if !self.intro || self.ending.is_some() {
            return;
        }
        let elapsed = self.started.get_or_insert_with(Instant::now).elapsed();
        if self
            .panel
            .as_ref()
            .is_some_and(|win| self.app.get_webview_window(win.label()).is_none())
        {
            self.panel = None;
            self.finish();
            return;
        }
        let logs = self.app.state::<GameWatcher>().recent_lines(&self.id);
        self.stage = self
            .stage
            .max(logs.iter().map(|l| phase(l)).max().unwrap_or(0));
        if self.stage == 4
            || elapsed >= Duration::from_secs(30)
            || (self.stage == 3 && elapsed >= Duration::from_secs(6))
        {
            if let Some(win) = &self.panel {
                let _ = win.eval("document.documentElement.classList.add('intro-done')");
                self.ending = Some(Instant::now());
            } else {
                self.finish()
            }
            return;
        }
        if self.panel.is_none() {
            let label = format!("game-overlay-loading-{}", self.pid);
            let win = WebviewWindowBuilder::new(
                &self.app,
                label,
                WebviewUrl::App(self.url.clone().into()),
            )
            .parent_raw(windows::Win32::Foundation::HWND(hwnd))
            .visible(false)
            .focused(false)
            .focusable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .disable_drag_drop_handler()
            .build();
            match win {
                Ok(w) => self.panel = Some(w),
                Err(e) => {
                    log::warn!("Заставка Minecraft: {e}");
                    self.finish();
                    return;
                }
            }
        }
        if let Some(win) = &self.panel {
            let Ok(h) = win.hwnd() else { return };
            unsafe {
                if GetClientRect(hwnd, &mut rect) == 0 {
                    return;
                }
                if self.size != (rect.right, rect.bottom) {
                    SetWindowPos(
                        h.0 as HWND,
                        HWND_TOP,
                        0,
                        0,
                        rect.right,
                        rect.bottom,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                    self.size = (rect.right, rect.bottom);
                }
            }
            let _ = win.eval(format!(
                "document.documentElement.dataset.phase='{}'",
                self.stage
            ));
        }
    }
}
impl Drop for Display {
    fn drop(&mut self) {
        self.finish();
        for &icon in &self.icons {
            if !icon.is_null() {
                unsafe {
                    DestroyIcon(icon);
                }
            }
        }
    }
}

#[test]
fn log_milestones() {
    assert_eq!(phase("Backend library: LWJGL 3"), 1);
    assert_eq!(phase("Reloading ResourceManager: vanilla"), 2);
    assert_eq!(phase("OpenAL initialized on device"), 3);
    assert_eq!(
        phase("Created: 2048x2048 minecraft:textures/atlas/blocks.png"),
        4
    );
    assert_eq!(phase("Mod loading has failed"), 4);
    assert_eq!(phase("Scanning resource packs"), 0);
}
