import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { hongguoPrepare } from '@/lib/hongguo/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// 首次播放需下载并解密整集，给足 60 秒（Next 路由默认超时通常更短，客户端侧也会重试）
export const maxDuration = 60;

export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const vid = new URL(req.url).searchParams.get('vid') || '';
  try {
    const { src, size } = await hongguoPrepare(vid);
    return NextResponse.json({ src, size }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : '红果短剧播放准备失败' }, { status: 502 });
  }
}
