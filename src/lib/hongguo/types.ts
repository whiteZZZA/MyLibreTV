/** 红果短剧（hongguo）前后端共享类型与小工具 */

export interface HongguoCard {
  id: string;
  title: string;
  /** 已经过 /api/hongguo/image 代理的封面地址 */
  cover: string;
  remarks: string;
  tags: string;
}

export interface HongguoEpisode {
  index: number;
  name: string;
  vid: string;
}

export interface HongguoDetail {
  id: string;
  title: string;
  cover: string;
  remarks: string;
  tags: string;
  description: string;
  actor: string;
  episodes: HongguoEpisode[];
}

export interface HongguoFeedResponse {
  items: HongguoCard[];
  page: number;
  pagecount: number;
  hasMore: boolean;
}

export interface HongguoTab {
  id: string;
  name: string;
  emoji: string;
}

/** 热播榜四个频道（对应 hongguo.js 里的 RANKS） */
export const HONGGUO_TABS: HongguoTab[] = [
  { id: 'hot-drama', name: '热播', emoji: '🔥' },
  { id: 'hot-real-drama', name: '真人', emoji: '🎬' },
  { id: 'hot-comic-drama', name: '漫剧', emoji: '🎨' },
  { id: 'hot-ai-drama', name: 'AI剧', emoji: '🤖' },
];

/** 去掉 FongMi 图片后缀：`url@Referer=...@User-Agent=...` → `url` */
export function cleanCover(raw: string): string {
  const s = String(raw || '').trim().replace(/&amp;/g, '&');
  const idx = s.search(/@(?:Referer|User-Agent|Headers)=/);
  return (idx >= 0 ? s.slice(0, idx) : s).trim();
}

/**
 * 解析 hongguo.js 的 vod_play_url：`第1集$vid1#第2集$vid2`（兼容 `$$$` 多线路分组）。
 * 返回按出现顺序编号的集数列表，只保留 vid 为数字串的条目。
 */
export function parseEpisodes(vodPlayUrl: string): HongguoEpisode[] {
  const text = String(vodPlayUrl || '').trim();
  if (!text) return [];
  const groups = text
    .split('$$$')
    .map((group) => group.split('#').map((x) => x.trim()).filter(Boolean))
    .filter((group) => group.length > 0);
  if (!groups.length) return [];
  // 多线路时取集数最多的一组
  const best = groups.reduce((a, b) => (b.length > a.length ? b : a), groups[0]);
  const episodes: HongguoEpisode[] = [];
  for (const item of best) {
    const at = item.indexOf('$');
    let name: string;
    let vid: string;
    if (at < 0) {
      name = '';
      vid = item.trim();
    } else {
      name = item.slice(0, at).trim();
      vid = item.slice(at + 1).trim();
    }
    if (!/^\d{5,}$/.test(vid)) continue;
    episodes.push({ index: episodes.length, name: name || `第${episodes.length + 1}集`, vid });
  }
  return episodes;
}

/** base64url（无填充）→ 大写十六进制串；失败返回空串 */
export function base64UrlToHex(input: string): string {
  const s = String(input || '').trim();
  if (!s || !/^[A-Za-z0-9_-]+={0,2}$/.test(s)) return '';
  const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  try {
    const bin = atob(padded);
    let hex = '';
    for (let i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, '0');
    return hex.toUpperCase();
  } catch {
    return '';
  }
}

/**
 * 解析 hongguo.js 返回的 ClearKey license JSON 字符串，取出 16 字节内容密钥（hex）。
 * 形如 {"keys":[{"kty":"oct","k":"base64url(k)","kid":"base64url(kid)"}],"type":"temporary"}
 */
export function clearKeyHexFromLicense(license: string): { keyHex: string; kidHex: string } | null {
  try {
    const data = JSON.parse(String(license || '')) as { keys?: { k?: string; kid?: string }[] };
    const entry = data?.keys?.[0];
    const keyHex = base64UrlToHex(entry?.k || '');
    const kidHex = base64UrlToHex(entry?.kid || '');
    if (keyHex.length !== 32 || kidHex.length !== 32) return null;
    return { keyHex, kidHex };
  } catch {
    return null;
  }
}
