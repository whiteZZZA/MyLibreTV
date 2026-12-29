import { describe, expect, it } from 'vitest';
import { base64UrlToHex, cleanCover, clearKeyHexFromLicense, parseEpisodes } from './types';

describe('红果短剧数据解析', () => {
  it('去掉 FongMi 图片后缀，保留原始 URL', () => {
    expect(cleanCover('https://p3-reading-sign.fqnovelpic.com/novel-pic/a.jpg?x=1&amp;y=2@Referer=https://hongguoduanju.com/@User-Agent=Mozilla/5.0')).toBe(
      'https://p3-reading-sign.fqnovelpic.com/novel-pic/a.jpg?x=1&y=2',
    );
  });

  it('解析 第N集$vid 列表，支持 $$$ 多线路并取集数最多一组', () => {
    const episodes = parseEpisodes('第1集$7722558821859609625#第2集$7722558823080135705$$$线路2$111111');
    expect(episodes).toEqual([
      { index: 0, name: '第1集', vid: '7722558821859609625' },
      { index: 1, name: '第2集', vid: '7722558823080135705' },
    ]);
    expect(parseEpisodes('')).toEqual([]);
    expect(parseEpisodes('广告$https://x')).toEqual([]);
  });

  it('解析 base64url 与 ClearKey license', () => {
    // "0123456789abcdef" 的 base64url 无填充
    const b64u = Buffer.from('0123456789abcdef').toString('base64url');
    expect(base64UrlToHex(b64u)).toBe('30313233343536373839616263646566');
    const lic = JSON.stringify({ keys: [{ kty: 'oct', k: b64u, kid: b64u }], type: 'temporary' });
    expect(clearKeyHexFromLicense(lic)).toEqual({
      keyHex: '30313233343536373839616263646566',
      kidHex: '30313233343536373839616263646566',
    });
    expect(clearKeyHexFromLicense('not-json')).toBeNull();
    expect(clearKeyHexFromLicense(JSON.stringify({ keys: [{ k: 'short', kid: b64u }] }))).toBeNull();
  });
});
