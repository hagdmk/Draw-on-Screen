# Draw on Screen

A lightweight screen annotation tool for macOS and Windows. Draw on top of anything on your screen, then switch back to clicking through to the apps underneath, without losing what you drew. On iPad and Android tablets it installs as a web app for drawing on a board or on a photo.

![Circling a bar, drawing an arrow and highlighting a line on a slide, then moving the circle and arrow with the select tool and typing a note with the text tool](docs/images/desktop-demo.gif)

Built with [Tauri 2](https://tauri.app): the drawing engine is TypeScript on an HTML canvas, and the native shell is Rust using the operating system's own web view (WebView2 on Windows, WKWebView on macOS). No browser engine is bundled, so the app stays small and light on memory.

> **Status (v0.6.0):** overlay with click-through on every screen, floating toolbar, pen, brush, highlighter, line, arrow, rectangle, ellipse, eraser, select and move, text, colors including rainbow, three thicknesses, undo/redo, launch at startup, and the tablet web app. Auto-erase and image export on the desktop come next.

## Install

```sh
git clone https://github.com/hagdmk/draw-on-screen.git
cd draw-on-screen
```

Then run the one file for your system:

| System | Run | Requirements |
| --- | --- | --- |
| Windows 10 (1803+) / 11 | Double-click `run-windows.bat` | None |
| macOS 11+ (Apple Silicon or Intel) | Double-click `run-macos.command` | None |

The launcher downloads the latest prebuilt app from [Releases](https://github.com/hagdmk/draw-on-screen/releases), checks its SHA-256 checksum, installs it for your user account (no admin rights), and starts it:

- **Windows:** installed to `%LOCALAPPDATA%\Programs\Draw on Screen`, with a Start menu entry and a desktop icon.
- **macOS:** installed to `~/Applications`, so it shows up in Launchpad and Spotlight.

After that, start it from the icon like any other app. To update, `git pull` and run the launcher again. To remove everything, run it with `--uninstall`.

If you downloaded the repository as a ZIP instead of cloning it, macOS drops the executable flag. Restore it once:

```sh
chmod +x run-macos.command
```

## Using it

<img src="docs/images/toolbar.png" alt="The floating toolbar" width="112" align="right" />

A floating toolbar appears at the right edge of the screen and in the taskbar (Dock on macOS), so you can always see that the app is running. Drag it by the bar at the top; the dash button minimizes it.

The toolbar, from top to bottom:

1. **Draw / Drawing**: switches between drawing and click-through.
2. **Tools**: pen, brush, highlighter, line, arrow, rectangle, ellipse, eraser, select, text (keys `1` to `9`, then `0`).
3. **Colors**: eight presets, rainbow, and a custom color.
4. **Thickness**: thin, medium, thick.
5. **Undo, redo, clear all, and Settings** (gear).

A typical session:

1. Press `Ctrl+Shift+D` (`Cmd+Shift+D` on macOS), or pick a tool on the toolbar. A "Drawing mode" banner appears at the top of the screen.
2. Draw over anything: circle a number, point with an arrow, highlight a line, type a note.
3. Press `Esc` or click **Drawing** to go back to click-through. Your drawing stays on screen, and the apps underneath work normally again.
4. Press `Delete` while drawing, or the trash button, to clear everything. With something selected, `Delete` removes only that.

![Annotations over a slide in drawing mode: a circle, an arrow, a highlight and a typed note](docs/images/desktop-drawing.png)

<sub>Screenshots and GIFs come from the app's own pages running in a browser (`capture/desktop.html`, opened with `npm run dev`). The desktop images show the real toolbar and drawing layer over a sample slide window, not a capture of an actual macOS or Windows desktop.</sub>

- Pick a tool to start drawing. The **Draw** button switches between drawing and click-through: in click-through mode your drawing stays visible but clicks go to the apps underneath.
- Tools: pen, brush, highlighter, line, arrow, rectangle, ellipse, eraser (removes whole strokes, shapes and text). Hold `Shift` for straight 45-degree lines, squares and circles.
- **Select** (key `9`) moves what you drew:
  - Click or tap a line or shape to select it, then drag it. Dragging an unselected one picks it and moves it in one go.
  - Drag on an empty spot to draw a box; everything the box touches is selected. Drag inside the selection to move it all together.
  - `Shift`+click adds an item to the selection or takes it out.
  - `Delete` or `Backspace` removes the selection. Each move or delete is one undo step.
- **Text** (key `0`) types a note on the screen:
  - Click where the text should go and type. `Enter` finishes; `Shift+Enter` starts a new line. `Esc` or clicking elsewhere also finishes. Korean and other input methods work as usual.
  - The color comes from the color buttons, and the size from the thickness buttons (thin, medium, thick give small, medium and large text). Pick them before you click.
  - Click existing text with the text tool to change its words. Move or delete it with the select tool, or erase it with the eraser.
  - While a text box is open, the number keys, `Backspace` and `Esc` go to the text box instead of switching tools.
- Colors: eight presets, rainbow, and a custom color picker. Three thicknesses.
- You can draw on every connected screen. Undo, redo and clear apply to all of them.
- Plugging in, unplugging or swapping a screen, or changing its resolution, scaling or arrangement, is picked up within about two seconds, with no restart. Your drawing is kept, and a newly connected screen shows it too.
- The gear button opens **Settings**:

  <img src="docs/images/settings.png" alt="Settings view of the toolbar" width="112" />

  - **Screens**: **One screen** keeps each stroke on the screen where it started, so it stops at the screen edge. **All screens** (the default) lets a stroke or shape carry on when the pointer moves to another screen.
  - **Launch at startup** (off until you turn it on; on macOS it needs macOS 13 or later and is hidden on older versions).
  - **Privacy policy** opens [the privacy policy](https://hagdmk.github.io/Draw-on-Screen/privacy.html) in your browser. The app collects no data.
  - **Quit**.

The tray icon (Windows notification area, macOS menu bar) has the same options plus **Show toolbar**.

### Shortcuts

| Action | Windows | macOS |
| --- | --- | --- |
| Start / stop drawing | `Ctrl+Shift+D` | `Cmd+Shift+D` |
| Stop drawing | `Esc` | `Esc` |
| Pick a tool (while drawing) | `1` to `9`, `0` | `1` to `9`, `0` |
| Undo | `Ctrl+Z` | `Cmd+Z` |
| Redo | `Ctrl+Y` or `Ctrl+Shift+Z` | `Cmd+Shift+Z` |
| Delete the selection | `Delete` or `Backspace` | `delete` or `fn+delete` |
| Clear everything (nothing selected) | `Delete` | `fn+delete` |
| Quit | `Ctrl+Shift+Q` | `Cmd+Shift+Q` |

`Esc`, the number keys, undo/redo, `Delete` and `Backspace` belong to Draw on Screen only while drawing; in click-through mode they go to your other apps as usual.

## Platform notes

### macOS

- Drawing and global shortcuts need no special permission. Saving a screenshot that includes the screen behind your drawing (a later step) will ask for **Screen Recording** permission in System Settings > Privacy & Security.
- Launch at startup registers the app as a login item (macOS 13 or later), listed in System Settings > General > Login Items. Versions up to 0.4 used a Launch Agent in `~/Library/LaunchAgents`; it is replaced by the login item the first time a newer version starts.
- The release app is ad-hoc signed, not notarized. Because the launcher downloads it with `curl`, macOS does not mark it as quarantined and Gatekeeper does not block it. The launcher only downloads from this repository's releases and verifies the checksum first.
- Transparent windows use Tauri's `macOSPrivateApi` option. Tauri warns that this may stop the app from being accepted on the Mac App Store; the App Store build below is being submitted to find out.

### Windows

- WebView2 is preinstalled on Windows 11 and on up-to-date Windows 10. If it is missing, install the [Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).
- Launch at startup adds an entry under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`; you can also see it in Task Manager > Startup apps.
- The overlay cannot appear above games running in exclusive fullscreen. Windowed and borderless fullscreen work.

### iPad and Android tablets

The tablet version is a web app with the same tools. Tablets do not let a web app draw over other apps (iPadOS does not allow it for any app), so it works as a whiteboard and for drawing on photos and screenshots.

Install it from **https://hagdmk.github.io/Draw-on-Screen/**:

- **iPad:** open the link in Safari, tap the Share button, then **Add to Home Screen**.
- **Galaxy Tab and other Android tablets:** open the link in Chrome or Samsung Internet, open the menu, then **Install app** or **Add to Home screen**.

It then opens full screen from its icon and works offline. Updates arrive on their own the next time it opens online.

![Drawing and typing labels on the board, moving a shape with the select tool, switching to the dark board, then marking up a worksheet photo with a highlight, circles, an arrow and a typed answer](docs/images/tablet-demo.gif)

- Draw with Apple Pencil, S Pen or a finger. Once a pen has been used, touches are ignored so your palm can rest on the screen.
- Extra buttons: **Add photo** (tap again to remove it), **Save as image** (the share sheet offers Save Image or Files; elsewhere it downloads a PNG), and **Board color** (white or dark).
- Select and text work with a pen or finger too: tap a line to select it and drag it, or tap with the text tool to type with the on-screen keyboard.
- The drawing is not kept when the app is closed; save it as an image first.

| Whiteboard | Drawing on a photo |
| --- | --- |
| ![Boxes labelled with the text tool, arrows, a highlight, a rainbow line and a typed note on the white board](docs/images/tablet-board.png) | ![A worksheet photo marked up with a highlight, circles, an arrow and the typed answer](docs/images/tablet-photo.png) |

## Build from source

Requirements: [Node.js](https://nodejs.org) 20+ and [Rust](https://rustup.rs). On Windows, Rust also needs the Visual Studio C++ Build Tools (rustup offers to install them). On macOS, it needs the Xcode Command Line Tools (`xcode-select --install`).

```sh
# Windows
run-windows.bat --build

# macOS
./run-macos.command --build
```

This builds the app and installs it the same way as a downloaded release. The launchers also fall back to building from source automatically when no release exists yet and Rust is installed.

## Development

```sh
npm install
npm run dev          # Drawing engine only, in a browser at http://localhost:1420
npm run dev:web      # Tablet web app, at http://localhost:1421 (add --host to open it on a tablet)
npx tauri dev        # Full desktop app with hot reload
npm test             # Unit tests (Vitest)
npm run typecheck
```

### Project layout

```
run-windows.bat        Windows installer/launcher
run-macos.command      macOS installer/launcher
src/
  core/                Shared drawing engine (no platform code)
  desktop/             Bridge to the Rust shell
  main.ts              Overlay page: input handling and rendering
  toolbar.ts           Floating toolbar page
  web.ts               Tablet web app: board, photo, save as image
web/                   Tablet web app page, manifest, icons and offline support
src-tauri/
  src/main.rs          Windows, click-through, shortcuts, tray
  src/system.rs        Launch at startup and opening links, per platform
  Info.plist           Extra macOS Info.plist keys (export compliance)
  appstore/            Mac App Store entitlements (App Sandbox)
  capabilities/        Allow-list of what the page may call
  tauri.conf.json
tests/                 Unit tests for the drawing engine
capture/               Page for README screenshots: the real overlay and toolbar over a sample slide
scripts/               Mac App Store build
.github/workflows/     CI, release builds and the web app on GitHub Pages
```

### Releasing

1. Bump `version` in `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and `src-tauri/tauri.conf.json`, and merge that to `main`.
2. Create the tag: either `git tag v0.1.0 && git push origin v0.1.0`, or on GitHub open **Releases > Draft a new release**, type the new tag (for example `v0.1.0`) on `main`, and click **Publish release**.
3. The **Release** workflow builds Windows (x64) and macOS (universal) binaries, writes their checksums, and publishes them. The launchers pick up the new version on their next run.

### Mac App Store build

The App Store build is the same app, signed with your Apple certificates and run inside the App Sandbox (entitlements in `src-tauri/appstore/Entitlements.plist`). On a Mac with the Apple Distribution and Mac Installer Distribution certificates installed and a Mac App Store provisioning profile for `io.github.hagdmk.drawonscreen`:

```sh
TEAM_ID=ABCDE12345 PROVISIONING_PROFILE=path/to/profile.provisionprofile scripts/build-appstore.sh
```

It writes a signed `Draw on Screen.pkg` under `src-tauri/target/universal-apple-darwin/release/bundle/`; upload it with the Transporter app. The GitHub releases stay ad-hoc signed and unsandboxed.

The tablet web app is published separately: the **Web app** workflow deploys it to GitHub Pages on every push to `main`. Turn this on once under **Settings > Pages > Build and deployment > Source: GitHub Actions**.

## Known limitations

- Whether the overlay shows above macOS apps in native fullscreen still needs testing.
