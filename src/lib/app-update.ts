export interface AppUpdateAsset {
  name: string;
  size: number;
  /** 直接下载地址（GitHub release 资产的 browser_download_url） */
  url: string;
}

export interface AppUpdateRelease {
  tag: string;
  name: string;
  body: string;
  htmlUrl: string;
  publishedAt: string;
  asset: AppUpdateAsset | null;
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  tag: string;
  hasUpdate: boolean;
  release: AppUpdateRelease | null;
}

/** 去掉前缀 v/V 与空白 */
export function normalizeVersion(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/^v+/i, '');
}

/** 语义化比较：返回 1 (a>b) / 0 (相等) / -1 (a<b)。只比较数字段，忽略预发布后缀。 */
export function compareVersions(a: string, b: string): number {
  const pa = normalizeVersion(a).split(/[.+-]/).map((x) => parseInt(x, 10));
  const pb = normalizeVersion(b).split(/[.+-]/).map((x) => parseInt(x, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = Number.isFinite(pa[i]) ? pa[i] : 0;
    const y = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** 从 Release assets 里选出 Windows 安装包：优先 Lite（体积小），否则任意 LibreTV-Setup-*.exe */
export function pickWindowsInstaller(rawAssets: unknown): AppUpdateAsset | null {
  if (!Array.isArray(rawAssets)) return null;
  const list: AppUpdateAsset[] = [];
  for (const item of rawAssets) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    const name = String(a.name ?? '');
    const url = String(a.browser_download_url ?? a.url ?? '');
    if (!/\.exe$/i.test(name) || !/^https:\/\//i.test(url)) continue;
    list.push({ name, size: Number(a.size) || 0, url });
  }
  const lite = list.find((a) => /-Lite\.exe$/i.test(a.name) || /Lite/i.test(a.name));
  if (lite) return lite;
  const setup = list.find((a) => /^LibreTV[-\s]?Setup.*\.exe$/i.test(a.name));
  return setup || null;
}

/** 把 GitHub `releases/latest` 响应转换为前端需要的更新信息 */
export function parseLatestRelease(payload: unknown, currentVersion: string): AppUpdateInfo {
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const tag = String(p.tag_name ?? '').trim();
  const latestVersion = normalizeVersion(tag);
  const release =
    tag || p.body || p.html_url
      ? {
          tag,
          name: String(p.name ?? '').trim() || tag,
          body: String(p.body ?? ''),
          htmlUrl: String(p.html_url ?? ''),
          publishedAt: String(p.published_at ?? ''),
          asset: pickWindowsInstaller(p.assets),
        }
      : null;
  return {
    currentVersion,
    latestVersion,
    tag,
    hasUpdate: !!latestVersion && compareVersions(latestVersion, currentVersion) > 0,
    release,
  };
}
