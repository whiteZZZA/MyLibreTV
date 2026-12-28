/** 桌面宿主确认本次启动的是自己创建的后端，而不是端口上的其他服务。 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const instance = process.env.LIBRETV_DESKTOP_INSTANCE;
  if (!instance) return new Response('Not found', { status: 404 });
  return new Response(instance, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
