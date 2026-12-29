'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '@/lib/client-api';
import type { AppUpdateInfo } from '@/lib/app-update';
import { useAuth } from './auth';
import { desktopInvoke } from './native-player-panel';
import { Icon } from './icon';
import { Spinner } from './states';
import { MarkdownLite } from './markdown-lite';
import { cn } from '@/lib/utils';

interface UpdateState {
  state?: 'idle' | 'downloading' | 'ready' | 'error';
  got?: number;
  total?: number;
  error?: string;
}

function formatBytes(n?: number) {
  if (!n || n <= 0) return '';
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

function formatDate(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 客户端右上角的版本检测：
 * - 挂载时静默检查一次 GitHub 最新 Release，有新版本时按钮显示红点；
 * - 点击后拉取最新 Release 说明（Markdown）并弹窗展示；
 * - 「稍后」关闭弹窗；「重启以更新」调用宿主下载 Lite 安装包，下载完成后静默安装并重启客户端。
 */
export function UpdateCheckButton() {
  const { verified } = useAuth();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [info, setInfo] = useState<AppUpdateInfo | null>(null);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'idle' | 'downloading' | 'installing' | 'error'>('idle');
  const [progress, setProgress] = useState({ got: 0, total: 0 });
  const [updateError, setUpdateError] = useState('');
  const [hasUpdateBadge, setHasUpdateBadge] = useState(false);
  const aliveRef = useRef(true);
  const sessionRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      sessionRef.current += 1;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  // 登录后静默检查一次，有新版本时在图标上显示红点
  useEffect(() => {
    if (!verified) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .appUpdate(false)
        .then((data) => {
          if (cancelled) return;
          setInfo(data);
          setHasUpdateBadge(data.hasUpdate);
        })
        .catch(() => {
          /* 静默检查失败不影响使用 */
        });
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [verified]);

  const check = useCallback(async (force: boolean) => {
    setLoading(true);
    setError('');
    try {
      const data = await api.appUpdate(force);
      setInfo(data);
      setHasUpdateBadge(data.hasUpdate);
    } catch (e) {
      setError(e instanceof Error ? e.message : '检查更新失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const openDialog = () => {
    setOpen(true);
    setPhase('idle');
    setUpdateError('');
    setProgress({ got: 0, total: 0 });
    sessionRef.current += 1;
    void check(true);
  };

  const closeDialog = () => {
    // 关闭弹窗后停止轮询；下次打开重新检查，不会在无人确认时自动重启安装
    sessionRef.current += 1;
    if (timerRef.current) clearTimeout(timerRef.current);
    setOpen(false);
    setPhase('idle');
    setUpdateError('');
  };

  // Esc 关闭弹窗
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeDialog();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const startUpdate = useCallback(async () => {
    const invoke = desktopInvoke();
    const asset = info?.release?.asset;
    if (!invoke) return;
    if (!asset) {
      setUpdateError('该版本没有提供可自动安装的 Windows 安装包，请前往 Release 页面手动下载');
      return;
    }
    const session = ++sessionRef.current;
    setUpdateError('');
    setPhase('downloading');
    setProgress({ got: 0, total: asset.size || 0 });
    try {
      const pre = await invoke<UpdateState>('update_state');
      if (pre && pre.state === 'ready') {
        setPhase('installing');
        await invoke('update_install');
        return;
      }
      await invoke('update_download', { url: asset.url, fileName: asset.name });
      const poll = async () => {
        if (!aliveRef.current || sessionRef.current !== session) return;
        try {
          const st = await invoke<UpdateState>('update_state');
          if (!aliveRef.current || sessionRef.current !== session) return;
          setProgress({
            got: Number(st?.got) || 0,
            total: Number(st?.total) > 0 ? Number(st?.total) : asset.size || 0,
          });
          if (st?.state === 'ready') {
            setPhase('installing');
            await invoke('update_install');
            return;
          }
          if (st?.state === 'error') {
            setPhase('error');
            setUpdateError('下载失败：' + (st.error || '未知错误'));
            return;
          }
          timerRef.current = setTimeout(() => void poll(), 600);
        } catch (e) {
          if (aliveRef.current && sessionRef.current === session) {
            setPhase('error');
            setUpdateError(e instanceof Error ? e.message : '读取下载状态失败');
          }
        }
      };
      await poll();
    } catch (e) {
      setPhase('error');
      setUpdateError(e instanceof Error ? e.message : '启动更新失败');
    }
  }, [info]);

  const hasUpdate = !!info?.hasUpdate;
  const percent =
    progress.total > 0 ? Math.min(100, Math.round((progress.got / progress.total) * 100)) : 0;
  const asset = info?.release?.asset;

  return (
    <>
      <button
        type="button"
        className="relative p-2 rounded-full text-muted hover:text-content hover:bg-hover transition-colors min-w-[40px] min-h-[40px] flex items-center justify-center"
        title={hasUpdateBadge ? '发现新版本，点击查看更新内容' : '检查更新'}
        aria-label="检查更新"
        onClick={openDialog}
      >
        <Icon name="refresh" className="w-5 h-5" />
        {hasUpdateBadge && (
          <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-danger ring-2 ring-surface" aria-hidden />
        )}
      </button>

      {open && typeof document !== 'undefined' ? createPortal(
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 p-4 animate-fade-in"
          onClick={(e) => {
            if (e.target === e.currentTarget && phase !== 'installing') closeDialog();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="检查更新"
            className="flex max-h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border-2 border-outline bg-surface-raised text-content shadow-2xl animate-slide-up"
          >
            {/* 标题栏 */}
            <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-base font-semibold">
                  <span className="grid h-7 w-7 place-items-center rounded-lg bg-crayon text-on-crayon border border-outline">
                    <Icon name="refresh" className="h-4 w-4" />
                  </span>
                  {loading
                    ? '检查更新'
                    : hasUpdate
                      ? `发现新版本 v${info?.latestVersion || ''}`
                      : '版本检查'}
                </h2>
                {info && !loading && (
                  <p className="mt-1 text-xs text-muted">
                    当前版本 v{info.currentVersion}
                    {info.latestVersion ? ` · 最新版本 v${info.latestVersion}` : ''}
                    {info.release?.publishedAt ? ` · ${formatDate(info.release.publishedAt)} 发布` : ''}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="关闭"
                className="shrink-0 rounded-md p-1 text-muted hover:bg-hover hover:text-content"
                onClick={closeDialog}
              >
                <Icon name="close" className="h-5 w-5" />
              </button>
            </div>

            {/* 内容区 */}
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 scrollbar-thin">
              {loading && (
                <div className="flex flex-col items-center justify-center gap-3 py-10 text-muted">
                  <Spinner size="md" />
                  <p className="text-xs">正在检查 GitHub 最新版本…</p>
                </div>
              )}

              {!loading && error && (
                <div className="flex flex-col items-center justify-center gap-3 py-8 text-center">
                  <p role="alert" className="text-sm text-danger">
                    {error}
                  </p>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => void check(true)}>
                    重试
                  </button>
                </div>
              )}

              {!loading && !error && info && hasUpdate && info.release && (
                <>
                  {info.release.name && info.release.name !== info.tag && (
                    <p className="mb-2 text-sm font-semibold">{info.release.name}</p>
                  )}
                  <MarkdownLite text={info.release.body || '暂无更新说明'} />
                  {!asset && (
                    <p className="mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
                      该版本未提供可自动安装的 Windows 安装包，请前往 GitHub Release 页面手动下载。
                    </p>
                  )}
                </>
              )}

              {!loading && !error && info && !hasUpdate && (
                <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                  <span className="grid h-12 w-12 place-items-center rounded-full bg-crayon text-on-crayon border-2 border-outline">
                    <Icon name="check" className="h-6 w-6" />
                  </span>
                  <p className="text-sm font-medium">当前已是最新版本</p>
                  <p className="text-xs text-muted">
                    v{info.currentVersion}
                    {info.latestVersion ? `（GitHub 最新版 v${info.latestVersion}）` : ''}
                  </p>
                </div>
              )}
            </div>

            {/* 底部操作栏 */}
            {!loading && !error && info && (
              <div className="border-t border-line px-4 py-3">
                {hasUpdate && (phase === 'downloading' || phase === 'installing' || updateError) && (
                  <div className="mb-2.5">
                    {phase === 'downloading' && (
                      <>
                        <div className="mb-1 flex items-center justify-between text-xs text-muted">
                          <span>正在下载更新…{percent > 0 ? ` ${percent}%` : ''}</span>
                          <span className="tabular-nums">
                            {formatBytes(progress.got)}
                            {progress.total > 0 ? ` / ${formatBytes(progress.total)}` : ''}
                          </span>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-chip border border-line">
                          <div
                            className={cn('h-full rounded-full bg-crayon transition-all', percent <= 0 && 'w-1/3 animate-pulse')}
                            style={percent > 0 ? { width: `${percent}%` } : undefined}
                          />
                        </div>
                      </>
                    )}
                    {phase === 'installing' && (
                      <p className="flex items-center gap-2 text-xs text-muted">
                        <Spinner size="sm" /> 下载完成，正在重启并安装新版本…
                      </p>
                    )}
                    {phase === 'error' && updateError && (
                      <p role="alert" className="text-xs text-danger">
                        {updateError}
                      </p>
                    )}
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  {hasUpdate && asset ? (
                    <span className="min-w-0 truncate text-[11px] text-faint" title={asset.name}>
                      安装包：{asset.name}
                      {asset.size > 0 ? `（${formatBytes(asset.size)}）` : ''}
                    </span>
                  ) : (
                    <a
                      href={`https://github.com/whiteZZZA/MyLibreTV/releases`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-accent hover:underline"
                    >
                      在 GitHub 查看 Releases
                    </a>
                  )}
                  <div className="flex shrink-0 items-center gap-2">
                    {hasUpdate ? (
                      <>
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          disabled={phase === 'installing'}
                          onClick={closeDialog}
                        >
                          稍后
                        </button>
                        <button
                          type="button"
                          className="btn-primary btn-sm"
                          disabled={!asset || phase === 'downloading' || phase === 'installing'}
                          onClick={() => void startUpdate()}
                        >
                          {phase === 'downloading'
                            ? `下载中 ${percent}%`
                            : phase === 'installing'
                              ? '正在更新…'
                              : phase === 'error'
                                ? '重试更新'
                                : '重启以更新'}
                        </button>
                      </>
                    ) : (
                      <button type="button" className="btn-primary btn-sm" onClick={closeDialog}>
                        知道了
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
