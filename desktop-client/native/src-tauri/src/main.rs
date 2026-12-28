#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod player;

use std::{path::PathBuf, sync::Mutex};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

struct DesktopState {
    backend: Mutex<backend::Backend>,
    player: Mutex<player::NativePlayer>,
}

fn resource_path(app: &tauri::App) -> tauri::Result<PathBuf> {
    let installed = app.path().resource_dir()?.join("resources");
    #[cfg(debug_assertions)]
    if !installed.join("server/server.js").is_file() {
        return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"));
    }
    Ok(installed)
}

#[tauri::command]
fn native_player_available(state: tauri::State<'_, DesktopState>) -> bool {
    state.player.lock().is_ok_and(|player| player.available())
}

#[tauri::command]
async fn native_player_start(app: tauri::AppHandle, session: String, url: String, title: String, position: f64) -> Result<(), String> {
    // Never pass arbitrary commands, local executable paths or shell arguments from the webview.
    let parsed: tauri::Url = url.parse().map_err(|_| "无效的播放地址".to_owned())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("原生引擎只接受 HTTP/HTTPS 视频地址".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<DesktopState>().player.lock().map_err(|_| "播放状态不可用".to_owned())?
            .start(session, parsed.as_str(), &title, position)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn native_player_state(app: tauri::AppHandle, session: String) -> Result<player::PlaybackState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<DesktopState>().player.lock().map_err(|_| "播放状态不可用".to_owned())?.snapshot(&session)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn native_player_stop(app: tauri::AppHandle, session: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<DesktopState>().player.lock().map_err(|_| "播放状态不可用".to_owned())?.stop(&session);
        Ok(())
    }).await.map_err(|error| error.to_string())?
}

fn run() -> tauri::Result<()> {
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![native_player_available, native_player_start, native_player_state, native_player_stop])
        .setup(|app| {
            let resources = resource_path(app)?;
            let data = app.path().app_local_data_dir()?;
            let backend = backend::Backend::start(&resources, &data)?;
            app.manage(DesktopState {
                backend: Mutex::new(backend),
                player: Mutex::new(player::NativePlayer::new(resources.join("mpv/mpv.exe"))),
            });
            let url = backend::APP_URL.parse()?;
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("LibreTV")
                .inner_size(1440.0, 900.0)
                .min_inner_size(860.0, 560.0)
                .data_directory(data.join("webview"))
                // Never expose native IPC to a site that the webview navigates to.
                .on_navigation(|url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(backend::PORT))
                .build()?;
            if let Some(icon) = app.default_window_icon() { window.set_icon(icon.clone())?; }
            Ok(())
        })
        .build(tauri::generate_context!())?;

    app.run(|app, event| {
        if matches!(event, RunEvent::Exit) {
            if let Some(state) = app.try_state::<DesktopState>() {
                if let Ok(mut player) = state.player.lock() { player.close(); }
                if let Ok(mut backend) = state.backend.lock() { backend.stop(); }
            }
        }
    });
    Ok(())
}

#[cfg(windows)]
fn report_error(message: &str) {
    use std::ffi::c_void;
    #[link(name = "user32")]
    extern "system" { fn MessageBoxW(hwnd: *mut c_void, text: *const u16, title: *const u16, flags: u32) -> i32; }
    let text: Vec<u16> = message.encode_utf16().chain(Some(0)).collect();
    let title: Vec<u16> = "LibreTV 启动失败".encode_utf16().chain(Some(0)).collect();
    unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), 0x10); }
}
#[cfg(not(windows))]
fn report_error(message: &str) { eprintln!("{message}"); }

fn main() {
    if let Err(error) = run() { report_error(&error.to_string()); std::process::exit(1); }
}
