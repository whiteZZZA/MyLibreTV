import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { findShares } from './source-kind';
import { publicText } from './public-source';
import { isValidProxyUrl } from './ssrf';
import type { SourceConfig, SearchResultItem, VideoDetail } from './types';

const detailPath = /^\/(?:voddetail\/|detail\/|index\.php\/vod\/detail\/id\/)[\w-]+(?:\.html?)?\/?$/i;
type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

function attr(el: Element, key: string) {
  return el.attrs.find(a => a.name === key)?.value.trim() || '';
}

function* walk(root: Node) {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    yield node;
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; --i) pending.push(node.childNodes[i]);
    }
  }
}
function text(node: Node) {
  return [...walk(node)].map(n => 'value' in n ? n.value : '').join('').trim().slice(0, 150);
}

export function panResults(source: SourceConfig, html: string) {
  const results = new Map<string, SearchResultItem>();
  const origin = new URL(source.url).origin;
  for (const a of walk(parse(html))) {
    if (!('tagName' in a) || a.tagName !== 'a') continue;
    let link: URL;
    try { link = new URL(attr(a, 'href'), origin); } catch { continue; }
    if (link.origin !== origin || !detailPath.test(link.pathname)) continue;
    const id = Buffer.from(link.pathname).toString('base64url');
    const img = [...walk(a)].find((n): n is Element => 'tagName' in n && n.tagName === 'img');
    const prev = results.get(id);
    const name = attr(a, 'title') || (img && attr(img, 'alt')) || prev?.name || text(a);
    let pic = prev?.pic;
    if (img) {
      const src = attr(img, 'data-original') || attr(img, 'data-src') || attr(img, 'src');
      try {
        const url = new URL(src, origin);
        if (src && isValidProxyUrl(url.href)) pic = url.href;
      } catch { /* 无效的封面不影响详情 */ }
    }
    results.set(id, {
      sourceKey: source.key, sourceName: source.name, sourceUrl: source.url,
      kind: 'pan', cloud: true, isAdult: source.isAdult, vodId: id, name, pic,
    });
    if (results.size >= 200) break;
  }
  return [...results.values()].filter(item => item.name);
}

export async function panSearch(source: SourceConfig, wd: string, signal: AbortSignal) {
  const origin = new URL(source.url).origin;
  const routes = ['/vodsearch/-------------.html?wd=', '/index.php/vod/search.html?wd='];
  let success = false;
  for (const path of routes) {
    const page = await publicText(origin + path + encodeURIComponent(wd), signal);
    if (page.code !== 200) continue;
    success = true;
    const items = panResults(source, page.content);
    if (items.length) return items;
  }
  if (!success) throw new Error('网盘站没有可用的搜索接口');
  return [];
}

export async function panDetail(source: SourceConfig, id: string, signal: AbortSignal): Promise<VideoDetail> {
  const path = Buffer.from(id, 'base64url').toString();
  if (!detailPath.test(path)) throw new Error('无效的网盘详情路径');
  const { content, code } = await publicText(new URL(source.url).origin + path, signal);
  if (code !== 200) throw new Error('网盘详情请求失败');
  const root = parse(content);
  let title = '';
  const episodes = new Set<string>();
  const links: string[] = [];
  for (const el of walk(root)) {
    if (!('tagName' in el)) continue;
    if (!title && el.tagName === 'h1') title = text(el);
    const url = attr(el, 'href') || attr(el, 'data-url') || attr(el, 'src');
    if (!url) continue;
    links.push(url);
    if (/\.(?:mp4|m3u8)(?:[?#]|$)/i.test(url) && isValidProxyUrl(url)) episodes.add(url);
  }
  const shares = findShares([...links, content].join(' '));
  if (!shares.length && !episodes.size) throw new Error('未找到公开分享链接或视频直链');
  return {
    episodes: [...episodes], shares,
    videoInfo: { title, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url },
  };
}
