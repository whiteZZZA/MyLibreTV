#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use std::{
    env, fs,
    io::{self, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

const PORT: u16 = 8098;
const READY_TIMEOUT: Duration = Duration::from_secs(45);
const APP_URL: &str = "http://127.0.0.1:8098/";

fn app_data() -> io::Result<PathBuf> {
    let dir = match env::var_os("LIBRETV_DESKTOP_DATA_DIR") {
        Some(path) => PathBuf::from(path),
        None => env::var_os("LOCALAPPDATA").map(PathBuf::from)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "LOCALAPPDATA is not set"))?
            .join("LibreTV Desktop"),
    };
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn is_project_root(path: &Path) -> bool {
    path.join("package.json").is_file()
        && path.join("src/app").is_dir()
        && path.join("next.config.ts").is_file()
        && path.join("node_modules/next/dist/bin/next").is_file()
}

fn project_root() -> io::Result<PathBuf> {
    if let Some(root) = env::var_os("LIBRETV_PROJECT_DIR") {
        let path = PathBuf::from(root);
        if is_project_root(&path) { return Ok(path); }
        return Err(io::Error::new(io::ErrorKind::NotFound, "LIBRETV_PROJECT_DIR is not a built LibreTV project"));
    }
    let exe = env::current_exe()?;
    for path in exe.ancestors().skip(1) {
        if is_project_root(path) { return Ok(path.to_path_buf()); }
    }
    for path in env::current_dir()?.ancestors() {
        if is_project_root(path) { return Ok(path.to_path_buf()); }
    }
    Err(io::Error::new(io::ErrorKind::NotFound, "Cannot find LibreTV project. Keep this executable in the desktop-client folder or set LIBRETV_PROJECT_DIR."))
}

fn port_addr() -> SocketAddr { SocketAddr::from(([127, 0, 0, 1], PORT)) }

fn server_ready() -> bool {
    let Ok(mut stream) = TcpStream::connect_timeout(&port_addr(), Duration::from_millis(500)) else { return false };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    if stream.write_all(b"GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:8098\r\nConnection: close\r\n\r\n").is_err() { return false; }
    let mut text = Vec::new();
    let _ = stream.take(32_768).read_to_end(&mut text);
    let response = String::from_utf8_lossy(&text);
    is_libretv_response(&response)
}

fn is_libretv_response(response: &str) -> bool {
    response.starts_with("HTTP/1.1 200 ") && response.contains("\"passwordRequired\"")
        && response.contains("\"defaultSources\"") && response.contains("\"version\"")
}

fn hidden(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW: backend only, not desktop window
    command
}

fn start_server(root: &Path, data: &Path) -> io::Result<Option<Child>> {
    if server_ready() { return Ok(None); }
    // Do not commandeer an occupied port; guard against a service already starting.
    if TcpListener::bind(port_addr()).is_err() {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(8) {
            if server_ready() { return Ok(None); }
            thread::sleep(Duration::from_millis(350));
        }
        return Err(io::Error::new(io::ErrorKind::AddrInUse, format!("Port {PORT} is occupied by another process.")));
    }
    if !root.join(".next/BUILD_ID").is_file() {
        return Err(io::Error::new(io::ErrorKind::NotFound, "Production build not found. Run desktop-client/build-client.ps1 first."));
    }
    let portable_node = root.join("desktop-client/runtime/node.exe");
    let node = if portable_node.is_file() { portable_node } else { PathBuf::from("node.exe") };
    let out = fs::File::create(data.join("server.log"))?;
    let err = fs::File::create(data.join("server-error.log"))?;
    let mut command = Command::new(node);
    command.current_dir(root)
        .arg(root.join("node_modules/next/dist/bin/next"))
        .args(["start", "-p", &PORT.to_string(), "-H", "127.0.0.1"])
        .stdin(Stdio::null())
        .stdout(Stdio::from(out)).stderr(Stdio::from(err));
    let mut child = hidden(&mut command).spawn()?;
    let start = Instant::now();
    while start.elapsed() < READY_TIMEOUT {
        if server_ready() { return Ok(Some(child)); }
        if let Some(status) = child.try_wait()? {
            return Err(io::Error::other(format!("LibreTV server exited ({status}). See server-error.log in {}.", data.display())));
        }
        // When launched from a restricted environment, loopback HTTP may not
        // be accessible to this process even though the browser and the child
        // server can communicate. Only trust our newly created child's
        // readiness log, never treat an unrelated listening port as healthy.
        if fs::read_to_string(data.join("server.log"))
            .is_ok_and(|log| log.contains("Ready in") && log.contains("127.0.0.1:8098")) {
            return Ok(Some(child));
        }
        thread::sleep(Duration::from_millis(300));
    }
    let _ = child.kill(); let _ = child.wait();
    Err(io::Error::new(io::ErrorKind::TimedOut, "Server did not become ready within 45 seconds."))
}

