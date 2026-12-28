using System;
using System.IO;
using System.Diagnostics;
using System.Collections.Generic;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

sealed partial class MainWindow {
    static readonly bool diagnosticsArg=Array.IndexOf(Environment.GetCommandLineArgs(),"--diagnostics")>=0;
    readonly bool diagnostics=diagnosticsArg ||
        File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"diagnostics.flag"));
    readonly Timer metrics=new Timer{Interval=1000};
    void Log(string message){
        if(!diagnostics)return;
        try {File.AppendAllText(Path.Combine(data,"diagnostics.log"),DateTime.Now.ToString("HH:mm:ss.fff")+" "+message+Environment.NewLine);} catch(IOException){}catch(UnauthorizedAccessException){}
    }
    void Observe(CoreWebView2 core) {
        if(!diagnostics)return;
        Log("started transport="+(String.IsNullOrEmpty(pipeName)?"tcp":"pipe"));
        if(metrics.Enabled)return;
        if(core!=null)core.WebResourceResponseReceived+=(s,e)=>{
            Uri u;
            if(Uri.TryCreate(e.Request.Uri,UriKind.Absolute,out u) && Local(e.Request.Uri) &&
                (u.AbsolutePath=="/api/search" || u.AbsolutePath=="/api/desktop-hls" || u.AbsolutePath=="/api/detail" || u.AbsolutePath=="/api/status"))
                Log(u.AbsolutePath+" "+e.Response.StatusCode);
        };
        if(core!=null)core.NavigationCompleted+=(s,e)=>Log("navigation "+e.IsSuccess+" "+e.WebErrorStatus);
        if(core!=null)core.ProcessFailed+=(s,e)=>Log("webview "+e.ProcessFailedKind);
        metrics.Tick+=delegate{
            if(!diagnosticsArg && !File.Exists(Path.Combine(root,"diagnostics.flag"))){
                metrics.Stop();return;
            }
            try{
                var ids=new HashSet<int>{Process.GetCurrentProcess().Id};
                foreach(string key in new[]{"LTV_HOST_PID","LTV_NODE_PID"}){
                    int id;
                    if(Int32.TryParse(Environment.GetEnvironmentVariable(key),out id))ids.Add(id);
                }
                if(!compact && core!=null)foreach(var info in core.Environment.GetProcessInfos())ids.Add(info.ProcessId);
                long working=0,commit=0;
                var detail=new List<string>();
                foreach(int id in ids) {
                    try {
                        using(var p=Process.GetProcessById(id)) {
                            var ws=p.WorkingSet64;var priv=p.PrivateMemorySize64;
                            working+=ws;commit+=priv;
                            detail.Add(p.ProcessName+"="+ws/1048576);
                        }
                    }catch(ArgumentException){}catch(InvalidOperationException){}
                }
                Log("workingMiB="+working/1048576+" privateMiB="+commit/1048576+" "+String.Join(" ",detail)+" visible="+video.Visible+
                    " "+(player==null?"idle":json.Serialize(player.Status)));
            }catch(Exception ex){Log(ex.Message);}
        };
        metrics.Start();
        FormClosing+=delegate{metrics.Stop();metrics.Dispose();};
    }
}
