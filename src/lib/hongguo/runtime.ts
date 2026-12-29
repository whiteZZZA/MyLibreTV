/**
 * 红果短剧服务端运行时：
 * - 加载 vendored aar0u/CatVodSpiderJS hongguo.js（FongMi 新版 JS Spider），
 *   由这里提供其依赖的 net / local / Spider 宿主能力；
 * - 暴露热播榜、搜索、详情、播放（CENC 解密）给 /api/hongguo/* 路由。
 *
 * 所有请求走 Node 全局 fetch（不向客户端暴露原始带签名 URL）。
 */
import path from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, renameSync, writeFileSync } from 'node:fs';
import Hongguo from './vendor/hongguo.js';
import { decryptMp4Buffer } from './cenc.js';
import { checkUpstreamAllowed } from '../ssrf';
import {
  HONGGUO_TABS,
  cleanCover,
  clearKeyHexFromLicense,
  parseEpisodes,
  type HongguoCard,
  type HongguoDetail,
  type HongguoFeedResponse,
} from './types';

export type { HongguoCard, HongguoDetail, HongguoEpisode, HongguoFeedResponse } from './types';

const RANK_TABS = new Set(HONGGUO_TABS.map((t) => t.id));
const CLASS_TABS = new Set(['find-drama', 'real-drama', 'comic-drama', 'ai-drama']);

// 运行时再拼接临时目录（通过环境变量），避免 Next 的 standalone 文件追踪把临时媒体目录当成静态资源打包
function mediaDir() {
  const base = process.env.TEMP || process.env.TMP || process.env.TMPDIR || '/tmp';
  return path.join(base, ['libretv', 'hongguo', 'media'].join('-'));
}
const MEDIA_TTL = 30 * 60 * 1000;
const MAX_MEDIA_BYTES = 300 * 1024 * 1024;
const MAX_MEDIA_CACHE = 6;
const SPIDER_TIMEOUT_MS = 20000;
const DOWNLOAD_TIMEOUT_MS = 60000;

type Spider = {
  siteKey?: string;
  net: unknown;
  local: unknown;
  init(extend?: string): Promise<void>;
  rankCategory(id: string, page: number): Promise<DataResult>;
  categoryContent(tid: string, pg: string, filter: boolean, extend: Record<string, unknown>): Promise<DataResult>;
  searchContent(key: string, quick: boolean, pg: string): Promise<DataResult>;
  detailContent(ids: string[]): Promise<{ list?: Record<string, unknown>[]; msg?: string }>;
  playerContent(flag: string, id: string): Promise<PlayerResult>;
};
interface DataResult {
  list?: Record<string, unknown>[];
  page?: number;
  pagecount?: number;
  msg?: string;
}
interface PlayerResult {
  url?: string;
  header?: Record<string, string>;
  drm?: { type?: string; key?: string };
  msg?: string;
}

interface OpenSeries {
  id?: string;
  title?: string;
  cover_url?: string;
  description?: string;
  right_text?: string;
  category?: string;
  episode_count?: number;
}
interface OpenEpisode {
  id?: string;
  number?: number;
  title?: string;
}
interface OpenStream {
  url?: string;
  backup_url?: string;
  hls?: boolean;
  dash?: boolean;
  protected?: boolean;
  codec?: string;
  height?: number;
  width?: number;
  definition?: string;
  bitrate?: number;
}
interface OpenClient {
  getSeries(id: string): Promise<OpenSeries>;
  listEpisodes(
    id: string,
    opts?: { pageSize?: number; cursor?: string },
  ): Promise<{ items?: OpenEpisode[]; cursor?: string; has_more?: boolean }>;
  resolvePlayback(id: string): Promise<{
    playback?: { protected?: boolean; streams?: OpenStream[] };
    contentKey?: { key?: string };
  }>;
}
interface MediaSource {
  url: string;
  headers: Record<string, string>;
  keyHex: string | null;
  backupUrl?: string;
}
interface MediaEntry {
  file: string;
  size: number;
  at: number;
}

