//! Launch at login and opening web links, done the way each platform (and, on macOS, the
//! App Sandbox) allows. Launch at login is always off until the user turns it on.

use tauri::AppHandle;

#[cfg(target_os = "macos")]
mod imp {
    use std::path::PathBuf;

    use objc2::runtime::AnyClass;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSString, NSURL};
    use objc2_service_management::{SMAppService, SMAppServiceStatus};
    use tauri::AppHandle;

    /// SMAppService arrived in macOS 13. On older systems the option is hidden rather than
    /// falling back to a Launch Agent, which the App Sandbox does not allow.
    pub fn launch_at_login_supported() -> bool {
        AnyClass::get(c"SMAppService").is_some()
    }

    fn status() -> Option<SMAppServiceStatus> {
        if !launch_at_login_supported() {
            return None;
        }
        // SAFETY: the class exists (checked above), and the main-app service is always valid.
        Some(unsafe { SMAppService::mainAppService().status() })
    }

    pub fn launch_at_login(_app: &AppHandle) -> bool {
        status() == Some(SMAppServiceStatus::Enabled)
    }

    pub fn set_launch_at_login(_app: &AppHandle, enabled: bool) {
        if !launch_at_login_supported() {
            return;
        }
        // SAFETY: as in `status`.
        unsafe {
            let service = SMAppService::mainAppService();
            let _ = if enabled { service.registerAndReturnError() } else { service.unregisterAndReturnError() };
            // The user switched this app off in System Settings > General > Login Items
            // earlier; only they can switch it back on, so take them there.
            if enabled && service.status() == SMAppServiceStatus::RequiresApproval {
                SMAppService::openSystemSettingsLoginItems();
            }
        }
    }

    /// Versions up to 0.4 turned launch at login on with a Launch Agent plist. Replace it with
    /// SMAppService so the user's choice carries over. Inside the App Sandbox the home folder is
    /// the app's container, so there is nothing to find and this does nothing.
    pub fn migrate_launch_agent(app: &AppHandle) {
        let Some(home) = std::env::var_os("HOME") else { return };
        let plist = PathBuf::from(home)
            .join("Library/LaunchAgents")
            .join(format!("{}.plist", app.package_info().name));
        if plist.is_file() && std::fs::remove_file(&plist).is_ok() {
            set_launch_at_login(app, true);
        }
    }

    pub fn open_url(url: &str) {
        if let Some(url) = NSURL::URLWithString(&NSString::from_str(url)) {
            NSWorkspace::sharedWorkspace().openURL(&url);
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use tauri::AppHandle;
    use tauri_plugin_autostart::ManagerExt;

    pub fn launch_at_login_supported() -> bool {
        true
    }

    pub fn launch_at_login(app: &AppHandle) -> bool {
        #[cfg(windows)]
        if super::store::packaged() {
            return super::store::startup_task_enabled();
        }
        app.autolaunch().is_enabled().unwrap_or(false)
    }

    pub fn set_launch_at_login(app: &AppHandle, enabled: bool) {
        #[cfg(windows)]
        if super::store::packaged() {
            if !super::store::set_startup_task(enabled) {
                // The user switched the app off in Settings > Apps > Startup earlier; only they
                // can switch it back on, so take them there.
                open_url("ms-settings:startupapps");
            }
            return;
        }
        let manager = app.autolaunch();
        let _ = if enabled { manager.enable() } else { manager.disable() };
    }

    pub fn migrate_launch_agent(_app: &AppHandle) {}

    #[cfg(windows)]
    pub fn open_url(url: &str) {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        let (verb, target) = (wide("open"), wide(url));
        // SAFETY: both strings are NUL-terminated UTF-16 buffers that outlive the call.
        unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            );
        }
    }

    #[cfg(not(windows))]
    pub fn open_url(url: &str) {
        let _ = std::process::Command::new("xdg-open").arg(url).spawn();
    }
}

/// The Microsoft Store build runs inside an MSIX package. Windows ignores the registry Run key
/// that `tauri-plugin-autostart` writes from a package, so launch at login goes through the
/// package's StartupTask (declared in `src-tauri/msix/AppxManifest.xml`) instead.
#[cfg(windows)]
mod store {
    use std::sync::OnceLock;

    use windows::core::HSTRING;
    use windows::ApplicationModel::{StartupTask, StartupTaskState};

    /// Must match `TaskId` in `src-tauri/msix/AppxManifest.xml`.
    const TASK_ID: &str = "DrawOnScreenStartup";

    pub fn packaged() -> bool {
        static PACKAGED: OnceLock<bool> = OnceLock::new();
        *PACKAGED.get_or_init(|| {
            use windows_sys::Win32::Foundation::ERROR_INSUFFICIENT_BUFFER;
            use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
            let mut len = 0u32;
            // SAFETY: a zero length with a null buffer only asks for the required length. An
            // unpackaged process gets APPMODEL_ERROR_NO_PACKAGE instead.
            let result = unsafe { GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) };
            result == ERROR_INSUFFICIENT_BUFFER
        })
    }

    /// WinRT calls wait for their result on a worker thread, so the UI thread never blocks
    /// inside a single-threaded apartment.
    fn on_worker<T: Send + 'static>(f: impl FnOnce() -> windows::core::Result<T> + Send + 'static) -> Option<T> {
        std::thread::spawn(f).join().ok()?.ok()
    }

    fn task() -> windows::core::Result<StartupTask> {
        StartupTask::GetAsync(&HSTRING::from(TASK_ID))?.join()
    }

    fn is_on(state: StartupTaskState) -> bool {
        state == StartupTaskState::Enabled || state == StartupTaskState::EnabledByPolicy
    }

    pub fn startup_task_enabled() -> bool {
        on_worker(|| task()?.State()).is_some_and(is_on)
    }

    /// Returns false only when the user has blocked the task in Windows settings.
    pub fn set_startup_task(enabled: bool) -> bool {
        on_worker(move || {
            let task = task()?;
            if enabled {
                let state = task.RequestEnableAsync()?.join()?;
                Ok(state != StartupTaskState::DisabledByUser)
            } else {
                task.Disable()?;
                Ok(true)
            }
        })
        .unwrap_or(true)
    }
}

pub use imp::{launch_at_login_supported, migrate_launch_agent, open_url};

pub fn launch_at_login(app: &AppHandle) -> bool {
    imp::launch_at_login(app)
}

/// Turns launch at login on or off and returns the state the system actually ended up in.
pub fn set_launch_at_login(app: &AppHandle, enabled: bool) -> bool {
    imp::set_launch_at_login(app, enabled);
    imp::launch_at_login(app)
}
