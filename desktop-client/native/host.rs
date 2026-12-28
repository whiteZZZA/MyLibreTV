#![windows_subsystem = "windows"]
#[path="src-tauri/src/backend.rs"]
mod backend;
use std::{env,fs,io,process::Command,thread,time::Duration};
use std::ffi::c_void;

#[link(name="bcrypt")]
extern "system" { fn BCryptGenRandom(algorithm:*mut c_void, buffer:*mut u8, len:u32, flags:u32)->i32; }
#[link(name="user32")]
extern "system" { fn MessageBoxW(hwnd:*mut c_void, text:*const u16, title:*const u16, flags:u32)->i32; }
#[link(name="kernel32")]
extern "system" {
    fn CreateEventW(attrs:*mut c_void, manual:i32, initial:i32, name:*const u16) -> *mut c_void;
    fn SetEvent(event:*mut c_void) -> i32;
    fn CloseHandle(event:*mut c_void) -> i32;
}

struct ReadyEvent(*mut c_void);
impl ReadyEvent {
    fn new(name:&str) -> io::Result<Self> {
        let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        let raw = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, wide.as_ptr()) };
        if raw.is_null() { return Err(io::Error::last_os_error()); }
        Ok(Self(raw))
    }
    fn signal(&self) -> io::Result<()> {
        if unsafe { SetEvent(self.0) } == 0 {return Err(io::Error::last_os_error());}
        Ok(())
    }
}
impl Drop for ReadyEvent {
    fn drop(&mut self) { unsafe { CloseHandle(self.0); } }
}
fn run() -> io::Result<()> {
    let started = std::time::Instant::now();
    let dir=env::current_exe()?.parent().unwrap().to_owned();
    let data=if dir.join("portable.flag").is_file(){ dir.join("Data") }else{env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from)
        .ok_or_else(||io::Error::other("LOCALAPPDATA unavailable"))?.join("LibreTV Native")};
    fs::create_dir_all(&data)?;
    env::set_var("LTV_DATA",&data);
    env::remove_var("LTV_PIPE");
    env::remove_var("LIBRETV_LOCAL_LIBRARY");
    let mut bytes=[0u8;48];
    if unsafe{BCryptGenRandom(std::ptr::null_mut(),bytes.as_mut_ptr(),48,2)} != 0 {
        return Err(io::Error::other("Cannot initialize local session"));
    }
    let probe=std::net::TcpListener::bind(("127.0.0.1",0));
    let restricted = match probe {
        Ok(ref listener) => std::net::TcpStream::connect_timeout(&listener.local_addr()?,Duration::from_millis(250)).is_err(),
        Err(_) => true
    };
    drop(probe);
    if restricted || env::args_os().any(|v|v=="--compact") {
        let name=bytes[32..].iter().map(|b|format!("{b:02x}")).collect::<String>();
        env::set_var("LTV_PIPE",format!("LibreTV-{name}"));
    }
    let secret=bytes[..32].iter().map(|b|format!("{b:02x}")).collect::<String>();
    env::set_var("PASSWORD",&secret);
    env::set_var("PROXY_SECRET",&secret);
    for name in ["NODE_OPTIONS","NODE_PATH","SOURCE_ALLOW_PRIVATE","LIVE_ALLOW_PRIVATE"] {env::remove_var(name);}
    let event_name=format!("Local\\LibreTV-ready-{}",bytes[32..].iter().map(|b|format!("{b:02x}")).collect::<String>());
    let event=ReadyEvent::new(&event_name)?;
    let port=if dir.join("portable.flag").is_file() && env::var_os("LTV_PIPE").is_none(){
        backend::portable_port(&data)?
    }else{backend::PORT};
    let mut server=backend::Backend::launch_on(&dir.join("resources"),&data,port)?;
    let node_ms = started.elapsed().as_millis();
    let mut ui=Command::new(dir.join("LibreTV.Window.exe")).current_dir(&dir)
        .args(env::args_os().skip(1))
        .env("LTV_HOST_PID",std::process::id().to_string()).env("LTV_NODE_PID",server.pid().to_string())
        .env("LTV_READY_EVENT",&event_name)
        .env("LTV_ORIGIN",format!("http://127.0.0.1:{port}/")).env_remove("PASSWORD").spawn()?;
    let window_ms = started.elapsed().as_millis();
    let ready = server.wait_ready(&data, || Ok(ui.try_wait()?.is_some()))
        .and_then(|live| { if live {event.signal()?;} Ok(live) });
    match ready {
        Ok(false) => return Ok(()),
        Err(e) => { let _=ui.kill(); let _=ui.wait(); return Err(e); }
        Ok(true) => {}
    }
    if dir.join("diagnostics.flag").is_file() || env::args_os().any(|a|a=="--diagnostics") {
        let _ = fs::write(data.join("startup.log"),
            format!("node_spawn_ms={node_ms} window_spawn_ms={window_ms} server_ready_ms={}\n",started.elapsed().as_millis()));
    }
    loop {
        if ui.try_wait()?.is_some() {return Ok(())}
        if !server.running()? {
            let _ = ui.kill(); let _ = ui.wait();
            return Err(io::Error::other("本地服务意外退出，请重新启动 LibreTV。"));
        }
        thread::sleep(Duration::from_millis(250));
    }
}
fn main(){
    if let Err(err)=run() {
        let text:Vec<u16>=err.to_string().encode_utf16().chain(Some(0)).collect();
        let title:Vec<u16>="LibreTV 启动失败".encode_utf16().chain(Some(0)).collect();
        unsafe{MessageBoxW(std::ptr::null_mut(),text.as_ptr(),title.as_ptr(),16);}
        std::process::exit(1);
    }
}
