import { CookieJar } from 'tough-cookie';
import type { Drive } from '../drives';
import { checkUpstreamAllowed, runWithSSRFProtection } from '../ssrf';

export class DriveError extends Error {}
export class DriveSignedOut extends DriveError {}
export type Data = Record<string, unknown>;
export function record(value: unknown): Data {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Data) : {};
}
export function rows(value: unknown) {
  return Array.isArray(value) ? value.map(record) : [];
}
export function str(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}
export const homes = {
  baidu: 'https://pan.baidu.com',
  quark: 'https://pan.quark.cn',
  uc: 'https://drive.uc.cn',
};
const hosts = {
  baidu: ['passport.baidu.com', 'pan.baidu.com'],
  quark: ['uop.quark.cn', 'pan.quark.cn', 'drive-pc.quark.cn'],
  uc: ['drive.uc.cn', 'pc-api.uc.cn'],
};
const ua =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export function isAccountEndpoint(drive: Drive, u: URL) {
  return (
    u.protocol === 'https:' && !u.port && !u.username && !u.password && hosts[drive].includes(u.hostname)
  );
}
export function urlWith(url: string, params: Record<string, string | number> = {}) {
  const path = new URL(url);
  for (const [key, val] of Object.entries(params)) path.searchParams.set(key, String(val));
  return path.href;
}

export async function bounded(res: Response, max = 3 * 1024 * 1024) {
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > max) throw new DriveError('网盘响应过大，请更换分享。');
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export class DriveHttp {
  constructor(readonly drive: Drive, readonly jar = new CookieJar()) {}
  headers(url: URL, referer = homes[this.drive] + '/') {
    const headers = new Headers({ 'User-Agent': ua, Referer: referer, 'Accept-Encoding': 'identity' });
    const baseDomain = { quark: 'quark.cn', uc: 'uc.cn', baidu: 'baidu.com' }[this.drive];
    const cookie =
      url.hostname === baseDomain || url.hostname.endsWith('.' + baseDomain)
        ? this.jar.getCookieStringSync(url.href)
        : '';
    if (cookie) headers.set('Cookie', cookie);
    return headers;
  }
  async fetch(raw: string, body?: Data | URLSearchParams, timeout = 12000, referer?: string) {
    const url = new URL(raw);
    if (!isAccountEndpoint(this.drive, url)) throw new DriveError('网盘接口地址无效。');
    const headers = this.headers(url, referer);
    if (body) {
      headers.set(
        'Content-Type',
        body instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json',
      );
      headers.set('Origin', homes[this.drive]);
    }
    const res = await runWithSSRFProtection({ allowPrivate: false }, () =>
      fetch(url.href, {
        method: body ? 'POST' : 'GET',
        headers,
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeout),
        body: body instanceof URLSearchParams ? body.toString() : body ? JSON.stringify(body) : undefined,
      }),
    );
    for (const c of res.headers.getSetCookie?.() || [])
      this.jar.setCookieSync(c, url.href, { ignoreError: true });
    if (res.status >= 400) {
      await res.body?.cancel();
      if(res.status === 401 && ['/api/gettemplatevariable','/account/info'].includes(url.pathname))
        throw new DriveSignedOut('网盘未接受登录授权，请重新登录。');
      throw new DriveError(`网盘请求失败（HTTP ${res.status}），请检查账号权限或稍后再试。`);
    }
    return res;
  }
  async json(...args: Parameters<DriveHttp['fetch']>) {
    const text = (await bounded(await this.fetch(...args))).toString('utf8').trim();
    try {
      // 部分网盘以 JSON 数字返回 64 位文件 ID，转换为 Number 会丢位。
      const json = text
        .replace(/^[\w$.]+\s*\(/, '')
        .replace(/\)\s*;?$/, '')
        .replace(
          /("(?:fs_id|shareid|share_id|uk|share_uk|fid|task_id)"\s*:\s*)(\d{16,})(?=\s*[,}])/g,
          '$1"$2"',
        );
      return record(JSON.parse(json));
    } catch {
      throw new DriveError('网盘未返回有效数据，请重新登录或检查服务可用性。');
    }
  }
}

// CDN 只能来自网盘响应，登录 Cookie 由 CookieJar 根据域名、路径和安全标志决定是否发送。
export async function mediaFetch(
  http: DriveHttp,
  raw: string,
  range: string | null,
  signal: AbortSignal,
  head = false,
  userAgent?: string,
) {
  let url = new URL(raw);
  for (let i = 0; i < 5; i++) {
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !(await checkUpstreamAllowed(url.href, true)).ok
    )
      throw new DriveError('网盘媒体地址不受支持。');
    const headers = http.headers(url);
    if (userAgent) headers.set('User-Agent', userAgent);
    if (range) headers.set('Range', range);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let response: Response;
    try {
      response = await runWithSSRFProtection({ allowPrivate: false }, () =>
        fetch(url.href, {
          headers,
          method: head ? 'HEAD' : 'GET',
          redirect: 'manual',
          cache: 'no-store',
          signal: AbortSignal.any([signal, controller.signal]),
        }),
      );
    } finally {
      clearTimeout(timer);
    }
    const location = response.headers.get('Location');
    if (response.status < 300 || response.status >= 400 || !location) return { response, url };
    await response.body?.cancel();
    url = new URL(location, url);
  }
  throw new DriveError('网盘媒体重定向次数过多。');
}
