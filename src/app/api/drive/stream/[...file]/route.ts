import { guardRequest } from '@/lib/api-guard';
import { grantFor, isLocal } from '@/lib/drive/session';
import { streamResponse } from '@/lib/drive/stream';
import { DriveError } from '@/lib/drive/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, ctx: { params: Promise<{ file: string[] }> }) {
  const { file } = await ctx.params;
  const [id, name] = file;
  const key = /^(main|\d+)\.[a-z0-9]+$/i.exec(name || '')?.[1];
  if (
    file.length !== 2 ||
    !key ||
    (!(process.env.LIBRETV_DESKTOP_INSTANCE && isLocal(req)) && guardRequest(req))
  )
    return new Response(null, { status: 403 });
  const grant = grantFor(req, id);
  if (!grant) return new Response(null, { status: 403 });
  try {
    return await streamResponse(req, grant, id, key);
  } catch (error) {
    return Response.json(
      { error: error instanceof DriveError ? error.message : '网盘播放流读取失败，请稍后重试。' },
      { status: 502, headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } },
    );
  }
}
export const HEAD = GET;
