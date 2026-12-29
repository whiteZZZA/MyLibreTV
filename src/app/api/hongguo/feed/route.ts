import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { hongguoFeed } from '@/lib/hongguo/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const url = new URL(req.url);
  const tab = url.searchParams.get('tab') || 'hot-drama';
  const page = url.searchParams.get('page') || '1';
  try {
    const data = await hongguoFeed(tab, page);
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, max-age=20' } });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : '红果短剧加载失败', items: [], page: 1, pagecount: 1, hasMore: false },
      { status: 502 },
    );
  }
}
