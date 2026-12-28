'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Header } from '@/components/header';
import { RecommendSection } from '@/components/douban-section';
import { DetailModal } from '@/components/detail-modal';
import { uniqueResults } from '@/lib/source-kind';
import { SearchPoster } from '@/components/video-card';
import { useAppStore, resolveSource, isInDisabledSubscription, isSourceDisabled } from '@/lib/store';
import { api } from '@/lib/client-api';
import type { SearchResultItem, SourceSearchOutcome } from '@/lib/types';
import { SearchHistoryDropdown, useSearchHistory } from '@/components/search-history';
import { takeLaunchTitle } from '@/components/native-player-panel';
import { buildWatchUrl, cn, formatDisableTtl, validateSourceUrl } from '@/lib/utils';
import { useToast } from '@/components/toast';
import { EmptyState } from '@/components/states';
import { Icon } from '@/components/icon';
import { SiteFooter } from '@/components/site-footer';

/**
 * 首页：搜索（URL ?s= 驱动，可后退/分享）+ 豆瓣推荐。
 * 搜索状态由 React Query 管理，失败源在结果区顶部以非阻塞方式展示。
 */
/** 搜索结果分批渲染的批大小：一次挂载上千张卡片会明显掉帧 */
const RESULT_PAGE_SIZE = 60;

