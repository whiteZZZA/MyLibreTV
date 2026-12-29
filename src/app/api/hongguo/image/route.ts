import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { hongguoImage } from '@/lib/hongguo/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const url = new URL(req.url).searchParams.get('url') || '';
  try {
    const { body, contentType } = await hongguoImage(url);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : '封面加载失败' }, { status: 502 });
  }
}
