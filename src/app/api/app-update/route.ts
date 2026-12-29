import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { APP_FORK_VERSION, GITHUB_REPO } from '@/lib/app-version';
import { parseLatestRelease, type AppUpdateInfo } from '@/lib/app-update';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface UpdateCache {
  at: number;
  data: AppUpdateInfo | null;
}
const g = globalThis as typeof globalThis & { __libreUpdateCache?: UpdateCache };
const cache: UpdateCache = (g.__libreUpdateCache ??= { at: 0, data: null });
const CACHE_TTL = 10 * 60 * 1000;

export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const force = new URL(req.url).searchParams.get('force') === '1';
  if (!force && cache.data && Date.now() - cache.at < CACHE_TTL) {
    return NextResponse.json(cache.data, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'LibreTV-UpdateCheck',
    };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(
        res.status === 403 || res.status === 429 ? 'GitHub 接口暂时限流，请稍后再试' : `GitHub 返回 HTTP ${res.status}`,
      );
    }
    const payload = await res.json();
    const info = parseLatestRelease(payload, APP_FORK_VERSION);
    if (!info.latestVersion) throw new Error('最新 Release 缺少版本号');
    cache.at = Date.now();
    cache.data = info;
    return NextResponse.json(info, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : '检查更新失败', currentVersion: APP_FORK_VERSION },
      { status: 502 },
    );
  }
}
