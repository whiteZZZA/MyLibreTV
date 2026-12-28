'use client';
import { ShareDriveBrowser } from './drive-panel';
import { parseShare } from '@/lib/drives';

import type { VideoDetail } from '@/lib/types';
import { copyToClipboard } from '@/lib/clipboard';
import { shareProvider } from '@/lib/source-kind';
import { useToast } from './toast';

/**
 * 详情弹窗的网盘分享区：
 * - 支持站内转存播放的平台（夸克 / 百度 / UC）交给 ShareDriveBrowser，
 *   点选网盘标签后自动展开全部集数，平铺成网格直接点选播放；
 * - 其余平台（阿里 / 天翼 / 迅雷）保留打开与复制入口。
 */
export function ShareLinks({ shares }: Pick<VideoDetail, 'shares'>) {
  const { toast } = useToast();
  if (!shares?.length) return null;
  const supported = shares.filter((s) => parseShare(s.url));
  const external = shares.filter((s) => !parseShare(s.url) && shareProvider(s.url));
  return (
    <div className="space-y-3 mb-3 w-full">
      {supported.length > 0 && <ShareDriveBrowser shares={supported} />}
      {external.length > 0 && (
        <div className="rounded-2xl border-2 border-outline/40 bg-card p-3 space-y-2 animate-fade-in">
          <p className="text-xs text-muted">
            以下平台暂不支持站内播放，可在官方 App 中打开
          </p>
          {external.map(({ url }, index) => {
            const provider = shareProvider(url);
            if (!provider) return null;
            return (
              <div key={url} className="flex items-center justify-between gap-2">
                <a
                  className="text-accent text-sm truncate min-w-0"
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={url}
                >
                  {provider} {index + 1} ↗
                </a>
                <button
                  type="button"
                  className="btn-ghost btn-sm shrink-0"
                  onClick={async () => {
                    const ok = await copyToClipboard(url);
                    toast(ok ? '已复制分享链接' : '复制失败', ok ? 'success' : 'error');
                  }}
                >
                  复制链接
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
