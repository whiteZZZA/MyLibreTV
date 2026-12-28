'use client';

import { useEffect, useState } from 'react';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { useAppStore } from '@/lib/store';
import { useRouter } from 'next/navigation';
import { buildWatchUrl } from '@/lib/utils';
import { CardProgress, FavoriteButton, useCardLibrary, watchHistoryUrl } from './card-library';
import { qualityKey } from '@/lib/quality';
import { compactRemarks } from '@/lib/remarks';
import { SmartImage } from './smart-image';
import { QualityBadge } from './quality-badge';
import { useQualityProbe } from './use-quality-probe';
import { useInView } from './use-in-view';

export function SearchPoster({ item, sources, onOpen }: {
  item: SearchResultItem;
  sources: SourceConfig[];
  onOpen: (item: SearchResultItem) => void;
}) {
  const mode = useAppStore(s => s.imageProxyMode);
  const proxy = useAppStore(s => s.customImageProxy);
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [item.pic, mode, proxy]);
  const { history } = useCardLibrary(item.name, [`${item.sourceKey}_${item.vodId}`]);
  const cloud = item.cloud || item.kind === 'pan';
  const cms = !cloud && item.kind !== 'catvod';
  const { ref, inView } = useInView<HTMLElement>(cms);
  const { qualities, probing, probeQueued, retry } = useQualityProbe(sources);
  const key = qualityKey(item.sourceKey, item.vodId);
  useEffect(() => {
    if (cms && inView) probeQueued([item]);
  }, [cms, inView, item, probeQueued]);

  const play = () => {
    if (cloud) return onOpen(item);
    router.push(history ? watchHistoryUrl(history) : buildWatchUrl({
      sourceKey: item.sourceKey, vodId: item.vodId, sourceUrl: item.sourceUrl, title: item.name, index: 0,
    }));
  };
  const action = cloud ? '查看资源' : history ? '继续观看' : '立即播放';
  const title = `${item.name} · ${item.sourceName}`;
  const remark = compactRemarks(item.remarks) || item.year || item.typeName;

  return (
    <article ref={ref} className="search-poster">
      <div className="search-art">
        <button type="button" className="search-cover" onClick={() => onOpen(item)} aria-label={`查看详情 ${title}`}>
          {item.pic && !failed ? (
            <SmartImage url={item.pic} mode={mode} customProxy={proxy} alt="" className="h-full w-full object-cover" onExhausted={() => setFailed(true)} />
          ) : <span className="search-missing"><span>▸</span>{item.name}</span>}
          <span className="search-origin" title={item.sourceName}>{item.sourceName}</span>
          <span className="search-meta">
            <span className="truncate" title={item.remarks}>{item.isAdult && '18+ '}{remark}</span>
            <span className="search-kind" data-cloud={cloud || undefined}>{cloud ? '网盘' : cms ? '直连' : '猫源'}</span>
          </span>
        </button>
        <div className="search-tools">
          <button type="button" className="card-play" onClick={play} aria-label={`${action} ${title}`}>
            {cloud ? '查看' : history ? '续播' : '▶ 播放'}
          </button>
          <FavoriteButton className="poster-favorite" info={{ title: item.name, cover: item.pic, year: item.year }} />
        </div>
        <CardProgress history={history} />
      </div>
      <div className="search-caption">
        <button type="button" title={title} onClick={() => onOpen(item)}>{item.name}</button>
        {cms && <QualityBadge entry={qualities[key]} loading={probing[key]} onRetry={() => retry([item])} className="!text-[10px]" />}
      </div>
    </article>
  );
}

/** Recommendation card: no speculative metadata requests during catalogue browsing. */
export function DoubanCard({ item, onClick }: { item: { title: string; cover: string; rating?: string; isTv?: boolean }; onClick: () => void }) {
  const router = useRouter();
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [imgFailed, setImgFailed] = useState(false);
  const { history, saved } = useCardLibrary(item.title);
  useEffect(() => setImgFailed(false), [item.cover]);
  const quickPlay = () => history ? router.push(watchHistoryUrl(history)) : onClick();
  return (
    <article className="card movie-card recommendation-card">
      <button className="recommendation-main" type="button" onClick={onClick} aria-label={`搜索 ${item.title}`}>
        <div className="recommendation-poster aspect-[2/3]">
          {item.cover && !imgFailed ? (
            <SmartImage url={item.cover} mode={imageProxyMode} customProxy={customImageProxy} alt={item.title}
              className="w-full h-full object-cover" onExhausted={() => setImgFailed(true)} />
          ) : <div className="w-full h-full flex items-center justify-center bg-chip text-faint">暂无海报</div>}
          {item.rating && <span className="sticker absolute top-1.5 right-1.5 text-[11px] rotate-3 bg-crayon text-on-crayon">★ {item.rating}</span>}
          <div className="recommendation-preview" aria-hidden="true">
            <p className="preview-title">{item.title}</p>
            <p className="preview-meta">{item.isTv === true ? '剧集' : item.isTv === false ? '电影' : '影视'}{item.rating ? ` · ★ ${item.rating}` : ''}</p>
            {history && <p className="preview-meta">上次观看 · 第 {history.episodeIndex + 1} 集</p>}
          </div>
          <CardProgress history={history} />
        </div>
        <div className="recommendation-caption" title={item.title}>{item.title}</div>
      </button>
      <div className="recommendation-actions">
        <button type="button" className="card-play" aria-label={`${history ? '继续观看' : '查找片源'} ${item.title}`} onClick={quickPlay}><span aria-hidden="true">▶</span> {history ? '续播' : '找片源'}</button>
        <FavoriteButton className="poster-favorite" info={{ title: item.title, cover: item.cover, rating: item.rating }} />
      </div>
      {saved && <span className="saved-indicator" aria-hidden="true">♥</span>}
    </article>
  );
}
