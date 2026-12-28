export const driveNames = { quark: '夸克', baidu: '百度网盘', uc: 'UC' } as const;
export type Drive = keyof typeof driveNames;
export const driveIds = Object.keys(driveNames) as Drive[];
export const isDrive = (value: unknown): value is Drive =>
  typeof value === 'string' && Object.hasOwn(driveNames, value);
export interface CloudEntry {
  id: string;
  name: string;
  size: number;
  folder: boolean;
}
export interface Listing {
  entries: CloudEntry[];
  more: boolean;
  page: number;
  directory: string;
}
export interface DriveReply {
  warning?: string;
  connected: Drive[];
  qr?: string;
  challenge?: string;
  scanned?: boolean;
  listing?: Listing;
  saved?: { id: string; name: string };
  stream?: string;
}

const shareUrlPattern = /https?:\/\/[a-z0-9_/?&=%.+-]+/i;
const shareCodePattern = /(?:提取码|提取密码|访问码|分享密码|密码|passcode|pwd)\s*[:：=]?\s*([a-z0-9]{4,32})/i;

/** 从网盘口令中同时读取链接和旁边的提取码，而不只接受一个纯 URL。 */
export function parseShare(input: string) {
  try {
    const match = input.match(shareUrlPattern);
    const url = new URL(match?.[0] || input.trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return;
    const provider: Drive | undefined =
      url.hostname === 'pan.quark.cn'
        ? 'quark'
        : ['drive.uc.cn', 'fast.uc.cn'].includes(url.hostname)
          ? 'uc'
          : ['pan.baidu.com', 'yun.baidu.com'].includes(url.hostname)
            ? 'baidu'
            : undefined;
    if (!provider) return;
    const slug = url.pathname.match(/^\/s\/([a-z0-9_-]{1,128})\/?$/i)?.[1];
    const short = provider === 'baidu' && url.pathname === '/share/init' ? url.searchParams.get('surl') : '';
    const id = short || (provider === 'baidu' ? slug?.replace(/^1(?=.)/, '') : slug);
    if (!id || !/^[a-z0-9_-]{1,128}$/i.test(id)) return;
    let pwd = url.searchParams.get('pwd') || url.searchParams.get('passcode') || '';
    if (!pwd && match) {
      const end = match.index! + match[0].length;
      // 优先读链接后面的提取码；没有时再读“提取码：xxxx 链接：…”的前置写法。
      pwd = input.slice(end, end + 80).match(new RegExp('^\\s*(?:[，,;；。]?\\s*)' + shareCodePattern.source, 'i'))?.[1]
        || input.slice(Math.max(0, match.index! - 80), match.index).match(shareCodePattern)?.[1]
        || '';
    }
    return { provider, id, pwd };
  } catch {
    return;
  }
}
