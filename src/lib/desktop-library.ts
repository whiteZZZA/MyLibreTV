import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import type { SourceConfig } from './types';

// Only the desktop host supplies a directory. A source from a request can never select a path.
const endpoint = 'https://library.libretv.invalid';
export function isDesktopLibrary(source: SourceConfig) {
  return source.url === endpoint && !!process.env.LIBRETV_DESKTOP_INSTANCE && !!process.env.LIBRETV_LOCAL_LIBRARY;
}

export async function readDesktopLibrary(query: string, id?: string) {
  const directory = process.env.LIBRETV_LOCAL_LIBRARY;
  if (!directory || !process.env.LIBRETV_DESKTOP_INSTANCE) throw new Error('本地媒体库不可用');
  const entries = await readdir(directory, { withFileTypes: true });
  const list = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(mp4|mkv|mov|m4v|ts|webm|avi|m2ts|flv|wmv)$/i.test(entry.name)) continue;
    const title = entry.name.replace(/\.[^.]+$/, '');
    if (!title.toLowerCase().includes(query.toLowerCase())) continue;
    const key = createHash('sha256').update(entry.name).digest('hex');
    if (id && id !== key) continue;
    list.push({
      vod_id: key, vod_name: title, type_name: '本地视频', vod_remarks: '本地',
      vod_play_url: '播放$' + endpoint + '/' + key,
    });
    if (list.length >= 200) break;
  }
  return { list };
}