interface HongguoState {
  spider?: Promise<Spider>;
  openClient?: Promise<OpenClient>;
  cache: Map<string, { value: unknown; at: number; ttl: number }>;
  local: Map<string, string>;
  media: Map<string, MediaEntry>;
  pending: Map<string, Promise<MediaEntry>>;
}

// Next 构建可能把不同路由拆成独立模块，用 globalThis 共享同一份 Spider 与缓存。
const g = globalThis as typeof globalThis & { __libreHongguo?: HongguoState };
const st: HongguoState =
  g.__libreHongguo ??
  (g.__libreHongguo = {
    spider: undefined,
    openClient: undefined,
    cache: new Map(),
    local: new Map(),
    media: new Map(),
    pending: new Map(),
  });

function errMsg(error: unknown) {
  return error instanceof Error ? error.message : '请求失败，请稍后重试';
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number) {
  return fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
}

/** hongguo.js 的 http(url, options) 契约：返回 { code, headers, content } 或 { error } */
async function httpCall(url: string, options: Record<string, unknown> = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries((options.headers as Record<string, unknown>) || {})) {
    if (v !== undefined && v !== null) headers[k] = String(v);
  }
  let body: BodyInit | undefined;
  if (options.body !== undefined) {
    const raw = options.body;
    body = raw instanceof Uint8Array ? (raw as unknown as BodyInit) : Array.isArray(raw) ? (Uint8Array.from(raw) as unknown as BodyInit) : String(raw);
  } else if (options.data !== undefined) {
    const isJson = options.postType === 'json' || String(headers['Content-Type'] || headers['content-type'] || '').includes('json');
    body = isJson ? JSON.stringify(options.data) : String(options.data);
  }
  const timeout = Math.min(Math.max(Number(options.timeout) || 15000, 1000), SPIDER_TIMEOUT_MS);
  try {
    const res = await fetchWithTimeout(
      url,
      { method, headers, body, redirect: options.redirect === 0 ? 'manual' : 'follow' },
      timeout,
    );
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    const outHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    return { code: res.status, headers: outHeaders, content: text };
  } catch (error) {
    return { error: errMsg(error) };
  }
}

const net = {
  req: httpCall,
  async map<T, R>(list: T[], fn: (item: T, index: number) => Promise<R>, limit = 6): Promise<R[]> {
    const out = new Array<R>(list.length);
    let cursor = 0;
    async function worker() {
      while (cursor < list.length) {
        const index = cursor++;
        out[index] = await fn(list[index], index);
      }
    }
    const workers = Array.from({ length: Math.min(Math.max(limit, 1), Math.max(list.length, 1)) }, worker);
    await Promise.all(workers);
    return out;
  },
  async cached(key: string, opts: { ttl?: number } | undefined, fn: () => Promise<unknown>) {
    const ttl = opts?.ttl ?? 60000;
    const hit = st.cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    const value = await fn();
    if (st.cache.size > 400) st.cache.delete(st.cache.keys().next().value as string);
    st.cache.set(key, { value, at: Date.now(), ttl });
    return value;
  },
  peek(key: string) {
    return st.cache.get(key)?.value;
  },
  refresh(key: string, opts: { ttl?: number } | undefined, fn: () => Promise<unknown>) {
    Promise.resolve()
      .then(fn)
      .then((value) => {
        if (st.cache.size > 400) st.cache.delete(st.cache.keys().next().value as string);
        st.cache.set(key, { value, at: Date.now(), ttl: opts?.ttl ?? 60000 });
      })
      .catch(() => {});
  },
};

function openApiErrorMessage(error: unknown) {
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message?: unknown }).message || '');
  return errMsg(error);
}

