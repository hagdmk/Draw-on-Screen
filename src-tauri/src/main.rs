// Hide the console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod system;

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::Serialize;

use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(target_os = "macos")]
use tauri::RunEvent;
use tauri::utils::config::WindowConfig;
use tauri::{
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, State, WebviewWindow,
    WebviewWindowBuilder, Wry,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const OVERLAY: &str = "overlay";
const TOOLBAR: &str = "toolbar";
/// Shown from the toolbar settings; the page is published with the web app on GitHub Pages.
const PRIVACY_POLICY_URL: &str = "https://hagdmk.github.io/Draw-on-Screen/privacy.html";
/// Number keys 1-9 and 0 pick toolbar tools while drawing.
const TOOL_KEYS: [Code; 10] = [
    Code::Digit1,
    Code::Digit2,
    Code::Digit3,
    Code::Digit4,
    Code::Digit5,
    Code::Digit6,
    Code::Digit7,
    Code::Digit8,
    Code::Digit9,
    Code::Digit0,
];

/// True while the overlay captures the mouse for drawing; false while clicks pass through.
struct DrawMode(AtomicBool);

/// True while a text box on an overlay has the keyboard (see `set_text_editing`).
struct TextEditing(AtomicBool);

/// Where an overlay sits in desktop coordinates, the space shared by all screens: the
/// overlay's client point (cx, cy) is the desktop point (x + cx * k, y + cy * k).
#[derive(Clone, Serialize)]
struct OverlayGeometry {
    x: f64,
    y: f64,
    /// Desktop units per CSS pixel; 1 unless screens use different scaling.
    k: f64,
}

/// Sent to every overlay when screens change; only the overlay named `label` applies it.
#[derive(Clone, Serialize)]
struct OverlayGeometryMessage {
    label: String,
    geometry: OverlayGeometry,
}

/// One overlay window. Slot `i` covers the i-th screen, primary screen first. When a screen
/// is unplugged its overlay is hidden rather than closed, and reused when a screen comes back:
/// it keeps the drawing in sync meanwhile, and on Windows closing an overlay would also close
/// every window it owns, toolbar included.
struct OverlaySlot {
    label: String,
    geometry: OverlayGeometry,
    visible: bool,
}

/// All overlay windows, in screen order. Never hold the lock while calling a window method:
/// those can wait on the main thread, which may itself be waiting for this lock.
struct Overlays(Mutex<Vec<OverlaySlot>>);

/// How often the screen layout is checked. Neither macOS nor Windows reports screen changes
/// through Tauri, so the layout is compared on a timer; the check is a cheap system query.
const SCREEN_POLL: Duration = Duration::from_secs(1);

/// The tray's "Launch at startup" item, kept so its check mark can follow the toolbar setting.
struct AutostartMenuItem(CheckMenuItem<Wry>);

#[cfg(target_os = "macos")]
const PRIMARY_MOD: Modifiers = Modifiers::SUPER;
#[cfg(not(target_os = "macos"))]
const PRIMARY_MOD: Modifiers = Modifiers::CONTROL;

fn toggle_shortcut() -> Shortcut {
    Shortcut::new(Some(PRIMARY_MOD | Modifiers::SHIFT), Code::KeyD)
}

fn quit_shortcut() -> Shortcut {
    Shortcut::new(Some(PRIMARY_MOD | Modifiers::SHIFT), Code::KeyQ)
}

/// What a key pressed while drawing should do.
enum DrawingKey {
    Exit,
    Command(&'static str),
    Tool(usize),
}

/// Keys that only belong to this app while drawing. The overlay never takes keyboard focus
/// (so it can't cover the toolbar), so these are registered as global shortcuts instead.
fn drawing_shortcuts() -> Vec<(Shortcut, DrawingKey)> {
    let mut keys = vec![
        (Shortcut::new(None, Code::Escape), DrawingKey::Exit),
        (Shortcut::new(Some(PRIMARY_MOD), Code::KeyZ), DrawingKey::Command("undo")),
        (Shortcut::new(Some(PRIMARY_MOD | Modifiers::SHIFT), Code::KeyZ), DrawingKey::Command("redo")),
        (Shortcut::new(Some(PRIMARY_MOD), Code::KeyY), DrawingKey::Command("redo")),
        // Delete removes the selection, or everything when nothing is selected; Backspace (the
        // Mac's delete key) only removes a selection, so a stray press can't wipe the drawing.
        (Shortcut::new(None, Code::Delete), DrawingKey::Command("delete")),
        (Shortcut::new(None, Code::Backspace), DrawingKey::Command("delete-selection")),
    ];
    for (index, code) in TOOL_KEYS.into_iter().enumerate() {
        keys.push((Shortcut::new(None, code), DrawingKey::Tool(index)));
    }
    keys
}

fn handle_shortcut(app: &AppHandle, shortcut: &Shortcut) {
    if shortcut == &toggle_shortcut() {
        toggle_draw_mode(app);
        return;
    }
    if shortcut == &quit_shortcut() {
        app.exit(0);
        return;
    }
    let Some((_, key)) = drawing_shortcuts().into_iter().find(|(s, _)| s == shortcut) else {
        return;
    };
    match key {
        DrawingKey::Exit => apply_draw_mode(app, false),
        DrawingKey::Command(name) => {
            let _ = app.emit("command", name);
        }
        DrawingKey::Tool(index) => {
            let _ = app.emit("tool-shortcut", index);
        }
    }
}

/// Registers the drawing-mode shortcuts, or takes them back so the keys reach other apps (or a
/// text box being typed in).
fn set_drawing_shortcuts(app: &AppHandle, on: bool) {
    let shortcuts = app.global_shortcut();
    for (shortcut, _) in drawing_shortcuts() {
        // A key another app already owns is skipped; the toolbar buttons still work.
        let _ = if on { shortcuts.register(shortcut) } else { shortcuts.unregister(shortcut) };
    }
}

fn apply_draw_mode(app: &AppHandle, drawing: bool) {
    let was_drawing = app.state::<DrawMode>().0.swap(drawing, Ordering::SeqCst);
    // Leaving drawing mode ends any text being typed; its overlay commits it on "draw-mode".
    let was_typing = app.state::<TextEditing>().0.swap(false, Ordering::SeqCst);
    for label in overlay_labels(app) {
        if let Some(window) = app.get_webview_window(&label) {
            // Pass-through mode lets clicks reach the apps underneath while strokes stay visible.
            let _ = window.set_ignore_cursor_events(!drawing);
        }
    }
    if was_typing {
        release_keyboard(app);
    }
    // While typing the shortcuts were already taken back, so they come back now when drawing.
    if drawing != was_drawing || (was_typing && drawing) {
        set_drawing_shortcuts(app, drawing);
    }
    let _ = app.emit("draw-mode", drawing);
}

/// Makes every overlay unfocusable again, and hands keyboard focus to the toolbar so the
/// overlay doesn't keep it (on macOS a focused window can't be made unfocusable).
fn release_keyboard(app: &AppHandle) {
    for label in overlay_labels(app) {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.set_focusable(false);
        }
    }
    if let Some(toolbar) = app.get_webview_window(TOOLBAR) {
        let _ = toolbar.set_focus();
    }
}

/// The text tool needs the keyboard. Overlays never take focus, and the drawing shortcuts
/// (number keys, Backspace, Esc) would swallow the typing, so while a text box is open the
/// overlay that shows it becomes focusable and the shortcuts are taken back.
#[tauri::command]
fn set_text_editing(app: AppHandle, window: WebviewWindow, editing: bool) {
    let drawing = app.state::<DrawMode>().0.load(Ordering::SeqCst);
    if editing && !drawing {
        return;
    }
    let was = app.state::<TextEditing>().0.swap(editing, Ordering::SeqCst);
    if editing {
        if !was {
            set_drawing_shortcuts(&app, false);
        }
        let _ = window.set_focusable(true);
        let _ = window.set_focus();
    } else if was {
        release_keyboard(&app);
        set_drawing_shortcuts(&app, drawing);
    }
}

fn toggle_draw_mode(app: &AppHandle) {
    let drawing = app.state::<DrawMode>().0.load(Ordering::SeqCst);
    apply_draw_mode(app, !drawing);
}

fn show_toolbar(app: &AppHandle) {
    if let Some(toolbar) = app.get_webview_window(TOOLBAR) {
        let _ = toolbar.unminimize();
        let _ = toolbar.show();
        let _ = toolbar.set_focus();
    }
}

/// Turns launch at login on or off and keeps the tray and toolbar in step with the result.
fn change_autostart(app: &AppHandle, enabled: bool) -> bool {
    let actual = system::set_launch_at_login(app, enabled);
    if let Some(item) = app.try_state::<AutostartMenuItem>() {
        let _ = item.0.set_checked(actual);
    }
    let _ = app.emit("autostart", actual);
    actual
}

#[tauri::command]
fn get_draw_mode(state: State<'_, DrawMode>) -> bool {
    state.0.load(Ordering::SeqCst)
}

#[tauri::command]
fn set_draw_mode(app: AppHandle, drawing: bool) {
    apply_draw_mode(&app, drawing);
}

#[tauri::command]
fn overlay_geometry(window: WebviewWindow, overlays: State<'_, Overlays>) -> Option<OverlayGeometry> {
    let slots = overlays.0.lock().unwrap_or_else(|e| e.into_inner());
    slots.iter().find(|slot| slot.label == window.label()).map(|slot| slot.geometry.clone())
}

/// None when this system cannot launch the app at login (macOS before 13).
#[tauri::command]
fn get_autostart(app: AppHandle) -> Option<bool> {
    system::launch_at_login_supported().then(|| system::launch_at_login(&app))
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> bool {
    change_autostart(&app, enabled)
}

#[tauri::command]
fn minimize_toolbar(app: AppHandle) {
    if let Some(toolbar) = app.get_webview_window(TOOLBAR) {
        let _ = toolbar.minimize();
    }
}

#[tauri::command]
fn open_privacy_policy() {
    system::open_url(PRIVACY_POLICY_URL);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

fn window_config(app: &AppHandle, label: &str) -> WindowConfig {
    app.config()
        .app
        .windows
        .iter()
        .find(|window| window.label == label)
        .unwrap_or_else(|| panic!("{label} window is defined in tauri.conf.json"))
        .clone()
}

/// Desktop coordinates for a screen. macOS reports screen positions consistently in points;
/// Windows reports physical pixels, which are divided by the primary screen's scale so one
/// desktop unit matches a CSS pixel on the primary screen.
fn desktop_geometry(monitor: &Monitor, primary_scale: f64) -> OverlayGeometry {
    #[cfg(target_os = "macos")]
    let unit = {
        let _ = primary_scale;
        monitor.scale_factor()
    };
    #[cfg(not(target_os = "macos"))]
    let unit = primary_scale;
    let position = monitor.position();
    OverlayGeometry {
        x: f64::from(position.x) / unit,
        y: f64::from(position.y) / unit,
        k: monitor.scale_factor() / unit,
    }
}

/// Stretches an overlay over one screen.
fn cover_monitor(window: &WebviewWindow, monitor: &Monitor) -> tauri::Result<()> {
    // macOS converts physical values with the scale of the screen the window is on now, which
    // is wrong for a screen with a different scale, so it gets the screen's own logical rect.
    #[cfg(target_os = "macos")]
    {
        let scale = monitor.scale_factor();
        window.set_position(monitor.position().to_logical::<f64>(scale))?;
        window.set_size(monitor.size().to_logical::<f64>(scale))?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        window.set_position(*monitor.position())?;
        window.set_size(*monitor.size())?;
    }
    Ok(())
}

fn overlay_label(index: usize) -> String {
    if index == 0 {
        OVERLAY.to_string()
    } else {
        format!("{OVERLAY}-{index}")
    }
}

fn overlay_labels(app: &AppHandle) -> Vec<String> {
    let Some(overlays) = app.try_state::<Overlays>() else { return Vec::new() };
    let slots = overlays.0.lock().unwrap_or_else(|e| e.into_inner());
    slots.iter().map(|slot| slot.label.clone()).collect()
}

/// The connected screens, primary screen first.
fn ordered_screens(app: &AppHandle) -> tauri::Result<Vec<Monitor>> {
    let primary = app.primary_monitor()?;
    let mut monitors = app.available_monitors()?;
    if let Some(primary) = &primary {
        monitors.sort_by_key(|monitor| monitor.position() != primary.position());
    }
    Ok(monitors)
}

/// What identifies a screen layout: any change here (a screen plugged in, unplugged, swapped
/// for another, resized, rescaled or moved) means the overlays have to be rearranged.
#[derive(PartialEq)]
struct ScreenKey {
    name: Option<String>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: u64,
}

fn layout_key(screens: &[Monitor]) -> Vec<ScreenKey> {
    screens
        .iter()
        .map(|monitor| ScreenKey {
            name: monitor.name().cloned(),
            x: monitor.position().x,
            y: monitor.position().y,
            width: monitor.size().width,
            height: monitor.size().height,
            scale: monitor.scale_factor().to_bits(),
        })
        .collect()
}

/// Opens the overlay for slot `index`, hidden until `arrange_overlays` places it.
fn create_overlay(app: &AppHandle, index: usize) -> tauri::Result<WebviewWindow> {
    let mut config = window_config(app, OVERLAY);
    config.label = overlay_label(index);
    let builder = WebviewWindowBuilder::from_config(app, &config)?;
    // On Windows each overlay is owned by the previous one and the toolbar by the last
    // (see `create_toolbar` and `reown_toolbar`). Owned windows always stay above their owner,
    // so the toolbar stays above every overlay.
    #[cfg(windows)]
    let builder = match index.checked_sub(1).and_then(|i| app.get_webview_window(&overlay_label(i))) {
        Some(owner) => builder.parent(&owner)?,
        None => builder,
    };
    let overlay = builder.build()?;
    // Keep the overlay on every desktop/Space, not just the one it opened on.
    overlay.set_visible_on_all_workspaces(true)?;
    Ok(overlay)
}

/// Puts one overlay on each screen in `screens` (primary first), reusing the overlays that are
/// already open, opening new ones for extra screens and hiding the ones left over. `None` is a
/// screen the system could not describe; its overlay keeps the default window size.
/// Returns the overlays in use, in screen order.
fn arrange_overlays(app: &AppHandle, screens: &[Option<Monitor>]) -> tauri::Result<Vec<WebviewWindow>> {
    let primary_scale = app.primary_monitor()?.as_ref().map_or(1.0, Monitor::scale_factor);
    let geometries: Vec<OverlayGeometry> = screens
        .iter()
        .map(|screen| match screen {
            Some(monitor) => desktop_geometry(monitor, primary_scale),
            None => OverlayGeometry { x: 0.0, y: 0.0, k: 1.0 },
        })
        .collect();

    // Updated before any new overlay page loads and asks for its geometry.
    let previous_count = {
        let overlays = app.state::<Overlays>();
        let mut slots = overlays.0.lock().unwrap_or_else(|e| e.into_inner());
        let previous_count = slots.len();
        for (index, geometry) in geometries.iter().enumerate() {
            match slots.get_mut(index) {
                Some(slot) => {
                    slot.geometry = geometry.clone();
                    slot.visible = true;
                }
                None => slots.push(OverlaySlot { label: overlay_label(index), geometry: geometry.clone(), visible: true }),
            }
        }
        for slot in slots.iter_mut().skip(geometries.len()) {
            slot.visible = false;
        }
        previous_count
    };

    let drawing = app.state::<DrawMode>().0.load(Ordering::SeqCst);
    let mut overlays = Vec::new();
    for (index, (screen, geometry)) in screens.iter().zip(&geometries).enumerate() {
        let label = overlay_label(index);
        let overlay = match app.get_webview_window(&label) {
            Some(overlay) => overlay,
            None => create_overlay(app, index)?,
        };
        if let Some(monitor) = screen {
            cover_monitor(&overlay, monitor)?;
        }
        overlay.set_ignore_cursor_events(!drawing)?;
        overlay.show()?;
        // An overlay that is already open learns its new place here; a new one asks on load.
        let _ = app.emit("overlay-geometry", OverlayGeometryMessage { label, geometry: geometry.clone() });
        overlays.push(overlay);
    }
    for index in screens.len()..previous_count {
        if let Some(overlay) = app.get_webview_window(&overlay_label(index)) {
            let _ = overlay.hide();
        }
    }
    #[cfg(windows)]
    if geometries.len() > previous_count {
        reown_toolbar(app);
    }
    Ok(overlays)
}

/// Makes the last overlay the toolbar's owner after new overlays were added, so the toolbar
/// stays above all of them (see `create_toolbar`). Tauri can only set an owner at creation.
#[cfg(windows)]
fn reown_toolbar(app: &AppHandle) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowLongPtrW, GWLP_HWNDPARENT};
    let Some(last) = overlay_labels(app).pop() else { return };
    let (Some(toolbar), Some(owner)) = (app.get_webview_window(TOOLBAR), app.get_webview_window(&last)) else {
        return;
    };
    let (Ok(toolbar_hwnd), Ok(owner_hwnd)) = (toolbar.hwnd(), owner.hwnd()) else { return };
    // SAFETY: both handles belong to live windows created by this app.
    unsafe {
        SetWindowLongPtrW(toolbar_hwnd.0 as _, GWLP_HWNDPARENT, owner_hwnd.0 as isize);
    }
    // Owned windows get no taskbar button by default; keep it.
    let _ = toolbar.set_skip_taskbar(false);
}

/// Whether `window` already covers `monitor`, within a couple of pixels of rounding.
fn covers(window: &WebviewWindow, monitor: &Monitor) -> bool {
    let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size()) else { return true };
    let close = |a: i64, b: i64| (a - b).abs() <= 2;
    close(position.x.into(), monitor.position().x.into())
        && close(position.y.into(), monitor.position().y.into())
        && close(size.width.into(), monitor.size().width.into())
        && close(size.height.into(), monitor.size().height.into())
}

