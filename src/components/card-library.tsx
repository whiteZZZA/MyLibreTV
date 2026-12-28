'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useRouter } from 'next/navigation';
import { db, MAX_HISTORY, type FavoriteEntry, type HistoryEntry } from '@/lib/db';
import { buildWatchUrl } from '@/lib/utils';
import { Drawer } from './drawer';
import { SmartImage } from './smart-image';
import { useAppStore } from '@/lib/store';
import { useToast } from './toast';

const titleKey = (title: string) => title.normalize('NFKC').trim().toLowerCase();
type FavoriteInfo = Omit<FavoriteEntry, 'id' | 'timestamp'>;
type Library = { favorites: FavoriteEntry[]; favoriteIds: Set<string>; byTitle: Map<string, HistoryEntry>; byId: Map<string, HistoryEntry> };
const empty: Library = { favorites: [], favoriteIds: new Set(), byTitle: new Map(), byId: new Map() };
const Context = createContext<Library>(empty);

export function CardLibraryProvider({ children }: { children: ReactNode }) {
  const favorites = useLiveQuery(() => db.favorites.orderBy('timestamp').reverse().toArray());
  const history = useLiveQuery(() => db.history.orderBy('timestamp').reverse().limit(MAX_HISTORY).toArray());
  const value = useMemo<Library>(() => {
    const byTitle = new Map<string, HistoryEntry>();
    const byId = new Map<string, HistoryEntry>();
    for (const item of history ?? []) {
      if (!byTitle.has(titleKey(item.title))) byTitle.set(titleKey(item.title), item);
      byId.set(item.id, item);
    }
    return { favorites: favorites ?? [], favoriteIds: new Set((favorites ?? []).map((item) => item.id)), byTitle, byId };
  }, [favorites, history]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useCardLibrary(title: string, sourceIds?: string[]) {
  const library = useContext(Context);
  const id = titleKey(title);
  const history = sourceIds
    ? sourceIds.map((key) => library.byId.get(key)).filter((item): item is HistoryEntry => !!item).sort((a, b) => b.timestamp - a.timestamp)[0]
    : library.byTitle.get(id);
  return { saved: library.favoriteIds.has(id), history };
}

export function watchHistoryUrl(item: HistoryEntry) {
  return buildWatchUrl({ sourceKey: item.sourceKey, vodId: item.vodId, index: item.episodeIndex, sourceUrl: item.sourceUrl, title: item.title });
}

export function HeartIcon({ filled = false }: { filled?: boolean }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20.8 8.6c0 4.3-8.8 9.9-8.8 9.9S3.2 12.9 3.2 8.6a4.7 4.7 0 0 1 8.8-2.3 4.7 4.7 0 0 1 8.8 2.3Z" /></svg>;
}

export function FavoriteButton({ info, className = '' }: { info: FavoriteInfo; className?: string }) {
  const { saved } = useCardLibrary(info.title);
  const { toast } = useToast();
  return <button type="button" className={`card-favorite ${className} ${saved ? 'is-saved' : ''}`} aria-pressed={saved} aria-label={`${saved ? '取消收藏' : '收藏'} ${info.title}`} title={saved ? '取消收藏' : '收藏'} onClick={async (event) => {
    event.stopPropagation();
    try {
      const id = titleKey(info.title);
      const nowSaved = await db.transaction('rw', db.favorites, async () => {
        if (await db.favorites.get(id)) { await db.favorites.delete(id); return false; }
        await db.favorites.put({ ...info, id, timestamp: Date.now() }); return true;
      });
      toast(nowSaved ? '已添加到我的收藏' : '已取消收藏', 'success');
    } catch { toast('收藏保存失败，请重试', 'error'); }
  }}><HeartIcon filled={saved} /></button>;
}

export function CardProgress({ history }: { history?: HistoryEntry }) {
  if (!history || !Number.isFinite(history.duration) || !Number.isFinite(history.playbackPosition) || history.duration <= 0 || history.playbackPosition <= 0) return null;
  const percent = Math.max(0, Math.min(100, Math.round(history.playbackPosition / history.duration * 100)));
  return <div className="card-watch-progress" role="progressbar" aria-label={`第 ${history.episodeIndex + 1} 集观看进度`} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} title={`第 ${history.episodeIndex + 1} 集 · 已看 ${percent}%`}><span style={{ width: `${percent}%` }} /></div>;
}

export function FavoritesPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { favorites, byTitle } = useContext(Context);
  const router = useRouter();
  const mode = useAppStore((s) => s.imageProxyMode);
  const proxy = useAppStore((s) => s.customImageProxy);
  return <Drawer open={open} onClose={onClose} title="我的收藏" width="max-w-lg">
    {favorites.length === 0 ? <div className="py-16 text-center text-muted text-sm">还没有收藏影片，点击影片上的爱心即可收藏。</div> :
      <ul className="space-y-2">{favorites.map((item) => {
        const history = byTitle.get(item.id);
        return <li key={item.id} className="flex items-center gap-3 rounded-xl border border-line bg-chip p-2.5">
          <div className="w-12 aspect-[2/3] shrink-0 overflow-hidden rounded-lg bg-surface"><SmartImage url={item.cover} alt="" mode={mode} customProxy={proxy} className="w-full h-full object-cover" /></div>
          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { onClose(); router.push(history ? watchHistoryUrl(history) : `/?s=${encodeURIComponent(item.title)}`); }}>
            <div className="font-medium text-content truncate">{item.title}</div><div className="text-xs text-muted mt-1">{history ? '继续观看' : '查找片源'}{item.rating ? ` · ★ ${item.rating}` : ''}{item.year ? ` · ${item.year}` : ''}</div>
          </button>
          <FavoriteButton info={item} />
        </li>;
      })}</ul>}
  </Drawer>;
}
