import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signSession } from './auth';
import { compareVersions, parseLatestRelease, pickWindowsInstaller } from './app-update';
import { GET } from '@/app/api/app-update/route';

const origin = 'http://localhost:8080';

describe('版本比较与 Release 解析', () => {
  it('比较语义版本号', () => {
    expect(compareVersions('0.0.2', '0.0.1')).toBe(1);
    expect(compareVersions('0.0.2', '0.0.2')).toBe(0);
    expect(compareVersions('v0.0.10', '0.0.2')).toBe(1);
    expect(compareVersions('0.0.1', '0.0.2')).toBe(-1);
    expect(compareVersions('0.1', '0.0.9')).toBe(1);
  });

  it('优先挑选 Lite 安装包，回退到任意 Setup exe，并拒绝非 https 地址', () => {
    expect(
      pickWindowsInstaller([
        { name: 'libretv-standalone.tar.gz', size: 10, browser_download_url: 'https://example.com/a.tgz' },
        { name: 'LibreTV-Setup-0.3.8-x64-Offline.exe', size: 20, browser_download_url: 'https://example.com/off.exe' },
        { name: 'LibreTV-Setup-0.3.8-x64-Lite.exe', size: 30, browser_download_url: 'https://example.com/lite.exe' },
      ]),
    ).toEqual({ name: 'LibreTV-Setup-0.3.8-x64-Lite.exe', size: 30, url: 'https://example.com/lite.exe' });
    expect(
      pickWindowsInstaller([{ name: 'LibreTV-Setup-0.3.8-x64-Offline.exe', size: 20, browser_download_url: 'https://example.com/off.exe' }])?.name,
    ).toBe('LibreTV-Setup-0.3.8-x64-Offline.exe');
    expect(pickWindowsInstaller([{ name: 'x.exe', browser_download_url: 'http://example.com/x.exe' }])).toBeNull();
  });

  it('解析最新 Release 并判断是否有更新', () => {
    const payload = {
      tag_name: 'v0.0.3',
      name: 'v0.0.3 · 修复若干问题',
      body: '## 新增\n- 新功能',
      html_url: 'https://github.com/whiteZZZA/MyLibreTV/releases/tag/v0.0.3',
      published_at: '2026-12-30T00:00:00Z',
      assets: [{ name: 'LibreTV-Setup-0.3.8-x64-Lite.exe', size: 123, browser_download_url: 'https://example.com/lite.exe' }],
    };
    const info = parseLatestRelease(payload, '0.0.2');
    expect(info.latestVersion).toBe('0.0.3');
    expect(info.hasUpdate).toBe(true);
    expect(info.release?.asset?.name).toBe('LibreTV-Setup-0.3.8-x64-Lite.exe');
    expect(parseLatestRelease(payload, '0.0.3').hasUpdate).toBe(false);
  });
});

describe('GET /api/app-update', () => {
  beforeEach(() => {
    vi.stubEnv('PASSWORD', 'sample-test-only');
    (globalThis as { __libreUpdateCache?: unknown }).__libreUpdateCache = undefined;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('未登录时拒绝请求', async () => {
    const res = await GET(new Request(origin + '/api/app-update'));
    expect(res.status).toBe(401);
  });

  it('返回最新版本与更新说明；缓存生效后不重复请求 GitHub', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        tag_name: 'v0.0.9',
        name: 'v0.0.9',
        body: '### 更新\n- 修复问题',
        html_url: 'https://github.com/whiteZZZA/MyLibreTV/releases/tag/v0.0.9',
        published_at: '2026-12-30T00:00:00Z',
        assets: [{ name: 'LibreTV-Setup-0.3.8-x64-Lite.exe', size: 99, browser_download_url: 'https://example.com/lite.exe' }],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const cookie = 'ltv_session=' + signSession().token;
    const res = await GET(new Request(origin + '/api/app-update', { headers: { cookie } }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.currentVersion).toBe('0.0.7');
    expect(data.latestVersion).toBe('0.0.9');
    expect(data.hasUpdate).toBe(true);
    expect(data.release.body).toContain('修复问题');
    expect(data.release.asset.url).toBe('https://example.com/lite.exe');
    await GET(new Request(origin + '/api/app-update', { headers: { cookie } }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('GitHub 失败时返回可读错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
    const cookie = 'ltv_session=' + signSession().token;
    const res = await GET(new Request(origin + '/api/app-update?force=1', { headers: { cookie } }));
    expect(res.status).toBe(502);
    const data = await res.json();
    expect(data.error).toContain('限流');
  });
});