/** openhongguo SDK（WASM）客户端：详情 / 分集与播放取址的后端来源；失败时回退到 vendored hongguo.js */
async function getOpenClient(): Promise<OpenClient> {
  if (!st.openClient) {
    const job = (async () => {
      const mod = await import('openhongguo');
      let profile: import('openhongguo').ProfileStore | undefined;
      const root = process.env.LTV_DATA || process.env.LIBRETV_DRIVE_DATA;
      if (root) {
        try {
          const dirName = ['hong', 'guo'].reduce((left, right) => left + right);
          const dir = path.resolve(root, dirName);
          mkdirSync(dir, { recursive: true });
          const profileName = ['anonymous', 'json'].reduce((left, right) => left + '.' + right);
          profile = mod.fileProfileStore(path.join(dir, profileName));
        } catch {
          profile = undefined;
        }
      }
      if (!profile) profile = mod.memoryProfileStore();
      const client = await mod.createClient({
        profile,
        retryAttempts: 1,
        deviceResets: 2,
        timeoutMs: 20000,
      });
      return client as unknown as OpenClient;
    })();
    st.openClient = job.catch((error) => {
      st.openClient = undefined;
      throw error;
    });
  }
  return st.openClient;
}

async function loadOpenDetail(id: string): Promise<HongguoDetail> {
  const cacheKey = 'open:detail:' + id;
  const cached = st.cache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value as HongguoDetail;
  const client = await getOpenClient();
  const series = await client.getSeries(id);
  if (!series || String(series.id ?? '') !== id) throw new Error('未找到该短剧');
  const rows: OpenEpisode[] = [];
  let cursor = '';
  for (let page = 0; page < 40; page++) {
    const res = await client.listEpisodes(id, cursor ? { pageSize: 100, cursor } : { pageSize: 100 });
    if (Array.isArray(res?.items)) rows.push(...res.items);
    if (!res?.has_more || !res?.cursor || res.cursor === cursor) break;
    cursor = res.cursor;
    if (rows.length > 6000) break;
  }
  const mapped = rows
    .map((ep, index) => ({
      vid: String(ep?.id ?? '').trim(),
      number: Number(ep?.number) > 0 ? Number(ep?.number) : index + 1,
      name: String(ep?.title ?? '').trim(),
    }))
    .filter((ep) => /^\d{5,}$/.test(ep.vid))
    .sort((a, b) => a.number - b.number)
    .map((ep, index) => ({ index, name: ep.name || '第' + (index + 1) + '集', vid: ep.vid }));
  if (!mapped.length) throw new Error('未获取到可播放的集数');
  const count = Number(series.episode_count) || mapped.length;
  const detail: HongguoDetail = {
    id,
    title: String(series.title ?? '').trim() || '红果短剧',
    cover: imageProxy(String(series.cover_url ?? '')),
    remarks: String(series.right_text ?? '').trim() || '全' + count + '集',
    tags: String(series.category ?? '').trim(),
    description: String(series.description ?? '').trim(),
    actor: '',
    episodes: mapped,
  };
  st.cache.set(cacheKey, { value: detail, at: Date.now(), ttl: 5 * 60_000 });
  return detail;
}

async function openMediaSource(vid: string): Promise<MediaSource> {
  const cacheKey = 'open:play:' + vid;
  const cached = st.cache.get(cacheKey);
  if (cached && Date.now() - cached.at < 60_000) return cached.value as MediaSource;
  const client = await getOpenClient();
  const result = await client.resolvePlayback(vid);
  const playback = result?.playback;
  const streams = (playback?.streams || []).filter(
    (stream) =>
      !!stream && typeof stream.url === 'string' && /^https:\/\//i.test(stream.url) && !stream.hls && !stream.dash,
  );
  if (!streams.length) throw new Error('未获取到可播放的视频流');
  streams.sort(
    (a, b) =>
      (Number(b.height) || 0) - (Number(a.height) || 0) ||
      (Number(b.width) || 0) - (Number(a.width) || 0) ||
      (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0),
  );
  const stream = streams[0];
  let keyHex: string | null = null;
  if (playback?.protected || stream.protected) {
    const raw = String(result?.contentKey?.key || '').trim();
    if (!/^[0-9a-f]{32}$/i.test(raw)) throw new Error('播放密钥获取失败');
    keyHex = raw;
  }
  const source: MediaSource = {
    url: String(stream.url),
    headers: { 'User-Agent': 'okhttp/4.12.0' },
    keyHex,
    backupUrl: typeof stream.backup_url === 'string' && /^https:\/\//i.test(stream.backup_url) ? stream.backup_url : undefined,
  };
  st.cache.set(cacheKey, { value: source, at: Date.now(), ttl: 60_000 });
  return source;
}

