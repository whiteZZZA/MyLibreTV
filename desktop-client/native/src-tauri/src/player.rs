use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs::OpenOptions, io::{Read, Write}, path::PathBuf,
    process::{Child, Command, Stdio}, time::{Duration, Instant}, thread,
};
#[cfg(windows)]
use std::os::windows::{io::AsRawHandle, process::CommandExt};

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackState {
    running: bool,
    connected: bool,
    position: f64,
    duration: f64,
    ended: bool,
    hardware_decoder: Option<String>,
}

pub struct NativePlayer {
    path: PathBuf,
    child: Option<Child>,
    session: String,
    pipe: String,
    last: PlaybackState,
}

impl NativePlayer {
    pub fn new(path: PathBuf) -> Self {
        Self { path, child: None, session: String::new(), pipe: String::new(), last: PlaybackState::default() }
    }

    pub fn available(&self) -> bool { self.path.is_file() }

    pub fn start(&mut self, session: String, url: &str, title: &str, position: f64) -> Result<(), String> {
        if !self.available() { return Err("本安装包未包含 mpv 原生播放引擎".into()); }
        if session.is_empty() || session.len() > 80 || !session.bytes().all(|value| value.is_ascii_alphanumeric() || value == b'-') {
            return Err("无效的播放器会话".into());
        }
        self.close();
        let pipe = format!(r"\\.\pipe\libretv-{}-{}", std::process::id(), session);
        let mut command = Command::new(&self.path);
        if let Some(dir) = self.path.parent() { command.current_dir(dir); }
        // mpv pulls the stream directly, demuxes/decodes with FFmpeg, and renders through D3D11.
        // Keep EOF visible until the UI records completion. Config/scripts from the machine are ignored.
        command.args([
            "--no-config", "--no-terminal", "--no-ytdl", "--hwdec=auto",
            "--vo=gpu-next,gpu", "--gpu-context=d3d11", "--cache=yes",
            "--demuxer-readahead-secs=30", "--demuxer-max-bytes=128MiB",
            "--force-window=yes", "--keep-open=yes", "--osc=yes",
            "--save-position-on-quit=no",
        ])
            .arg(format!("--input-ipc-server={pipe}"))
            .arg(format!("--title=LibreTV · {}", title.chars().filter(|ch| !ch.is_control()).take(150).collect::<String>()))
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        if position.is_finite() && position > 0.0 { command.arg(format!("--start={position:.2}")); }
        command.arg("--").arg(url);
        #[cfg(windows)]
        command.creation_flags(0x08000000); // does not suppress the native D3D video window
        self.child = Some(command.spawn().map_err(|error| format!("无法启动 mpv: {error}"))?);
        self.session = session;
        self.pipe = pipe;
        self.last = PlaybackState { running: true, ..Default::default() };
        Ok(())
    }

    pub fn snapshot(&mut self, session: &str) -> Result<PlaybackState, String> {
        if session != self.session { return Ok(PlaybackState::default()); }
        let running = match self.child.as_mut() {
            None => false,
            Some(child) => child.try_wait().map_err(|error| error.to_string())?.is_none(),
        };
        self.last.running = running;
        if running { read_properties(&self.pipe, &mut self.last); }
        Ok(self.last.clone())
    }

    pub fn stop(&mut self, session: &str) { if self.session == session { self.close(); } }

    pub fn close(&mut self) {
        if let Some(mut child) = self.child.take() { let _ = child.kill(); let _ = child.wait(); }
        self.last.running = false;
        self.session.clear();
        self.pipe.clear();
    }
}

impl Drop for NativePlayer { fn drop(&mut self) { self.close(); } }

fn apply_property(state: &mut PlaybackState, id: u64, value: &Value) {
    match id {
        1 => if let Some(position) = value.as_f64() { state.position = position.max(0.0); },
        2 => if let Some(duration) = value.as_f64() { state.duration = duration.max(0.0); },
        3 => if let Some(ended) = value.as_bool() { state.ended = ended; },
        4 => state.hardware_decoder = value.as_str().map(String::from),
        _ => (),
    }
}

#[cfg(windows)]
fn read_properties(pipe: &str, state: &mut PlaybackState) {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn PeekNamedPipe(pipe: *mut c_void, buffer: *mut c_void, buffer_size: u32, read: *mut u32, available: *mut u32, left: *mut u32) -> i32;
    }
    // Open a new named-pipe connection for each bounded query; there is no public HTTP player API.
    let Ok(mut connection) = OpenOptions::new().read(true).write(true).open(pipe) else { return; };
    for (index, property) in ["time-pos", "duration", "eof-reached", "hwdec-current"].into_iter().enumerate() {
        let request = json!({ "command": ["get_property", property], "request_id": index + 1 });
        if writeln!(connection, "{request}").is_err() { return; }
    }
    let deadline = Instant::now() + Duration::from_millis(500);
    let mut bytes = Vec::new();
    let mut seen = 0u8;
    while Instant::now() < deadline && seen != 0b1111 {
        let mut available: u32 = 0;
        let success = unsafe { PeekNamedPipe(connection.as_raw_handle(), std::ptr::null_mut(), 0, std::ptr::null_mut(), &mut available, std::ptr::null_mut()) };
        if success == 0 { break; }
        if available == 0 { thread::sleep(Duration::from_millis(15)); continue; }
        let mut buffer = [0u8; 4096];
        let limit = (available as usize).min(buffer.len());
        let Ok(length) = connection.read(&mut buffer[..limit]) else { break; };
        if length == 0 { break; }
        bytes.extend_from_slice(&buffer[..length]);
        while let Some(end) = bytes.iter().position(|byte| *byte == b'\n') {
            let line = bytes.drain(..=end).collect::<Vec<_>>();
            let Ok(response) = serde_json::from_slice::<Value>(&line) else { continue; };
            let Some(id) = response.get("request_id").and_then(Value::as_u64) else { continue; };
            if (1..=4).contains(&id) {
                state.connected = true;
                seen |= 1 << (id - 1);
                if response.get("error").and_then(Value::as_str) == Some("success") {
                    if let Some(data) = response.get("data") { apply_property(state, id, data); }
                }
            }
        }
    }
}

#[cfg(not(windows))]
fn read_properties(_: &str, _: &mut PlaybackState) {}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn status_properties_update_playback() {
        let mut status = PlaybackState::default();
        apply_property(&mut status, 1, &json!(42.5));
        apply_property(&mut status, 2, &json!(100));
        apply_property(&mut status, 3, &json!(true));
        apply_property(&mut status, 4, &json!("d3d11va"));
        assert_eq!(status.position, 42.5);
        assert_eq!(status.duration, 100.0);
        assert!(status.ended);
        assert_eq!(status.hardware_decoder.as_deref(), Some("d3d11va"));
    }
}
