import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signSession } from '../auth';
import { parseShare } from '../drives';
import { POST } from '@/app/api/drive/route';
import { GET } from '@/app/api/drive/stream/[...file]/route';
import { DriveHttp, type Data } from './http';
import { saveVideo, type Item } from './provider';

const origin = 'http://localhost:8080';
let cookie = '';
let saves = 0;
const mediaHost = 'https://192.0.2.11/';
const requests: string[] = [];
let conflict = false;
let streamFails = false;
let fileMetaFails = false;
const json = (data: unknown, headers?: HeadersInit) => Response.json(data, { headers });
const loginHeaders = { 'Set-Cookie': 'auth=sample; Domain=quark.cn; Secure; Path=/; HttpOnly' };
const file = { file_name: '第2集.mp4', size: 120, file_type: 1, fid: 'item', share_fid_token: 'private' };
const folder = { file_name: '第一季', dir: true, fid: 'season' };
async function remote(raw: string, options: RequestInit) {
  const u = new URL(raw);
  const headers = new Headers(options.headers);
  requests.push(u.pathname);
  if (u.href.startsWith(mediaHost)) {
    expect(headers.has('Cookie')).toBe(false);
    if (u.pathname.endsWith('movie.mkv')) expect(headers.get('User-Agent')).toBe('pan.baidu.com');
    return new Response('1234', {
      status: 206,
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': '4',
        'Content-Range': 'bytes 0-3/120',
        'Accept-Ranges': 'bytes',
      },
    });
  }
  switch (u.pathname) {
    case '/cas/ajax/getTokenForQrcodeLogin':
      return json({ status: 2000000, data: { members: { token: 'sample-qr' } } });
    case '/cas/ajax/getServiceTicketByQrcodeToken':
      return json({ status: 2000000, data: { members: { service_ticket: 'sample-ticket' } } });
    case '/account/info':
      return json({ data: { nickname: 'test' } }, u.hostname === 'pan.quark.cn' ? loginHeaders : undefined);
    case '/1/clouddrive/config':
      return json({});
    case '/1/clouddrive/share/sharepage/token':
      expect(headers.get('Cookie')).toContain('auth=sample');
      return json({ data: { stoken: 'private' } });
    case '/1/clouddrive/share/sharepage/detail':
      return json({
        data: {
          list:
            u.searchParams.get('pdir_fid') === '0'
              ? [folder]
              : [file, { file_name: 'readme.txt', file_type: 1, fid: 'txt' }],
        },
      });
    case '/1/clouddrive/file/sort':
      return json({ data: { list: conflict ? [{ ...file, size: 45 }] : [] } });
    case '/1/clouddrive/file':
      return json({ data: { fid: 'folder' } });
    case '/1/clouddrive/share/sharepage/save': {
      saves++;
      expect(JSON.parse(String(options.body))).toMatchObject({
        fid_list: ['item'],
        fid_token_list: ['private'],
        to_pdir_fid: 'folder',
      });
      return json({ data: { task_id: 'task' } });
    }
    case '/1/clouddrive/task':
      return json({ data: { status: 2, save_as: { save_as_top_fids: ['saved'] } } });
    case '/1/clouddrive/file/download':
      return json({ data: [{ download_url: mediaHost + 'movie.mp4?signature=internal' }] });
    case '/v2/api/getqrcode':
      return json({ errno: 0, sign: 'fixture', imgurl: 'passport.baidu.com/qr.png' });
    case '/qr.png':
      return new Response(new Uint8Array([137, 80, 78, 71]));
    case '/channel/unicast':
      return json({ errno: 0, channel_v: JSON.stringify({ status: 0, v: 'signed-in' }) });
    case '/v3/login/main/qrbdusslogin':
      return json({}, { 'Set-Cookie': 'BDUSS=sample; Domain=baidu.com; Path=/; Secure; HttpOnly' });
    case '/api/gettemplatevariable':
      return json({ errno: 0, result: { bdstoken: 'fixture' } });
    case '/share/verify':
      return json({ errno: 0, randsk: 'sample%3D' });
    case '/share/list':
      return new Response(
        '{"errno":0,"shareid":2345654321123456789,"uk":"110","list":[{"fs_id":1234567890123456789,"size":100,"server_filename":"video.mp4","isdir":0}]}',
      );
    case '/api/create':
      return json({ errno: -8 });
    case '/api/list':
      return json({ errno: 0, list: saves ? [{ server_filename: 'video.mp4', size: 100 }] : [] });
    case '/share/transfer': {
      const body = new URLSearchParams(String(options.body));
      expect(body.get('fsidlist')).toBe('[1234567890123456789]');
      expect(body.get('path')).toMatch(/^\/LibreTV\/[a-f0-9]{24}$/);
      expect(u.searchParams.get('shareid')).toBe('2345654321123456789');
      expect(u.searchParams.get('ondup')).not.toBe('overwrite');
      saves++;
      return json({ errno: 0 });
    }
    case '/api/filemetas': {
      expect(new URL(u.href).searchParams.get('origin')).toBe('dlna');
      expect(headers.get('Referer')).toContain('/disk/main');
      if (fileMetaFails) return json({ errno: 133 });
      return json({ errno: 0, info: [{ dlink: mediaHost + 'movie.mkv' }] });
    }
    case '/api/streaming':
      expect(headers.get('Cookie')).toContain('BDUSS=sample');
      if (streamFails) return json({ errno: 110020, errmsg: 'mock-transcode-failed' });
      return new Response(
        '#EXTM3U\n#EXT-X-MAP:URI="' +
          mediaHost +
          'init.mp4"\n#EXTINF:8,\n' +
          mediaHost +
          'part.ts?token=hidden\n#EXT-X-ENDLIST',
      );
    default:
      throw Error('unexpected provider path');
  }
}

