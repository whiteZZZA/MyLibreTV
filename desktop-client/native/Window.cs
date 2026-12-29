using System;
using System.IO;
using System.Drawing;
using System.Diagnostics;
using System.Text;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Net;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

sealed partial class MainWindow : Form {
    readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    readonly string data = Environment.GetEnvironmentVariable("LTV_DATA") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LibreTV Native");
    readonly WebView2 web = new WebView2 { Dock=DockStyle.Fill };
    readonly Label loading = new Label {
        Dock=DockStyle.Fill, BackColor=Color.FromArgb(255,249,232), ForeColor=Color.FromArgb(47,43,65),
        Font=new Font("Microsoft YaHei UI",16,FontStyle.Bold), TextAlign=ContentAlignment.MiddleCenter,
        Text="LibreTV\r\n正在打开媒体库…"
    };
    readonly Panel video = new Panel { BackColor=Color.Black, Visible=false };
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength=16777216 };
    static readonly string origin = LoopbackOrigin();
    static string LoopbackOrigin() {
        var value = Environment.GetEnvironmentVariable("LTV_ORIGIN");
        for(int port=8098;port<=8120;port++){
            if(value=="http://127.0.0.1:"+port+"/")return value;
        }
        return "http://127.0.0.1:8098/";
    }
    string localPath, localKey, session, launchTitle;
    string StartAddress(){
        var args=Environment.GetCommandLineArgs();
        for(int i=1;i+1<args.Length;i++){
            if(args[i]!="--open-url")continue;
            var path=args[i+1];
            if(path.StartsWith("/") && !path.StartsWith("//") && path.IndexOf('\\')<0 && path.Length<=2048)
                return origin.TrimEnd('/')+path;
        }
        for(int i=1;i+1<args.Length;i++){
            if(args[i]!="--search" && args[i]!="--play-title")continue;
            var title=args[i+1].Trim();
            if(title.Length==0 || title.Length>100)break;
            if(args[i]=="--play-title")launchTitle=title;
            Log("search requested");
            return origin+"?s="+Uri.EscapeDataString(title);
        }
        return origin;
    }
    Mpv player;
    [UnmanagedFunctionPointer(CallingConvention.Winapi)] delegate IntPtr MpvWndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    delegate bool EnumChildProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW", SetLastError=true)] static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr newProc);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CallWindowProc(IntPtr lpPrevWndFunc, IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hWndParent, EnumChildProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
    const int GWLP_WNDPROC = -4;
    readonly Dictionary<IntPtr, IntPtr> mpvPrevProcs = new Dictionary<IntPtr, IntPtr>();
    MpvWndProc mpvWndProc;
    readonly Timer mpvInputTimer = new Timer { Interval = 120 };
    bool full;
    Rectangle saved;
    FormWindowState savedState;

    [STAThread] static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new MainWindow());
    }
    MainWindow(){
        Text="LibreTV"; Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        MinimumSize=new Size(820,520);
        var area=Screen.PrimaryScreen.WorkingArea;
        Size=new Size(Math.Min(1440,area.Width), Math.Min(900,area.Height));
        StartPosition=FormStartPosition.CenterScreen;
        Controls.Add(web); Controls.Add(video); video.BringToFront();
        Controls.Add(loading); loading.BringToFront();
        Shown += Initialize;
        FormClosing += delegate { Stop(); };
        mpvInputTimer.Tick += delegate { HookMpvWindow(); };
    }
    static bool Local(string url) {
        Uri uri;
        return Uri.TryCreate(url,UriKind.Absolute,out uri) && uri.GetLeftPart(UriPartial.Authority)+"/"==origin;
    }
    // Only an explicit user click on a known cloud sharing host may leave the app.
    static bool ShareUrl(string raw, out Uri uri) {
        if (!Uri.TryCreate(raw, UriKind.Absolute, out uri) || !uri.IsDefaultPort ||
            (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp) ||
            uri.UserInfo.Length != 0) return false;
        switch(uri.IdnHost.ToLowerInvariant()) {
            case "pan.baidu.com": case "yun.baidu.com": case "pan.quark.cn":
            case "drive.uc.cn": case "fast.uc.cn": case "www.alipan.com":
            case "www.aliyundrive.com": case "cloud.189.cn": case "pan.xunlei.com":
                return System.Text.RegularExpressions.Regex.IsMatch(uri.AbsolutePath, @"^/(s/[^/]+|share/|web/share|t/)");
            default: return false;
        }
    }
    async System.Threading.Tasks.Task WaitForServer() {
        var name=Environment.GetEnvironmentVariable("LTV_READY_EVENT");
        if(String.IsNullOrEmpty(name))throw new InvalidOperationException("请从 LibreTV.exe 启动。");
        Environment.SetEnvironmentVariable("LTV_READY_EVENT",null);
        using(var ready=System.Threading.EventWaitHandle.OpenExisting(name,System.Security.AccessControl.EventWaitHandleRights.Synchronize)) {
            if(!await System.Threading.Tasks.Task.Run(()=>ready.WaitOne(50000)))
                throw new TimeoutException("本地服务启动超时。");
        }
        Log("server ready");
    }
    async void Initialize(object sender,EventArgs args) {
        System.Threading.Tasks.Task ready=null;
        string failure;
        try {
            Log("initialize"); string key=Environment.GetEnvironmentVariable("PROXY_SECRET");
            Environment.SetEnvironmentVariable("PROXY_SECRET",null);
            if (String.IsNullOrEmpty(key)) throw new Exception("请使用 LibreTV.exe 启动应用。");
            string expiry=DateTimeOffset.UtcNow.AddDays(30).ToUnixTimeMilliseconds().ToString();
            using(var hmac=new HMACSHA256(Encoding.UTF8.GetBytes(key))) {
                var sign=BitConverter.ToString(hmac.ComputeHash(Encoding.UTF8.GetBytes(expiry))).Replace("-","").ToLowerInvariant();
                token=expiry+"."+sign;
            }
            ready=WaitForServer();
            if(!String.IsNullOrEmpty(pipeName)){await ready;Compact();return;}
            var env=await CoreWebView2Environment.CreateAsync(null, Path.Combine(data,"WebView"));
            Log("webview env"); await web.EnsureCoreWebView2Async(env);
            Log("webview ready"); var core=web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed=false;
            core.Settings.IsStatusBarEnabled=false;
            core.Settings.IsZoomControlEnabled=false;
            core.NavigationStarting += (s,e)=> { if (!Local(e.Uri)) e.Cancel=true; else Stop(); };
            core.NewWindowRequested += (s,e)=> {
                e.Handled=true;
                if(Local(e.Uri)) {core.Navigate(e.Uri); return;}
                Uri share;
                if(e.IsUserInitiated && Local(core.Source) && ShareUrl(e.Uri, out share)) {
                    try {
                        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(share.AbsoluteUri) { UseShellExecute=true });
                    } catch { Log("Unable to open the share in the browser"); }
                }
            };
            core.ContainsFullScreenElementChanged += (s,e)=> Fullscreen(core.ContainsFullScreenElement);
            core.WebMessageReceived += Message;
            var cookie=core.CookieManager.CreateCookie("ltv_session",token,"127.0.0.1","/");
            cookie.IsSecure=false;cookie.IsHttpOnly=true;cookie.SameSite=CoreWebView2CookieSameSiteKind.Strict;
            // Do not send credentials or navigate before the launcher verifies our server.
            await ready;
            if(IsDisposed || compact)return;
            core.CookieManager.AddOrUpdateCookie(cookie);
            core.NavigationCompleted+=(s,e)=>{if(!IsDisposed)loading.Hide();};
            core.ProcessFailed+=(s,e)=>{
                if(e.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessExited || e.ProcessFailedKind==CoreWebView2ProcessFailedKind.BrowserProcessExited)
                    BeginInvoke((Action)Compact);
            };
            Observe(core);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(File.ReadAllText(Path.Combine(root,"bridge.js")).Replace("__LIBRETV_ORIGIN__",origin.TrimEnd('/')));
            if(!compact && !IsDisposed)core.Navigate(StartAddress());
            return;
        } catch(Exception ex) {
            Log(ex.ToString());
            failure=ex.Message;
        }
        if(IsDisposed)return;
        if(ready!=null) {
            try { await ready; if(!IsDisposed)Compact(); return; }
            catch(Exception startup) { Log(startup.Message); failure=startup.Message; }
        }
        if(!IsDisposed){MessageBox.Show(failure,"LibreTV",MessageBoxButtons.OK,MessageBoxIcon.Error); Close();}
    }
    string LibraryFile(string key){
        string folder=Path.Combine(data,"Videos");
        using(var sha=SHA256.Create()){
            foreach(string file in Directory.EnumerateFiles(folder)){
                if((File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)continue;
                if(!System.Text.RegularExpressions.Regex.IsMatch(Path.GetExtension(file).ToLowerInvariant(),@"^\.(mp4|mkv|mov|m4v|ts|webm|avi|m2ts|flv|wmv)$"))continue;
                string hash=BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFileName(file)))).Replace("-","").ToLowerInvariant();
                if(hash==key)return file;
            }
        }
        throw new Exception("本地视频已移动或删除");
    }
    void Fullscreen(bool enter) {
        if(full==enter)return;
        full=enter;
        if(enter) {
            savedState=WindowState; saved=WindowState==FormWindowState.Normal?Bounds:RestoreBounds;
            var monitor=Screen.FromControl(this).Bounds;
            WindowState=FormWindowState.Normal; FormBorderStyle=FormBorderStyle.None; Bounds=monitor;
        } else {
            FormBorderStyle=FormBorderStyle.Sizable; Bounds=saved; WindowState=savedState;
        }
    }
    // mpv 画面的点击暂停/滚轮切集：直接子类化 mpv 的子窗口，拦截 WM_LBUTTONDOWN / WM_MOUSEWHEEL。
    void HookMpvWindow(){
        try{
            if(player==null || !player.Interactive || video.IsDisposed || !video.IsHandleCreated)return;
            var found=new List<IntPtr>();
            EnumChildWindows(video.Handle,delegate(IntPtr h,IntPtr l){
                if(IsWindow(h))found.Add(h);
                return true;
            },IntPtr.Zero);
            lock(mpvPrevProcs){
                foreach(IntPtr h in found){
                    if(mpvPrevProcs.ContainsKey(h))continue;
                    if(mpvWndProc==null)mpvWndProc=MpvWindowProc;
                    IntPtr prev=SetWindowLongPtr(h,GWLP_WNDPROC,Marshal.GetFunctionPointerForDelegate(mpvWndProc));
                    if(prev!=IntPtr.Zero){
                        mpvPrevProcs[h]=prev;
                        Log("mpv input hooked");
                    }
                }
                var dead=new List<IntPtr>();
                foreach(var kv in mpvPrevProcs)if(!IsWindow(kv.Key))dead.Add(kv.Key);
                foreach(IntPtr h in dead)mpvPrevProcs.Remove(h);
            }
        }catch{}
    }
    void UnhookMpvWindows(){
        List<KeyValuePair<IntPtr,IntPtr>> copy;
        lock(mpvPrevProcs){
            copy=new List<KeyValuePair<IntPtr,IntPtr>>(mpvPrevProcs);
            mpvPrevProcs.Clear();
        }
        foreach(var kv in copy){
            try{ if(IsWindow(kv.Key))SetWindowLongPtr(kv.Key,GWLP_WNDPROC,kv.Value); }catch{}
        }
    }
    IntPtr MpvWindowProc(IntPtr hWnd,uint msg,IntPtr wParam,IntPtr lParam){
        try{
            if(player!=null && player.Interactive){
                if(msg==0x0201){ // WM_LBUTTONDOWN：点击画面暂停/继续
                    player.Command("cycle","pause");
                    return IntPtr.Zero;
                }
                if(msg==0x020A){ // WM_MOUSEWHEEL：滚轮切上下集
                    int delta=(short)((wParam.ToInt64()>>16)&0xFFFF);
                    if(delta!=0)player.AddWheel(delta>0?-1:1);
                    return IntPtr.Zero;
                }
            }
        }catch{}
        IntPtr prev=IntPtr.Zero;
        lock(mpvPrevProcs){ mpvPrevProcs.TryGetValue(hWnd,out prev); }
        if(prev!=IntPtr.Zero)
            return CallWindowProc(prev,hWnd,msg,wParam,lParam);
        return IntPtr.Zero;
    }
    void Stop(){
        session=null;
        mpvInputTimer.Stop();
        UnhookMpvWindows();
        if(player!=null){player.Dispose();player=null;}
        video.Hide();
    }
    static double Number(Dictionary<string,object> a,string name) {
        var x=Convert.ToDouble(a[name]);
        if(Double.IsNaN(x)||Double.IsInfinity(x)||Math.Abs(x)>100000000) throw new Exception("参数无效");
        return x;
    }
    void LayoutVideo(Dictionary<string,object> a) {
        double scale=web.ClientSize.Width/Math.Max(1,Number(a,"viewport"));
        int x=(int)Math.Round(Number(a,"x")*scale), y=(int)Math.Round(Number(a,"y")*scale);
        int w=(int)Math.Round(Number(a,"w")*scale), h=(int)Math.Round(Number(a,"h")*scale);
        int top=(int)Math.Round(Number(a,"top")*scale);
        if(w<2||h<2||w>16000||h>16000||Convert.ToBoolean(a["hidden"])||y+h<=top||y>=ClientSize.Height) {video.Hide();return;}
        video.SetBounds(x,y,w,h);
        var clip=Rectangle.Intersect(new Rectangle(0,0,w,h),new Rectangle(-x,top-y,ClientSize.Width,Math.Max(0,ClientSize.Height-top)));
        var old=video.Region;video.Region=new Region(clip);if(old!=null)old.Dispose();
        video.Show();video.BringToFront();
    }
    string SelectFile(){
        using(var dialog=new OpenFileDialog { Title="打开本地视频", Filter="视频文件|*.mkv;*.mp4;*.avi;*.mov;*.webm;*.ts;*.m4v;*.flv;*.m2ts;*.wmv;*.y4m;*.mpg;*.mpeg;*.mts;*.vob;*.ogv",CheckFileExists=true,RestoreDirectory=true }) {
            if(dialog.ShowDialog(this)!=DialogResult.OK)return null;
            localPath=dialog.FileName;localKey="local-"+Guid.NewGuid().ToString("N");
            return localKey+"|"+Path.GetFileName(localPath);
        }
    }
    void StartPlayer(Dictionary<string,object> a){
        string url=(string)a["url"];
        Uri address;
        if(url==localKey && !String.IsNullOrEmpty(localPath))url=localPath;
        else if(!Uri.TryCreate(url,UriKind.Absolute,out address) || (address.Scheme!="https" && address.Scheme!="http") || address.UserInfo.Length!=0)
            throw new Exception("请重新选择本地文件或使用 HTTP(S) 视频地址。");
        else if(address.Host=="library.libretv.invalid")url=LibraryFile(address.AbsolutePath.TrimStart('/'));
        else url=address.AbsoluteUri;
        if(url.IndexOfAny(new char[]{'"','\r','\n','\0'})>=0)throw new Exception("视频地址无效");
        Stop();
        session=(string)a["session"];
        if(!compact)video.Size=new Size(640,360);
        if(Local(url) && new Uri(url).AbsolutePath=="/api/desktop-hls")Log("filtered HLS");
        Log("opening "+(System.IO.Path.IsPathRooted(url)?"local":"network"));
        string proxy="";
        Uri target=null;
        if(!System.IO.Path.IsPathRooted(url) && Uri.TryCreate(url,UriKind.Absolute,out target) &&
           (target.Host.Equals("127.0.0.1",StringComparison.OrdinalIgnoreCase) || target.Host.Equals("localhost",StringComparison.OrdinalIgnoreCase))){
            // Loopback stream proxies must never be sent through a system HTTP proxy.
            proxy="";
        } else if(!System.IO.Path.IsPathRooted(url) && target!=null && (target.Scheme=="http" || target.Scheme=="https")){
            try {
                var wp=System.Net.WebRequest.GetSystemWebProxy();
                if(!wp.IsBypassed(target)){
                    var candidate=wp.GetProxy(target);
                    if(candidate!=null && candidate.AbsoluteUri!=target.AbsoluteUri &&
                       (candidate.Scheme=="http" || candidate.Scheme=="https")) proxy=candidate.AbsoluteUri;
                }
            } catch { proxy=""; }
        }
        if(proxy.Length>0)Log("system proxy enabled for remote stream");
        object interactiveValue;
        bool interactive=a.TryGetValue("interactive",out interactiveValue) && interactiveValue!=null && Convert.ToBoolean(interactiveValue);
        player=new Mpv(video.Handle,url,Math.Max(0,Number(a,"position")),diagnostics,proxy,interactive);
        if(interactive){ mpvWndProc=MpvWindowProc; HookMpvWindow(); mpvInputTimer.Start(); }
    }
    void Send(params object[] values){
        if(player!=null)player.Command(values);
    }
    void ControlVideo(Dictionary<string,object> a) {
        switch((string)a["action"]) {
            case "pause": Send("cycle","pause");break;
            case "play": Send("set","pause","no");break;
            case "finish": Send("set","pause","yes");break;
            case "seek": Send("seek",Math.Max(0,Number(a,"value")),"absolute+exact");break;
            case "volume": Send("set","volume",Math.Max(0,Math.Min(100,Number(a,"value"))));break;
            case "speed": Send("set","speed",Math.Max(0.25,Math.Min(3,Number(a,"value"))));break;
            default: throw new Exception("未知操作");
        }
    }
    string updateState="idle", updateError="";
    long updateGot=0, updateTotal=-1;
    string updateFile=null;
    object UpdateStatus() {
        return new { state=updateState, got=updateGot, total=updateTotal, error=updateError };
    }
    void StartUpdateDownload(Dictionary<string,object> a) {
        string rawUrl = Convert.ToString(a["url"]);
        string rawName = Convert.ToString(a["fileName"]);
        Uri uri;
        if (String.IsNullOrEmpty(rawUrl) || !Uri.TryCreate(rawUrl, UriKind.Absolute, out uri) || uri.Scheme != Uri.UriSchemeHttps ||
            !(uri.Host.Equals("github.com", StringComparison.OrdinalIgnoreCase) || uri.Host.EndsWith(".githubusercontent.com", StringComparison.OrdinalIgnoreCase)))
            throw new Exception("更新地址无效");
        string name = Path.GetFileName(rawName ?? "");
        if (String.IsNullOrEmpty(name) || !name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) throw new Exception("更新文件名无效");
        string dir = Path.Combine(data, "Updates");
        Directory.CreateDirectory(dir);
        string target = Path.Combine(dir, name);
        updateState="downloading"; updateError=""; updateGot=0; updateTotal=-1; updateFile=target;
        Task.Run(delegate {
            string tmp = target + ".part";
            try {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(uri);
                req.UserAgent = "LibreTV-Updater/1.0";
                req.AllowAutoRedirect = true;
                req.Timeout = 30000;
                req.ReadWriteTimeout = 30000;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (Stream net = resp.GetResponseStream())
                using (FileStream fs = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None)) {
                    updateTotal = resp.ContentLength;
                    byte[] buf = new byte[81920]; int n;
                    while ((n = net.Read(buf, 0, buf.Length)) > 0) { fs.Write(buf, 0, n); updateGot += n; }
                }
                if (File.Exists(target)) File.Delete(target);
                File.Move(tmp, target);
                updateState = "ready";
            } catch (Exception ex) {
                updateError = ex.Message; updateState = "error";
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch {}
            }
        });
    }
    void LaunchUpdate() {
        if (updateState != "ready" || String.IsNullOrEmpty(updateFile) || !File.Exists(updateFile)) throw new Exception("更新尚未下载完成");
        string dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        string exe = Path.Combine(dir, "LibreTV.exe");
        bool portable = File.Exists(Path.Combine(dir, "portable.flag"));
        string updaterDir = Path.Combine(data, "Updates");
        Directory.CreateDirectory(updaterDir);
        string updater = Path.Combine(updaterDir, "apply-update.ps1");
        string q = "'" + updateFile.Replace("'", "''") + "'";
        string qi = "'" + dir.Replace("'", "''") + "'";
        string qe = "'" + exe.Replace("'", "''") + "'";
        string arg = "/S " + (portable ? "/PORTABLE " : "") + "/D=" + dir;
        string qa = "'" + arg.Replace("'", "''") + "'";
        string ps = "$ErrorActionPreference='SilentlyContinue'\r\n" +
            "for($i=0;$i -lt 180;$i++){\r\n" +
            "  $p=Get-Process -Name 'LibreTV.Window','LibreTV' -ErrorAction SilentlyContinue\r\n" +
            "  if(-not $p){break}\r\n" +
            "  Start-Sleep -Milliseconds 500\r\n" +
            "}\r\n" +
            "Start-Sleep -Milliseconds 600\r\n" +
            "Start-Process -FilePath " + q + " -ArgumentList " + qa + " -Wait\r\n" +
            "Start-Process -FilePath " + qe + " -WorkingDirectory " + qi + "\r\n";
        File.WriteAllText(updater, ps, new UTF8Encoding(true));
        ProcessStartInfo psi = new ProcessStartInfo("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + updater + "\"");
        psi.UseShellExecute = false; psi.CreateNoWindow = true; psi.WindowStyle = ProcessWindowStyle.Hidden;
        Process.Start(psi);
        Task.Delay(500).ContinueWith(delegate(Task t) {
            try { BeginInvoke((Action)delegate { Close(); }); } catch {}
        });
    }
    void Message(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
        if(!Local(e.Source) || !Local(web.Source.AbsoluteUri))return;
        int id=0;
        object result=null;
        string error=null;
        try{
            var request=json.Deserialize<Dictionary<string,object>>(e.WebMessageAsJson);
            id=Convert.ToInt32(request["id"]);
            var a=(Dictionary<string,object>)request["args"];
            var command=(string)request["command"];
            if(command=="native_player_available")result=true;
            else if(command=="take_launch_title"){
                result=launchTitle;launchTitle=null;
                if(result!=null)Log("exact match selected");
            }
            else if(command=="open_file"){
                // Don't run a modal dialog inside a WebView2 event callback.
                BeginInvoke((Action)delegate {
                    if(IsDisposed || !Local(web.Source.AbsoluteUri))return;
                    try { result=SelectFile(); } catch(Exception ex) { error=ex.Message; }
                    if(!IsDisposed && Local(web.Source.AbsoluteUri))
                        web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {id,result,error}));
                });
                return;
            }
            else if(command=="update_download"){StartUpdateDownload(a);result=new {started=true};}
            else if(command=="update_state")result=UpdateStatus();
            else if(command=="update_install"){LaunchUpdate();result=new {restarting=true};}
            else if(command=="native_player_start")StartPlayer(a);
            else if(session!=null && session==(string)a["session"] && player!=null) {
                switch(command){
                    case "native_player_stop":Stop(); break;
                    case "native_player_state":result=player.Status;break;
                    case "layout":LayoutVideo(a);break;
                    case "control":ControlVideo(a);break;
                }
            } else if(command=="native_player_state"){

                result=new {running=false};
            }
        }catch(Exception ex){error=ex.Message;Log("player error: "+error);}
        if(id!=0)web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {id,result,error}));
    }
}