/// Puts back an overlay the system moved without the layout changing, which happens when a
/// screen is unplugged and plugged back in between two checks. Each overlay is put back once;
/// if it still doesn't fit, the system is keeping it there and it is left alone until it fits
/// again, so the two never fight over it.
fn realign_overlays(app: &AppHandle, screens: &[Monitor], realigned: &mut HashSet<usize>) {
    for (index, monitor) in screens.iter().enumerate() {
        let Some(overlay) = app.get_webview_window(&overlay_label(index)) else { continue };
        if covers(&overlay, monitor) {
            realigned.remove(&index);
        } else if realigned.insert(index) {
            let _ = cover_monitor(&overlay, monitor);
        }
    }
}

/// Brings the toolbar back to the primary screen if the screen it was on is gone.
fn keep_toolbar_on_screen(app: &AppHandle, screens: &[Monitor]) {
    let Some(toolbar) = app.get_webview_window(TOOLBAR) else { return };
    if toolbar.is_minimized().unwrap_or(true) || !toolbar.is_visible().unwrap_or(false) {
        return;
    }
    let (Ok(position), Ok(size)) = (toolbar.outer_position(), toolbar.outer_size()) else { return };
    let center_x = i64::from(position.x) + i64::from(size.width) / 2;
    let center_y = i64::from(position.y) + i64::from(size.height) / 2;
    let on_screen = screens.iter().any(|monitor| {
        let (origin, area) = (monitor.position(), monitor.size());
        let (left, top) = (i64::from(origin.x), i64::from(origin.y));
        (left..left + i64::from(area.width)).contains(&center_x)
            && (top..top + i64::from(area.height)).contains(&center_y)
    });
    if !on_screen {
        let _ = place_toolbar(&toolbar);
    }
}

