using System;
using System.Globalization;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Collections.Generic;

// All video frames stay in the native renderer. The UI only sees playback metadata.
sealed class Mpv : IDisposable {
    const string Library="libmpv-2.dll";
    [DllImport(Library)] static extern IntPtr mpv_create();
    [DllImport(Library)] static extern int mpv_initialize(IntPtr p);
    [DllImport(Library)] static extern int mpv_set_option_string(IntPtr p, string name, string value);
    [DllImport(Library)] static extern int mpv_set_property_string(IntPtr p, string name, string value);
    [DllImport(Library)] static extern int mpv_command_async(IntPtr p,ulong request,IntPtr[] args);
    [DllImport(Library)] static extern IntPtr mpv_wait_event(IntPtr p,double timeout);
    [DllImport(Library)] static extern IntPtr mpv_get_property_string(IntPtr p,string name);
    [DllImport(Library)] static extern IntPtr mpv_error_string(int error);
    [DllImport(Library)] static extern int mpv_request_log_messages(IntPtr p,string level);
    [DllImport(Library)] static extern void mpv_free(IntPtr ptr);
    [DllImport(Library)] static extern void mpv_terminate_destroy(IntPtr p);
    readonly IntPtr handle;
    volatile bool closed;
    volatile string failureError="";
    volatile object snapshot=new { running=true,connected=false,error="" };
    public object Status { get {return snapshot;} }
    readonly bool diagnostics, hls, interactive;
    long wheelTotal;
    int seekGeneration;
    long requestCounter, loadRequestId;
    internal static int RecoverySeconds(int interruptions) {
        return interruptions<=0 ? 4 : interruptions==1 ? 7 : 10;
    }
    public Mpv(IntPtr parent,string url,double position,bool diagnostics=false,string proxy="",bool interactive=false) {
        this.diagnostics=diagnostics; this.interactive=interactive;
        handle=mpv_create();
        if(handle==IntPtr.Zero)throw new Exception("无法创建 mpv 实例");
        try {
            Set("config","no"); Set("load-scripts","no");Set("ytdl","no");
            Set("input-default-bindings","no");Set("osc","no");Set("terminal","no");
            if(interactive){
                // 短剧播放器交互：点击画面暂停/继续，滚轮上/下切换上下集（通过 user-data 属性回报宿主）
                string conf=System.IO.Path.Combine(System.IO.Path.GetTempPath(),"libretv-mpv-interactive.conf");
                System.IO.File.WriteAllText(conf,"MBTN_LEFT cycle pause\nMBTN_LEFT_DBL cycle fullscreen\nWHEEL_UP set user-data/lr-wheel -1\nWHEEL_DOWN set user-data/lr-wheel 1\n",new UTF8Encoding(false));
                Set("input-conf",conf.Replace('\\','/'));
            }
            Set("wid",parent.ToInt64().ToString(CultureInfo.InvariantCulture));
            Set("vo","gpu-next,gpu");Set("hwdec","auto");Set("keep-open","yes");
            bool local=System.IO.Path.IsPathRooted(url);
            Set("cache",local?"auto":"yes");
            Uri remote;
            hls = !local && Uri.TryCreate(url,UriKind.Absolute,out remote) &&
                (remote.AbsolutePath.EndsWith(".m3u8",StringComparison.OrdinalIgnoreCase) || remote.AbsolutePath=="/api/desktop-hls");
            if(hls){
                // Give the first HLS segments some headroom before the playback clock starts.
                Set("cache-pause","yes");
                Set("cache-pause-initial","yes");
                Set("cache-pause-wait",RecoverySeconds(0).ToString(CultureInfo.InvariantCulture));
                Set("cache-secs","90");
            }
            Set("demuxer-readahead-secs",local?"2":hls?"90":"30");
            Set("demuxer-max-bytes",local?"16MiB":hls?"80MiB":"96MiB");
            Set("demuxer-max-back-bytes",local?"4MiB":hls?"8MiB":"16MiB");
            if(!local){
                Set("user-agent","Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
                Set("network-timeout","20");
                if(!String.IsNullOrWhiteSpace(proxy))Set("http-proxy",proxy);
            }
            if(position>0)Set("start",position.ToString("0.00",CultureInfo.InvariantCulture));
            if(mpv_initialize(handle)<0)throw new Exception("mpv 初始化失败");
            // Only surface warnings/errors to the UI; normal mpv chatter is unnecessary.
            mpv_request_log_messages(handle,"warn");
            loadRequestId=++requestCounter;
            CommandWithId(loadRequestId,"loadfile",url,"replace");
            Task.Run((Action)Monitor);
        }catch { mpv_terminate_destroy(handle);throw; }
    }
    void Set(string name,string value){
        if(mpv_set_option_string(handle,name,value)<0)throw new Exception("mpv 不支持参数 "+name);
    }
    public void Command(params object[] values){
        CommandWithId(++requestCounter,values);
    }
    void CommandWithId(long requestId,params object[] values){
        if(closed)return;
        IntPtr[] args=new IntPtr[values.Length+1];
        try{
            for(int i=0;i<values.Length;i++){
                byte[] bytes=Encoding.UTF8.GetBytes(Convert.ToString(values[i],CultureInfo.InvariantCulture)+"\0");
                args[i]=Marshal.AllocHGlobal(bytes.Length);
                Marshal.Copy(bytes,0,args[i],bytes.Length);
            }
            lock(this){
                if(!closed) {
                    if(mpv_command_async(handle,(ulong)requestId,args)<0)throw new Exception("mpv 操作失败");
                    if(values.Length>0 && (string)values[0]=="seek")System.Threading.Interlocked.Increment(ref seekGeneration);
                }
            }
        }finally{foreach(var ptr in args)if(ptr!=IntPtr.Zero)Marshal.FreeHGlobal(ptr);}
    }
    string Read(string property) {
        var value=mpv_get_property_string(handle,property);
        if(value==IntPtr.Zero)return "";
        try { return Marshal.PtrToStringAnsi(value); } finally {mpv_free(value);}
    }
    double Number(string property){
        double n;
        return Double.TryParse(Read(property),NumberStyles.Float,CultureInfo.InvariantCulture,out n) && !Double.IsNaN(n) && !Double.IsInfinity(n)?n:0;
    }
    double? Metric(string property){
        if(!diagnostics)return null;
        double n;
        if(Double.TryParse(Read(property),NumberStyles.Float,CultureInfo.InvariantCulture,out n) && !Double.IsNaN(n) && !Double.IsInfinity(n))return n;
        return null;
    }
    string ErrorText(int code,string extra=""){
        var ptr=mpv_error_string(code);
        string reason=ptr==IntPtr.Zero?"错误 "+code:Marshal.PtrToStringAnsi(ptr);
        string detail=(extra??"").Trim().Replace("\r"," ").Replace("\n"," ");
        if(detail.Length>240)detail=detail.Substring(detail.Length-240);
        return String.IsNullOrEmpty(detail)?reason:reason+": "+detail;
    }
    void Monitor(){
        bool loaded=false,playing=false,waiting=false;
        int stalls=0, generation=0, recent=0, recovery=RecoverySeconds(0);
        string lastLog="";
        double anchor=-1;
        var lastStall=DateTime.MinValue;
        var next=DateTime.UtcNow;
        try{
            while(!closed){
                var evt=mpv_wait_event(handle,0.1);
                int id=Marshal.ReadInt32(evt);
                if(id==1)break;
                if(id==2){ // MPV_EVENT_LOG_MESSAGE
                    var logData=Marshal.ReadIntPtr(evt,16);
                    if(logData!=IntPtr.Zero){
                        var textPtr=Marshal.ReadIntPtr(logData,IntPtr.Size*2);
                        if(textPtr!=IntPtr.Zero){
                            string message=Marshal.PtrToStringAnsi(textPtr)??"";
                            if(message.IndexOf("HTTP error",StringComparison.OrdinalIgnoreCase)>=0 ||
                               message.IndexOf("Failed to open",StringComparison.OrdinalIgnoreCase)>=0 ||
                               message.IndexOf("timeout",StringComparison.OrdinalIgnoreCase)>=0 ||
                               message.IndexOf("certificate",StringComparison.OrdinalIgnoreCase)>=0 ||
                               message.IndexOf("Forbidden",StringComparison.OrdinalIgnoreCase)>=0)
                                lastLog=message;
                        }
                    }
                    continue;
                }
                if(id==5 && Marshal.ReadInt32(evt,4)<0){
                    // Only a failed loadfile kills this playback session. A seek/pause
                    // issued while a slow stream is opening must not stop the player.
                    long requestId=Marshal.ReadInt64(evt,8);
                    if(requestId==loadRequestId){
                        failureError=ErrorText(Marshal.ReadInt32(evt,4),lastLog);
                        break;
                    }
                    continue;
                }
                if(id==7){
                    var details=Marshal.ReadIntPtr(evt,16);
                    if(details!=IntPtr.Zero && Marshal.ReadInt32(details)==4){
                        failureError=ErrorText(Marshal.ReadInt32(details,4),lastLog);
                        break;
                    }
                }
                if(id==8)loaded=true;
                if(DateTime.UtcNow<next)continue;
                next=DateTime.UtcNow.AddMilliseconds(200);
                var pos=Number("time-pos");
                var buffering=Read("paused-for-cache")=="yes";
                var paused=Read("pause")=="yes";
                if(interactive){
                    long wheelDelta;
                    if(Int64.TryParse(Read("user-data/lr-wheel"),out wheelDelta) && wheelDelta!=0){
                        wheelTotal+=wheelDelta;
                        mpv_set_property_string(handle,"user-data/lr-wheel","0");
                    }
                }
                int latestGeneration=System.Threading.Volatile.Read(ref seekGeneration);
                if(generation!=latestGeneration || Read("seeking")=="yes") {
                    generation=latestGeneration; playing=false; anchor=-1;
                }
                // A restored position alone does not mean frames have started advancing.
                if(loaded && !paused && !buffering) {
                    if(anchor<0)anchor=pos;
                    if(pos>anchor+0.15)playing=true;
                }
                if(!buffering && (DateTime.UtcNow-lastStall).TotalSeconds>90)recent=0;
                if(playing && buffering && !waiting && !paused) {
                    stalls++;recent++;
                    lastStall=DateTime.UtcNow;
                }
                if(hls) {
                    var desired=RecoverySeconds(recent);
                    if(desired!=recovery && mpv_set_property_string(handle,"cache-pause-wait",desired.ToString(CultureInfo.InvariantCulture))>=0)
                        recovery=desired;
                }
                waiting=buffering;
                snapshot=new { running=true, connected=loaded,error="",wheelTotal=wheelTotal,position=pos,duration=Number("duration"),
                    ended=Read("eof-reached")=="yes",paused,speed=Number("speed"),
                    volume=Number("volume"),hardwareDecoder=Read("hwdec-current"),width=Number("width"),height=Number("height"),videoOutput=Read("current-vo"),
                    buffering,stalls,bufferSeconds=Number("demuxer-cache-duration"),
                    recoverySeconds=hls ? recovery : 0,cacheBytes=Metric("demuxer-cache-state/fw-bytes"),
                    videoDrops=Metric("frame-drop-count"),decoderDrops=Metric("decoder-frame-drop-count"),
                    fps=Metric("container-fps"),avsync=Metric("avsync"),frames=Metric("estimated-frame-number") };
            }
        }finally{
            lock(this){closed=true;}
            if(failureError.Length>0)snapshot=new {running=false,error=failureError};
            else snapshot=new {running=false,error=""};
            mpv_terminate_destroy(handle);
        }
    }
    public void Dispose(){lock(this){closed=true;}}
}
