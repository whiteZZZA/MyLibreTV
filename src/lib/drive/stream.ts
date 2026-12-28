import { bounded, DriveError, mediaFetch } from './http';
import { type StreamGrant } from './session';
import { resolveMedia } from './provider';

const MAX_ASSETS = 16000;

function providerFailureMessage(raw: string, status: number) {
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const code = data.errno ?? data.error_code ?? data.code;
    const msg = typeof (data.errmsg ?? data.error_msg ?? data.message) === 'string'
      ? String(data.errmsg ?? data.error_msg ?? data.message).replace(/[\r\n]/g, ' ').slice(0, 120)
      : '';
    if (code !== undefined && code !== '') {
      return `网盘未返回播放流（错误码 ${String(code).slice(0, 20)}${msg ? '：' + msg : ''}，HTTP ${status}）。可能是视频仍在转码，或当前账号缺少在线播放权限。`;
    }
  } catch { /* 非 JSON 响应 */ }
  return `网盘播放流请求失败（HTTP ${status}），可能是视频仍在转码或账号缺少在线播放权限。`;
}

export function localPlaylist(text: string, base: URL, grant: StreamGrant, id: string) {
  if (!text.trimStart().startsWith('#EXTM3U')) throw new DriveError('网盘未提供可播放的清单。');
  function path(raw: string, manifest = false) {
    const url = new URL(raw, base);
    if (url.protocol !== 'https:' || url.username || url.password || url.port)
      throw new DriveError('无效的网盘媒体地址。');
    const hls = manifest || /\.m3u8?$/i.test(url.pathname);
    let local = grant.paths.get(url.href);
    if (!local) {
      if (grant.paths.size >= MAX_ASSETS) throw new DriveError('播放清单过大。');
      const key = String(grant.paths.size);
      const ext = hls ? 'm3u8' : /\.(ts|m4s|mp4|aac|vtt|key)$/i.exec(url.pathname)?.[1] || 'bin';
      local = `/api/drive/stream/${id}/${key}.${ext}`;
      grant.paths.set(url.href, local);
      grant.media.set(key, { url: url.href, hls });
    }
    return local;
  }
  let nextPlaylist = false;
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const value = line.trim();
      if (!value) return '';
      if (value.startsWith('#')) {
        if (value.startsWith('#EXT-X-STREAM-INF:')) nextPlaylist = true;
        return line.replace(
          /\bURI="([^"]+)"/g,
          (_, url) =>
            `URI="${path(url, /^#EXT-X-(MEDIA|I-FRAME-STREAM-INF|RENDITION-REPORT):/.test(value))}"`,
        );
      }
      const result = path(value, nextPlaylist);
      nextPlaylist = false;
      return result;
    })
    .join('\n');
}

export async function streamResponse(req: Request, grant: StreamGrant, id: string, key: string) {
  const media = grant.media.get(key);
  if (!media) return new Response(null, { status: 404 });
  const range = req.headers.get('range');
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/i.test(range)) return new Response(null, { status: 416 });
  const head = req.method === 'HEAD';
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
  });
  const fetchAsset = () =>
    mediaFetch(grant.account.http, media.url, media.hls ? null : range, req.signal, head && !media.hls, media.ua);
  let result = await fetchAsset();
  if (key === 'main' && [401, 403, 410].includes(result.response.status)) {
    await result.response.body?.cancel();
    const fresh = await resolveMedia(grant.account, grant.saved);
    if (fresh.hls !== media.hls) throw new DriveError('网盘地址已更新，请重新打开。');
    media.url = fresh.url;
    result = await fetchAsset();
  }
  const { response, url } = result;
  if (!response.ok) {
    const detail = await bounded(response, 64 * 1024).catch(() => Buffer.alloc(0));
    if (response.status === 416) {
      if (response.headers.has('content-range')) headers.set('content-range', response.headers.get('content-range')!);
      return new Response(null, { status: 416, headers });
    }
    throw new DriveError(providerFailureMessage(detail.toString('utf8'), response.status));
  }
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
  if (media.hls || /mpegurl/.test(mime)) {
    const text = (await bounded(response, 4 * 1024 * 1024)).toString('utf8');
    if (!text.trimStart().startsWith('#EXTM3U')) {
      // 百度转码或权限失败时经常以 HTTP 200 + JSON 返回 errno，必须读出来而不是交给播放器猜。
      throw new DriveError(providerFailureMessage(text, response.status));
    }
    const list = localPlaylist(text, url, grant, id);
    headers.set('Content-Type', 'application/vnd.apple.mpegurl');
    return new Response(head ? null : list, { headers });
  }
  if (/html|json|xml|javascript|^image\//i.test(mime)) {
    await response.body?.cancel();
    return new Response(null, { status: 502, headers });
  }
  for (const name of ['content-length', 'content-range', 'accept-ranges']) {
    const header = response.headers.get(name);
    if (header && !response.headers.has('content-encoding')) headers.set(name, header);
  }
  headers.set(
    'Content-Type',
    /^(?:audio|video)\/[\w.+-]+$/.test(mime) || mime === 'text/vtt'
      ? mime
      : key === 'main'
        ? 'video/mp4'
        : 'application/octet-stream',
  );
  return new Response(head ? null : response.body, { status: response.status, headers });
}