async function spiderMediaSource(vid: string): Promise<MediaSource> {
  const spider = await getSpider();
  const played = await spider.playerContent('', vid);
  if (!played || played.msg || !played.url) throw new Error(played?.msg || '未能获取播放地址');
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(played.header || {})) headers[k] = String(v);
  let keyHex: string | null = null;
  if (played.drm) {
    if (played.drm.type !== 'clearkey') throw new Error('暂不支持该加密方式');
    const license = clearKeyHexFromLicense(String(played.drm.key || ''));
    if (!license) throw new Error('播放密钥解析失败');
    keyHex = license.keyHex;
  }
  return { url: String(played.url), headers, keyHex };
}

async function resolveMediaSource(vid: string): Promise<MediaSource> {
  let openError = '';
  try {
    return await openMediaSource(vid);
  } catch (error) {
    openError = openApiErrorMessage(error);
  }
  try {
    return await spiderMediaSource(vid);
  } catch (error) {
    throw new Error(openError || openApiErrorMessage(error) || '未能获取播放地址');
  }
}

function getSpider(): Promise<Spider> {
  if (!st.spider) {
    const job = (async () => {
      const spider = new Hongguo() as unknown as Spider;
      spider.siteKey = 'hongguo';
      spider.net = net;
      spider.local = {
        get: (key: string) => st.local.get(key),
        set: (key: string, value: string) => {
          st.local.set(key, value);
        },
      };
      await spider.init('');
      return spider;
    })();
    st.spider = job.catch((error) => {
      st.spider = undefined;
      throw error;
    });
  }
  return st.spider;
}

/* ------------------------------- 图片与卡片 ------------------------------- */

const IMAGE_HOSTS = ['fqnovelpic.com', 'pstatp.com', 'byteimg.com', 'snssdk.com', 'fqnovel.com', 'hongguoduanju.com'];

export function isAllowedImageUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    return IMAGE_HOSTS.some((suffix) => host === suffix || host.endsWith('.' + suffix));
  } catch {
    return false;
  }
}

