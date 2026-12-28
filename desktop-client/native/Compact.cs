using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using System.Threading.Tasks;
using Row=System.Collections.Generic.Dictionary<string,object>;

sealed partial class MainWindow {
    bool compact,dragging;
    int chosenVolume=100;
    string chosenSpeed="1";
    static readonly Color Ink=Color.FromArgb(21,25,33), Slate=Color.FromArgb(39,46,61), Gold=Color.FromArgb(255,204,82);
    readonly TextBox query=new TextBox{BorderStyle=BorderStyle.FixedSingle,Width=255,MaxLength=100};
    readonly ListBox hits=new ListBox{Dock=DockStyle.Fill,BorderStyle=BorderStyle.None,BackColor=Ink,ForeColor=Color.White,HorizontalScrollbar=true,IntegralHeight=false};
    readonly Label note=new Label{Dock=DockStyle.Bottom,Height=48,ForeColor=Color.LightSteelBlue,TextAlign=ContentAlignment.MiddleLeft};
    readonly Label prompt=new Label{Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleCenter,Text="搜索影片，或打开本地视频",ForeColor=Color.Silver};
    readonly ComboBox episodes=new ComboBox{DropDownStyle=ComboBoxStyle.DropDownList,Width=86};
    readonly TrackBar slider=new TrackBar{Dock=DockStyle.Top,Maximum=10000,Height=28,AutoSize=false,TickStyle=TickStyle.None};
    readonly Timer clock=new Timer{Interval=350};
    Row[] sources=new Row[0],results=new Row[0];
    string[] urls=new string[0];
    int generation;
    Button ActionButton(string label,EventHandler handler,bool accent=false) {
        var b=new Button{Text=label,AutoSize=true,Height=34,FlatStyle=FlatStyle.Flat,BackColor=accent?Gold:Slate,
            ForeColor=accent?Ink:Color.White,Cursor=Cursors.Hand,Margin=new Padding(4,2,4,2)};
        b.FlatAppearance.BorderSize=0;b.Click+=handler;return b;
    }
    static Row[] Rows(Row r,string key){
        return ((System.Collections.IEnumerable)r[key]).Cast<Row>().ToArray();
    }
    void Compact(){
        if(compact||IsDisposed)return;
        loading.Hide();compact=true;Stop();if(full)Fullscreen(false);
        web.Dispose();video.Region=null;
        Text="LibreTV · 精简模式";BackColor=Ink;ForeColor=Color.White;
        Font=new Font("Microsoft YaHei UI",10);
        var top=new FlowLayoutPanel{Dock=DockStyle.Top,Height=64,Padding=new Padding(12,12,0,0),WrapContents=false};
        var side=new Panel{Dock=DockStyle.Left,Width=276,Padding=new Padding(14,10,14,8)};
        var bottom=new Panel{Dock=DockStyle.Bottom,Height=82,Padding=new Padding(6)};
        var bar=new FlowLayoutPanel{Dock=DockStyle.Fill,WrapContents=false};
        var screen=new Panel{Dock=DockStyle.Fill,BackColor=Color.FromArgb(10,13,18)};
        var title=new Label{Text="LibreTV",AutoSize=true,Font=new Font(Font.FontFamily,16,FontStyle.Bold),ForeColor=Gold,Margin=new Padding(2,1,20,0)};
        MinimumSize=new Size(930,540);query.Margin=new Padding(3,6,3,0);query.BackColor=Slate;query.ForeColor=Color.White;
        var search=ActionButton("搜索",async delegate{await SearchMovies(false);},true);
        query.KeyDown+=async(s,e)=>{if(e.KeyCode==Keys.Enter){e.SuppressKeyPress=true;await SearchMovies(false);}};
        top.Controls.AddRange(new Control[]{title,query,search,ActionButton("打开视频",delegate{
            if(SelectFile()!=null){generation++;SetEpisodes(new[]{localKey},Path.GetFileName(localPath));}
        })});
        var play=ActionButton("播放选中影片",async delegate{await PlaySelected();},true);play.Dock=DockStyle.Bottom;
        hits.DoubleClick+=async delegate{await PlaySelected();};
        hits.KeyDown+=async(s,e)=>{if(e.KeyCode==Keys.Enter){e.SuppressKeyPress=true;await PlaySelected();}};
        side.Controls.Add(hits);side.Controls.Add(play);side.Controls.Add(note);
        var time=new Label{AutoSize=true,Text="00:00 / 00:00",Margin=new Padding(8,8,6,0)};
        var pause=ActionButton("暂停",delegate{
            if(player==null)return;
            var state=json.Deserialize<Row>(json.Serialize(player.Status));
            if(state.ContainsKey("ended") && (bool)state["ended"]){Send("seek",0,"absolute+exact");Send("set","pause","no");}
            else Send("cycle","pause");
        });
        var volume=new TrackBar{Width=85,Height=30,AutoSize=false,Maximum=100,Value=100,TickStyle=TickStyle.None};
        volume.Scroll+=delegate{chosenVolume=volume.Value;Send("set","volume",chosenVolume);};
        var speed=new ComboBox{DropDownStyle=ComboBoxStyle.DropDownList,Width=62};
        speed.Items.AddRange(new object[]{"0.5×","1×","1.25×","1.5×","2×"});speed.SelectedIndex=1;
        speed.SelectedIndexChanged+=delegate{chosenSpeed=speed.Text.TrimEnd('×');Send("set","speed",chosenSpeed);};
        episodes.SelectionChangeCommitted+=delegate{OpenEpisode(episodes.SelectedIndex);};
        Action expand=delegate{top.Visible=side.Visible=full;Fullscreen(!full);};
        bar.Controls.AddRange(new Control[]{pause,time,episodes,speed,volume,ActionButton("全屏",delegate{expand();})});
        slider.MouseDown+=delegate{dragging=true;};
        slider.MouseUp+=delegate{dragging=false;Send("seek",slider.Value/100.0,"absolute+exact");};
        slider.KeyUp+=delegate{Send("seek",slider.Value/100.0,"absolute+exact");};
        bottom.Controls.Add(bar);bottom.Controls.Add(slider);
        video.Dock=DockStyle.Fill;screen.Controls.Add(video);screen.Controls.Add(prompt);video.BringToFront();
        Controls.Add(screen);Controls.Add(bottom);Controls.Add(side);Controls.Add(top);
        KeyPreview=true;
        KeyDown+=delegate(object sender,KeyEventArgs e){
            if(e.KeyCode==Keys.Escape && full){expand();e.Handled=true;}
            if(e.KeyCode==Keys.F11){expand();e.Handled=true;}
        };
        clock.Tick+=delegate{
            if(player==null)return;
            var st=json.Deserialize<Row>(json.Serialize(player.Status));
            if(!(bool)st["running"]){Stop();prompt.Text="播放失败，请更换片源或选择其他文件";return;}
            if(!(bool)st["connected"])return;
            var pos=Number(st,"position");var len=Number(st,"duration");
            if(!dragging){
                slider.Maximum=(int)Math.Max(1,len*100);slider.Value=(int)Math.Max(0,Math.Min(slider.Maximum,pos*100));
            }
            time.Text=Stamp(pos)+" / "+Stamp(len);
            pause.Text=(bool)st["ended"]?"重播":(bool)st["paused"]?"播放":"暂停";
        };
        clock.Start();FormClosing+=delegate{clock.Stop();clock.Dispose();};
        Observe(null);LoadCatalog();
    }
    static string Stamp(double value){
        return TimeSpan.FromSeconds(Math.Max(0,value)).ToString(value>=3600?@"hh\:mm\:ss":@"mm\:ss");
    }
    async void LoadCatalog(){
        try {
            var status=await Api("api/status");
            if(!(bool)status["verified"])throw new Exception("会话验证失败");
            sources=Rows(status,"defaultSources");
            note.Text=sources.Length==0?"未配置片源，可直接打开视频":"已加载 "+sources.Length+" 个片源";
            Log("sources="+sources.Length);
            string[] args=Environment.GetCommandLineArgs();
            for(int i=1;i+1<args.Length;i++)if(args[i]=="--search"||args[i]=="--play-title"){
                query.Text=args[i+1];await SearchMovies(args[i]=="--play-title");break;
            }
        }catch(Exception ex){note.Text=ex.Message;Log(ex.ToString());}
    }
    async Task<Row> SearchOne(string wd,Row source){
        try{return await Api("api/search",new{wd,sources=new[]{source},filterAdult=true});}
        catch(Exception ex){Log("source "+source["key"]+" "+ex.GetType().Name);return null;}
    }
    async Task SearchMovies(bool playExact){
        if(IsDisposed)return;
        string wd=query.Text.Trim();
        if(wd.Length==0 || sources.Length==0){note.Text="请输入片名并确认已添加片源";return;}
        int ticket=++generation;
        hits.Items.Clear();results=new Row[0];note.Text="搜索中…";
        int next=0,failed=0,limit=Math.Min(50,sources.Length);
        var pending=new System.Collections.Generic.List<Task<Row>>();
        try{
            while(next<limit || pending.Count>0){
                while(next<limit && pending.Count<6)pending.Add(SearchOne(wd,sources[next++]));
                var ready=await Task.WhenAny(pending);
                pending.Remove(ready);
                if(ticket!=generation || IsDisposed)return;
                Row result=await ready;
                if(result==null || Rows(result,"failures").Length>0)failed++;
                else{
                    var batch=Rows(result,"list");
                    results=results.Concat(batch).ToArray();
                    hits.BeginUpdate();
                    try{foreach(var row in batch)hits.Items.Add(row["name"]+"  ·  "+row["sourceName"]);}
                    finally{hits.EndUpdate();}
                    if(results.Length>0 && hits.SelectedIndex<0)hits.SelectedIndex=0;
                }
                int remaining=limit-next+pending.Count;
                note.Text=results.Length+" 个结果"+(remaining>0?"，还在搜索 "+remaining+" 个片源":failed>0?"，"+failed+" 个片源失败":"");
                Log("results="+results.Length+" failures="+failed+" pending="+remaining);
                if(playExact){
                    int index=Array.FindIndex(results,row=>String.Equals((string)row["name"],wd,StringComparison.OrdinalIgnoreCase));
                    if(index>=0){hits.SelectedIndex=index;await PlaySelected();return;}
                }
            }
        }catch(Exception ex){note.Text=ex.Message;Log(ex.ToString());}
    }
    async Task PlaySelected(){
        int index=hits.SelectedIndex;
        if(index<0 || index>=results.Length)return;
        int ticket=++generation;
        try{
            var hit=results[index];
            var source=sources.First(s=>Equals(s["key"],hit["sourceKey"]));
            note.Text="加载详情…";
            var info=await Api("api/detail?id="+Uri.EscapeDataString((string)hit["vodId"])+"&source="+Uri.EscapeDataString(json.Serialize(source)));
            if(IsDisposed||ticket!=generation)return;
            var list=((System.Collections.IEnumerable)info["episodes"]).Cast<string>().ToArray();
            if(list.Length==0)throw new Exception("没有可播放的剧集");
            Log("episodes="+list.Length);
            SetEpisodes(list,(string)hit["name"]);
        }catch(Exception ex){note.Text=ex.Message;Log(ex.ToString());}
    }
    void SetEpisodes(string[] list,string title){
        urls=list;episodes.Items.Clear();
        for(int i=0;i<list.Length;i++)episodes.Items.Add("第 "+(i+1)+" 集");
        episodes.SelectedIndex=0;note.Text=title;
        OpenEpisode(0);
    }
    void OpenEpisode(int index){
        if(index<0||index>=urls.Length)return;
        try{
            StartPlayer(new Row{{"url",urls[index]},{"session",Guid.NewGuid().ToString("N")},{"position",0}});
            Send("set","volume",chosenVolume);
            Send("set","speed",chosenSpeed);
            video.Show();video.BringToFront();
        }catch(Exception ex){Stop();prompt.Text=ex.Message;Log(ex.Message);}
    }
}