fn chromium_executable() -> io::Result<PathBuf> {
    // Prefer Edge included with Windows; allow Chrome as a fallback.
    for subpath in ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"] {
        for var in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
            if let Some(base) = env::var_os(var) {
                let path = PathBuf::from(base).join(subpath);
                if path.is_file() { return Ok(path); }
            }
        }
    }
    Err(io::Error::new(io::ErrorKind::NotFound, "Microsoft Edge or Google Chrome is required."))
}

fn run() -> io::Result<()> {
    let root = project_root()?;
    let data = app_data()?;
    let args: Vec<_> = env::args().skip(1).collect();
    if args.iter().any(|a| a == "--check") {
        if !root.join(".next/BUILD_ID").is_file() { return Err(io::Error::other("Run the frontend production build first.")); }
        let browser = chromium_executable()?;
        fs::write(data.join("client-check.txt"), format!("Project: {}\nBuild: OK\nBrowser: {}\nApp: {}\n", root.display(), browser.display(), APP_URL))?;
        return Ok(());
    }
    let browser = chromium_executable()?;
    let mut server = start_server(&root, &data)?;
    // A dedicated Chromium profile keeps history, local settings and downloads separate
    // from the user's ordinary browser. Stable origin preserves them across updates.
    let profile = data.join("browser-profile");
    fs::create_dir_all(&profile)?;
    let browser_log = fs::File::create(data.join("browser-error.log"))?;
    let launched = Command::new(browser)
        .arg(format!("--app={APP_URL}"))
        .arg(format!("--user-data-dir={}", profile.display()))
        .args(["--no-first-run", "--no-default-browser-check", "--disable-background-mode", "--window-size=1440,900"])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::from(browser_log))
        .spawn();
    match launched {
        Ok(mut window) => {
            // First instance owns the backend. If another window is already using
            // the profile, the Chromium launcher returns quickly; only the original
            // Rust process owns the server and does its eventual cleanup.
            let status = window.wait();
            if let Some(child) = server.as_mut() { let _ = child.kill(); let _ = child.wait(); }
            if !status?.success() {
                return Err(io::Error::other(format!("Browser process exited unexpectedly. See browser-error.log in {}.", data.display())));
            }
            Ok(())
        }
        Err(error) => {
            if let Some(child) = server.as_mut() { let _ = child.kill(); let _ = child.wait(); }
            Err(error)
        }
    }
}

#[cfg(windows)]
fn show_error(message: &str) {
    use std::ffi::c_void;
    #[link(name = "user32")]
    extern "system" { fn MessageBoxW(hwnd: *mut c_void, text: *const u16, title: *const u16, flags: u32) -> i32; }
    let text: Vec<u16> = message.encode_utf16().chain(Some(0)).collect();
    let title: Vec<u16> = "LibreTV 桌面客户端".encode_utf16().chain(Some(0)).collect();
    unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), 0x10); }
}

#[cfg(not(windows))]
fn show_error(message: &str) { eprintln!("{message}"); }

fn main() {
    if let Err(error) = run() {
        let message = format!("LibreTV 启动失败 / Startup failed:\n{error}");
        if let Ok(data) = app_data() { let _ = fs::write(data.join("client-error.log"), &message); }
        if !env::args().any(|arg| arg == "--check") { show_error(&message); }
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn status_rejects_unrelated_server() {
        assert!(!is_libretv_response("HTTP/1.1 200 OK\r\n\r\n{}"));
        assert!(!is_libretv_response("HTTP/1.1 404 Not Found\r\n\r\n{\"passwordRequired\":false,\"defaultSources\":[],\"version\":\"1\"}"));
    }
    #[test] fn status_accepts_libretv_server() {
        assert!(is_libretv_response("HTTP/1.1 200 OK\r\n\r\n{\"passwordRequired\":false,\"defaultSources\":[],\"version\":\"1\"}"));
    }
}