export default function HomePage() {
  return (
    <Suspense>
      <HomeContent />
    </Suspense>
  );
}

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { toast } = useToast();
  const urlQuery = searchParams.get('s') || '';
  // 精确订阅所需字段（对齐 live 页的做法）：搜索流式期间逐源写健康度、
  // 打开设置抽屉/历史面板等无关 store 变化，都不应触发首页整树重渲染
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const selectedKeys = useAppStore((s) => s.selectedKeys);
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const sourceHealth = useAppStore((s) => s.sourceHealth);
  const subscriptions = useAppStore((s) => s.subscriptions);
  const [input, setInput] = useState(urlQuery);
  const [detailItem, setDetailItem] = useState<SearchResultItem | null>(null);
  /** 流式搜索中已结算的源（data 就绪前用于增量渲染） */
  const [streamedOutcomes, setStreamedOutcomes] = useState<SourceSearchOutcome[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  // URL 驱动搜索：?s= 变化时回填输入框
  useEffect(() => {
    if (urlQuery) setInput(urlQuery);
  }, [urlQuery]);

  // 源名回显：失败/停用提示里显示友好名称而非裸 key
  const sourceName = (key: string) =>
    customAPIs.find((a) => a.key === key)?.name ??
    envSources.find((a) => a.key === key)?.name ??
    key;

  const selectedSources = useMemo(() => {
    // selectedKeys 可能含历史残留的重复 key：按 key 去重，避免同源重复搜索
    const seen = new Set<string>();
    return selectedKeys
      .map((key) => resolveSource({ customAPIs, envSources }, key))
      .filter((s): s is NonNullable<typeof s> => {
        if (!s || !validateSourceUrl(s.url) || seen.has(s.key)) return false;
        seen.add(s.key);
        return true;
      })
      // 自动停用期内的源不参与搜索（到期自动恢复）
      .filter((s) => !isSourceDisabled({ sourceHealth }, s.key))
      // 所属订阅被整体停用的源同样跳过（无损：各源勾选状态保留，重新启用即恢复）
      .filter((s) => !isInDisabledSubscription({ subscriptions }, s.key));
  }, [customAPIs, envSources, selectedKeys, sourceHealth, subscriptions]);
  const disabledSources = useMemo(
    () => selectedKeys.filter((key) => isSourceDisabled({ sourceHealth }, key)),
    [selectedKeys, sourceHealth]
  );
  // 来自已关闭订阅的源：勾选状态还在，但本次搜索用不到，必须明确告知
  const offSubscriptionSources = useMemo(
    () =>
      selectedKeys.filter(
        (key) => !isSourceDisabled({ sourceHealth }, key) && isInDisabledSubscription({ subscriptions }, key)
      ),
    [selectedKeys, sourceHealth, subscriptions]
  );

  const searchQuery = useQuery({
    queryKey: ['search', urlQuery, selectedKeys, customAPIs, envSources, yellowFilter],
    // 与 runSearch 的截断规则保持一致：顶栏搜索 / 手动构造长链接不会绕过上限
    queryFn: ({ signal }) => {
      setStreamedOutcomes([]);
      return api.search(urlQuery.slice(0, 100), selectedSources, yellowFilter, {
        signal,
        // 逐源结算即更新：结果边搜边渲染，同时滚动健康度
        onSource: (outcome) => {
          setStreamedOutcomes((prev) => [...prev, outcome]);
          for (const ev of useAppStore.getState().recordSourceHealth([outcome])) {
            toast(
              ev.permanent
                ? `「${sourceName(ev.key)}」多次失败，已停止参与搜索，可在设置中恢复`
                : `「${sourceName(ev.key)}」连续超时/失败，已停用 ${formatDisableTtl(ev.ttlMs ?? 0)}`,
              'warning'
            );
          }
        },
      });
    },
    enabled: Boolean(urlQuery) && selectedSources.length > 0,
    // 5 分钟内从播放页返回时直接使用缓存，不重新搜索（服务端另有 60s 结果缓存兜底）
    staleTime: 300_000,
  });

  // 最近搜索改为搜索框下拉（聚焦展开、按输入过滤），不再常驻首屏
  const searchHistory = useSearchHistory(input);

  const runSearch = (q: string) => {
    const query = q.trim().slice(0, 100);
    if (!query) {
      toast('请输入搜索内容', 'info');
      inputRef.current?.focus();
      return;
    }
    if (selectedSources.length === 0) {
      toast('请先在设置中添加并勾选点播源', 'warning');
      return;
    }
    router.push(`/?s=${encodeURIComponent(query)}`, { scroll: false });
    searchHistory.record(query);
  };

  const pickHistory = (text: string) => {
    setInput(text);
    searchHistory.close();
    runSearch(text);
  };

  const isSearching = Boolean(urlQuery) && searchQuery.isFetching && !searchQuery.data;
  // 聚合数据未就绪时，用已结算源的结果增量渲染（健康源不再等坏源超时）
  const streamedList = useMemo(
    () => streamedOutcomes.flatMap((o) => o.list),
    [streamedOutcomes]
  );
  const list = useMemo(
    () => searchQuery.data?.list ?? (isSearching ? streamedList : []),
    [searchQuery.data, isSearching, streamedList]
  );
  // A desktop launch can request one exact match. Shared search URLs never opt into playback.
  const launchRequest = useRef<Promise<string | null> | undefined>(undefined);
  const launchUsed = useRef(false);
  useEffect(() => {
    if (!urlQuery || launchUsed.current || detailItem) return;
    const hit = list.find((item) => item.name === urlQuery);
    if (!hit) return;
    launchRequest.current ??= takeLaunchTitle();
    let active = true;
    launchRequest.current?.then((title) => {
      if (!active || launchUsed.current || title !== urlQuery) return;
      launchUsed.current = true;
      router.push(buildWatchUrl({
        sourceKey: hit.sourceKey, vodId: hit.vodId, title: hit.name, index: 0, sourceUrl: hit.sourceUrl,
      }));
    }).catch(() => {});
    return () => { active = false; };
  }, [list, urlQuery, router, detailItem]);

  const failures =
    searchQuery.data?.failures ??
    streamedOutcomes
      .filter((o) => !o.ok)
      .map((o) => ({ sourceKey: o.sourceKey, error: o.error || '请求失败', timedOut: o.timedOut }));
  // The final and streamed responses may contain the same source/episode more than once.
  const results = useMemo(() => uniqueResults(list), [list]);
  const [visibleCount, setVisibleCount] = useState(RESULT_PAGE_SIZE);
  useEffect(() => setVisibleCount(RESULT_PAGE_SIZE), [urlQuery]);

  return (
    <div className="home-page min-h-screen flex flex-col">
      <Header />

      <main className="relative flex-1 max-w-6xl w-full mx-auto px-4 py-6">
        {/* 独立场景区：让庭院背景在搜索和推荐列表上方完整露出 */}
        {!urlQuery && (
          <header className="home-masthead">
            <div className="home-masthead-brand">
              <h1 className="home-title font-bold font-display text-content">
                Libre<span className="text-crayon-red">TV</span>
              </h1>
              <svg
                aria-hidden
                viewBox="0 0 220 14"
                className="home-underline"
                fill="none"
                stroke="currentColor"
                strokeWidth={5}
                strokeLinecap="round"
              >
                <path d="M4 9c28-5 58-7 88-4 30 3 60 3 88-1 12-2 24-1 36 1" opacity="0.9" />
              </svg>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="welcome-character" src="/icons/icon-192.png" alt="" aria-hidden="true" />
            </div>
          </header>
        )}

        {/* 搜索与推荐属于同一张内容面板，不再悬浮分离 */}
        <div className={cn('home-browse-panel', urlQuery && 'home-browse-results')}>
          <section className="home-search flex flex-col items-center">
            {urlQuery && <h1 className="sr-only">LibreTV 视频搜索</h1>}
            {/* 定位容器比胶囊宽一圈：浮层按它的宽度对齐，接缝处不会与胶囊边框错位 1px */}
            <div ref={searchHistory.containerRef} className="home-search-field relative w-full max-w-2xl">
              <form
                className="w-full"
                onSubmit={(e) => {
                  e.preventDefault();
                  runSearch(input);
                }}
              >
                {/* 输入框与搜索按钮合并为一个胶囊：内部无边框，焦点态由容器统一表达；
                    下拉展开时改为「上圆下直」并隐去底边，与下方浮层拼成同一个面板 */}
                <div
                  className={cn(
                    // 12px 圆角矩形（非胶囊）：收起态与展开态共用同一组上圆角，
                    // 展开时输入框这部分形状完全不发生变化，上下圆角也与下拉保持一致；
                    // 右侧与上下不留内边距，由搜索按钮拉伸填满、与搜索框边缘贴合
                    'home-search-control flex items-stretch min-h-12 pl-4 border',
                    'transition-[background-color,border-color,border-radius] duration-200',
                    searchHistory.visible
                      ? // 展开时：外框（含上圆角）沿用输入框的聚焦样式不变，只把底边改为内部分隔线，
                        // 使输入区在展开状态下仍是边界清晰的独立输入框，而非与列表糊成一片
                        'rounded-t-xl rounded-b-none border-accent border-b-line bg-surface-raised'
                      : 'rounded-xl border-line bg-chip focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/40'
                  )}
                >
                  <input
                    ref={inputRef}
                    className="flex-1 min-w-0 pr-2 bg-transparent text-sm text-content placeholder:text-faint focus:outline-none"
                    placeholder="输入影片名称..."
                    value={input}
                    maxLength={100}
                    onChange={(e) => {
                      setInput(e.target.value);
                      searchHistory.resetActive();
                    }}
                    onFocus={searchHistory.onFocus}
                    onKeyDown={(e) => searchHistory.onKeyDown(e, pickHistory)}
                    role="combobox"
                    aria-label="搜索影片"
                    aria-expanded={searchHistory.visible}
                    aria-controls="home-search-history"
                    aria-autocomplete="list"
                    aria-activedescendant={
                      searchHistory.visible && searchHistory.activeIndex >= 0
                        ? `home-search-history-${searchHistory.activeIndex}`
                        : undefined
                    }
                  />
                  {input && (
                    <button
                      type="button"
                      className="shrink-0 self-center mr-1 p-1.5 rounded-full text-faint hover:text-content hover:bg-hover transition-colors"
                      onClick={() => {
                        setInput('');
                        searchHistory.resetActive();
                        inputRef.current?.focus();
                      }}
                      aria-label="清空"
                    >
                      <Icon name="close" className="w-4 h-4" />
                    </button>
                  )}
                  {/* 主操作按钮：贴合搜索框右端——右侧圆角跟随容器、左侧直角，展开时右下角
                      跟着容器一起改直角；按压改用亮度反馈（缩放会让贴合边缘露出缝隙） */}
                  <button
                    type="submit"
                    className={cn(
                      'btn-primary shrink-0 px-4 font-medium transition-[background-color,filter] active:brightness-90',
                      // 贴合搜索框右端的按钮不带独立阴影/位移反馈（避免与胶囊接缝错位）
                      'shadow-none hover:translate-x-0 hover:translate-y-0 hover:shadow-none active:translate-x-0 active:translate-y-0 active:shadow-none',
                      '!rounded-l-none',
                      searchHistory.visible ? '!rounded-tr-xl !rounded-br-none' : '!rounded-r-xl'
                    )}
                  >
                    <Icon name="search" className="w-4 h-4" />
                    搜索
                  </button>
                </div>
              </form>

              {/* 最近搜索：与输入框无缝拼接；浮层不占文档流，出现/消失不会顶动下方内容 */}
              {searchHistory.visible && (
                <SearchHistoryDropdown
                  id="home-search-history"
                  matches={searchHistory.matches}
                  activeIndex={searchHistory.activeIndex}
                  onPick={pickHistory}
                  onRemove={searchHistory.remove}
                  onClearAll={searchHistory.clearAll}
                />
              )}
            </div>
          </section>

          {/* 搜索结果 */}
          {urlQuery && (
            <section aria-label="搜索结果" className="home-shelf home-result-shelf">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm text-muted">
                  “<span className="text-content">{urlQuery}</span>” 的搜索结果
                  {isSearching ? (
                    <span className="text-faint">
                      （已就绪 {streamedOutcomes.length}/{selectedSources.length} 个源…）
                    </span>
                  ) : (
                    searchQuery.data && (
                      <span className="text-faint">
                        （{results.length} 条结果 · {new Set(results.map(item => item.sourceKey)).size} 个片源{failures.length > 0 && `，${failures.length} 个源失败`}）
                      </span>
                    )
                  )}
                </h2>
              </div>

              {(failures.length + disabledSources.length + offSubscriptionSources.length) > 0 && (
                <details className="search-diagnostics">
                  <summary>
                    {[
                      failures.length ? `${failures.length} 个源未响应` : '',
                      disabledSources.length ? `${disabledSources.length} 个源暂停` : '',
                      offSubscriptionSources.length ? `${offSubscriptionSources.length} 个源随订阅停用` : '',
                    ].filter(Boolean).join(' · ')}　查看详情
                  </summary>
                  {failures.length > 0 && <p>请求失败　{failures.map(f => sourceName(f.sourceKey) + (f.timedOut ? '（超时）' : '')).join('、')}</p>}
                  {disabledSources.length > 0 && <p>暂停搜索　{disabledSources.map(key => sourceName(key)).join('、')}。临时停用到期后自动恢复，长期停用可在设置中恢复。</p>}
                  {offSubscriptionSources.length > 0 && <p>订阅停用　{offSubscriptionSources.map(key => sourceName(key)).join('、')}</p>}
                </details>
              )}

              {selectedSources.length === 0 ? (
                <NoSourceGuide hasSources={customAPIs.length > 0 || envSources.length > 0} />
              ) : results.length > 0 ? (
                <>
                  <div className="search-poster-grid">
                    {results.slice(0, visibleCount).map(item => (
                      <SearchPoster key={JSON.stringify([item.sourceKey, item.vodId])}
                        item={item} sources={selectedSources} onOpen={setDetailItem} />
                    ))}
                  </div>
                  {results.length > visibleCount && (
                    <div className="flex justify-center mt-4">
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() => setVisibleCount((v) => v + RESULT_PAGE_SIZE)}
                      >
                        加载更多（还有 {results.length - visibleCount} 条）
                      </button>
                    </div>
                  )}
                </>
              ) : isSearching ? (
                <ResultsSkeleton />
              ) : (
                <EmptyState
                  icon="search"
                  title="没有找到匹配的结果"
                  description="请尝试其他关键词或更换点播源"
                  className="!py-16"
                />
              )}
            </section>
          )}

          {/* 分类推荐流保留，移除今日推荐大横幅 */}
          {!urlQuery && (
            <RecommendSection
              onPick={(title) => {
                setInput(title);
                runSearch(title);
              }}
            />
          )}
        </div>
      </main>

      <SiteFooter />

      <DetailModal item={detailItem} onClose={() => setDetailItem(null)} />
    </div>
  );
}

function ResultsSkeleton() {
  return <div className="search-poster-grid" aria-label="正在加载搜索结果">
    {Array.from({ length: 6 }, (_, i) => (
      <div key={i} className="space-y-2 animate-pulse">
        <div className="aspect-[2/3] rounded-xl bg-chip" />
        <div className="h-3 w-3/4 rounded bg-chip" />
      </div>
    ))}
  </div>;
}

function NoSourceGuide({ hasSources = false }: { hasSources?: boolean }) {
  return (
    <div className="border border-dashed border-line rounded-xl p-10 text-center max-w-lg mx-auto">
      <h3 className="text-content font-medium mb-2">{hasSources ? '尚未勾选点播源' : '先添加一个点播源'}</h3>
      <p className="text-sm text-muted leading-relaxed">
        {hasSources ? (
          <>点击右上角「设置」，勾选要参与搜索的点播源后重新搜索。</>
        ) : (
          <>
            点击「设置 → 添加点播源」填写 CMS 接口、猫源 JS 或网盘站地址，或通过「数据源订阅」导入 TVBox JSON，勾选后即可开始搜索。
          </>
        )}
      </p>
    </div>
  );
}
