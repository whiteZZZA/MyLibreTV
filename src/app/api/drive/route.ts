import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { isDrive } from '@/lib/drives';
import { driveAction, driveCookie, isLocal, sessionFor } from '@/lib/drive/session';
import { DriveError, record } from '@/lib/drive/http';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
  const fail = (error: string, status = 400) => NextResponse.json({ error }, { status, headers });
  try {
    const origin = new URL(req.headers.get('origin') || 'about:blank');
    if (
      origin.host !== req.headers.get('host') ||
      !['http:', 'https:'].includes(origin.protocol) ||
      req.headers.get('x-libretv-drive') !== '1' ||
      !req.headers.get('content-type')?.startsWith('application/json')
    ) {
      return fail('只允许本站发起网盘请求。', 403);
    }
    if (!isLocal(req) && origin.protocol !== 'https:') return fail('网盘登录需要本机访问或 HTTPS。', 403);
    if (Number(req.headers.get('content-length')) > 16384) return fail('请求过长。', 413);
    const body = record(await req.json());
    if (!isDrive(body.drive)) return fail('暂不支持该网盘。');
    const s = sessionFor(req);
    const reply = await driveAction(s, body.drive, body, isLocal(req));
    headers.set('Set-Cookie', driveCookie(req,s));
    return NextResponse.json(reply, { headers });
  } catch (e) {
    return fail(e instanceof DriveError ? e.message : '网盘连接失败，请检查网络并重试。', 502);
  }
}
