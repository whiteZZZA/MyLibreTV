import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCat } from './catvod';
import { parseM3u } from './m3u-parser';
import { parseSubscriptionPayload } from './tvbox-parser';
import { detailAlternative, searchAlternative } from './source-adapters';
import { parseDetail } from './cms-parser';
import { uniqueResults, cmsUrl } from './source-kind';
import { fetchWithSafeRedirects } from './fetch-utils';

vi.mock('./fetch-utils', () => ({ fetchWithSafeRedirects: vi.fn() }));
vi.mock('./ssrf', async importOriginal => ({
  ...(await importOriginal<typeof import('./ssrf')>()),
  checkUpstreamAllowed: async (url: string) => ({ ok: url.startsWith('https://public.example/') }),
}));

const source = { key: 'c', name: '猫', url: 'https://public.example/entry.js', ext: '参数' };
const signal = () => AbortSignal.timeout(5000);
function fixtures(files: Record<string,string>) {
  vi.mocked(fetchWithSafeRedirects).mockImplementation(async (url, _, options) => {
    expect(options?.publicOnly).toBe(true);
    const path = new URL(url).pathname;
    if (!(path in files)) throw Error(path);
    return { res: new Response(files[path]), finalUrl: url };
  });
}
afterEach(() => vi.resetAllMocks());

describe('多格式片源', () => {
  it('同名不同源平铺，同源相同 ID 去重', () => {
    const a = { name: '甲', sourceKey: 'a', sourceName: 'A', vodId: '1' };
    expect(uniqueResults([a, a, { ...a, sourceKey: 'b' }, { ...a, vodId: '2' }])).toHaveLength(3);
    expect(cmsUrl('https://example.com/api?k=v', {wd: 'a+b'})).toContain('?k=v&wd=a%2Bb');
  });
  it('支持 video.sites、相对路径及同脚本不同配置', () => {
    const result = parseSubscriptionPayload({
      video: { sites: [
        { name: 'A', key: 'a', type: 3, api: './entry.js', ext: '1' },
        { name: 'B', key: 'b', type: 3, api: './entry.js', ext: '2' },
        { name: 'C', type: 3, api: 'csp_foo' },
        { name: 'D', type: 'pan', api: '/web' },
      ] },
      lives: [{ name: 'E', url: '../test.txt' }],
    }, 'https://public.example/sub/test.json');
    expect(result.sources).toHaveLength(3);
    expect(result.sources[0]).toMatchObject({kind:'catvod', url:'https://public.example/sub/entry.js', ext:'1', siteKey: 'a'});
    expect(result.sources[2].kind).toBe('pan');
    expect(result.liveSources[0].url).toBe('https://public.example/test.txt');
    expect(result.stats?.skipped).toBe(1);
  });
  it('TXT 分组、多线路、去重和无效协议', () => {
    const channels = parseM3u('影视,#genre#\n电影，https://example.com/1?a=1,2$线路#https://example.com/2\n重复,https://example.com/2\n坏,file:///x\n新闻,#genre#\n新闻,http://example.com/news');
    expect(channels.map(c => [c.name, c.group, c.url])).toEqual([
      ['电影','影视','https://example.com/1?a=1,2'],['电影','影视','https://example.com/2'],['新闻','新闻','http://example.com/news'],
    ]);
  });
  it('目录站搜索并提取分享，普通 CMS 也能分离分享链接', async () => {
    const site = {...source, kind:'pan' as const, url:'https://public.example'};
    fixtures({
      '/vodsearch/-------------.html': '<a href="/voddetail/42.html"><img data-original="/p.jpg" alt="测试"></a><a href="/voddetail/42.html">测试</a>',
      '/voddetail/42.html': '<h1>测试</h1><a href="https://pan.quark.cn/s/abc">链接</a> https://pan.baidu.com/s/demo?pwd=1234 https://pan.baidu.com.evil.com/s/a',
    });
    const items = await searchAlternative(site, '测试', signal());
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({pic:'https://public.example/p.jpg', name:'测试',cloud:true});
    const detail = await detailAlternative(site,items[0].vodId,undefined,signal());
    expect(detail.shares?.map(s => s.provider)).toEqual(['夸克','百度网盘']);
    expect(detail.episodes).toEqual([]);
    expect(parseDetail({ list: [{ vod_play_url: '盘$https://drive.uc.cn/s/demo' }] },site)).toMatchObject({
      episodes:[], shares:[{provider:'UC',url:'https://drive.uc.cn/s/demo'}],
    });
    await expect(detailAlternative(site, Buffer.from('//other.example/evil').toString('base64url'), undefined,signal())).rejects.toThrow('无效');
  });
  it('QuickJS 实际执行 ESM、初始化、异步 GET、详情和按集 play', async () => {
    fixtures({
      '/entry.js': `import { suffix } from './lib.js';
        let ext;
        export function __jsEvalReturn() { return {
          init(c){ext = c.ext},
          async search(wd) {
            const data = await req('/api');
            return JSON.stringify({ list: [{vod_id:'v/42',vod_name:wd + ext + suffix + data.content}] });
          },
          detail(id) { return { list:[{vod_name:id,vod_play_from:'线路',vod_play_url:'第一集$e1#第二集$e2'}] } },
          play(flag, id) { return { parse:0, url:'https://public.example/'+id+'.mp4' } }
        } }`,
      '/lib.js': 'export const suffix = "-";',
      '/api':'OK',
    });
    const [item] = await searchAlternative(source,'样片',signal());
    expect(item.name).toBe('样片参数-OK');
    const detail = await detailAlternative(source,item.vodId,undefined,signal());
    expect(detail.videoInfo.title).toBe('v/42');
    expect(detail.episodeLabels).toEqual(['第一集','第二集']);
    expect(detail.episodes).toEqual(['','']);
    expect((await detailAlternative(source,item.vodId,1,signal())).episodes[1]).toBe('https://public.example/e2.mp4');
  });
  it('隔离宿主环境，拒绝脚本访问本机', async () => {
    fixtures({'/entry.js': 'export default {search(){return [typeof process,typeof require,typeof fetch,typeof window]}}'});
    expect(await runCat(source,'search',[],signal())).toEqual(Array(4).fill('undefined'));
    fixtures({'/entry.js': 'module.exports = {async search(){return await req("http://127.0.0.1/")}}'});
    await expect(runCat(source,'search',[],signal())).rejects.toThrow('公网');
  });
  it('中断死循环并能再次执行', async () => {
    fixtures({'/entry.js': 'export default {search(){while(true){}}}'});
    await expect(runCat(source,'search',[],signal())).rejects.toThrow();
    fixtures({'/entry.js': 'export default {search(){return 42}}'});
    expect(await runCat(source,'search',[],signal())).toBe(42);
  });
});
