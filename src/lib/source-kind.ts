import { parseShare } from './drives';
import type { SearchResultItem, SourceConfig } from './types';

export function sourceKind(source: Pick<SourceConfig, 'kind' | 'url'>) {
  if (source.kind === 'pan' || source.kind === 'catvod') return source.kind;
  return /\.js(?:[?#]|$)/i.test(source.url) ? 'catvod' : 'cms';
}

export const sourceLabels = { cms: 'CMS', catvod: '猫源', pan: '网盘站' };

export function uniqueResults(items: SearchResultItem[]) {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = JSON.stringify([item.sourceKey, item.vodId]);
    if (!item.vodId || !item.name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function shareProvider(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return;
    const hosts: Record<string, string> = {
      'pan.baidu.com': '百度网盘', 'yun.baidu.com': '百度网盘',
      'pan.quark.cn': '夸克', 'drive.uc.cn': 'UC', 'fast.uc.cn': 'UC',
      'www.alipan.com': '阿里云盘', 'www.aliyundrive.com': '阿里云盘',
      'cloud.189.cn': '天翼云盘', 'pan.xunlei.com': '迅雷',
    };
    return Object.hasOwn(hosts, u.hostname) && /^\/(?:s\/[^/]+|share\/|web\/share|t\/)/.test(u.pathname) ? hosts[u.hostname] : undefined;
  } catch { return; }
}

export function cmsUrl(base: string, params: Record<string, string>) {
  const u = new URL(base);
  for (const [key, value] of Object.entries(params)) u.searchParams.set(key, value);
  return u.href;
}

export function findShares(text: string) {
  const normalized = text.replace(/\\u002f|\\\//gi, '/').replace(/\\u003a/gi, ':').replace(/&amp;/g, '&');
  const matches = [...normalized.matchAll(/https?:\/\/(?:pan\.baidu\.com|yun\.baidu\.com|pan\.quark\.cn|drive\.uc\.cn|fast\.uc\.cn|www\.alipan\.com|www\.aliyundrive\.com|cloud\.189\.cn|pan\.xunlei\.com)\/[a-z0-9_/?&=%.+-]+/gi)];
  const seen = new Set<string>();
  return matches.slice(0, 60).flatMap((match, index) => {
    const url = match[0];
    const provider = shareProvider(url);
    if (!provider || seen.has(url)) return [];
    seen.add(url);
    // 把当前链接后面的口令文字一起交给解析器，保留“链接 + 提取码”的常见格式。
    // 截取范围不越过相邻分享，避免把其他网盘的提取码填到当前链接。
    const nextStart = matches[index + 1]?.index ?? normalized.length;
    const pwd = parseShare(normalized.slice(match.index, nextStart))?.pwd;
    return [{ provider, url, ...(pwd ? { pwd } : {}) }];
  });
}
