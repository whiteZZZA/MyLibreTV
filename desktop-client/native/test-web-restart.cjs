// Run from repository root after next build. The three processes listen only
// on loopback. Each process receives a new test auth key and never uses a real account.
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const http=require('node:http');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const phase=process.argv[2];
const port=Number(process.env.LTV_WEB_TEST_PORT || 18996);
const host='127.0.0.1';
const origin='http://'+host+':'+port;
if(!phase) {
  const root=path.resolve(require('node:os').tmpdir());
  fs.mkdirSync(root,{recursive:true});
  const dir=fs.mkdtempSync(path.join(root,'web-test-'));
  let device='';
  try {
    for(const p of ['initial','restored','logout']){
      const res=spawnSync(process.execPath,[__filename,p],{
        stdio:['ignore','pipe','pipe','pipe'], encoding:'utf8', timeout:45000, windowsHide:true,
        env:{...process.env,LTV_DATA:'',LIBRETV_DRIVE_DATA:dir,NODE_ENV:'production',TEST_DEVICE:device,PASSWORD:crypto.randomUUID(),PROXY_SECRET:crypto.randomUUID()}});
      if(res.status!==0)throw Error(p+' '+(res.error||res.stderr||res.stdout));
      if(p==='initial')device=res.output[3];
      assert.equal(fs.readdirSync(path.join(dir,'DriveSessions-v1')).length,p==='initial'?1:0);
      console.log('PASS Web',p);
    }
  }finally{
    if(path.dirname(dir)===root && path.basename(dir).startsWith('web-test-'))fs.rmSync(dir,{recursive:true,force:true});
  }
} else (async()=>{
  const app=require('next')({dev:false,hostname:host,port,dir:process.cwd()});
  await app.prepare();
  const handler=app.getRequestHandler();
  const server=http.createServer((req,res)=>handler(req,res));
  await new Promise((r,j)=>server.once('error',j).listen(port,host,r));
  const request=globalThis.fetch;
  const login=await request(origin+'/api/auth',{method:'POST',body:JSON.stringify({password:process.env.PASSWORD}),headers:{'content-type':'application/json'}});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  let device='';
  const call=async (action,fields={})=>{
    const res=await request(origin+'/api/drive',{method:'POST',headers:{origin,'content-type':'application/json','x-libretv-drive':'1',cookie:cookie+'; '+device},body:JSON.stringify({action,drive:'baidu',...fields})});
    assert.equal(res.status,200);
    const next=res.headers.get('set-cookie');
    if(next)device=next.split(';')[0];
    return res.json();
  };
  await call('status');
  globalThis.fetch=async (input,init)=>{
    const u=new URL(input.url||input);
    switch(u.pathname){
      case '/v2/api/getqrcode':return Response.json({errno:0,sign:'fixture',imgurl:'passport.baidu.com/mock.png'});
      case '/mock.png':return new Response(new Uint8Array([137,80,78,71]));
      case '/channel/unicast':return Response.json({errno:0,channel_v:{status:0,v:'test'}});
      case '/v3/login/main/qrbdusslogin':return Response.json({session:{bduss:'synthetic-session-12345678',stokenList:['netdisk#'+'x'.repeat(64)]}});
      case '/api/gettemplatevariable':{
        const auth=new Headers(init.headers).get('cookie')||'';
        assert.ok(auth.includes('BDUSS=synthetic-session-12345678')&&auth.includes('STOKEN='+'x'.repeat(64)));
        return Response.json({errno:0,result:{bdstoken:'mock-verified'}});
      }
      default: throw Error('Unexpected test request');
    }
  };
  if(phase==='initial'){
    const {challenge}=await call('qr');
    assert.deepEqual((await call('poll',{challenge,remember:true})).connected,['baidu']);
    fs.writeSync(3,device);
  }else {
    device=process.env.TEST_DEVICE;
    assert.deepEqual((await call('status')).connected,phase==='restored'?['baidu']:[]);
    if(phase==='restored')await call('logout');
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});