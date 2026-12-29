import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { hongguoDetail } from '@/lib/hongguo/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const id = new URL(req.url).searchParams.get('id') || '';
  try {
    const detail = await hongguoDetail(id);
    return NextResponse.json(detail, { headers: { 'Cache-Control': 'private, max-age=60' } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : '短剧详情加载失败' }, { status: 502 });
  }
}
