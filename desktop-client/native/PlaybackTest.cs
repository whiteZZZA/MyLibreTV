using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Threading.Tasks;

class PlaybackTest {
    [STAThread] static int Main(string[] args){
        if(Mpv.RecoverySeconds(0)!=4 || Mpv.RecoverySeconds(1)!=7 || Mpv.RecoverySeconds(2)!=10 || Mpv.RecoverySeconds(99)!=10)
            throw new InvalidOperationException("Unexpected HLS recovery threshold");
        var w=new Form { ShowInTaskbar=false, StartPosition=FormStartPosition.Manual,Location=new Point(-3000,-3000),Size=new Size(480,320) };
        var panel=new Panel { Dock=DockStyle.Fill };
        w.Controls.Add(panel);
        int result=1;
        w.Shown+=async delegate {
            try {
                Uri address;
                bool remote=args.Length>0 && Uri.TryCreate(args[0],UriKind.Absolute,out address) &&
                    (address.Scheme==Uri.UriSchemeHttp || address.Scheme==Uri.UriSchemeHttps);
                string file=remote ? args[0] : Path.GetFullPath(args.Length==0 ? "sample.y4m" : args[0]);
                if(args.Length==0)using(var stream=File.Create(file)) {
                    var frame=new byte[160*90*3/2];
                    var header=System.Text.Encoding.ASCII.GetBytes("YUV4MPEG2 W160 H90 F25:1 Ip A1:1 C420jpeg\n");
                    stream.Write(header,0,header.Length);
                    for(int f=0;f<180;f++) {
                        var row=System.Text.Encoding.ASCII.GetBytes("FRAME\n");
                        stream.Write(row,0,row.Length);
                        for(int n=0;n<frame.Length;n++)frame[n]=(byte)(n<160*90?16+(f%100)*2:128);
                        stream.Write(frame,0,frame.Length);
                    }
                }
                using(var player=new Mpv(panel.Handle,file,0)) {
                    var json=new JavaScriptSerializer();
                    int phase=0;
                    for(int i=0;i<75;i++){
                        await Task.Delay(200);
                        var text=json.Serialize(player.Status);
                        var s=json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(text);
                        if(i%5==0)Console.WriteLine(text);
                        if(s.ContainsKey("error") && !String.IsNullOrEmpty(Convert.ToString(s["error"]))){Console.WriteLine("Playback error: "+s["error"]);break;}
                        if(!Convert.ToBoolean(s["running"]))break;
                        if(!s.ContainsKey("width") || (!remote && Convert.ToDouble(s["width"])!=(args.Length==0?160:Int32.Parse(args[1]))) || String.IsNullOrEmpty((string)s["videoOutput"]))continue;
                        if(phase==0 && Convert.ToDouble(s["position"])>0.1){player.Command("cycle","pause");phase=1;}
                        else if(phase==1 && Convert.ToBoolean(s["paused"])){player.Command("seek",3,"absolute+exact");phase=2;}
                        else if(phase==2 && Convert.ToDouble(s["position"])>=2.9){player.Command("set","pause","no");phase=3;}
                        else if(phase==3 && Convert.ToDouble(s["position"])>3.15){Console.WriteLine("PASS: embedded playback, pause, seek and resume. "+text);result=0;break;}
                    }
                }
                await Task.Delay(500);
            } catch(Exception ex){Console.WriteLine(ex);}
            w.Close();
        };
        Application.Run(w);return result;
    }
}

