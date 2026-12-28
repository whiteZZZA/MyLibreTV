import { expect, it } from 'vitest';
import { cleanDesktopVod } from './desktop-playlist';

const base = 'https://video.example.org/p/index.m3u8';
const body = (start: number) => '#EXT-X-KEY:METHOD=AES-128,URI="key"\n' +
  Array.from({ length: 15 }, (_, n) => '#EXTINF:4,\n' + (start+n) + '.ts').join('\n');
const clip = '#EXT-X-KEY:METHOD=NONE\n#EXTINF:9,\nhttps://other.example.org/clip.ts';
const disc = '\n#EXT-X-DISCONTINUITY\n';
const list = '#EXTM3U\n' + [body(0), clip, body(15), clip].join(disc) + '\n#EXT-X-ENDLIST';
it('removes replicated foreign interstitials and preserves original boundaries and key declarations', () => {
  const result = cleanDesktopVod(list, base);
  expect(result?.removed).toBe(2);
  expect(result?.playlist).not.toContain('clip.ts');
  expect(result?.playlist.match(/#EXTINF/g)).toHaveLength(30);
  expect(result?.playlist.match(/#EXT-X-DISCONTINUITY/g)).toHaveLength(1);
  expect(result?.playlist.match(/URI="https:\/\/video.example.org\/p\/key"/g)).toHaveLength(2);
  expect(result?.playlist.endsWith('#EXT-X-ENDLIST\n')).toBe(true);
});
it('does not trim ordinary, single, live, or multi-origin program groups', () => {
  for (const l of [list.replace('clip.ts','other.ts'),list.replace(disc+clip,''),
    list.replace('#EXT-X-ENDLIST',''),list.replaceAll('other.example.org','video.example.org'),
    list.replaceAll('EXTINF:9','EXTINF:45'), list.replace('METHOD=NONE','METHOD=AES-128')]) {
    expect(cleanDesktopVod(l, base)).toBeNull();
  }
});