/// Follows screens being plugged in, unplugged, swapped, resized or rearranged while the app
/// runs, so the overlays always cover every screen without a restart.
fn watch_screens(app: AppHandle, mut applied: Vec<ScreenKey>) {
    thread::spawn(move || {
        let mut pending: Option<Vec<ScreenKey>> = None;
        let mut realigned = HashSet::new();
        loop {
            thread::sleep(SCREEN_POLL);
            // No screens at all (e.g. a closed laptop between monitors): keep things as they are.
            let screens = match ordered_screens(&app) {
                Ok(screens) if !screens.is_empty() => screens,
                _ => {
                    pending = None;
                    continue;
                }
            };
            let key = layout_key(&screens);
            if key == applied {
                pending = None;
                realign_overlays(&app, &screens, &mut realigned);
                continue;
            }
            // Screens flicker while they connect; act once the same layout is seen twice in a row.
            if pending.as_ref() != Some(&key) {
                pending = Some(key);
                continue;
            }
            pending = None;
            let slots: Vec<Option<Monitor>> = screens.iter().cloned().map(Some).collect();
            if arrange_overlays(&app, &slots).is_ok() {
                applied = key;
                realigned.clear();
                keep_toolbar_on_screen(&app, &screens);
            }
        }
    });
}

/// Places the toolbar at the right edge of the primary display, vertically centered.
fn place_toolbar(toolbar: &WebviewWindow) -> tauri::Result<()> {
    if let Some(monitor) = toolbar.primary_monitor()? {
        let area = monitor.size();
        let origin = monitor.position();
        let size = toolbar.outer_size()?;
        let margin = (16.0 * monitor.scale_factor()) as i32;
        let x = origin.x + area.width as i32 - size.width as i32 - margin;
        let y = origin.y + (area.height as i32 - size.height as i32) / 2;
        toolbar.set_position(PhysicalPosition::new(x, y))?;
    }
    Ok(())
}

