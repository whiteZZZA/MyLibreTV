import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { hongguoSearch } from '@/lib/hongguo/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const url = new URL(req.url);
  const wd = (url.searchParams.get('wd') || '').trim();
  const page = url.searchParams.get('page') || '1';
  try {
    const data = await hongguoSearch(wd, page);
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : '红果短剧搜索失败', items: [], page: 1, pagecount: 1, hasMore: false },
      { status: 502 },
    );
  }
}
