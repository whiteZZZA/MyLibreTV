'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Header } from '@/components/header';
import { Icon } from '@/components/icon';
import { Spinner } from '@/components/states';
import { useAuth } from '@/components/auth';
import { api } from '@/lib/client-api';
import { cn, formatTime } from '@/lib/utils';
import { desktopInvoke, useNativePlayerAvailable } from '@/components/native-player-panel';
import {
  HONGGUO_TABS,
  type HongguoCard,
  type HongguoDetail,
  type HongguoFeedResponse,
} from '@/lib/hongguo/types';

/**
 * 红果短剧：全屏上下刷 + 搜索。
 * - 数据来自服务端 /api/hongguo/*（vendored aar0u/CatVodSpiderJS hongguo.js 提供热播榜/搜索/详情/播放）；
 * - 每个短剧一屏，滚动吸附（scroll-snap）实现上下滑切换，也支持滚轮 / ↑↓ / 右侧箭头；
 * - 点击海报或「立即播放」→ 服务端下载并解密该集 CENC MP4 → 本地 <video> 播放，底部可选集/自动下一集。
 */

export default function HongguoPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center bg-[#0b0b12]"><Spinner size="lg" /></div>}>
      <HongguoContent />
    </Suspense>
  );
}

interface PlayerState {
  card: HongguoCard;
  detail: HongguoDetail;
  index: number;
}

