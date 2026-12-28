import { randomUUID } from 'node:crypto';
import { guardRequest } from '@/lib/api-guard';
import { fetchWithSafeRedirects } from '@/lib/fetch-utils';
import { cleanDesktopVod } from '@/lib/desktop-playlist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const manifests = new Map<string, string>();
const limit = 2 * 1024 * 1024;

async function readList(url: string, signal: AbortSignal) {
  const { res, finalUrl } = await fetchWithSafeRedirects(url, { signal, cache: 'no-store' });
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > limit) {
    await res.body?.cancel();
    throw Error('Manifest unavailable');
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw Error('Manifest too large');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text.startsWith('#EXTM3U')) throw Error('Invalid manifest');
  return { text, finalUrl };
}

// The browser session requests a short-lived, random, read-only playlist URL.
// mpv never receives browser cookies. Only playlist text crosses the loopback.
export async function POST(req: Request) {
  if (!process.env.LIBRETV_DESKTOP_INSTANCE) return new Response(null, { status: 404 });
  const denied = guardRequest(req);
  if (denied) return denied;
  const fallback = () => Response.json({ removed: 0 });
  try {
    const { url } = await req.json();
    if (typeof url !== 'string' || url.length > 8192 || !/\.m3u8$/i.test(new URL(url).pathname)) return fallback();
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(7000)]);
    let { text, finalUrl } = await readList(url, signal);
    if (text.includes('#EXT-X-STREAM-INF')) {
      const variants = text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
      if (variants.length !== 1 || text.includes('#EXT-X-MEDIA:')) return fallback();
      ({ text, finalUrl } = await readList(new URL(variants[0], finalUrl).href, signal));
    }
    const result = cleanDesktopVod(text, finalUrl);
    if (!result || result.playlist.length > limit || manifests.size >= 8) return fallback();
    const id = randomUUID();
    manifests.set(id, result.playlist);
    setTimeout(() => manifests.delete(id), 90000).unref();
    return Response.json({ removed: result.removed, id });
  } catch { return fallback(); }
}

export function GET(req: Request) {
  const id = new URL(req.url).searchParams.get('id') || '';
  const list = manifests.get(id);
  if (!process.env.LIBRETV_DESKTOP_INSTANCE || !list) return new Response(null, { status: 404 });
  return new Response(list, { headers: {
    'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  } });
}