/// Creates the toolbar from its tauri.conf.json entry (marked `create: false`), above `overlay`,
/// the last overlay `arrange_overlays` opened.
fn create_toolbar(app: &AppHandle, overlay: &WebviewWindow) -> tauri::Result<WebviewWindow> {
    let builder = WebviewWindowBuilder::from_config(app, &window_config(app, TOOLBAR))?;
    // On Windows an overlay is raised above other always-on-top windows whenever it takes
    // focus, e.g. when a stroke starts. An owned window always stays above its owner, so
    // making the last overlay the toolbar's owner keeps the toolbar clickable while drawing.
    #[cfg(windows)]
    let builder = builder.parent(overlay)?;
    let toolbar = builder.build()?;
    // Owned windows get no taskbar button by default; add it back.
    #[cfg(windows)]
    let _ = toolbar.set_skip_taskbar(false);
    #[cfg(target_os = "macos")]
    lift_above(&toolbar, overlay);
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = overlay;
    Ok(toolbar)
}

/// Puts `window` one window level above `below`. On macOS both windows start on the floating
/// level, where clicking the overlay brings it to the front and covers the toolbar; a higher
/// level keeps the toolbar on top no matter which window was clicked last.
#[cfg(target_os = "macos")]
fn lift_above(window: &WebviewWindow, below: &WebviewWindow) {
    use objc2::{msg_send, runtime::AnyObject};
    let (Ok(window), Ok(below)) = (window.ns_window(), below.ns_window()) else {
        return;
    };
    // SAFETY: both pointers are live NSWindow objects owned by Tauri, and `setup` runs on the
    // main thread, as AppKit requires.
    unsafe {
        let window = &*(window as *const AnyObject);
        let below = &*(below as *const AnyObject);
        let level: isize = msg_send![below, level];
        let _: () = msg_send![window, setLevel: level + 1];
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show toolbar", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Toggle drawing", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &toggle])?;
    if system::launch_at_login_supported() {
        let enabled = system::launch_at_login(app);
        let autostart = CheckMenuItem::with_id(app, "autostart", "Launch at startup", true, enabled, None::<&str>)?;
        menu.append(&autostart)?;
        app.manage(AutostartMenuItem(autostart));
    }
    menu.append(&quit)?;

    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Draw on Screen")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_toolbar(app),
            "toggle" => toggle_draw_mode(app),
            "autostart" => {
                let enabled = !system::launch_at_login(app);
                change_autostart(app, enabled);
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_toolbar(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn main() {
    let shortcuts = tauri_plugin_global_shortcut::Builder::new()
        .with_shortcuts([toggle_shortcut(), quit_shortcut()])
        .expect("valid shortcut definitions")
        .with_handler(|app, shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                handle_shortcut(app, shortcut);
            }
        })
        .build();

    let builder = tauri::Builder::default();
    // On macOS, LaunchServices already keeps one instance and a second launch arrives as
    // `RunEvent::Reopen`; launch at login is handled in `system` with SMAppService.
    #[cfg(not(target_os = "macos"))]
    let builder = builder
        // Must be registered first: a second launch (icon, autostart) just brings up the toolbar.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_toolbar(app)))
        .plugin(tauri_plugin_autostart::Builder::new().build());
    let app = builder
        .plugin(shortcuts)
        .manage(DrawMode(AtomicBool::new(false)))
        .manage(TextEditing(AtomicBool::new(false)))
        .invoke_handler(tauri::generate_handler![
            get_draw_mode,
            set_draw_mode,
            overlay_geometry,
            get_autostart,
            set_autostart,
            open_privacy_policy,
            set_text_editing,
            minimize_toolbar,
            quit_app
        ])
        .setup(|app| {
            system::migrate_launch_agent(app.handle());

            app.manage(Overlays(Mutex::new(Vec::new())));
            let screens = ordered_screens(app.handle())?;
            let initial: Vec<Option<Monitor>> =
                if screens.is_empty() { vec![None] } else { screens.iter().cloned().map(Some).collect() };
            let overlays = arrange_overlays(app.handle(), &initial)?;
            let last_overlay = overlays.last().expect("at least one overlay is created");
            let toolbar = create_toolbar(app.handle(), last_overlay)?;
            toolbar.set_visible_on_all_workspaces(true)?;
            place_toolbar(&toolbar)?;
            toolbar.show()?;

            build_tray(app.handle())?;
            watch_screens(app.handle().clone(), layout_key(&screens));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Draw on Screen");

    app.run(|app, event| {
        // Clicking the Dock icon on macOS brings the toolbar back if it was minimized.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            show_toolbar(app);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}
