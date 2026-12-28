import { describe, expect, it } from 'vitest';
import { findShares } from './source-kind';

describe('网盘分享口令', () => {
  it('保留链接参数或链接后的提取码', () => {
    expect(findShares('夸克：https://pan.quark.cn/s/quark-demo 提取码：q1w2\n百度：https://pan.baidu.com/s/1baidu-demo?pwd=b3y4')).toEqual([
      { provider: '夸克', url: 'https://pan.quark.cn/s/quark-demo', pwd: 'q1w2' },
      { provider: '百度网盘', url: 'https://pan.baidu.com/s/1baidu-demo?pwd=b3y4', pwd: 'b3y4' },
    ]);
  });

  it('不会把其他链接的提取码填到当前网盘', () => {
    const shares = findShares('https://pan.quark.cn/s/first 提取码：aa11\nhttps://drive.uc.cn/s/second');
    expect(shares[0].pwd).toBe('aa11');
    expect(shares[1].pwd).toBeUndefined();
  });

  it('兼容转义链接并过滤非分享地址', () => {
    expect(findShares('https:\\/\\/pan.quark.cn\\/s\\/escaped 密码：e5f6')).toEqual([
      { provider: '夸克', url: 'https://pan.quark.cn/s/escaped', pwd: 'e5f6' },
    ]);
    expect(findShares('https://pan.quark.cn/account')).toEqual([]);
  });
});
