'use client';
import { driveNames, isDrive } from '@/lib/drives';
import { ShareLinks } from '@/components/share-links';
import { sourceKind } from '@/lib/source-kind';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
// 播放器（artplayer + hls.js）按需加载：拆出独立 chunk，不占首屏 First Load JS
const PlayerShell = dynamic(() => import('@/components/player-shell').then((m) => m.PlayerShell), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center">
      <Spinner size="lg" />
    </div>
  ),
});
import { EmptyState, LoadingState, Spinner } from '@/components/states';
import { SwitchSourceModal } from '@/components/switch-source';
import { skipMarkKey } from '@/lib/skip-marks';
import type { PlayerSkipApi } from '@/components/player-shell';
import { enqueueDownload } from '@/components/download-manager';
import { Icon } from '@/components/icon';
import { useAuth } from '@/components/auth';
import { NativePlayerPanel, useNativePlayerAvailable } from '@/components/native-player-panel';
import { resolveSource, useAppStore } from '@/lib/store';
import { qualityKey } from '@/lib/quality';
import {
  clearProgress,
  progressKeyOf,
  saveProgress,
  updateHistoryProgress,
  upsertHistory,
  db,
} from '@/lib/db';
import { cn } from '@/lib/utils';

/**
 * 播放页（唯一入口，替代旧版 watch.html → player.html 跳转链）。
 * 状态全部由 URL 驱动：/watch?source=xx&id=..&index=..&title=..
 * 集数列表由服务端详情接口获取；进度与历史走 IndexedDB。
 */
export default function WatchPage() {
  return (
    <Suspense>
      <WatchContent />
    </Suspense>
  );
}

function WatchContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const store = useAppStore();
  const { verified } = useAuth();
  const nativeAvailable = useNativePlayerAvailable();
  const [nativeMode, setNativeMode] = useState(true);
  const lastPosition = useRef<{ episode: string; position: number } | null>(null);

  const sourceKey = searchParams.get('source') || '';
  const vodId = searchParams.get('id') || '';
  const directUrl = searchParams.get('url') || '';
  const titleParam = searchParams.get('title') || '';
  const indexParam = parseInt(searchParams.get('index') || '0', 10) || 0;

  const [reversed, setReversed] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const playerApiRef = useRef<PlayerSkipApi | null>(null);
  const localFile = sourceKey === 'local-file';
  const driveId = sourceKey.startsWith('drive-') ? sourceKey.slice(6) : '';
  const drive = isDrive(driveId) ? driveId : null;
  const source = drive ? {name:driveNames[drive],key:sourceKey,url:''} : localFile ? { name: '本地视频', key: sourceKey, url: '' } : resolveSource(store, sourceKey, {
    url: searchParams.get('sourceUrl') || undefined,
    detail: searchParams.get('detail') || undefined,
  });

  // 详情查询：无 id（纯直连链接分享）时跳过
  const resolveEpisode = source && sourceKind(source) === 'catvod' ? indexParam : undefined;
  // 网盘分享的多集列表：由网盘选择页通过 eps 参数带入。id 参数固定为第 1 集的选择键，
  // 作为该组集数稳定的进度/历史 key；实际播放哪集由 index + eps 决定。
  const driveEps = useMemo(() => {
    if (!drive) return [];
    return (searchParams.get('eps') || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[a-zA-Z0-9_-]{1,64}$/.test(s))
      .slice(0, 150);
  }, [drive, searchParams]);
  const driveIndex = drive ? Math.min(Math.max(indexParam, 0), Math.max(driveEps.length - 1, 0)) : indexParam;
  const detailQuery = useQuery({
    queryKey: ['detail', sourceKey, vodId, source, resolveEpisode, drive ? driveIndex : undefined],
    queryFn: async ({ signal }): Promise<import('@/lib/types').VideoDetail> => {
      if (!drive) return api.detail(vodId, source!, signal, resolveEpisode);
      // save 幂等且热会话耗时毫秒级：换集时先确认转存再取播放地址
      const targetId = driveEps[driveIndex] || vodId;
      await api.drive(drive, 'save', { id: targetId }, signal);
      const { stream } = await api.drive(drive, 'stream', { id: targetId }, signal);
      if (!stream?.startsWith('/api/drive/stream/')) throw new Error('播放地址无效。');
      return {episodes:[location.origin+stream],videoInfo:{title:titleParam,sourceName:driveNames[drive],sourceKey}};
    },
    retry: drive ? false : 1,
    gcTime: drive ? 0 : 5*60000,
    enabled: Boolean(!localFile && source && vodId && verified),
    staleTime: 5 * 60_000,
  });

  const episodes = useMemo(() => detailQuery.data?.episodes ?? [], [detailQuery.data]);
  // 网盘多集时总集数来自 eps 列表而非详情（详情只返回当前集的播放地址）
  const totalEpisodes = drive ? Math.max(driveEps.length, episodes.length) : episodes.length;
  const videoTitle = titleParam || detailQuery.data?.videoInfo?.title || '未知视频';

  // 当前播放地址：优先取剧集列表中的当前集，其次直连 URL 参数
  const currentUrl = useMemo(() => {
    if (drive) return episodes[0] || '';
    if (resolveEpisode !== undefined) return episodes[resolveEpisode] || '';
    if (episodes.length > 0) {
      const idx = Math.min(Math.max(indexParam, 0), episodes.length - 1);
      return episodes[idx] || directUrl;
    }
    return directUrl;
  }, [episodes, indexParam, directUrl, resolveEpisode, drive]);

  const currentIndex = useMemo(() => {
    const max = Math.max(totalEpisodes - 1, 0);
    return Math.min(Math.max(indexParam, 0), max);
  }, [indexParam, totalEpisodes]);
  const episodeKey = `${sourceKey}:${vodId || currentUrl}:${currentIndex}`;

  // 跳过片段按剧名记忆：换集不变，换源到同名资源也能命中。
  // 标题缺失（直连链接）时退回 source:vodId，至少保证本源本片可用。
  const skipMarkFallback = `${sourceKey}:${vodId || currentUrl}`;
  const markKey = useMemo(
    () => skipMarkKey(videoTitle, skipMarkFallback),
    [videoTitle, skipMarkFallback]
  );
  const skipMark = store.skipMarks[markKey];
  const goEpisode = useCallback(
    (index: number) => {
      const sp = new URLSearchParams(searchParams.toString());
      sp.set('index', String(index));
      if (!drive && episodes[index]) sp.set('url', episodes[index]);
      else sp.delete('url');
      sp.delete('position');
      router.replace(`/watch?${sp.toString()}`, { scroll: false });
    },
    [router, searchParams, episodes, drive]
  );

  // 进度恢复优先级：URL position 参数 > IndexedDB 记录
  const getRestorePosition = useCallback(async () => {
    if (lastPosition.current?.episode === episodeKey) return lastPosition.current.position;
    const urlPos = parseInt(searchParams.get('position') || '0', 10) || 0;
    if (urlPos > 0) return urlPos;
    if (!vodId) return 0;
    const entry = await db.progress.get(progressKeyOf(sourceKey, vodId, currentIndex));
    return entry?.position ?? 0;
  }, [searchParams, sourceKey, vodId, currentIndex, episodeKey]);

  // 写入观看历史（进入页面即记录，进度后续增量更新）
  useEffect(() => {
    if (localFile || !verified || !sourceKey || !currentUrl) return;
    const timer = setTimeout(() => {
      upsertHistory({
        sourceKey,
        sourceUrl: source?.url,
        vodId: vodId || currentUrl,
        title: videoTitle,
        pic: detailQuery.data?.videoInfo?.cover,
        episodeIndex: currentIndex,
        totalEpisodes,
        // 网盘多集：把选择键列表写进历史，点进历史时可恢复上下集
        ...(drive && driveEps.length > 1 ? { episodeIds: driveEps } : {}),
        playbackPosition: 0,
        duration: 0,
        timestamp: Date.now(),
      }).catch(() => {});
    }, 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verified, sourceKey, vodId, currentIndex, videoTitle, currentUrl, totalEpisodes, drive, driveEps]);

  // 播放中与暂停时的进度落盘逻辑一致，共用同一回调
  const handleProgress = useCallback(
    (position: number, duration: number) => {
      if (Number.isFinite(position) && position >= 0) lastPosition.current = { episode: episodeKey, position };
      if (vodId) {
        saveProgress(sourceKey, vodId, currentIndex, position, duration).catch(() => {});
        updateHistoryProgress(sourceKey, vodId || currentUrl, position, duration).catch(() => {});
      }
    },
    [sourceKey, vodId, currentIndex, currentUrl, episodeKey]
  );

  // 自动连播的 800ms 延迟切集要在卸载时取消，避免离开页面后跳转
  const autoNextTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (autoNextTimer.current) clearTimeout(autoNextTimer.current);
  }, []);

  const handleEnded = useCallback(() => {
    lastPosition.current = { episode: episodeKey, position: 0 };
    if (vodId) clearProgress(sourceKey, vodId, currentIndex).catch(() => {});
    if (store.autoplayNext && currentIndex < totalEpisodes - 1) {
      autoNextTimer.current = setTimeout(() => goEpisode(currentIndex + 1), 800);
    }
  }, [store.autoplayNext, currentIndex, totalEpisodes, goEpisode, sourceKey, vodId, episodeKey]);

  // Alt+←/→ 集数切换快捷键
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      if (e.key === 'ArrowLeft' && currentIndex > 0) {
        e.preventDefault();
        goEpisode(currentIndex - 1);
      } else if (e.key === 'ArrowRight' && currentIndex < totalEpisodes - 1) {
        e.preventDefault();
        goEpisode(currentIndex + 1);
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [currentIndex, totalEpisodes, goEpisode]);

  const orderedEpisodes = reversed
    ? Array.from({ length: totalEpisodes }, (_, i) => totalEpisodes - 1 - i)
    : Array.from({ length: totalEpisodes }, (_, i) => i);

  if (!verified) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-faint text-sm">等待访问验证...</p>
      </div>
    );
  }

  if (!source) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="text-center max-w-md">
          <h1 className="text-content font-medium mb-2">点播源不存在</h1>
          <p className="text-sm text-muted mb-4">
            该视频来自点播源「{sourceKey}」，但它可能已被删除。请在设置中重新添加后重试。
          </p>
          <Link href="/" className="btn-primary">返回首页</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="watch-page min-h-screen flex flex-col">
      <header className="theme-header sticky top-0 z-40 bg-surface/90 backdrop-blur border-b-2 border-outline">
        <div className="max-w-7xl mx-auto px-3 sm:px-4 h-14 flex items-center gap-1.5 sm:gap-3">
          <BackButton />
          <HomeButton />
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-content truncate font-display">{videoTitle}</h1>
            <p className="text-xs text-faint">
              {source.name}
              {totalEpisodes > 0 && ` · 第 ${currentIndex + 1}/${totalEpisodes} 集`}
            </p>
          </div>
          <div className={localFile || drive ? "hidden" : "ml-auto flex items-center gap-1.5 sm:gap-2 shrink-0"}>
            <button
              className="btn-ghost btn-sm"
              onClick={() => {
                if (!currentUrl) return;
                enqueueDownload({
                  url: currentUrl,
                  // 多集才带集数后缀；单集影片（含电影）文件名就是纯标题
                  title: `${videoTitle}${episodes.length > 1 ? ` 第${currentIndex + 1}集` : ''}`,
                  format: 'MP4',
                });
                // 「已加入下载队列」由 DownloadManager 在真正入队后提示：
                // 这里先提示的话，用户随后取消保存位置会出现「已加入→已取消」的矛盾
              }}
            >
              {/* 手机上顶栏放不下完整按钮：只留图标，aria-label 保证可访问性 */}
              <Icon name="download" className="w-4 h-4 sm:hidden" />
              <span className="hidden sm:inline">下载本集</span>
              <span className="sr-only sm:hidden">下载本集</span>
            </button>
            <button className="btn-ghost btn-sm" onClick={() => setSwitchOpen(true)}>
              切换资源
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-4">
        <div className={localFile || (drive && driveEps.length <= 1) ? "block" : "grid grid-cols-1 lg:grid-cols-[1fr_300px] gap-4"}>
          <div>
            {/* 播放器区域保持沉浸式深色，只换外壳圆角与勾线，画面内部不加任何装饰 */}
            <div
              className="aspect-video bg-black rounded-[20px] overflow-hidden border-2 border-outline"
            >
              {currentUrl && nativeMode && nativeAvailable ? (
                <NativePlayerPanel
                  adFilter={!drive && store.adFilter}
                  markKey={markKey}
                  skipMark={skipMark}
                  autoSkipSegments={store.autoSkipSegments}
                  url={currentUrl}
                  hidden={switchOpen}
                  episodeKey={episodeKey}
                  getRestorePosition={getRestorePosition}
                  onProgress={handleProgress}
                  onEnded={handleEnded}
                  onUseWeb={localFile ? undefined : () => setNativeMode(false)}
                />
              ) : localFile ? null : currentUrl ? (
                <PlayerShell
                  url={currentUrl}
                  title={videoTitle}
                  adFilter={!drive && store.adFilter}
                  autoplayNext={store.autoplayNext}
                  skipMark={skipMark}
                  autoSkipSegments={store.autoSkipSegments}
                  volumeBoost={store.volumeBoost}
                  miniProgressBar={store.miniProgressBar}
                  markKey={markKey}
                  onPlayerApi={(api) => { playerApiRef.current = api; }}
                  episodeKey={`${sourceKey}:${vodId}:${currentIndex}`}
                  nextUrl={currentIndex + 1 < episodes.length ? episodes[currentIndex + 1] || undefined : undefined}
                  nextEpisodeKey={currentIndex + 1 < episodes.length ? `${sourceKey}:${vodId}:${currentIndex + 1}` : undefined}
                  getRestorePosition={getRestorePosition}
                  onTimeUpdate={handleProgress}
                  onPause={handleProgress}
                  onEnded={handleEnded}
                  hasPrevEpisode={currentIndex > 0}
                  hasNextEpisode={totalEpisodes > 0 && currentIndex < totalEpisodes - 1}
                  onPrevEpisode={() => goEpisode(currentIndex - 1)}
                  onNextEpisode={() => goEpisode(currentIndex + 1)}
                  onQuality={(height) => {
                    // 播放实测是最权威的画质来源，回写后搜索列表里该「源 + 影片」直接显示
                    if (!sourceKey || !vodId) return;
                    useAppStore.getState().setQuality({
                      [qualityKey(sourceKey, vodId)]: { height, from: 'play', timestamp: Date.now() },
                    });
                  }}
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center">
                  {detailQuery.data?.shares?.length ? <ShareLinks shares={detailQuery.data.shares} /> : detailQuery.isLoading ? (
                    <Spinner size="lg" />
                  ) : (
                    <p className="text-faint text-sm">
                      {drive && detailQuery.error ? detailQuery.error.message : detailQuery.isError ? '视频加载失败，请尝试其他资源' : '无可用播放地址'}
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* 操作栏 */}
            <div className={localFile ? "hidden" : "flex flex-wrap items-center gap-2 mt-3"}>
              {nativeAvailable && currentUrl && (
                <button
                  className={cn('btn-ghost btn-sm', nativeMode && 'bg-chip text-content')}
                  onClick={() => {
                    if (!nativeMode) {
                      const player = playerApiRef.current;
                      if (player) { handleProgress(player.getCurrentTime(), player.getDuration()); player.pause(); }
                    }
                    setNativeMode((value) => !value);
                  }}
                >
                  {nativeMode ? '网页引擎' : '原生解码（mpv）'}
                </button>
              )}
              <button
                className="btn-ghost btn-sm"
                disabled={currentIndex <= 0}
                onClick={() => goEpisode(currentIndex - 1)}
              >
                上一集
              </button>
              <button
                className="btn-ghost btn-sm"
                disabled={totalEpisodes === 0 || currentIndex >= totalEpisodes - 1}
                onClick={() => goEpisode(currentIndex + 1)}
              >
                下一集
              </button>
              <label className="flex items-center gap-1.5 text-xs text-muted ml-auto cursor-pointer">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-[rgb(var(--c-crayon))]"
                  checked={store.autoplayNext}
                  onChange={(e) => store.updateSettings({ autoplayNext: e.target.checked })}
                />
                自动连播
              </label>
            </div>
          </div>

          {/* 剧集侧栏：蜡笔卡片风（网盘多集分享同样提供上下集选择） */}
          <aside className={localFile || (drive && driveEps.length <= 1) ? "hidden" : "card p-3 h-fit"}>
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <h2 className="text-sm font-semibold text-content font-display flex items-center gap-1.5">
                {/* 电视机涂鸦小图标 */}
                <svg className="w-4 h-4 text-crayon-red" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <rect x="3" y="7" width="18" height="13" rx="3" />
                  <path d="M8 3l4 4 4-4" />
                </svg>
                剧集列表{totalEpisodes > 0 && `（${totalEpisodes}）`}
              </h2>
              {/* 排列开关紧贴它所作用的列表：放在这里才看得出它管的是这一栏的顺序 */}
              {episodes.length > 1 && (
                <button
                  className="btn-ghost btn-sm shrink-0"
                  onClick={() => setReversed((v) => !v)}
                  aria-label={reversed ? '切换为正序排列' : '切换为倒序排列'}
                  title="调整剧集列表的排列顺序"
                >
                  <Icon
                    name="arrowDown"
                    className={cn('w-3.5 h-3.5 transition-transform', reversed && 'rotate-180')}
                  />
                  {reversed ? '正序排列' : '倒序排列'}
                </button>
              )}
            </div>
            {totalEpisodes === 0 ? (
              detailQuery.isLoading ? (
                <LoadingState />
              ) : (
                <EmptyState variant="plain" title={detailQuery.isError ? '获取剧集失败' : '暂无剧集信息'} />
              )
            ) : (
              <div className="grid grid-cols-6 sm:grid-cols-8 lg:grid-cols-4 gap-1.5 max-h-[65vh] overflow-y-auto scrollbar-thin pr-1">
                {orderedEpisodes.map((realIndex) => (
                  <EpisodeButton
                    key={realIndex}
                    index={realIndex}
                    active={realIndex === currentIndex}
                    onClick={() => goEpisode(realIndex)}
                  />
                ))}
              </div>
            )}
            <p className="hidden md:block text-[10px] text-faint mt-3 leading-relaxed">
              快捷键：空格 播放/暂停 · ←/→ 快退/快进 5s · ↑/↓ 音量 · F 全屏 · Alt+←/→ 切换集数
            </p>
          </aside>
        </div>
      </main>

      {switchOpen && (
        <SwitchSourceModal
          currentTitle={videoTitle}
          currentSourceKey={sourceKey}
          currentVodId={vodId}
          currentIndex={currentIndex}
          onClose={() => setSwitchOpen(false)}
        />
      )}
    </div>
  );
}

/** 集数按钮：激活时自动滚动进可视区（长剧列表） */
function EpisodeButton({ index, active, onClick }: { index: number; active: boolean; onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  return (
    <button
      ref={ref}
      // 手写体集数数字；当前集用黄色蜡笔圈选（.episode-active）并微微倾斜
      className={cn('btn btn-sm font-display text-xs !px-1', active ? 'episode-active -rotate-2' : 'btn-ghost')}
      onClick={onClick}
    >
      {index + 1}
    </button>
  );
}

function BackButton() {
  const router = useRouter();
  return (
    <button
      className="p-2 -ml-2 rounded-md text-muted hover:text-content hover:bg-hover transition-colors"
      onClick={() => {
        if (window.history.length > 1) router.back();
        else router.push('/');
      }}
      aria-label="返回"
    >
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
      </svg>
    </button>
  );
}

/** 首页按钮：直达首页，避免从外链进入时逐级 back */
function HomeButton() {
  return (
    <Link
      href="/"
      className="p-2 rounded-md text-muted hover:text-content hover:bg-hover transition-colors"
      aria-label="回首页"
      title="回首页"
    >
      <Icon name="home" className="w-5 h-5" />
    </Link>
  );
}
