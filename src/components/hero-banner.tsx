'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { SmartImage } from './smart-image';

/**
 * 首页 Hero 大横幅（参考 Disney+ 结构、蜡笔小新皮肤）：
 * 从豆瓣热门电影里挑评分最高且有封面的一部作为今日推荐。
 * 纯展示组件：点击播放复用首页的 onPick（与豆瓣卡片同样的搜索路径），不改任何业务逻辑。
 * 数据不可用时整体隐藏，不占布局、不影响下方推荐区。
 */
export function HeroBanner({ onPick }: { onPick: (title: string) => void }) {
  const doubanEnabled = useAppStore((s) => s.doubanEnabled);
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);

  const query = useQuery({
    queryKey: ['hero-banner', 'movie', '热门'],
    queryFn: ({ signal }) => api.douban('movie', '热门', 0, 25, signal),
    enabled: doubanEnabled,
    staleTime: 300_000,
  });

  const hero = useMemo(() => {
    const items = (query.data?.items ?? []).filter((i) => i.cover);
    if (items.length === 0) return null;
    // 优先评分最高的；全部无评分时取第一个
    const rated = items.filter((i) => i.rating);
    const pool = rated.length > 0 ? rated : items;
    return pool.reduce((best, item) => (Number(item.rating) > Number(best.rating ?? 0) ? item : best));
  }, [query.data]);

  if (!doubanEnabled || query.isLoading || !hero) return null;

  return (
    <section
      aria-label="今日推荐"
      className="featured-banner relative mb-5 rounded-[24px] overflow-hidden animate-pop-in"
      
    >
      {/* 背景：封面大图 + 压暗渐层，保证左侧文字对比度 */}
      <div className="absolute inset-0 bg-chip">
        <SmartImage
          url={hero.cover}
          mode={imageProxyMode}
          customProxy={customImageProxy}
          alt=""
          className="featured-cover w-full h-full object-cover object-center"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-black/75 via-black/45 to-black/10" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent" />
      </div>

      {/* 内容层 */}
      <div className="relative flex flex-col justify-end min-h-[190px] sm:min-h-[225px] p-5 sm:p-8 max-w-2xl">
        {/* 手绘贴纸标签：微微旋转 */}
        <span
          className="inline-flex items-center gap-1 self-start px-2.5 py-1 text-xs font-semibold rounded-full bg-crayon text-on-crayon border-2 border-outline shadow-[2px_2px_0_rgba(0,0,0,0.4)] -rotate-3 mb-3"
        >
          {/* 小黄花涂鸦 */}
          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            {[0, 60, 120, 180, 240, 300].map((deg) => (
              <ellipse key={deg} cx="12" cy="7" rx="2.6" ry="4.2" transform={`rotate(${deg} 12 12)`} />
            ))}
          </svg>
          今日推荐
        </span>

        <h2 className="font-display text-3xl sm:text-4xl font-bold text-white leading-tight drop-shadow-md">
          {hero.title}
        </h2>

        {hero.rating && (
          <div className="flex items-center gap-1.5 mt-2">
            <CrayonStars rating={Number(hero.rating)} />
            <span className="text-sm font-semibold text-white/95 tabular-nums">{hero.rating}</span>
            <span className="text-xs text-white/70">豆瓣评分</span>
          </div>
        )}

        {/* 动感超人红色大按钮：蜡笔描边 + 按压下沉反馈 */}
        <button
          type="button"
          onClick={() => onPick(hero.title)}
          className="mt-4 inline-flex items-center gap-2 self-start px-6 py-2.5 rounded-full font-semibold text-white text-base bg-crayon-red transition-all duration-200 ease-pop hover:scale-105 active:translate-y-0.5 active:shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          style={{
            border: '2.5px solid rgb(var(--c-outline))',
            boxShadow: '4px 4px 0 rgba(0,0,0,0.45)',
          }}
        >
          <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <path d="M8 5v14l11-7z" />
          </svg>
          立即观看
        </button>
      </div>
    </section>
  );
}

/** 蜡笔星星：5 颗手绘星按评分比例填充 */
function CrayonStars({ rating }: { rating: number }) {
  // 豆瓣 10 分制 → 5 星
  const filled = Math.round(rating / 2);
  return (
    <span className="flex items-center gap-0.5" aria-hidden>
      {Array.from({ length: 5 }).map((_, i) => (
        <svg
          key={i}
          className="w-4 h-4"
          viewBox="0 0 24 24"
          fill={i < filled ? '#FFE03D' : 'rgba(255,255,255,0.25)'}
          stroke="rgba(0,0,0,0.35)"
          strokeWidth={1.5}
          strokeLinejoin="round"
        >
          <path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z" />
        </svg>
      ))}
    </span>
  );
}
