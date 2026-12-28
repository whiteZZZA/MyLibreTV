using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading.Tasks;
using System.Collections.Generic;

// Same origin as ordinary loopback. Only activated when loopback TCP is inaccessible.
sealed partial class MainWindow {
    readonly string pipeName=Environment.GetEnvironmentVariable("LTV_PIPE");
    string token;
    async Task<Dictionary<string,object>> Api(string path,object request=null){
        byte[] body=request==null?new byte[0]:Encoding.UTF8.GetBytes(json.Serialize(request));
        string method=request==null?"GET":"POST";
        string response=await Task.Run(()=>{
            if(String.IsNullOrEmpty(pipeName)){
                var req=(System.Net.HttpWebRequest)System.Net.WebRequest.Create(origin+path);
                req.Proxy=null; req.Method=method; req.Timeout=45000;req.AllowAutoRedirect=false;
                req.Headers["Cookie"]="ltv_session="+token;
                if(body.Length>0){
                    req.ContentType="application/json";
                    using(var stream=req.GetRequestStream())stream.Write(body,0,body.Length);
                }
                using(var result=req.GetResponse())
                using(var reader=new StreamReader(result.GetResponseStream()))return reader.ReadToEnd();
            }
            string header=method+" /"+path+" HTTP/1.0\r\nHost: 127.0.0.1:8098\r\nCookie: ltv_session="+token+
                "\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: "+body.Length+"\r\n\r\n";
            var r=Exchange(Encoding.UTF8.GetBytes(header),body);
            if(r.Status!=200)throw new IOException("服务返回 "+r.Status);
            return Encoding.UTF8.GetString(r.Stream.ToArray());
        });
        Log(path.Split('?')[0]+" 200");
        return json.Deserialize<Dictionary<string,object>>(response);
    }
    sealed class Reply {public int Status;public MemoryStream Stream;}
    Reply Exchange(byte[] headers,byte[] body) {
        using(var client=new NamedPipeClientStream(".",pipeName,PipeDirection.InOut)) {
            client.Connect(5000);
            client.Write(headers,0,headers.Length);
            if(body.Length>0)client.Write(body,0,body.Length);
            using(var timer=new System.Threading.Timer(_=>client.Dispose(),null,45000,-1)){
                var bytes=new MemoryStream();
                var buffer=new byte[32768];
                for(int n;(n=client.Read(buffer,0,buffer.Length))>0;){
                    if(bytes.Length+n>64*1024*1024)throw new InvalidDataException("Local response size limit");
                    bytes.Write(buffer,0,n);
                }
                byte[] raw=bytes.GetBuffer();
                int start=0;
                for(int i=3;i<bytes.Length && i<65536;i++){
                    if(raw[i-3]==13 && raw[i-2]==10 && raw[i-1]==13 && raw[i]==10){start=i+1;break;}
                }
                if(start==0)throw new InvalidDataException("Missing HTTP headers");
                var lines=Encoding.UTF8.GetString(raw,0,start-4).Split(new string[]{"\r\n"},StringSplitOptions.None);
                var status=lines[0].Split(new char[]{' '},3);

                for(int i=1;i<lines.Length;i++) {
                    if(lines[i].StartsWith("Connection:",StringComparison.OrdinalIgnoreCase))continue;
                    if(lines[i].StartsWith("Transfer-Encoding:",StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("Unexpected transfer encoding");

                }
                return new Reply{Status=Int32.Parse(status[1]),
                    Stream=new MemoryStream(raw,start,(int)bytes.Length-start,false)};
            }
        }
    }
}
