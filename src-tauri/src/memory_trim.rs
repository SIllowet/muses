/*!
 * Gives memory back while the window is out of sight.
 *
 * A music player spends most of its life minimized or parked in the tray, and a WebView2 app is
 * a whole process tree (browser, GPU, renderers, utilities) that otherwise keeps every byte it
 * grew to while the window was open. Two things are done on the way out of sight, and undone on
 * the way back:
 *
 * - WebView2's own low-memory target. This is the supported switch for "nobody is looking":
 *   the runtime trims its caches and working set across the whole tree, and rebuilds them on
 *   demand. Playback is untouched — it only changes how eagerly memory is held.
 * - Trimming the working set of this process and everything under it. Resident pages are the
 *   number Task Manager shows, and whatever is still needed is paged straight back in.
 *
 * Both are transitions, not a poll: `BACKGROUND` remembers the last state, because window
 * resize events arrive by the hundred during a drag and only the edge matters.
 */

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// How long neither window may hold focus before the app counts as "put away". Long enough that
/// glancing at another window or alt-tabbing back never costs a refill; short enough that a game
/// or a document in front of it frees the memory while you are still using them.
const IDLE_AFTER: Duration = Duration::from_secs(60);
const POLL_EVERY: Duration = Duration::from_secs(10);

static BACKGROUND: AtomicBool = AtomicBool::new(false);

/// Switches between "visible" and "out of sight". Safe to call as often as events arrive.
pub fn set_background(app: &AppHandle, background: bool) {
    if BACKGROUND.swap(background, Ordering::SeqCst) == background {
        return;
    }
    eprintln!("[internal][tauri][info] memory mode background={background}");
    apply(app, background);
}

/// Watches for the window sitting behind other apps. Minimizing and hiding to the tray are
/// handled instantly by their own events; this covers the case that has no event at all — the
/// window is still on screen, just not in use.
pub fn start_idle_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let mut unfocused_since: Option<Instant> = None;
        loop {
            std::thread::sleep(POLL_EVERY);

            let main = app.get_webview_window("main");
            let main_away = main.as_ref().is_none_or(|window| {
                !window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false)
            });
            if main_away {
                // Out of sight already. The mini player may be the focused window here, and it
                // must not talk the app back into holding memory.
                unfocused_since = None;
                set_background(&app, true);
                continue;
            }

            let in_use = ["main", "mini-player"].iter().any(|label| {
                app.get_webview_window(label)
                    .and_then(|window| window.is_focused().ok())
                    .unwrap_or(false)
            });
            if in_use {
                unfocused_since = None;
                set_background(&app, false);
            } else if unfocused_since.get_or_insert_with(Instant::now).elapsed() >= IDLE_AFTER {
                set_background(&app, true);
            }
        }
    });
}

#[cfg(target_os = "windows")]
fn apply(app: &AppHandle, background: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows::core::Interface;

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.with_webview(move |webview| unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                return;
            };
            // Older WebView2 runtimes do not have this interface; they simply keep their memory.
            let Ok(core) = core.cast::<ICoreWebView2_19>() else {
                return;
            };
            let level = if background {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            };
            let _ = core.SetMemoryUsageTargetLevel(level);
        });
    }

    if background {
        // After the webview has had a moment to settle, so the trim is not undone by the
        // very work that minimizing sets off.
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_secs(3));
            if BACKGROUND.load(Ordering::SeqCst) {
                trim_process_tree();
            }
        });
    }
}

/// Empties the working set of this process and every descendant (browser, GPU, utility and
/// renderer processes). Working set is only what the OS lets a process keep resident, so this
/// is reversible by construction: anything still needed is paged straight back in.
#[cfg(target_os = "windows")]
fn trim_process_tree() {
    use std::collections::HashMap;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
    };

    let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return;
    };
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(snapshot, &mut entry) }.is_ok() {
        loop {
            children
                .entry(entry.th32ParentProcessID)
                .or_default()
                .push(entry.th32ProcessID);
            if unsafe { Process32NextW(snapshot, &mut entry) }.is_err() {
                break;
            }
        }
    }
    let _ = unsafe { CloseHandle(snapshot) };

    let mut queue = vec![std::process::id()];
    let mut seen = std::collections::HashSet::new();
    while let Some(pid) = queue.pop() {
        if !seen.insert(pid) {
            continue;
        }
        if let Some(kids) = children.get(&pid) {
            queue.extend(kids.iter().copied());
        }
        let handle = unsafe {
            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA, false, pid)
        };
        if let Ok(handle) = handle {
            unsafe {
                let _ = EmptyWorkingSet(handle);
                let _ = CloseHandle(handle);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn apply(_app: &AppHandle, _background: bool) {}
