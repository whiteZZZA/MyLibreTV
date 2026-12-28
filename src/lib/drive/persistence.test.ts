import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { signSession } from '../auth';
import { POST } from '@/app/api/drive/route';
import { DELETE } from '@/app/api/auth/route';

const host = 'localhost:8080';
const origin = 'http://' + host;
const value = 'fake-baidu-disk-only-123456';
const disk = 'd'.repeat(64);
const data = { bduss: value, stokenList: ['other#'+'f'.repeat(64),'netdisk#'+disk] };
const time = Date.now();
let folder: string;
let dir: string;
let device = '';
let loginBody: string;
let mode: 'valid' | 'revoked' | 'timeout' | 'missing';
let authorization: string;
let checks: number;
let cookieHeader: string;
const http = async (input: string, opts: RequestInit) => {
  const u = new URL(input);
  switch (u.pathname) {
    case '/v2/api/getqrcode':
      return Response.json({errno:0,sign:'fixture',imgurl:'passport.baidu.com/code.png'});
    case '/code.png':
      return new Response(Uint8Array.from([137,80,78,71]));
    case '/channel/unicast':
      return Response.json({errno:0,channel_v:JSON.stringify({status:0,v:'test'})});
    case '/v3/login/main/qrbdusslogin':
      if (loginBody==='redirect') return new Response(null,{status:302,headers:{location:'https://example.org/untrusted'}});
      return new Response(loginBody,{headers:{'Set-Cookie':'BDUSS=old; Domain=baidu.com; Path=/; Secure; HttpOnly'}});
    case '/api/gettemplatevariable':
      checks++;
      authorization = new Headers(opts.headers).get('cookie') || '';
      if (mode==='timeout') throw new Error('offline');
      return Response.json({errno:mode==='revoked'?-6:0,result:{bdstoken:mode==='missing'?'null':'operation-authorization'}});
    case '/account/info':
      return Response.json({data:{nickname:'mock'}});
    default: throw Error('Unexpected API call');
  }
};
beforeEach(()=>{
  folder=mkdtempSync(join(tmpdir(),'ltv-drive-test-'));
  dir=join(folder,'DriveSessions-v1');
  vi.stubEnv('PASSWORD','test-password');
  vi.stubEnv('LTV_DATA',folder);
  vi.stubGlobal('fetch',vi.fn(http));
  vi.spyOn(Date,'now').mockReturnValue(time);
  checks=0;
  device='';
  authorization='';
  mode='valid';
  loginBody="callback({'data':{'session':'"+JSON.stringify(data).replaceAll('"','&quot;')+"'}})";
});
afterEach(()=>{
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(folder,{recursive:true,force:true});
});
function req(body?:object, domain=host) {
  return new Request(origin+'/api/drive',{method:body?'POST':'DELETE',headers:{
    host:domain, origin:'http://'+domain,'content-type':'application/json','x-libretv-drive':'1',
    cookie:'ltv_session='+signSession().token+'; '+device,
  },body:body&&JSON.stringify(body)});
}
async function post(action:string, fields:object={},drive='baidu',domain=host) {
  const result=await POST(req({action,drive,...fields},domain));
  cookieHeader=result.headers.get('set-cookie') || '';
  if(cookieHeader)device=cookieHeader.split(';')[0];
  return result.json();
}
async function login(remember=true) {
  const {challenge}=await post('qr');
  return post('poll',{challenge,remember});
}
function advance(hours:number) { vi.mocked(Date.now).mockReturnValue(time+hours*3600000); }
it.each(['html','json','nested','escaped'])('百度 %s 正文优先于无效旧响应头并只取网盘授权',async variant=>{
  if (variant==='json') loginBody=JSON.stringify({session:data});
  if (variant==='nested') loginBody=JSON.stringify({data:{session:{bduss:value},stokenList:data.stokenList}});
  if (variant==='escaped') loginBody=JSON.stringify({data:{session:JSON.stringify(data)}});
  expect(await login()).toEqual({connected:['baidu']});
  expect(authorization).toContain('BDUSS='+value);
  expect(authorization).toContain('STOKEN='+disk);
  expect(authorization).not.toContain('old');
  expect(authorization).not.toContain('f'.repeat(64));
  expect(cookieHeader).toContain('Max-Age=31536000');
  expect(cookieHeader).toContain('HttpOnly');
  const bytes=readFileSync(join(dir,readdirSync(dir)[0]));
  expect(bytes.includes(value)).toBe(false);
  expect(bytes.includes(device.split('=')[1])).toBe(false);
});
it('拒绝非百度回跳，不访问第三方地址',async()=>{
  loginBody='redirect';
  expect((await login()).error).toContain('额外确认');
  expect(checks).toBe(0);
});
it('平台未授权不能误报登录成功',async()=>{
  mode='missing';
  expect((await login()).error).toContain('操作授权');
  expect((await post('status')).connected).toEqual([]);
});
it('9 小时后、内存回收后及滚动一年后仍能恢复，退出清除',async()=>{
  expect((await login()).connected).toEqual(['baidu']);
  const original=device;
  for (const h of [9,26,24*360,24*370]) {
    advance(h);
    expect((await post('status')).connected).toEqual(['baidu']);
    expect(device).toBe(original);
    expect(authorization).toContain('BDUSS='+value);
  }
  expect(checks).toBe(5);
  await post('logout');
  expect(readdirSync(dir)).toEqual([]);
  advance(24*372);
  expect((await post('status')).connected).toEqual([]);
});
it('临时断网保留记录，恢复并发只校验一次，撤销授权自动清除',async()=>{
  await login();
  advance(13);
  mode='timeout';
  expect((await post('status')).warning).toContain('保留');
  expect(readdirSync(dir)).toHaveLength(1);
  mode='valid';
  checks=0;
  const results=await Promise.all([post('status'),post('status')]);
  expect(results.map(x=>x.connected)).toEqual([['baidu'],['baidu']]);
  expect(checks).toBe(1);
  mode='revoked';
  advance(15);
  expect((await post('status')).connected).toEqual([]);
  expect(readdirSync(dir)).toEqual([]);
});
it('不记住时不保留登录文件或持久 Cookie',async()=>{
  expect((await login(false)).connected).toEqual(['baidu']);
  expect(cookieHeader).not.toContain('Max-Age');
  expect(readdirSync(folder)).toEqual([]);
  advance(13);
  expect((await post('status')).connected).toEqual([]);
});
it('不同设备隔离、篡改后拒绝恢复',async()=>{
  await login();
  const id=device;
  device='';
  expect((await post('status')).connected).toEqual([]);
  device=id;
  advance(13);
  const path=join(dir,readdirSync(dir)[0]);
  const b=readFileSync(path);
  b[b.length-1]^=1;
  writeFileSync(path,b);
  expect((await post('status')).connected).toEqual([]);
  expect(device).not.toBe(id);
});
it('整体退出撤销所有平台，销毁缓存',async()=>{
  await login();
  await post('uc',{session:'test=something',remember:true},'uc');
  expect(readdirSync(dir)).toHaveLength(2);
  expect((await DELETE(req())).status).toBe(200);
  expect(readdirSync(dir)).toEqual([]);
  expect((await post('status')).connected).toEqual([]);
});
it('超过一年未使用会过期',async()=>{
  await login();
  advance(366*24);
  expect((await post('status')).connected).toEqual([]);
});