import { loadModules, runCat } from './catvod';
import { parseDetail, parseSearchList } from './cms-parser';
import { panDetail, panSearch } from './pan-site';
import { findShares, sourceKind } from './source-kind';
import { checkUpstreamAllowed, isValidProxyUrl } from './ssrf';
import type { SourceConfig, SearchResultItem, VideoDetail } from './types';

export async function searchAlternative(source: SourceConfig, wd: string, signal: AbortSignal): Promise<SearchResultItem[]> {
  if (sourceKind(source) === 'pan') return panSearch(source, wd, signal);
  const data = await runCat(source, 'search', [wd, false, 1], signal);
  return parseSearchList(Array.isArray(data) ? { list: data } : data, source)
    .filter(item => item.vodId && item.vodId.length <= 4096)
    .slice(0, 200).map(item => ({
      ...item, kind: 'catvod',
      pic: item.pic && isValidProxyUrl(item.pic) ? item.pic : undefined,
      vodId: Buffer.from(item.vodId).toString('base64url'),
    }));
}

export async function detailAlternative(source: SourceConfig, id: string, episode: number | undefined, signal: AbortSignal): Promise<VideoDetail> {
  if (sourceKind(source) === 'pan') return panDetail(source, id, signal);
  const scripts = await loadModules(new URL(source.url).href, signal);
  const raw = await runCat(source, 'detail', [Buffer.from(id, 'base64url').toString()], signal, scripts);
  const data = raw as { list?: Record<string, unknown>[] };
  const detail = parseDetail(data, source);
  const vod = data.list![0];
  const groups = String(vod.vod_play_url || '').split('$$$');
  const flags = String(vod.vod_play_from || '').split('$$$');
  // 保留播放标识，只有用户选集时才调用 play，避免一次触发整季解析。
  const choices = groups.map((group, i) => ({
    flag: flags[i] || '',
    entries: group.split('#').flatMap((value, index) => {
      const split = value.indexOf('$');
      const token = value.slice(split + 1).trim();
      if (!token || findShares(token).length) return [];
      return [{ label: split > 0 ? value.slice(0, split) : String(index + 1), token }];
    }),
  })).sort((a, b) => b.entries.length - a.entries.length);
  const { entries, flag } = choices[0];
  if (!entries.length) {
    if (detail.shares?.length) return detail;
    throw new Error('猫源未返回剧集');
  }
  if (entries.length > 3000) throw new Error('猫源剧集过多');
  detail.episodeLabels = entries.map(e => e.label.slice(0, 36));
  detail.episodes = entries.map(() => '');
  if (episode !== undefined) {
    if (!Number.isInteger(episode) || episode < 0 || episode >= entries.length) throw new Error('剧集不存在');
    const result = await runCat(source, 'play', [flag, entries[episode].token, []], signal, scripts);
    const play = typeof result === 'string' ? { url: result } : result as {url?: string; parse?: number};
    const url = typeof play?.url === 'string' ? play.url.trim() : '';
    const shares = findShares(url);
    if (shares.length) detail.shares = shares;
    else if (Number(play?.parse) === 1 || !url || !(await checkUpstreamAllowed(url, true)).ok) {
      throw new Error('猫源未提供可直接播放的公网地址');
    } else detail.episodes[episode] = url;
  }
  return detail;
}
