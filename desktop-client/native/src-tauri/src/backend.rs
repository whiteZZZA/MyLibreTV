use std::{
    fs, io::{self, Read, Write}, net::{SocketAddr, TcpListener, TcpStream},
    path::Path, process::{Child, Command, Stdio}, thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub const PORT: u16 = 8098;
pub const APP_URL: &str = "http://127.0.0.1:8098/";

fn address(port: u16) -> SocketAddr { SocketAddr::from(([127, 0, 0, 1], port)) }

/// WebView2 stores preferences per origin. Never move an existing profile to a new port.
pub fn portable_port(data: &Path) -> io::Result<u16> {
    let path = data.join("port.txt");
    match fs::read_to_string(&path) {
        Ok(raw) => return raw.trim().parse::<u16>().ok().filter(|p| (PORT..=8120).contains(p))
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "Invalid portable port in Data/port.txt")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    if data.join("WebView").exists() { return Ok(PORT); }
    let port = (PORT..=8120).find(|p| TcpListener::bind(address(*p)).is_ok())
        .ok_or_else(|| io::Error::new(io::ErrorKind::AddrInUse, "No available LibreTV port"))?;
    if port != PORT {
        let mut f = fs::OpenOptions::new().write(true).create_new(true).open(path)?;
        write!(f, "{port}")?;
    }
    Ok(port)
}

fn matching_health(response: &str, instance: &str) -> bool {
    response.starts_with("HTTP/1.1 200 ")
        && response.split_once("\r\n\r\n").is_some_and(|(_, body)| body.contains(instance))
}

fn is_ready(instance: &str, port: u16) -> bool {
    if let Ok(name)=std::env::var("LTV_PIPE") {
        let Ok(mut pipe)=fs::OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\{name}")) else {return false;};
        if pipe.write_all(b"GET /api/desktop-health HTTP/1.1\r\nHost: 127.0.0.1:8098\r\nConnection: close\r\n\r\n").is_err(){return false;}
        let mut response=Vec::new();
        let _=pipe.take(8192).read_to_end(&mut response);
        return matching_health(&String::from_utf8_lossy(&response),instance);
    }
    let Ok(mut stream) = TcpStream::connect_timeout(&address(port), Duration::from_millis(100)) else { return false; };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    if write!(stream, "GET /api/desktop-health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").is_err() { return false; }
    let mut response = Vec::new();
    let _ = stream.take(8192).read_to_end(&mut response);
    matching_health(&String::from_utf8_lossy(&response), instance)
}

/// Own exactly one backend process. Never connect to an unknown service on the port.
pub struct Backend { child: Child, instance: String, port: u16 }

impl Backend {
    pub fn start(resources: &Path, data: &Path) -> io::Result<Self> {
        let mut server = Self::launch(resources, data)?;
        server.wait_ready(data, || Ok(false))?;
        Ok(server)
    }

    pub fn launch(resources: &Path, data: &Path) -> io::Result<Self> {
        Self::launch_on(resources, data, PORT)
    }

    pub fn launch_on(resources: &Path, data: &Path, port: u16) -> io::Result<Self> {
        let node = resources.join("runtime/node.exe");
        let server = resources.join("server");
        if !node.is_file() || !server.join("server.js").is_file() {
            return Err(io::Error::new(io::ErrorKind::NotFound, "Installed runtime or standalone server is missing. Reinstall LibreTV."));
        }
        // Use a stable origin to preserve IndexedDB across launches. Fail closed if occupied.
        if std::env::var_os("LTV_PIPE").is_none() {
            TcpListener::bind(address(port)).map_err(|_| io::Error::new(io::ErrorKind::AddrInUse, format!("Port {port} is occupied. Close the older LibreTV desktop client first.")))?;
        }
        fs::create_dir_all(data)?;
        let instance = format!("libretv-{}-{}", std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos());
        let mut command = Command::new(node);
        command.current_dir(&server)
            .arg(server.join(if server.join("desktop-start.cjs").is_file() {"desktop-start.cjs"}else{"server.js"}))
            .env("NODE_ENV", "production")
            .env("HOSTNAME", "127.0.0.1")
            .env("PORT", port.to_string())
            .env("LIBRETV_DESKTOP_INSTANCE", &instance)
            .stdin(Stdio::null())
            .stdout(fs::File::create(data.join("server.log"))?)
            .stderr(fs::File::create(data.join("server-error.log"))?);
        #[cfg(windows)]
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        Ok(Self { child: command.spawn()?, instance, port })
    }

    // Let the WinForms shell initialize WebView2 while Node is starting.
    pub fn wait_ready(&mut self, data: &Path, mut cancelled: impl FnMut() -> io::Result<bool>) -> io::Result<bool> {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(45) {
            if cancelled()? { return Ok(false); }
            if let Some(status) = self.child.try_wait()? {
                return Err(io::Error::other(format!("Backend exited ({status}). See {}", data.join("server-error.log").display())));
            }
            if is_ready(&self.instance, self.port) { return Ok(true); }
            thread::sleep(Duration::from_millis(65));
        }
        Err(io::Error::new(io::ErrorKind::TimedOut, format!("Backend readiness check timed out. See {}", data.join("server.log").display())))
    }

    pub fn pid(&self) -> u32 { self.child.id() }
    pub fn running(&mut self) -> io::Result<bool> { Ok(self.child.try_wait()?.is_none()) }
    pub fn stop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); }
}

impl Drop for Backend { fn drop(&mut self) { self.stop(); } }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_existing_port_and_rejects_invalid_configuration() {
        let dir = std::env::temp_dir().join(format!("ltv-port-test-{}",std::process::id()));
        fs::create_dir(&dir).unwrap();
        fs::create_dir(dir.join("WebView")).unwrap();
        assert_eq!(portable_port(&dir).unwrap(), PORT);
        let path = dir.join("port.txt");
        fs::write(&path, "8099").unwrap();
        assert_eq!(portable_port(&dir).unwrap(), 8099);
        fs::write(&path, "8099/other").unwrap();
        assert!(portable_port(&dir).is_err());
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir.join("WebView")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn rejects_other_servers_and_wrong_instance() {
        assert!(!matching_health("HTTP/1.1 200 OK\r\n\r\nother", "instance-1"));
        assert!(!matching_health("HTTP/1.1 404 Not Found\r\n\r\ninstance-1", "instance-1"));
        assert!(!matching_health("HTTP/1.1 200 OK\r\nX-Unknown: instance-1\r\n\r\nother", "instance-1"));
        assert!(matching_health("HTTP/1.1 200 OK\r\n\r\ninstance-1", "instance-1"));
    }
}

