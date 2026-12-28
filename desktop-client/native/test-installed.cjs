// Exercise the installed standalone request handlers through an isolated local named pipe.
// No system Node or browser required. Run with the installed resources/runtime/node.exe.
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2]);
// An installed copy under the source tree must never fall through to the
// developer's node_modules when an installer is missing a runtime dependency.
const Module = require('node:module');
const resolveModule = Module._resolveFilename;
Module._resolveFilename = function (...args) {
  const file = resolveModule.apply(this, args);
  if (typeof file === 'string' && path.isAbsolute(file)) {
    const relative = path.relative(root, file);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Dependency outside installed copy: ' + file);
    }
  }
  return file;
};
const preflight = process.argv[3] === '--preflight';
const phase = process.argv[3] === '--drive-restart' ? process.argv[4] : '';
process.env.LTV_DATA = preflight ? path.join(__dirname, 'build', 'preflight-data') :
  process.argv[3] ? (process.env.LTV_DATA || path.join(root,'Data')) : path.join(root,'TestData');
delete process.env.LTV_PIPE;
process.env.NODE_ENV = 'production';
process.env.PORT = '18998';
process.env.HOSTNAME = '127.0.0.1';
process.env.PASSWORD = process.env.PROXY_SECRET = crypto.randomBytes(32).toString('hex');
process.env.LIBRETV_DESKTOP_INSTANCE = crypto.randomUUID();
const pipe = '\\\\.\\pipe\\LibreTV-test-' + crypto.randomUUID();
const expiry = String(Date.now() + 60000);
const signature = crypto.createHmac('sha256', process.env.PROXY_SECRET).update(expiry).digest('hex');
let driveCookie='';
function get(route, authenticated=true, payload) {
  return new Promise((resolve,reject)=>{
    const body=payload?JSON.stringify(payload):'';
    const request=http.request({socketPath:pipe,path:route,method:payload?'POST':'GET',headers:{
      'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),
      Host:'127.0.0.1:8098', Connection:'close',
      ...(route.startsWith('/api/drive')?{Origin:'http://127.0.0.1:8098','x-libretv-drive':'1'}:{}),
      Cookie: authenticated ? 'ltv_session=' + expiry + '.' + signature + driveCookie : ''
    }}, res=>{
      const driveHeader=res.headers['set-cookie']?.find(x=>x.startsWith('ltv_cloud_'));
      if(driveHeader)driveCookie='; '+driveHeader.split(';')[0];
      let text='';
      res.setEncoding('utf8');
      res.on('data', chunk=>text+=chunk);
      res.on('end',()=>res.statusCode===200 ? resolve(text) : reject(Error(route+' HTTP '+res.statusCode)));
      res.on('error',reject);
    }).on('error',reject);
    request.end(body);
  });
}
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function(...args) {
  http.Server.prototype.listen = listen;
  const testServer = http.createServer((req,res)=>this.emit('request',req,res));
  this.once('listening',()=>testServer.listen(pipe,async()=>{
    try {
      assert.equal(await get('/api/desktop-health'), process.env.LIBRETV_DESKTOP_INSTANCE);
      if (phase) {
        // Warm the Next route before installing the upstream stub. Next wraps
        // global fetch on first dispatch.
        await get('/api/drive',true,{drive:'baidu',action:'status'});
        let seenQr = false;
        // A new process, new LibreTV signing key and no browser state except the
        // synthetic device cookie. Reject any unmocked network request.
        const session={bduss:'synthetic-netdisk-12345678',stokenList:['netdisk#'+'a'.repeat(64)]};
        globalThis.fetch=async(input,init)=>{
          const u=new URL(input.url||input);
          switch(u.pathname){
            case '/v2/api/getqrcode': seenQr=true;return Response.json({errno:0,sign:'fixture',imgurl:'passport.baidu.com/test.png'});
            case '/test.png': return new Response(new Uint8Array([137,80,78,71]));
            case '/channel/unicast': return Response.json({errno:0,channel_v:JSON.stringify({status:0,v:'fixture'})});
            case '/v3/login/main/qrbdusslogin':
              return new Response("cb({'session':'"+JSON.stringify(session).replaceAll('"','&quot;')+"'})");
            case '/api/gettemplatevariable': {
              const auth=new Headers(init.headers).get('cookie')||'';
              assert.ok(auth.includes('BDUSS='+session.bduss)&&auth.includes('STOKEN='+'a'.repeat(64)));
              return Response.json({errno:0,result:{bdstoken:'fixture-only'}});
            }
            default: throw new Error('Unexpected network request');
          }
        };
        const call = async (action, values={}) => JSON.parse(await get('/api/drive',true,{drive:'baidu',action,...values}));
        if(phase==='signin'){
          const {challenge}=await call('qr');
          assert.ok(seenQr && challenge, 'Netdisk fixture was not selected');
          assert.deepEqual((await call('poll',{challenge,remember:true})).connected,['baidu']);
          // This test-only channel is captured by the parent and never logged.
          require('node:fs').writeSync(3,driveCookie);
        }else{
          driveCookie = process.env.LTV_TEST_DEVICE;
          if(phase==='restore'){
            assert.deepEqual((await call('status')).connected,['baidu']);
            assert.deepEqual((await call('logout')).connected,[]);
          }else{
            assert.equal(phase,'signed-out');
            assert.deepEqual((await call('status')).connected,[]);
          }
        }
        process.exit(0);
      }
      assert.equal(JSON.parse(await get('/api/status', false)).verified,false);
      assert.equal(JSON.parse(await get('/api/status')).verified,true);
      for(const route of ['/','/watch?source=local-file&url=local-test&title=test','/live']) {
        const html=await get(route);
        assert.match(html,/LibreTV/);
        assert.match(html,/data-native="true"/);
        const scripts=[...html.matchAll(/src="(\/_next\/static\/[^"]+\.js)"/g)];
        assert.ok(scripts.length);
        for(const [,script] of scripts) assert.ok((await get(script)).length);
        console.log('PASS',route,scripts.length,'scripts');
      }
      console.log('PASS: installed health, authentication, home and watch handlers');
      // Exercise the production bundles offline. The only synthetic boundary is
      // the upstream HTTP response. No sandbox APIs or application routes are stubbed.
      const originalFetch = globalThis.fetch;
      try {
        const origin = 'https://192.0.2.10';
        const feed = { video: { sites: [
          { key:'fixture', name:'Cat', type:3, api:'./entry.js' },
          { name:'Pan', kind:'pan', api:origin }
        ] }, lives: [{url:'./list.txt'}] };
        const fixture = {
          '/feed.json':JSON.stringify(feed),
          '/entry.js':`export function __jsEvalReturn() {return {
            async search(wd){return {list:[{vod_id:'test:1',vod_name:wd}]}},
            detail(id){return {list:[{vod_name:id,vod_play_url:'1$alpha#2$beta'}]}},
            play(flag,token){return {url:'${origin}/'+token+'.mp4'}}
          }}`,
          '/vodsearch/-------------.html':'<a href="/voddetail/123.html" title="Sample">Sample</a>',
          '/voddetail/123.html':'<a href="https://pan.quark.cn/s/example">resource</a>',
          '/list.txt':'News,#genre#\nTest,'+origin+'/channel.m3u8'
        };
        globalThis.fetch = async input => {
          const url=new URL(input.url || input);
          assert.equal(url.origin,origin);
          assert.ok(Object.hasOwn(fixture,url.pathname),url.pathname);
          return new Response(fixture[url.pathname]);
        };
        const payload=JSON.parse(await get('/api/source-list?url='+encodeURIComponent(origin+'/feed.json')));
        const sources=payload.sources.map((s,i)=>({...s,key:'source'+i}));
        assert.deepEqual(sources.map(s=>s.kind),['catvod','pan']);
        const search=JSON.parse(await get('/api/search',true,{wd:'Sample',sources}));
        assert.equal(search.list.length,2,JSON.stringify(search.failures));
        for (const hit of search.list) {
          const source=sources.find(s=>s.key===hit.sourceKey);
          const detail=JSON.parse(await get('/api/detail?'+new URLSearchParams({
            id:hit.vodId, source:JSON.stringify(source), episode:'1',
          })));
          if (source.kind==='catvod') assert.equal(detail.episodes[1],origin+'/beta.mp4');
          else assert.equal(detail.shares[0].url,'https://pan.quark.cn/s/example');
        }
        const live=JSON.parse(await get('/api/live/playlist?url='+encodeURIComponent(payload.liveSources[0].url)));
        assert.equal(live.channels[0].group,'News');
        console.log('PASS: TVBox, flat search, QuickJS episode 2, share link and TXT playlist');
        let saves=0;
        const fakeDrive = {
          '/account/info': {data:{ nickname:'test' }},
          '/1/clouddrive/share/sharepage/token': { data:{stoken:'fixture'} },
          '/1/clouddrive/share/sharepage/detail': {data:{list:[
            {file_name:'sample.mp4',file_type:1,fid:'file',share_fid_token:'test',size:8192}]}},
          '/1/clouddrive/file/sort': {data:{list:[]}},
          '/1/clouddrive/file': {data:{fid:'test-directory'}},
          '/1/clouddrive/share/sharepage/save':{data:{task_id:'one'}},
          '/1/clouddrive/task':{data:{status:2,save_as:{save_as_top_fids:['saved']}}},
          '/1/clouddrive/file/download':{data:[{download_url:origin+'/sample.mp4'}]},
        };
        globalThis.fetch=async(input,init)=>{
          const u=new URL(input.url||input);
          if(u.href===origin+'/sample.mp4') {
            assert.equal(new Headers(init.headers).has('cookie'),false);
            return new Response('synthetic-video',{headers:{'Content-Type':'video/mp4'}});
          }
          assert.ok(['drive.uc.cn','pc-api.uc.cn'].includes(u.hostname));
          assert.ok(Object.hasOwn(fakeDrive,u.pathname));
          if(u.pathname.endsWith('/save')) saves++;
          return Response.json(fakeDrive[u.pathname]);
        };
        const drive = async(action,extra)=>JSON.parse(await get('/api/drive',true,{drive:'uc',action,...extra}));
        assert.deepEqual((await drive('uc',{session:'test_only=fixture'})).connected,['uc']);
        const listing=(await drive('list',{url:'https://drive.uc.cn/s/demo'})).listing;
        const id=listing.entries[0].id;
        await drive('save',{id});
        await drive('save',{id});
        assert.equal(saves,1);
        const {stream}=await drive('stream',{id});
        assert.equal(await get(stream,false),'synthetic-video');
        await drive('logout');
        await assert.rejects(get(stream,false),/403/);
        console.log('PASS: isolated drive login, deduplicated save, native stream, logout revocation');
      } finally { globalThis.fetch = originalFetch; }
      if(!preflight && process.argv[3]){
        const wd=process.argv[3];
        const sources=JSON.parse(await get('/api/status')).defaultSources;
        assert.ok(sources.length);
        const events=(await get('/api/search?stream=1',true,{wd,sources})).trim().split('\n').map(line=>JSON.parse(line));
        const done=events[events.length-1];
        assert.equal(done.type,'done');
        console.log('Search results',done.list.length,'failures',done.failures.map(item=>[item.sourceKey,item.error.slice(0,100)]));
        const hit=done.list[0];
        if(hit){
          const source=sources.find(s=>s.key===hit.sourceKey);
          const route='/api/detail?id='+encodeURIComponent(hit.vodId)+'&source='+encodeURIComponent(JSON.stringify(source));
          const item=JSON.parse(await get(route));
          console.log('Detail',source.key,'episodes',item.episodes.length,'formats',item.episodes.map(url=>path.extname(new URL(url).pathname).slice(0,8)).slice(0,3));
          assert.ok(item.episodes.length);
        }
      }
      process.exit(0);
    }catch(err){console.error(err);process.exit(1);}
  }));
  // The requests go through the unique test pipe. Let Windows allocate the
  // backing loopback port so parallel installer checks cannot collide.
  if (Number(args[0]) === Number(process.env.PORT)) args[0] = 0;
  return listen.apply(this,args);
};
setTimeout(()=>{console.error('Timed out');process.exit(1);},50000);
require(path.join(root,'resources','server','desktop-start.cjs'));
