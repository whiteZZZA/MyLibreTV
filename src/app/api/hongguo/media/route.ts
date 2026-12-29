import { existsSync, statSync, createReadStream } from 'node:fs';
import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { hongguoMedia } from '@/lib/hongguo/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function isLocalDesktopRequest(req: Request) {
  // 仅 Windows 客户端（本机回环）：mpv 直接拉取已解密文件时不携带浏览器 Cookie
  const host = req.headers.get('host') || '';
  return Boolean(process.env.LIBRETV_DESKTOP_INSTANCE) && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host);
}

/**
 * 手动构造文件流：mpv / <video> 拖动进度条、切集时会随时中断旧连接，
 * 若用 Readable.toWeb，取消后仍可能有 data 事件进入已关闭的 controller，
 * 触发未捕获异常导致整个 Node 服务退出。这里所有 enqueue/close/error 都做了保护。
 */
function fileStream(file: string, start: number, end: number) {
  let rs: ReturnType<typeof createReadStream> | null = null;
  let closed = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      rs = createReadStream(file, { start, end });
      rs.on('data', (chunk) => {
        if (closed) return;
        try {
          controller.enqueue(new Uint8Array(chunk as Buffer));
        } catch {
          closed = true;
          rs?.destroy();
        }
      });
      rs.on('end', () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          /* 已取消 */
        }
      });
      rs.on('error', () => {
        if (closed) return;
        closed = true;
        try {
          controller.error(new Error('读取播放文件失败'));
        } catch {
          /* 已取消 */
        }
      });
    },
    cancel() {
      closed = true;
      rs?.destroy();
    },
  });
}

function handle(req: Request, head: boolean) {
  if (!isLocalDesktopRequest(req)) {
    const denied = guardRequest(req);
    if (denied) return denied;
  }
  const vid = new URL(req.url).searchParams.get('vid') || '';
  const entry = hongguoMedia(vid);
  if (!entry || !existsSync(entry.file)) {
    return NextResponse.json({ error: '播放缓存已失效，请重新点击播放' }, { status: 404 });
  }
  const size = statSync(entry.file).size;
  const headers = new Headers({
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });

  const range = req.headers.get('range');
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (m[1] === '' && m[2] === '')) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    let start: number;
    let end: number;
    if (m[1] === '') {
      const suffix = parseInt(m[2], 10);
      if (!Number.isFinite(suffix) || suffix <= 0) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = parseInt(m[1], 10);
      end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    const chunk = end - start + 1;
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    headers.set('Content-Length', String(chunk));
    return new Response(head ? null : fileStream(entry.file, start, end), { status: 206, headers });
  }

  headers.set('Content-Length', String(size));
  return new Response(head ? null : fileStream(entry.file, 0, size - 1), { status: 200, headers });
}

export async function GET(req: Request) {
  return handle(req, false);
}

export async function HEAD(req: Request) {
  return handle(req, true);
}