beforeEach(() => {
  vi.stubEnv('PASSWORD', 'sample-test-only');
  vi.stubEnv('LIBRETV_DESKTOP_INSTANCE', '');
  vi.stubGlobal('fetch', vi.fn(remote));
  cookie = 'ltv_session=' + signSession().token;
  requests.length = 0;
  conflict = false;
  streamFails = false;
  fileMetaFails = false;
  saves = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function call(action: string, fields: Data = {}, drive = 'quark', otherOrigin = origin) {
  const res = await POST(
    new Request(origin + '/api/drive', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: 'localhost:8080',
        origin: otherOrigin,
        'x-libretv-drive': '1',
        cookie,
      },
      body: JSON.stringify({ action, drive, ...fields }),
    }),
  );
  if (res.headers.has('Set-Cookie')) cookie += '; ' + res.headers.get('Set-Cookie')!.split(';')[0];
  return res.json();
}
async function login(drive = 'quark') {
  const { challenge, qr } = await call('qr', {}, drive);
  expect(qr?.startsWith('data:image/')).toBe(true);
  const result = await call('poll', { challenge }, drive);
  expect(result.connected).toContain(drive);
}
async function stream(path: string, range = '') {
  const file = path.split('/').slice(-2);
  return GET(
    new Request(origin + path, { headers: { host: 'localhost:8080', cookie, ...(range ? { range } : {}) } }),
    { params: Promise.resolve({ file }) },
  );
}
describe('网盘播放', () => {
  it('仅识别平台的真实分享域名和标准路径', () => {
    expect(parseShare('https://pan.baidu.com/s/1xYW?pwd=abcd')).toEqual({
      provider: 'baidu',
      id: 'xYW',
      pwd: 'abcd',
    });
    expect(parseShare('https://drive.uc.cn/s/test')?.provider).toBe('uc');
    expect(parseShare('链接：https://pan.quark.cn/s/sample 提取码：a1b2')).toEqual({
      provider: 'quark', id: 'sample', pwd: 'a1b2',
    });
    expect(parseShare('提取码：c3d4 链接：https://drive.uc.cn/s/test')).toEqual({
      provider: 'uc', id: 'test', pwd: 'c3d4',
    });
    expect(parseShare('https://pan.baidu.com/s/1xYW?pwd=abcd 提取码：wxyz')?.pwd).toBe('abcd');
    for (const bad of [
      'https://pan.baidu.com.attacker.test/s/a',
      'https://user@pan.quark.cn/s/a',
      'http://localhost/s/foo',
      'https://drive.uc.cn/s/a/more',
    ])
      expect(parseShare(bad)).toBeUndefined();
  });
  it('拒绝跨站写入、未登录操作与无效文件 ID', async () => {
    expect((await call('qr', {}, 'quark', 'https://elsewhere.example')).error).toContain('本站');
    expect((await call('list')).error).toContain('登录');
    expect(requests).toEqual([]);
    await login();
    expect((await call('save', { id: 'not-selected' })).error).toContain('过期');
    expect(saves).toBe(0);
  });
  it('扫码后打开目录，按需保存，支持 Range、会话隔离及退出撤销', async () => {
    await login();
    const root = await call('list', { url: 'https://pan.quark.cn/s/sample' });
    const folder = root.listing.entries[0];
    const { listing } = await call('list', { directory: folder.id });
    expect(listing.entries).toHaveLength(1);
    expect(JSON.stringify(listing)).not.toContain('private');
    expect(saves).toBe(0);
    const id = listing.entries[0].id;
    const calls = await Promise.all([call('save', { id }), call('save', { id })]);
    expect(calls[0].saved?.id).toBe(id);
    expect(saves).toBe(1);
    const result = await call('stream', { id });
    expect(result.stream).toMatch(/^\/api\/drive\/stream\/[\da-f-]+\/main\.mp4$/);
    const video = await stream(result.stream, 'bytes=0-3');
    expect(video.status).toBe(206);
    expect(video.headers.get('content-range')).toBe('bytes 0-3/120');
    expect(await video.text()).toBe('1234');
    expect((await stream(result.stream, 'bytes=0-3,10-15')).status).toBe(416);
    const before = cookie;
    cookie = before.split(';')[0];
    expect((await stream(result.stream)).status).toBe(403);
    expect((await call('status')).connected).toEqual([]);
    cookie = before;
    await call('logout');
    expect((await stream(result.stream)).status).toBe(403);
  });
  it('百度优先返回原始 dlink，流代理转发 Range 且 CDN UA 正确', async () => {
    await login('baidu');
    const { listing } = await call('list', { url: 'https://pan.baidu.com/s/1sample?pwd=abcd' }, 'baidu');
    const id = listing.entries[0].id;
    await call('save', { id }, 'baidu');
    const { stream: url } = await call('stream', { id }, 'baidu');
    expect(url).toMatch(/\/main\.mp4$/);
    const video = await stream(url, 'bytes=0-3');
    expect(video.status).toBe(206);
    expect(await video.text()).toBe('1234');
  });
  it('百度保留 64 位文件编号与提取码，清单不暴露真实地址', async () => {
    fileMetaFails = true;
    await login('baidu');
    const { listing } = await call('list', { url: 'https://pan.baidu.com/s/1sample?pwd=abcd' }, 'baidu');
    const id = listing.entries[0].id;
    expect((await call('save', { id }, 'baidu')).saved?.id).toBe(id);
    const result = await call('stream', { id }, 'baidu');
    const res = await stream(result.stream);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toMatch(/192\.0|hidden|BDUSS/);
    expect(text).toContain('#EXT-X-MAP:URI="/api/drive/stream/');
    const part = text.split('\n').find((x) => x.endsWith('.ts'));
    expect(await (await stream(part!)).text()).toBe('1234');
  });
  it('上游拒绝播放时返回可读错误且不泄露会话 Cookie', async () => {
    await login('baidu');
    const { listing } = await call('list', { url: 'https://pan.baidu.com/s/1sample?pwd=abcd' }, 'baidu');
    const id = listing.entries[0].id;
    await call('save', { id }, 'baidu');
    streamFails = true;
    fileMetaFails = true;
    const { stream: url } = await call('stream', { id }, 'baidu');
    const res = await stream(url);
    const body = await res.json();
    expect(res.status).toBe(502);
    expect(body.error).toContain('110020');
    expect(JSON.stringify(body)).not.toContain('BDUSS');
  });
  it('UC 使用本机主动提供的会话，账号信息不会返回到页面', async () => {
    const info = await call('uc', { session: 'auth=sample' }, 'uc');
    expect(info).toEqual({ connected: ['uc'] });
    const { listing } = await call('list', { url: 'https://drive.uc.cn/s/123' }, 'uc');
    expect(listing.entries[0].folder).toBe(true);
  });
  it('已有同名不同大小的文件时拒绝覆盖', async () => {
    conflict = true;
    const item: Item = { name: file.file_name, size: file.size, token: 'token', fid: 'item', folder: false };
    await expect(
      saveVideo({ http: new DriveHttp('uc'), token: '' }, { id: 'share', key: 'key' }, item),
    ).rejects.toThrow('未覆盖');
    expect(saves).toBe(0);
  });
});