function imageProxy(raw: string): string {
  const clean = cleanCover(raw);
  if (!/^https:\/\//i.test(clean) || !isAllowedImageUrl(clean)) return '';
  return `/api/hongguo/image?url=${encodeURIComponent(clean)}`;
}

function toCard(raw: Record<string, unknown> | undefined | null): HongguoCard | null {
  if (!raw) return null;
  const id = String(raw.vod_id ?? '').trim();
  if (!/^\d{5,}$/.test(id)) return null;
  return {
    id,
    title: String(raw.vod_name ?? '').trim() || '红果短剧',
    cover: imageProxy(String(raw.vod_pic ?? '')),
    remarks: String(raw.vod_remarks ?? '').trim(),
    tags: String(raw.vod_year ?? raw.type_name ?? '').trim(),
  };
}

/* --------------------------------- 内容接口 -------------------------------- */

function normalizePage(value: unknown, max = 60) {
  const n = Number.parseInt(String(value ?? '1'), 10);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : 1;
}

export async function hongguoFeed(tabRaw: string, pageRaw: unknown): Promise<HongguoFeedResponse> {
  const tab = RANK_TABS.has(tabRaw) || CLASS_TABS.has(tabRaw) ? tabRaw : 'hot-drama';
  const page = normalizePage(pageRaw);
  const spider = await getSpider();
  const res = RANK_TABS.has(tab)
    ? await spider.rankCategory(tab, page)
    : await spider.categoryContent(tab, String(page), false, {});
  if (res?.msg && !(res.list && res.list.length)) throw new Error(res.msg);
  const items = (res?.list || []).map((raw) => toCard(raw)).filter((c): c is HongguoCard => !!c);
  const pagecount = Number(res?.pagecount) > 0 ? Number(res.pagecount) : page;
  return { items, page, pagecount, hasMore: page < pagecount && items.length > 0 };
}

export async function hongguoSearch(wdRaw: string, pageRaw: unknown): Promise<HongguoFeedResponse> {
  const wd = String(wdRaw || '').trim().slice(0, 60);
  if (!wd) return { items: [], page: 1, pagecount: 1, hasMore: false };
  const page = normalizePage(pageRaw);
  const spider = await getSpider();
  const res = await spider.searchContent(wd, true, String(page));
  if (res?.msg && !(res.list && res.list.length)) throw new Error(res.msg);
  const seen = new Set<string>();
  const items: HongguoCard[] = [];
  for (const raw of res?.list || []) {
    const card = toCard(raw);
    if (card && !seen.has(card.id)) {
      seen.add(card.id);
      items.push(card);
    }
  }
  const pagecount = Number(res?.pagecount) > 0 ? Number(res.pagecount) : page;
  return { items, page, pagecount, hasMore: page < pagecount && items.length > 0 };
}

export async function hongguoDetail(idRaw: string): Promise<HongguoDetail> {
  const id = String(idRaw || '').trim();
  if (!/^\d{5,}$/.test(id)) throw new Error('无效的短剧 ID');
  let openError = '';
  try {
    return await loadOpenDetail(id);
  } catch (error) {
    openError = openApiErrorMessage(error);
  }
  try {
    const spider = await getSpider();
    const res = await spider.detailContent([id]);
    const raw = res?.list?.[0];
    if (!raw) throw new Error(res?.msg || '未找到该短剧');
    return {
      id,
      title: String(raw.vod_name ?? '').trim() || '红果短剧',
      cover: imageProxy(String(raw.vod_pic ?? '')),
      remarks: String(raw.vod_remarks ?? '').trim(),
      tags: String(raw.type_name ?? '').trim(),
      description: String(raw.vod_content ?? '').trim(),
      actor: String(raw.vod_actor ?? '').trim(),
      episodes: parseEpisodes(String(raw.vod_play_url ?? '')),
    };
  } catch (error) {
    throw new Error(openError || openApiErrorMessage(error) || '短剧详情加载失败');
  }
}

/* --------------------------------- 播放/解密 ------------------------------- */

function cleanupMedia(keep?: string) {
  const now = Date.now();
  const entries = [...st.media.entries()].sort((a, b) => a[1].at - b[1].at);
  for (const [vid, entry] of entries) {
    const expired = now - entry.at > MEDIA_TTL;
    const overLimit = [...st.media.keys()].length > MAX_MEDIA_CACHE;
    if (vid !== keep && (expired || overLimit)) {
      st.media.delete(vid);
      try {
        unlinkSync(entry.file);
      } catch {
        /* best effort */
      }
    }
  }
  // 清掉缓存目录里遗留的过期文件
  try {
    if (existsSync(mediaDir())) {
      for (const name of readdirSync(mediaDir())) {
        const full = path.join(mediaDir(), name);
        try {
          if (now - statSync(full).mtimeMs > MEDIA_TTL * 2) unlinkSync(full);
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
}

async function buildMedia(vid: string): Promise<MediaEntry> {
  const source = await resolveMediaSource(vid);
  const candidates = [source.url, source.backupUrl].filter((u): u is string => !!u);
  let response: Response | undefined;
  let lastFetchError = '';
  for (const url of candidates) {
    const verdict = await checkUpstreamAllowed(url, true);
    if (!verdict.ok) {
      lastFetchError = '播放地址不受支持：' + verdict.reason;
      continue;
    }
    try {
      const res = await fetchWithTimeout(url, { headers: source.headers }, DOWNLOAD_TIMEOUT_MS);
      if (res.ok) {
        response = res;
        break;
      }
      await res.body?.cancel().catch(() => {});
      lastFetchError = 'HTTP ' + res.status;
    } catch (error) {
      lastFetchError = errMsg(error);
    }
  }
  if (!response) throw new Error('视频下载失败' + (lastFetchError ? '：' + lastFetchError : ''));

  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_MEDIA_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error('视频文件过大，暂不支持播放');
  }
  const encrypted = Buffer.from(await response.arrayBuffer());
  if (encrypted.length > MAX_MEDIA_BYTES) throw new Error('视频文件过大，暂不支持播放');
  if (encrypted.length === 0) throw new Error('视频下载失败：内容为空');

  let plain = encrypted;
  if (source.keyHex) {
    try {
      plain = decryptMp4Buffer(encrypted, Buffer.from(source.keyHex, 'hex'));
    } catch (error) {
      throw new Error('视频解密失败：' + errMsg(error));
    }
  }

  mkdirSync(mediaDir(), { recursive: true });
  const name = createHash('sha256').update('hongguo:' + vid).digest('hex').slice(0, 32) + '.mp4';
  const file = path.join(mediaDir(), name);
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  writeFileSync(tmp, plain);
  try {
    renameSync(tmp, file);
  } catch {
    // Windows 上目标文件被杀软/播放器短暂占用时退回直接覆盖
    try {
      writeFileSync(file, plain);
    } finally {
      try {
        unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  }
  const entry: MediaEntry = { file, size: plain.length, at: Date.now() };
  st.media.set(vid, entry);
  cleanupMedia(vid);
  return entry;
}

/** 准备某一集的本地可播放 MP4（首次会下载加密流并用 ClearKey 解密） */
export async function hongguoPrepare(vidRaw: string): Promise<{ src: string; size: number }> {
  const vid = String(vidRaw || '').trim();
  if (!/^\d{5,}$/.test(vid)) throw new Error('无效的集数 ID');
  let entry = st.media.get(vid);
  if (entry && (Date.now() - entry.at > MEDIA_TTL || !existsSync(entry.file))) {
    st.media.delete(vid);
    entry = undefined;
  }
  if (!entry) {
    let job = st.pending.get(vid);
    if (!job) {
      job = buildMedia(vid).finally(() => st.pending.delete(vid));
      st.pending.set(vid, job);
    }
    entry = await job;
  }
  entry.at = Date.now();
  return { src: `/api/hongguo/media?vid=${encodeURIComponent(vid)}`, size: entry.size };
}

/** 已准备好的本地文件路径（未准备/过期返回 undefined） */
export function hongguoMedia(vidRaw: string): MediaEntry | undefined {
  const vid = String(vidRaw || '').trim();
  const entry = st.media.get(vid);
  if (!entry) return undefined;
  if (Date.now() - entry.at > MEDIA_TTL || !existsSync(entry.file)) {
    st.media.delete(vid);
    return undefined;
  }
  return entry;
}

/** 代理红果封面图（补 Referer / UA，前端只拿同源地址） */
export async function hongguoImage(rawUrl: string): Promise<{ body: ArrayBuffer; contentType: string }> {
  const url = String(rawUrl || '').trim();
  if (!isAllowedImageUrl(url)) throw new Error('不支持的图片地址');
  const verdict = await checkUpstreamAllowed(url, true);
  if (!verdict.ok) throw new Error(verdict.reason);
  let res: Response;
  try {
    res = await fetchWithTimeout(
      url,
      {
        headers: {
          Referer: 'https://hongguoduanju.com/',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
      },
      15000,
    );
  } catch (error) {
    throw new Error('封面加载失败：' + errMsg(error));
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`封面加载失败（HTTP ${res.status}）`);
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > 12 * 1024 * 1024) throw new Error('封面图过大');
  const contentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
  return { body: buf, contentType: contentType.startsWith('image/') ? contentType : 'image/jpeg' };
}

// 供单测使用（不导出内部状态对象）
export const _internal = { errMsg };
