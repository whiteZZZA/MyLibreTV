// Only handle VOD lists with repeated short inserts on a different origin.
// Keep the original media and key declarations. Unknown layouts use the original URL.
export function cleanDesktopVod(text: string, base: string): { playlist: string; removed: number } | null {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U' || lines.at(-1) !== '#EXT-X-ENDLIST') return null;
  if (lines.some(l => l.startsWith('#EXT-X-') &&
    !/^#EXT-X-(VERSION|TARGETDURATION|PLAYLIST-TYPE|MEDIA-SEQUENCE|KEY|DISCONTINUITY|ENDLIST)(:|$)/.test(l))) return null;
  const groups: { lines: string[]; urls: string[]; duration: number }[] = [];
  const hosts = new Map<string, number>();
  const resolve = (raw: string) => {
    const u = new URL(raw, base);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || /["\r\n]/.test(raw)) throw Error('Invalid HLS URL');
    return u.href;
  };
  for (let line of lines.slice(0, -1)) {
    if (!groups.length || line === '#EXT-X-DISCONTINUITY') {
      groups.push({ lines: [], urls: [], duration: 0 });
      if (line === '#EXT-X-DISCONTINUITY') continue;
    }
    const group = groups[groups.length - 1];
    if (line.startsWith('#EXTINF:')) {
      const seconds = Number(line.slice(8).split(',')[0]);
      if (!(seconds > 0 && Number.isFinite(seconds))) return null;
      group.duration += seconds;
    } else if (line.startsWith('#EXT-X-KEY:') && line !== '#EXT-X-KEY:METHOD=NONE') {
      if (!line.includes('URI="')) return null;
      line = line.replace(/URI="([^"]+)"/g, (_, raw) => 'URI="' + resolve(raw) + '"');
    } else if (!line.startsWith('#')) {
      line = resolve(line);
      group.urls.push(line);
      const host = new URL(line).host;
      hosts.set(host, (hosts.get(host) || 0) + 1);
    }
    group.lines.push(line);
  }
  if (hosts.size !== 2 || groups.length < 4 || groups.some(g => !g.urls.length)) return null;
  const [[main, count], [other, extra]] = [...hosts].sort((a, b) => b[1] - a[1]);
  if (count < extra * 5) return null;
  const inserts = new Set<number>();
  let signature = '';
  for (const [i, g] of groups.entries()) {
    if (g.urls.every(u => new URL(u).host === main)) continue;
    if (i === 0 || g.duration <= 0 || g.duration > 30 || g.urls.length > 12 ||
        !g.urls.every(u => new URL(u).host === other) || inserts.has(i - 1) ||
        g.lines.some(l => l.startsWith('#EXT-X-KEY:') && l !== '#EXT-X-KEY:METHOD=NONE')) return null;
    if (g.lines.includes('#EXT-X-KEY:METHOD=NONE') && groups[i+1] &&
        !groups[i+1].lines[0].startsWith('#EXT-X-KEY:')) return null;
    const id = JSON.stringify([g.duration, g.urls]);
    if (signature && id !== signature) return null;
    signature = id;
    inserts.add(i);
  }
  if (inserts.size < 2) return null;
  const out: string[] = [];
  for (const [i, g] of groups.entries()) {
    if (inserts.has(i)) continue;
    if (i) out.push('#EXT-X-DISCONTINUITY');
    out.push(...g.lines);
  }
  out.push('#EXT-X-ENDLIST', '');
  return { playlist: out.join('\n'), removed: inserts.size };
}