function HongguoContent() {
  const { verified } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const q = (searchParams.get('wd') || '').trim();
  const tabParam = searchParams.get('tab') || 'hot-drama';
  const tab = HONGGUO_TABS.some((t) => t.id === tabParam) ? tabParam : 'hot-drama';

  const [kw, setKw] = useState(q);
  useEffect(() => setKw(q), [q]);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [openingId, setOpeningId] = useState('');
  const [actionError, setActionError] = useState('');
  const [player, setPlayer] = useState<PlayerState | null>(null);

  const feedQuery = useInfiniteQuery<HongguoFeedResponse>({
    queryKey: ['hongguo', q ? 'search' : 'feed', q ? q : tab],
    queryFn: ({ pageParam, signal }) =>
      q ? api.hongguoSearch(q, Number(pageParam), signal) : api.hongguoFeed(tab, Number(pageParam), signal),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
    enabled: verified,
    staleTime: 2 * 60_000,
    retry: 1,
  });

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: HongguoCard[] = [];
    for (const page of feedQuery.data?.pages ?? []) {
      for (const item of page.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          out.push(item);
        }
      }
    }
    return out;
  }, [feedQuery.data]);

  // 搜索词 / 频道切换后回到第一屏
  useEffect(() => {
    setActive(0);
    scrollerRef.current?.scrollTo({ top: 0 });
  }, [q, tab]);

  const goIndex = useCallback(
    (index: number) => {
      const el = scrollerRef.current;
      if (!el) return;
      const next = Math.min(Math.max(index, 0), Math.max(items.length - 1, 0));
      el.scrollTo({ top: next * el.clientHeight, behavior: 'smooth' });
    },
    [items.length],
  );

  const handleScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el || !el.clientHeight) return;
    const index = Math.round(el.scrollTop / el.clientHeight);
    if (index >= 0 && index < items.length && index !== active) setActive(index);
    if (index >= items.length - 2 && feedQuery.hasNextPage && !feedQuery.isFetchingNextPage) {
      void feedQuery.fetchNextPage();
    }
  }, [active, items.length, feedQuery]);

  // 键盘：↑↓ / PageUp PageDown 切换短剧（输入框聚焦或播放器打开时不响应）
  useEffect(() => {
    if (player) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === 'ArrowDown' || e.key === 'PageDown') {
        e.preventDefault();
        goIndex(active + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
        e.preventDefault();
        goIndex(active - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, goIndex, player]);

  const updateUrl = useCallback(
    (next: { wd?: string; tab?: string }) => {
      const sp = new URLSearchParams();
      if (next.wd) sp.set('wd', next.wd);
      if (next.tab && next.tab !== 'hot-drama') sp.set('tab', next.tab);
      const query = sp.toString();
      router.replace(query ? `/hongguo?${query}` : '/hongguo', { scroll: false });
    },
    [router],
  );

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const word = kw.trim().slice(0, 60);
    if (!word) {
      updateUrl({ tab });
      return;
    }
    updateUrl({ wd: word });
  };

  const openPlayer = useCallback(
    async (card: HongguoCard, episodeIndex?: number) => {
      if (openingId) return;
      setOpeningId(card.id);
      setActionError('');
      try {
        const detail = (await queryClient.fetchQuery({
          queryKey: ['hongguo-detail', card.id],
          queryFn: ({ signal }) => api.hongguoDetail(card.id, signal),
          staleTime: 5 * 60_000,
        })) as HongguoDetail;
        if (!detail.episodes.length) throw new Error('该短剧暂无可播放的集数');
        let index = episodeIndex;
        if (index === undefined) {
          let saved = 0;
          try {
            saved = Number(localStorage.getItem(`libretv-hongguo-last:${card.id}`) || 0) || 0;
          } catch {
            /* localStorage 不可用时忽略 */
          }
          index = Math.min(Math.max(saved, 0), detail.episodes.length - 1);
        }
        setPlayer({ card, detail, index: Math.min(Math.max(index, 0), detail.episodes.length - 1) });
      } catch (e) {
        setActionError(e instanceof Error ? e.message : '加载选集失败');
      } finally {
        setOpeningId('');
      }
    },
    [openingId, queryClient],
  );

  useEffect(() => {
    if (!actionError) return;
    const timer = setTimeout(() => setActionError(''), 4000);
    return () => clearTimeout(timer);
  }, [actionError]);

  const initialLoading = verified && feedQuery.isLoading;

  return (
    <div className="h-[100dvh] flex flex-col overflow-hidden bg-[#0b0b12]">
      <Header />
      <main className="relative flex-1 min-h-0 overflow-hidden">
        {!verified ? (
          <div className="h-full flex items-center justify-center text-white/70 text-sm">等待访问验证...</div>
        ) : (
          <>
            {/* 上下刷滚动容器 */}
            <div
              ref={scrollerRef}
              onScroll={handleScroll}
              className="hg-scroll h-full w-full overflow-y-scroll snap-y snap-mandatory overscroll-contain"
            >
              {items.map((card, index) => (
                <HongguoSlide
                  key={card.id}
                  card={card}
                  index={index}
                  total={items.length}
                  active={index === active}
                  opening={openingId === card.id}
                  onPlay={(episodeIndex) => void openPlayer(card, episodeIndex)}
                />
              ))}
            </div>

            {/* 顶部覆盖：搜索 + 频道 */}
            <div className="pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-3 pt-3 pb-10 sm:px-5 sm:pt-4">
              <div className="pointer-events-auto mx-auto flex max-w-3xl flex-col gap-2">
                <form onSubmit={submitSearch} className="flex items-center gap-2">
                  <div className="relative min-w-0 flex-1">
                    <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-white/50" />
                    <input
                      value={kw}
                      onChange={(e) => setKw(e.target.value)}
                      maxLength={60}
                      aria-label="搜索红果短剧"
                      placeholder="搜索红果短剧：总裁 / 重生 / 逆袭 …"
                      className="h-11 w-full rounded-full border border-white/20 bg-white/10 pl-10 pr-4 text-sm text-white placeholder:text-white/45 backdrop-blur-md transition-colors focus:border-crayon focus:outline-none focus:ring-2 focus:ring-crayon/30"
                    />
                    {kw && (
                      <button
                        type="button"
                        aria-label="清空搜索"
                        onClick={() => {
                          setKw('');
                          if (q) updateUrl({ tab });
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-white/55 hover:bg-white/10 hover:text-white"
                      >
                        <Icon name="close" className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="h-11 shrink-0 rounded-full border-2 border-outline bg-crayon px-5 text-sm font-bold text-on-crayon shadow-[3px_3px_0_rgb(var(--c-shadow))] transition-transform hover:-translate-y-0.5 active:translate-y-0.5"
                  >
                    搜索
                  </button>
                </form>
                {q ? (
                  <div className="flex items-center justify-between gap-2 text-xs text-white/75">
                    <span className="truncate">
                      「{q}」的搜索结果
                      {items.length > 0 && ` · 已加载 ${items.length} 部`}
                      {feedQuery.isFetchingNextPage && ' · 加载中…'}
                    </span>
                    <button
                      type="button"
                      onClick={() => updateUrl({ tab })}
                      className="shrink-0 rounded-full border border-white/25 bg-white/10 px-3 py-1 text-white/85 backdrop-blur hover:bg-white/20"
                    >
                      返回热播
                    </button>
                  </div>
                ) : (
                  <div className="hg-scroll flex items-center gap-1.5 overflow-x-auto py-1">
                    {HONGGUO_TABS.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        aria-pressed={tab === t.id}
                        onClick={() => updateUrl({ tab: t.id })}
                        className={cn(
                          'shrink-0 rounded-full border-2 px-3 py-1 text-xs font-medium transition-all duration-200',
                          tab === t.id
                            ? 'border-outline bg-crayon text-on-crayon shadow-[2px_2px_0_rgb(var(--c-shadow))] -rotate-1'
                            : 'border-white/15 bg-white/10 text-white/80 backdrop-blur hover:bg-white/20',
                        )}
                      >
                        <span className="mr-1">{t.emoji}</span>
                        {t.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* 初次加载 / 错误 / 空结果 */}
            {initialLoading && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#0b0b12]/70 text-white/80">
                <Spinner size="lg" tone="onDark" />
                <p className="text-sm">正在加载红果热播短剧…</p>
              </div>
            )}
            {!initialLoading && feedQuery.isError && items.length === 0 && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#0b0b12]/70 px-6 text-center text-white/80">
                <p role="alert" className="text-sm">
                  {feedQuery.error instanceof Error ? feedQuery.error.message : '红果短剧加载失败'}
                </p>
                <button
                  type="button"
                  onClick={() => void feedQuery.refetch()}
                  className="rounded-full border-2 border-outline bg-crayon px-5 py-1.5 text-sm font-bold text-on-crayon shadow-[2px_2px_0_rgb(var(--c-shadow))]"
                >
                  重试
                </button>
              </div>
            )}
            {!initialLoading && !feedQuery.isError && items.length === 0 && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-[#0b0b12]/70 px-6 text-center text-white/70">
                <p className="text-sm">{q ? `没有找到与「${q}」相关的短剧` : '暂无红果短剧'}</p>
                {q && (
                  <button type="button" onClick={() => updateUrl({ tab })} className="text-xs text-crayon underline-offset-4 hover:underline">
                    返回热播榜
                  </button>
                )}
              </div>
            )}

            {/* 右侧翻页箭头（桌面） */}
            {items.length > 1 && (
              <div className="absolute right-3 top-1/2 z-20 hidden -translate-y-1/2 flex-col gap-2 sm:flex">
                <button
                  type="button"
                  aria-label="上一部"
                  disabled={active <= 0}
                  onClick={() => goIndex(active - 1)}
                  className="grid h-10 w-10 place-items-center rounded-full border border-white/20 bg-black/45 text-white/85 backdrop-blur transition-colors hover:bg-black/70 disabled:opacity-25"
                >
                  <Icon name="chevronDown" className="h-5 w-5 rotate-180" />
                </button>
                <button
                  type="button"
                  aria-label="下一部"
                  disabled={active >= items.length - 1 && !feedQuery.hasNextPage}
                  onClick={() => goIndex(active + 1)}
                  className="grid h-10 w-10 place-items-center rounded-full border border-white/20 bg-black/45 text-white/85 backdrop-blur transition-colors hover:bg-black/70 disabled:opacity-25"
                >
                  <Icon name="chevronDown" className="h-5 w-5" />
                </button>
              </div>
            )}

            {/* 底部提示 */}
            {items.length > 1 && !initialLoading && (
              <div className="pointer-events-none absolute bottom-3 left-1/2 z-10 hidden -translate-x-1/2 items-center gap-2 rounded-full border border-white/10 bg-black/45 px-3 py-1 text-[11px] text-white/60 backdrop-blur sm:flex">
                <span>{active + 1} / {items.length}</span>
                <span>·</span>
                <span>滚轮 / ↑↓ 切换下一部</span>
                {feedQuery.isFetchingNextPage && <Spinner size="sm" tone="onDark" className="ml-1 h-3 w-3" />}
              </div>
            )}

            {actionError && (
              <div role="alert" className="absolute left-1/2 top-24 z-30 -translate-x-1/2 rounded-xl border border-red-400/40 bg-red-950/90 px-4 py-2 text-xs text-red-100 shadow-xl">
                {actionError}
              </div>
            )}

            {player && (
              <HongguoPlayer
                card={player.card}
                detail={player.detail}
                initialIndex={player.index}
                onClose={() => setPlayer(null)}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

/* --------------------------------- 单屏卡片 --------------------------------- */

function HongguoSlide({
  card,
  index,
  total,
  active,
  opening,
  onPlay,
}: {
  card: HongguoCard;
  index: number;
  total: number;
  active: boolean;
  opening: boolean;
  onPlay: (episodeIndex?: number) => void;
}) {
  // 只为当前屏拉详情（封面 3:4 已在列表里，详情补简介/集数）；切到下一屏再拉
  const detailQuery = useQuery<HongguoDetail>({
    queryKey: ['hongguo-detail', card.id],
    queryFn: ({ signal }) => api.hongguoDetail(card.id, signal),
    enabled: active,
    staleTime: 5 * 60_000,
    retry: 0,
  });
  const detail = detailQuery.data;
  const episodes = detail?.episodes ?? [];

  return (
    <section
      className="relative h-full w-full snap-start snap-always overflow-hidden select-none"
      aria-label={`${card.title}（${index + 1}/${total}）`}
    >
      {/* 模糊背景 */}
      {card.cover && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={card.cover}
          alt=""
          aria-hidden
          className="absolute inset-0 h-full w-full scale-110 object-cover opacity-45 blur-2xl"
          draggable={false}
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-b from-[#0b0b12]/75 via-[#0b0b12]/50 to-[#0b0b12]" />
      <div className="pointer-events-none absolute -left-24 top-1/3 h-72 w-72 rounded-full bg-crayon/15 blur-3xl" />
      <div className="pointer-events-none absolute -right-24 bottom-10 h-72 w-72 rounded-full bg-[#5b8cff]/15 blur-3xl" />

      <div className="relative z-10 mx-auto flex h-full w-full max-w-5xl flex-col items-center justify-center gap-4 px-4 pb-12 pt-28 sm:flex-row sm:gap-10 sm:px-8 sm:pb-10 sm:pt-24">
        {/* 海报 */}
        <div className="hg-slide-enter relative shrink-0">
          <div
            onClick={() => onPlay()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onPlay();
              }
            }}
            aria-label={`播放 ${card.title}`}
            className="group relative aspect-[3/4] h-[42vh] max-h-[440px] min-h-[200px] cursor-pointer overflow-hidden rounded-3xl border-2 border-white/25 bg-white/5 shadow-[0_24px_60px_rgba(0,0,0,.65)] transition-transform duration-300 hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crayon"
          >
            {card.cover ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={card.cover} alt={card.title} className="h-full w-full object-cover" draggable={false} />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-white/10 text-3xl">🎬</div>
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/15" />
            <span className="absolute left-3 top-3 rounded-full border border-white/25 bg-black/55 px-2.5 py-1 text-[11px] font-medium text-white/90 backdrop-blur">
              {index + 1} / {total}
            </span>
            <span className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-full border border-white/25 bg-black/55 px-2.5 py-1 text-[11px] text-white/90 backdrop-blur">
              <Icon name="play" className="h-3 w-3" /> 点击播放
            </span>
            <span
              className={cn(
                'hg-pulse absolute left-1/2 top-1/2 grid h-16 w-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-outline bg-crayon text-on-crayon shadow-[3px_3px_0_rgb(var(--c-shadow))] transition-transform group-hover:scale-110',
                opening && 'opacity-80',
              )}
            >
              {opening ? <Spinner size="md" /> : <Icon name="play" className="h-8 w-8 translate-x-0.5" />}
            </span>
          </div>
        </div>

        {/* 信息 */}
        <div className="hg-slide-enter w-full min-w-0 max-w-md flex-1 text-center sm:text-left">
          <div className="flex flex-wrap items-center justify-center gap-1.5 sm:justify-start">
            {card.remarks && (
              <span className="rounded-full border border-outline bg-crayon px-2.5 py-0.5 text-[11px] font-bold text-on-crayon">
                {card.remarks}
              </span>
            )}
            {card.tags && (
              <span className="max-w-full truncate rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5 text-[11px] text-white/80">
                {card.tags}
              </span>
            )}
            <span className="rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 text-[11px] text-white/60">红果短剧</span>
          </div>
          <h2 className="mt-3 font-display text-2xl font-bold leading-tight text-white line-clamp-2 sm:text-3xl lg:text-4xl">
            {card.title}
          </h2>
          {detail ? (
            <>
              {episodes.length > 0 && (
                <p className="mt-2 text-xs text-white/60">
                  共 {episodes.length} 集{detail.actor ? ` · 主演 ${detail.actor}` : ''}
                </p>
              )}
              {detail.description && (
                <p className="mt-2.5 text-[13px] leading-relaxed text-white/70 line-clamp-3 sm:text-sm">{detail.description}</p>
              )}
            </>
          ) : active ? (
            <div className="mx-auto mt-3 h-4 w-48 animate-pulse rounded bg-white/10 sm:mx-0" />
          ) : null}

          <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5 sm:justify-start">
            <button
              type="button"
              disabled={opening}
              onClick={() => onPlay()}
              className="inline-flex items-center gap-2 rounded-full border-2 border-outline bg-crayon px-5 py-2.5 text-sm font-bold text-on-crayon shadow-[3px_3px_0_rgb(var(--c-shadow))] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[4px_4px_0_rgb(var(--c-shadow))] active:translate-y-0.5 disabled:opacity-60"
            >
              {opening ? <Spinner size="sm" /> : <Icon name="play" className="h-4 w-4" />}
              {opening ? '正在打开…' : '立即播放'}
            </button>
            {episodes.length > 1 && (
              <button
                type="button"
                onClick={() => onPlay(episodes.length - 1)}
                className="rounded-full border border-white/25 bg-white/10 px-4 py-2 text-xs text-white/85 backdrop-blur transition-colors hover:bg-white/20"
                title={`从${episodes[episodes.length - 1].name}开始`}
              >
                看最新一集
              </button>
            )}
          </div>

          {episodes.length > 1 && (
            <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5 sm:justify-start">
              <span className="text-[11px] text-white/45">选集</span>
              {episodes.slice(0, 6).map((ep) => (
                <button
                  key={ep.vid}
                  type="button"
                  onClick={() => onPlay(ep.index)}
                  title={ep.name}
                  className="rounded-full border border-white/20 bg-white/5 px-2.5 py-1 text-[11px] text-white/80 transition-colors hover:border-crayon hover:text-white"
                >
                  {ep.index + 1}
                </button>
              ))}
              {episodes.length > 6 && (
                <button
                  type="button"
                  onClick={() => onPlay(0)}
                  className="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] text-white/55 transition-colors hover:border-crayon hover:text-white"
                >
                  …共 {episodes.length} 集
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="pointer-events-none absolute bottom-3 left-1/2 z-10 hidden -translate-x-1/2 text-[11px] text-white/40 sm:block">
        上滑看下一部 · 下滑回上一部
      </div>
    </section>
  );
}

/* --------------------------------- 播放器浮层 -------------------------------- */

interface NativePlaybackState {
  running: boolean;
  connected: boolean;
  paused?: boolean;
  ended?: boolean;
  position: number;
  duration: number;
  volume?: number;
  speed?: number;
  buffering?: boolean;
  hardwareDecoder?: string | null;
  wheelTotal?: number;
  error?: string;
}

function HongguoPlayer({
  card,
  detail,
  initialIndex,
  onClose,
}: {
  card: HongguoCard;
  detail: HongguoDetail;
  initialIndex: number;
  onClose: () => void;
}) {
  // Windows 客户端内 WebView2 不支持 HEVC 解码（红果片源基本为 HEVC）：改用内置 mpv 原生播放
  const nativeAvailable = useNativePlayerAvailable();
  const [index, setIndex] = useState(initialIndex);
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [nativeState, setNativeState] = useState<NativePlaybackState | null>(null);
  const [webState, setWebState] = useState({ time: 0, duration: 0, paused: false, waiting: false });
  const [speed, setSpeed] = useState(1);
  const [dockHovered, setDockHovered] = useState(false);
  const [hoverDevice, setHoverDevice] = useState(true);
  const screenRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef('');
  const wheelSeenRef = useRef(0);
  const lastWheelActRef = useRef(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const episode = detail.episodes[index];
  const total = detail.episodes.length;
  useEffect(() => {
    const mq = window.matchMedia('(hover: hover)');
    setHoverDevice(mq.matches);
    if (!mq.matches) setDockHovered(true);
  }, []);
  const showDock = !hoverDevice || dockHovered;

  // 切集：请求服务端准备（首次会下载并解密），拿到本地 src 再播放
  useEffect(() => {
    if (!episode) return;
    const ctrl = new AbortController();
    let cancelled = false;
    setLoading(true);
    setError('');
    setSrc('');
    setNativeState(null);
    setWebState({ time: 0, duration: 0, paused: false, waiting: false });
    wheelSeenRef.current = 0;
    try {
      localStorage.setItem(`libretv-hongguo-last:${card.id}`, String(index));
    } catch {
      /* ignore */
    }
    api
      .hongguoPlay(episode.vid, ctrl.signal)
      .then(({ src: mediaSrc }) => {
        if (cancelled) return;
        setSrc(mediaSrc);
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof DOMException && e.name === 'AbortError') return;
        setError(e instanceof Error ? e.message : '本集加载失败');
        setLoading(false);
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [card.id, episode, index, retry]);

  const go = useCallback(
    (next: number) => {
      if (next < 0 || next >= total) return;
      setIndex(next);
    },
    [total],
  );

  // Esc 关闭；左右方向键切换上下集
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        go(index - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        go(index + 1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [go, index, onClose]);

  // 滚轮上滑/下滑切换上下集（网页播放器与客户端 HTML 区域；mpv 画面内的滚轮由 mpv 输入配置处理）
  useEffect(() => {
    if (!src || error) return;
    const onWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('.hg-scroll')) return; // 选集条横向滚动不触发切集
      if (Math.abs(e.deltaY) < 4) return;
      const now = Date.now();
      if (now - lastWheelActRef.current < 650) return;
      lastWheelActRef.current = now;
      e.preventDefault();
      if (e.deltaY > 0) go(index + 1);
      else go(index - 1);
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, [go, index, src, error]);

  // Windows 客户端：通过既有原生播放器通道启动 mpv 播放本地解密文件（交互模式：点击画面暂停、滚轮切集）
  useEffect(() => {
    if (!nativeAvailable || !src || error) return;
    const invoke = desktopInvoke();
    if (!invoke) return;
    const ipc = invoke;
    const session = crypto.randomUUID();
    sessionRef.current = session;
    wheelSeenRef.current = 0;
    let active = true;
    let started = false;
    let endedNotified = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastLayout = '';
    const stop = () => {
      if (sessionRef.current === session) sessionRef.current = '';
      if (started) void ipc('native_player_stop', { session }).catch(() => {});
    };
    const sendLayout = () => {
      if (!active || !started || !screenRef.current) return;
      const r = screenRef.current.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      const args = { session, x: r.x, y: r.y, w: r.width, h: r.height, top: 0, viewport: window.innerWidth, hidden: false };
      const key = JSON.stringify(args);
      if (key === lastLayout) return;
      lastLayout = key;
      void ipc('layout', args).catch(() => {});
    };
    async function poll() {
      if (!active) return;
      try {
        const state = await ipc!<NativePlaybackState>('native_player_state', { session });
        if (!active) return;
        if (state.error) throw new Error(state.error);
        if (!state.running) throw new Error('原生引擎未能播放本集');
        setNativeState(state);
        sendLayout();
        // mpv 输入配置把滚轮累计为 wheelTotal；差值即本次需要切换的方向
        const wheelTotal = Number(state.wheelTotal || 0);
        if (wheelTotal !== wheelSeenRef.current) {
          const delta = wheelTotal - wheelSeenRef.current;
          wheelSeenRef.current = wheelTotal;
          if (delta > 0 && index < total - 1) go(index + 1);
          else if (delta < 0 && index > 0) go(index - 1);
        }
        if (state.ended && !endedNotified) {
          endedNotified = true;
          if (index < total - 1) go(index + 1);
        }
        timer = setTimeout(() => void poll(), 350);
      } catch (e) {
        if (!active) return;
        setNativeState(null);
        stop();
        setError('原生引擎播放失败：' + (e instanceof Error ? e.message : String(e)));
      }
    }
    async function start() {
      try {
        setNativeState(null);
        await ipc!('native_player_start', { session, url: new URL(src, location.origin).href, position: 0, interactive: true });
        if (!active) {
          await ipc('native_player_stop', { session }).catch(() => {});
          return;
        }
        started = true;
        sendLayout();
        await poll();
      } catch (e) {
        if (active) setError('原生引擎启动失败：' + (e instanceof Error ? e.message : String(e)));
      }
    }
    const observer = new ResizeObserver(sendLayout);
    if (screenRef.current) observer.observe(screenRef.current);
    window.addEventListener('resize', sendLayout);
    document.addEventListener('fullscreenchange', sendLayout);
    void start();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener('resize', sendLayout);
      document.removeEventListener('fullscreenchange', sendLayout);
      stop();
    };
  }, [nativeAvailable, src, error, go, index, total, retry]);

  // 底部选集条：鼠标滚轮上下滑动 → 集数条左右移动
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const raw = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (!raw) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? el.clientWidth : 1;
      el.scrollLeft += raw * unit;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [detail.episodes.length, showDock]);

  // 当前播放集数横向位置超过可视区域一半后，自动滚动到选集条正中间
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>(`[data-ep-index="${index}"]`);
    if (!active) return;
    const c = el.getBoundingClientRect();
    const b = active.getBoundingClientRect();
    const max = el.scrollWidth - el.clientWidth;
    const target = Math.max(0, Math.min(max, el.scrollLeft + (b.left - c.left) - (c.width - b.width) / 2));
    if (Math.abs(el.scrollLeft - target) > 1) {
      el.scrollTo({ left: target, behavior: 'smooth' });
    }
  }, [index, detail.episodes.length, showDock]);

  const controlNative = useCallback((action: string, value?: number) => {
    const invoke = desktopInvoke();
    if (!invoke || !sessionRef.current) return;
    void invoke('control', { session: sessionRef.current, action, value }).catch(() => {});
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void rootRef.current?.requestFullscreen().catch(() => {});
  }, []);

  // 播放/暂停（网页模式直接操作 video；客户端模式走 mpv 控制通道）
  const togglePlay = useCallback(() => {
    if (nativeAvailable) {
      controlNative(nativeState?.paused ? 'play' : 'pause');
      setNativeState((s) => (s ? { ...s, paused: !s.paused } : s));
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => {});
    else v.pause();
  }, [controlNative, nativeAvailable, nativeState?.paused]);

  const seekTo = useCallback(
    (value: number) => {
      if (!Number.isFinite(value) || value < 0) return;
      if (nativeAvailable) {
        controlNative('seek', value);
        setNativeState((s) => (s ? { ...s, position: value, ended: false } : s));
      } else if (videoRef.current) {
        videoRef.current.currentTime = value;
        setWebState((s) => ({ ...s, time: value }));
      }
    },
    [controlNative, nativeAvailable],
  );

  const changeSpeed = useCallback(
    (value: number) => {
      setSpeed(value);
      if (nativeAvailable) controlNative('speed', value);
      else if (videoRef.current) videoRef.current.playbackRate = value;
    },
    [controlNative, nativeAvailable],
  );

  const syncWebState = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    setWebState({
      time: v.currentTime || 0,
      duration: Number.isFinite(v.duration) ? v.duration : 0,
      paused: v.paused,
      waiting: false,
    });
  }, []);

  const onTouchStart = (e: React.TouchEvent) => {
    if (nativeAvailable) return;
    const t = e.touches[0];
    if (t) touchStartRef.current = { x: t.clientX, y: t.clientY };
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    if (nativeAvailable) return;
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dy) > 55 && Math.abs(dy) > Math.abs(dx)) {
      // 上滑 = 下一集，下滑 = 上一集
      if (dy < 0) go(index + 1);
      else go(index - 1);
    }
  };

  const position = nativeAvailable ? (nativeState?.position ?? 0) : webState.time;
  const duration = nativeAvailable ? (nativeState?.duration ?? 0) : webState.duration;
  const paused = nativeAvailable ? !!nativeState?.paused : webState.paused;
  const buffering = nativeAvailable ? !!nativeState?.buffering : webState.waiting;

  return (
    <div
      ref={rootRef}
      className="fixed inset-0 z-[100] flex flex-col bg-black text-white animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label={`${card.title} 播放器`}
    >
      {/* 顶栏（客户端 mpv 视频区域不覆盖这里，保证返回按钮可点击） */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-white/10 bg-zinc-950 px-3 sm:px-5">
        <button
          type="button"
          onClick={onClose}
          className="flex items-center gap-1 rounded-full border border-white/20 bg-white/10 px-3 py-1.5 text-xs text-white/90 transition-colors hover:bg-white/20"
        >
          <Icon name="chevronDown" className="h-4 w-4 rotate-90" />
          返回
        </button>
        <div className="min-w-0 flex-1 text-center">
          <p className="truncate text-sm font-semibold">{card.title}</p>
          <p className="text-[11px] text-white/55">
            {episode ? episode.name : ''} · 第 {index + 1}/{total} 集
          </p>
        </div>
        <span className="w-[76px] text-right text-[11px] text-white/50">红果短剧</span>
      </div>

      {/* 画面区域（上下滑/滚轮切集、点击画面暂停/继续） */}
      <div
        className="relative min-h-0 flex-1 bg-black"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {nativeAvailable ? (
          <div ref={screenRef} className="absolute inset-0 bg-black" />
        ) : src && !error ? (
          <video
            ref={videoRef}
            key={src}
            src={src}
            autoPlay
            playsInline
            preload="auto"
            onClick={togglePlay}
            onLoadedMetadata={syncWebState}
            onDurationChange={syncWebState}
            onTimeUpdate={syncWebState}
            onPlay={syncWebState}
            onPause={syncWebState}
            onCanPlay={(e) => {
              syncWebState();
              void e.currentTarget.play().catch(() => {});
            }}
            onWaiting={() => setWebState((s) => ({ ...s, waiting: true }))}
            onPlaying={() => {
              syncWebState();
            }}
            onEnded={() => {
              syncWebState();
              if (index < total - 1) go(index + 1);
            }}
            onError={() =>
              setError('视频播放失败：当前浏览器可能不支持 HEVC 解码，请尝试使用 Windows 客户端或 Edge/Chrome 播放。')
            }
            className="h-full w-full cursor-pointer bg-black object-contain"
          />
        ) : null}

        {error ? (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/80 px-6 text-center">
            <p role="alert" className="max-w-md text-sm text-red-300">
              {error}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setRetry((v) => v + 1);
                }}
                className="rounded-full border-2 border-outline bg-crayon px-4 py-1.5 text-xs font-bold text-on-crayon shadow-[2px_2px_0_rgb(var(--c-shadow))]"
              >
                重试
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-full border border-white/25 bg-white/10 px-4 py-1.5 text-xs text-white/85 hover:bg-white/20"
              >
                返回列表
              </button>
            </div>
          </div>
        ) : loading || (nativeAvailable && src && !nativeState?.connected) ? (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/75 px-6 text-center">
            <Spinner size="lg" tone="onDark" />
            {loading ? (
              <>
                <p className="text-sm text-white/85">正在准备《{episode?.name || ''}》…</p>
                <p className="text-[11px] text-white/45">首次播放需要下载并解密本集（约 2–5 秒），之后缓存秒开</p>
              </>
            ) : (
              <p className="text-sm text-white/85">正在启动原生解码…</p>
            )}
          </div>
        ) : null}

        {/* 上下滑切换提示（仅播放时显示） */}
        {src && !error && (
          <div className="pointer-events-none absolute left-1/2 top-3 z-10 hidden -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/10 bg-black/45 px-3 py-1 text-[11px] text-white/65 backdrop-blur sm:flex">
            <Icon name="chevronDown" className="h-3.5 w-3.5 rotate-180" />
            {nativeAvailable ? '滚轮切换上下集 · 点击画面暂停/继续' : '上滑 / 下滑或滚轮切换上下集 · 点击画面暂停/继续'}
            <Icon name="chevronDown" className="h-3.5 w-3.5" />
          </div>
        )}
      </div>

      {/* 下方工具栏（进度控制 + 选集条）：鼠标移入底部显示，移出隐藏 */}
      <div
        className="shrink-0 bg-black"
        onMouseEnter={() => setDockHovered(true)}
        onMouseLeave={() => setDockHovered(false)}
      >
        {showDock ? (
          <>
        <div className="shrink-0 border-t border-white/10 bg-zinc-950 px-3 py-2 text-xs text-white/90 sm:px-5">
          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={paused ? '播放' : '暂停'}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-white/20 bg-white/10 transition-colors hover:bg-white/20"
            >
              {paused ? (
                <Icon name="play" className="h-4 w-4 translate-x-[1px]" />
              ) : (
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <rect x="6" y="5" width="4" height="14" rx="1" />
                  <rect x="14" y="5" width="4" height="14" rx="1" />
                </svg>
              )}
            </button>
            <span className="shrink-0 tabular-nums text-white/80">
              {formatTime(position)} / {formatTime(duration)}
            </span>
            <input
              type="range"
              aria-label="播放进度"
              min={0}
              max={duration > 0 ? duration : 1}
              step={0.1}
              disabled={!(duration > 0)}
              value={Math.min(Math.max(position, 0), duration > 0 ? duration : 1)}
              onChange={(e) => seekTo(Number(e.target.value))}
              className="h-1.5 min-w-[70px] flex-1 cursor-pointer accent-[rgb(var(--c-crayon))]"
            />
            <span className="hidden shrink-0 text-white/55 md:inline">
              {buffering
                ? '缓冲中…'
                : nativeAvailable
                  ? nativeState?.hardwareDecoder && nativeState.hardwareDecoder !== 'no'
                    ? nativeState.hardwareDecoder
                    : 'mpv'
                  : '网页播放'}
            </span>
            <select
              aria-label="播放速度"
              value={speed}
              onChange={(e) => changeSpeed(Number(e.target.value))}
              className="shrink-0 rounded border border-white/15 bg-black/60 px-1 py-1 text-xs"
            >
              {[0.75, 1, 1.25, 1.5, 2].map((v) => (
                <option key={v} value={v}>
                  {v}×
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={toggleFullscreen}
              className="shrink-0 rounded-full border border-white/20 bg-white/10 px-2.5 py-1.5 text-xs transition-colors hover:bg-white/20"
            >
              全屏
            </button>
          </div>
        </div>

        {/* 底部选集条 */}
        <div className="shrink-0 border-t border-white/10 bg-zinc-950/95 px-3 py-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => go(index - 1)}
              disabled={index <= 0}
              className="shrink-0 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs text-white/85 transition-colors hover:bg-white/20 disabled:opacity-30"
            >
              上一集
            </button>
            <div ref={stripRef} className="hg-scroll flex flex-1 gap-1.5 overflow-x-auto py-0.5">
              {detail.episodes.map((ep) => (
                <button
                  key={ep.vid}
                  type="button"
                  data-ep-index={ep.index}
                  onClick={() => go(ep.index)}
                  title={ep.name}
                  className={cn(
                    'shrink-0 rounded-full border px-3 py-1 text-xs transition-colors',
                    ep.index === index
                      ? 'border-outline bg-crayon font-semibold text-on-crayon'
                      : 'border-white/15 bg-white/5 text-white/70 hover:bg-white/15 hover:text-white',
                  )}
                >
                  {ep.index + 1}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => go(index + 1)}
              disabled={index >= total - 1}
              className="shrink-0 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs text-white/85 transition-colors hover:bg-white/20 disabled:opacity-30"
            >
              下一集
            </button>
          </div>
        </div>
          </>
        ) : (
          <div className="h-4 w-full" aria-hidden />
        )}
      </div>
    </div>
  );
}
