'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/client-api';
import { driveIds, driveNames, parseShare, type CloudEntry, type Drive, type Listing } from '@/lib/drives';
import { buildWatchUrl, cn } from '@/lib/utils';
import { copyToClipboard } from '@/lib/clipboard';
import { Spinner } from './states';

function message(e: unknown) {
  return e instanceof Error ? e.message : '网盘请求失败，请稍后再试。';
}

function Account({
  drive,
  connected,
  onChange,
}: {
  drive: Drive;
  connected: boolean;
  onChange: (accounts: Drive[]) => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [current, setCurrent] = useState<{ qr: string; challenge: string }>();
  const [scanned, setScanned] = useState(false);
  const [session, setSession] = useState('');
  const [manual, setManual] = useState(false);
  const [remember, setRemember] = useState(true);
  const name = driveNames[drive];

  useEffect(() => {
    if (!current) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const reply = await api.drive(drive, 'poll', { challenge: current!.challenge, remember }, controller.signal);
        if (controller.signal.aborted) return;
        if (reply.connected.includes(drive)) {
          setCurrent(undefined);
          onChange(reply.connected);
        } else {
          setScanned(!!reply.scanned);
          timer = setTimeout(check, 2300);
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          setCurrent(undefined);
          setError(message(e));
        }
      }
    }
    timer = setTimeout(check, 1800);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [current, drive, onChange, remember]);

  async function act(action: 'logout' | 'qr' | 'uc') {
    setBusy(true);
    setError('');
    setScanned(false);
    setCurrent(undefined);
    try {
      const reply = await api.drive(drive, action, action === 'uc' ? { session, remember } : {});
      if (reply.qr && reply.challenge) setCurrent({ qr: reply.qr, challenge: reply.challenge });
      onChange(reply.connected);
      setManual(false);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
      setSession('');
    }
  }
  return (
    <div className="rounded-xl bg-chip p-3 space-y-2">
      <div className="flex items-center gap-2">
        <span className="font-semibold text-sm flex-1">
          {name}
          {drive !== 'baidu' ? '网盘' : ''}
        </span>
        {connected && <span className="text-xs text-emerald-600">已登录</span>}
        <button
          className="btn-ghost btn-sm"
          type="button"
          disabled={busy}
          onClick={() => {
            if (connected) void act('logout');
            else if (drive === 'uc') {
              setManual(!manual);
              setSession('');
              setError('');
            } else if (current) {
              setCurrent(undefined);
              void api.drive(drive, 'cancel', { challenge: current.challenge }).catch(() => {});
            } else void act('qr');
          }}
        >
          {busy
            ? '处理中…'
            : connected
              ? '退出登录'
              : manual || current
                ? '取消'
                : drive === 'uc'
                  ? '连接账号'
                  : '扫码登录'}
        </button>
      </div>
      {!connected && (
        <label className="inline-flex items-center gap-1.5 text-xs text-muted">
          <input type="checkbox" checked={remember} disabled={busy || !!current}
            onChange={(event) => setRemember(event.target.checked)} />
          记住此设备
        </label>
      )}
      {current && (
        <div className="text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={current.qr}
            alt={name + '登录二维码'}
            width={204}
            height={204}
            className="mx-auto rounded-xl bg-white p-2"
          />
          <p className="text-xs mt-2">
            {scanned ? '已扫码，请在手机上确认登录' : `请使用${name} App 扫码，在手机上确认登录`}
          </p>
        </div>
      )}
      {manual && (
        <div className="space-y-2">
          <p className="text-xs text-muted">
            仅限本机使用本人的 UC 网盘网页会话。不要输入密码，也不要把 Cookie 发送给他人。
          </p>
          <input
            className="input w-full"
            autoComplete="off"
            type="password"
            aria-label="UC 会话 Cookie"
            maxLength={8192}
            placeholder="UC 网盘会话 Cookie"
            value={session}
            onChange={(e) => setSession(e.target.value)}
          />
          <button
            className="btn-primary btn-sm"
            type="button"
            disabled={!session.trim() || busy}
            onClick={() => void act('uc')}
          >
            验证并登录
          </button>
        </div>
      )}
      {error && (
        <p className="text-xs text-red-500" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function sizeText(n: number) {
  if (!(n > 0)) return '';
  return n >= 2 ** 30 ? (n / 2 ** 30).toFixed(2) + ' GB' : (n / 2 ** 20).toFixed(1) + ' MB';
}

/** 文件名 → 展示名：去掉视频扩展名，让集数平铺更干净 */
function episodeLabel(name: string) {
  return name.replace(/\.(?:mkv|mp4|m4v|avi|mov|ts|m2ts|flv|wmv|webm|rmvb|mpg|mpeg)$/i, '') || name;
}

/** 平铺集数：递归展开分享目录后的一个视频 */
interface Episode {
  id: string;
  name: string;
  size: number;
}

/** 自动展开的保护上限：避免失控分享打爆网盘接口 */
const MAX_DEPTH = 4;
const MAX_VIDEOS = 500;
const MAX_DIRS = 60;
const MAX_PAGES_PER_DIR = 12;
/** 平铺网格每页（区间）集数，与播放页参考样式一致 */
const EPISODES_PER_PAGE = 20;

interface DriveState {
  status: 'loading' | 'ready' | 'manual' | 'error';
  videos: Episode[];
  error?: string;
  progress?: string;
}

interface ShareTarget {
  url: string;
  provider: Drive;
  label: string;
}

function buildTargets(shares: { url: string; pwd?: string }[]): ShareTarget[] {
  const seen = new Map<Drive, number>();
  return shares.flatMap(({ url }) => {
    const share = parseShare(url);
    if (!share) return [];
    const index = seen.get(share.provider) ?? 0;
    seen.set(share.provider, index + 1);
    return [{ url, provider: share.provider, label: driveNames[share.provider] + (index ? ` ${index + 1}` : '') }];
  });
}

/**
 * 网盘分享选择器（重构版）：
 * - 顶部网盘标签页，点选即自动读取；
 * - 自动递归展开子文件夹，把全部集数平铺成网格，不再逐层「打开」；
 * - 集数按 20 个一组分页（1-20 / 21-40 …），卡片入场带蜡笔弹跳动画；
 * - 展开结果为空或接口异常时回退到手动目录浏览。
 */
export function ShareDriveBrowser({ shares, managed }: { shares: { url: string; pwd?: string }[]; managed?: Drive[] }) {
  const router = useRouter();
  const targets = useMemo(() => buildTargets(shares), [shares]);
  const [active, setActive] = useState(0);
  const [states, setStates] = useState<Record<string, DriveState>>({});
  const [pwds, setPwds] = useState<Record<string, string>>(() =>
    Object.fromEntries(shares.map((s) => [s.url, s.pwd || ''])),
  );
  const [accounts, setAccounts] = useState<Drive[]>();
  const [page, setPage] = useState(0);
  const [busyId, setBusyId] = useState('');
  const [stack, setStack] = useState<{ name: string; listing: Listing }[]>([]);
  // 展开请求的代次：切标签 / 修改提取码 / 卸载后丢弃旧结果
  const runToken = useRef(0);
  const target = targets[active];
  const drive = target?.provider;
  const connected = drive ? (managed || accounts)?.includes(drive) : false;
  const state = target ? states[target.url] : undefined;
  const pwd = target ? (pwds[target.url] ?? '') : '';

  // 未托管账号时按当前标签查询登录状态（详情弹窗场景）
  useEffect(() => {
    if (!drive || managed) return;
    const controller = new AbortController();
    api
      .drive(drive, 'status', {}, controller.signal)
      .then((s) => {
        if (!controller.signal.aborted) setAccounts(s.connected);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAccounts([]);
      });
    return () => controller.abort();
  }, [drive, managed]);

  // 切换标签回到第一页
  useEffect(() => {
    setPage(0);
    setStack([]);
  }, [active]);

  // 选中已登录网盘后自动展开全部集数
  useEffect(() => {
    if (!target || !connected || states[target.url]) return;
    void expand(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.url, connected]);

  function patchState(url: string, patch: Partial<DriveState>) {
    setStates((prev) => ({ ...prev, [url]: { ...(prev[url] ?? { status: 'loading', videos: [] }), ...patch } as DriveState }));
  }

  async function expand(t: ShareTarget) {
    const token = ++runToken.current;
    const alive = () => runToken.current === token;
    patchState(t.url, { status: 'loading', videos: [], error: undefined, progress: '正在读取分享目录…' });
    const videos: Episode[] = [];
    const queue: { dir: string; depth: number; name: string }[] = [{ dir: '', depth: 0, name: '分享目录' }];
    let dirs = 0;
    const collect = (listing: Listing, depth: number) => {
      for (const entry of listing.entries) {
        if (entry.folder) {
          if (depth < MAX_DEPTH && dirs + queue.length < MAX_DIRS) {
            queue.push({ dir: entry.id, depth: depth + 1, name: entry.name });
          }
        } else if (videos.length < MAX_VIDEOS) {
          videos.push({ id: entry.id, name: entry.name, size: entry.size });
        }
      }
    };
    try {
      while (queue.length && videos.length < MAX_VIDEOS && dirs < MAX_DIRS) {
        const job = queue.shift()!;
        dirs += 1;
        if (!alive()) return;
        patchState(t.url, {
          progress:
            queue.length || dirs > 1
              ? `正在展开「${job.name}」… 已找到 ${videos.length} 集`
              : `正在读取「${job.name}」…`,
        });
        let listing = (await api.drive(t.provider, 'list', { url: t.url, pwd, directory: job.dir, page: 1 })).listing;
        if (!listing) throw new Error('读取目录失败，请重试。');
        collect(listing, job.depth);
        let pageNo = 1;
        while (listing.more && pageNo < MAX_PAGES_PER_DIR && videos.length < MAX_VIDEOS) {
          pageNo += 1;
          listing = (await api.drive(t.provider, 'list', { url: t.url, pwd, directory: job.dir, page: pageNo })).listing!;
          collect(listing, job.depth);
        }
      }
      if (!alive()) return;
      if (!videos.length) {
        patchState(t.url, { status: 'manual', videos: [], progress: undefined });
        void openManualRoot(t);
        return;
      }
      videos.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
      patchState(t.url, { status: 'ready', videos, progress: undefined });
    } catch (e) {
      if (!alive()) return;
      patchState(t.url, { status: 'error', videos: [], error: message(e), progress: undefined });
    }
  }

  async function openManualRoot(t: ShareTarget) {
    try {
      const data = await api.drive(t.provider, 'list', { url: t.url, pwd, directory: '', page: 1 });
      if (data.listing) setStack([{ name: '分享目录', listing: data.listing }]);
    } catch (e) {
      patchState(t.url, { status: 'error', error: message(e) });
    }
  }

  function reload() {
    if (!target) return;
    runToken.current += 1;
    setStates((prev) => {
      const next = { ...prev };
      delete next[target.url];
      return next;
    });
  }

  async function play(entry: { id: string; name: string }) {
    if (!drive) return;
    setBusyId(entry.id);
    try {
      // 平铺列表里的点击：把整组集数带给播放页，支持上下集/自动连播；
      // id 参数固定为第 1 集（稳定的历史/进度 key），实际播放集由 index 决定。
      const flat = state?.status === 'ready' ? state.videos : undefined;
      const list = flat && flat.length > 1 && flat.some((v) => v.id === entry.id)
        ? flat.slice(0, 150)
        : undefined;
      // 预热转存（幂等）：点击反馈「转存中」后直接进播放页
      await api.drive(drive, 'save', { id: entry.id });
      router.push(
        buildWatchUrl({
          sourceKey: 'drive-' + drive,
          vodId: list ? list[0].id : entry.id,
          index: list ? list.findIndex((v) => v.id === entry.id) : 0,
          title: entry.name,
          eps: list?.map((v) => v.id),
        }),
      );
    } catch (e) {
      setBusyId('');
      if (target) patchState(target.url, { error: message(e) });
    }
  }

  async function browse(directory = '', name = '分享目录', pageNo = 1, replace = false) {
    if (!drive || !target) return;
    try {
      const data = await api.drive(drive, 'list', { url: target.url, pwd, directory, page: pageNo });
      const listing = data.listing;
      if (listing) {
        setStack((prev) => [...(replace ? prev.slice(0, -1) : prev), { name, listing }]);
      }
    } catch (e) {
      if (target) patchState(target.url, { error: message(e) });
    }
  }

  if (!target) return <p className="text-xs text-muted">该链接请在网盘官网打开。</p>;
  const top = stack.at(-1);
  const videos = state?.videos ?? [];
  const pages = Math.max(1, Math.ceil(videos.length / EPISODES_PER_PAGE));
  // 刷新后集数变少时避免停留越界页
  const currentPage = Math.min(page, pages - 1);
  const pageItems = videos.slice(currentPage * EPISODES_PER_PAGE, (currentPage + 1) * EPISODES_PER_PAGE);
  const showPwdRow = state?.status === 'error' || state?.status === 'manual';

  return (
    <div className="rounded-2xl border-2 border-outline bg-card p-3 space-y-3 text-content text-sm animate-slide-up">
      {/* 网盘标签页 */}
      {targets.length > 1 && (
        <div className="flex flex-wrap gap-1.5 animate-fade-in" role="tablist" aria-label="选择网盘">
          {targets.map((t, index) => {
            const cached = states[t.url];
            const count = cached?.status === 'ready' ? cached.videos.length : undefined;
            return (
              <button
                key={t.url}
                type="button"
                role="tab"
                aria-selected={active === index}
                disabled={!!busyId}
                onClick={() => setActive(index)}
                className={cn(
                  'btn btn-sm rounded-full font-medium transition-all duration-200 ease-pop',
                  active === index
                    ? 'bg-crayon text-on-crayon border-2 border-outline shadow-[2px_2px_0_rgb(var(--c-shadow))] -rotate-1'
                    : 'bg-chip text-muted border-2 border-outline/40 hover:text-content hover:border-outline',
                )}
              >
                {t.label}
                {count !== undefined && <span className="opacity-70">· {count}集</span>}
                {cached?.status === 'loading' && <Spinner size="sm" />}
              </button>
            );
          })}
        </div>
      )}

      {!connected && (
        managed
          ? <p className="text-muted text-xs">请先在上方登录{driveNames[drive!]}账号，登录后自动读取集数。</p>
          : <Account drive={drive!} connected={false} onChange={setAccounts} />
      )}

      {connected && (
        <>
          {/* 面板头部：来源 + 工具 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted">
              <span className="font-semibold text-content">{target.label}</span>
              {state?.status === 'ready' && ` · 共 ${videos.length} 集 · 点击即转存播放`}
              {state?.status === 'loading' && ' · 正在读取'}
              {state?.status === 'manual' && ' · 手动目录浏览'}
            </p>
            <div className="flex items-center gap-1.5">
              {state?.status === 'ready' && videos.length > 0 && (
                <button type="button" className="btn-ghost btn-sm" onClick={() => {
                  runToken.current += 1;
                  patchState(target.url, { status: 'manual' });
                  void openManualRoot(target);
                }}>
                  目录浏览
                </button>
              )}
              {state?.status === 'manual' && videos.length > 0 && (
                <button type="button" className="btn-ghost btn-sm" onClick={() => patchState(target.url, { status: 'ready' })}>
                  平铺列表
                </button>
              )}
              <button
                type="button"
                className="btn-ghost btn-sm"
                title={target.url}
                onClick={() => void copyToClipboard(target.url)}
              >
                复制链接
              </button>
              <button type="button" className="btn-ghost btn-sm" disabled={state?.status === 'loading'} onClick={reload}>
                刷新
              </button>
            </div>
          </div>

          {showPwdRow && (
            <div className="flex gap-2 animate-fade-in">
              <input
                className="input flex-1 min-w-0"
                aria-label="分享提取码"
                placeholder="提取码（可选）"
                value={pwd}
                maxLength={32}
                onChange={(e) => setPwds((prev) => ({ ...prev, [target.url]: e.target.value }))}
                onKeyDown={(e) => e.key === 'Enter' && reload()}
              />
              <button type="button" className="btn-primary btn-sm" onClick={reload}>
                重新读取
              </button>
            </div>
          )}

          {/* 加载中：骨架屏 + 展开进度 */}
          {state?.status === 'loading' && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="crayon-skeleton h-14 rounded-2xl" style={{ animationDelay: `${i * 60}ms` }} />
                ))}
              </div>
              <p className="text-xs text-faint animate-fade-in">{state.progress ?? '正在读取…'}</p>
            </div>
          )}

          {/* 平铺集数网格 */}
          {state?.status === 'ready' && videos.length > 0 && (
            <div className="space-y-2.5">
              {pages > 1 && (
                <div className="flex flex-wrap gap-1.5" aria-label="集数区间">
                  {Array.from({ length: pages }, (_, p) => {
                    const start = p * EPISODES_PER_PAGE + 1;
                    const end = Math.min((p + 1) * EPISODES_PER_PAGE, videos.length);
                    return (
                      <button
                        key={p}
                        type="button"
                        aria-pressed={currentPage === p}
                        onClick={() => setPage(p)}
                        className={cn(
                          'btn btn-sm rounded-full font-display text-xs',
                          currentPage === p
                            ? 'bg-crayon text-on-crayon border-2 border-outline shadow-[2px_2px_0_rgb(var(--c-shadow))]'
                            : 'bg-chip text-muted border-2 border-outline/40 hover:text-content',
                        )}
                      >
                        {start}-{end}
                      </button>
                    );
                  })}
                </div>
              )}
              <div
                key={`${target.url}-${currentPage}`}
                className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[46vh] overflow-y-auto scrollbar-thin pr-1"
              >
                {pageItems.map((episode, index) => {
                  const globalIndex = currentPage * EPISODES_PER_PAGE + index;
                  return (
                    <button
                      key={episode.id}
                      type="button"
                      disabled={!!busyId}
                      title={episode.name}
                      onClick={() => void play(episode)}
                      className={cn(
                        'group flex items-center gap-3 w-full text-left rounded-2xl px-3.5 py-2.5',
                        'border-2 border-outline/50 bg-chip/60 transition-all duration-200 ease-pop',
                        'hover:border-crayon hover:bg-card hover:-translate-y-0.5',
                        'hover:shadow-[3px_3px_0_rgb(var(--c-shadow))] disabled:opacity-60',
                        'animate-pop-in',
                      )}
                      style={{ animationDelay: `${Math.min(index, 12) * 35}ms` }}
                    >
                      <span className="shrink-0 w-7 h-7 rounded-full bg-card border-2 border-outline/40 grid place-items-center text-xs font-display text-muted group-hover:bg-crayon group-hover:text-on-crayon group-hover:border-outline transition-colors">
                        {globalIndex + 1}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{episodeLabel(episode.name)}</span>
                        <span className="block text-xs text-faint">{sizeText(episode.size) || '视频'}</span>
                      </span>
                      {busyId === episode.id ? (
                        <span className="shrink-0 inline-flex items-center gap-1 text-xs text-muted">
                          <Spinner size="sm" /> 转存中
                        </span>
                      ) : (
                        <span
                          className={cn(
                            'shrink-0 w-8 h-8 rounded-full bg-crayon text-on-crayon border-2 border-outline',
                            'grid place-items-center shadow-[2px_2px_0_rgb(var(--c-shadow))]',
                            'translate-x-1 opacity-0 group-hover:translate-x-0 group-hover:opacity-100',
                            'transition-all duration-200 ease-pop sm:opacity-100 sm:translate-x-0',
                          )}
                          aria-hidden
                        >
                          ▶
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-faint">
                仅将所选视频保存到你的 /LibreTV 目录。重复播放会复用文件，已转存文件由你自行管理。
              </p>
            </div>
          )}

          {/* 手动目录浏览（自动展开为空 / 用户主动切换） */}
          {state?.status === 'manual' && (
            <div className="space-y-2 animate-fade-in">
              <div className="flex items-center gap-2">
                <button
                  className="btn-ghost btn-sm"
                  type="button"
                  onClick={() => setStack((s) => s.slice(0, -1))}
                >
                  {stack.length > 1 ? '上一级' : '刷新'}
                </button>
                <span className="truncate font-medium">{top?.name ?? '分享目录'}</span>
              </div>
              <div className="max-h-60 overflow-y-auto divide-y divide-line scrollbar-thin">
                {!top?.listing.entries.length && (
                  <p className="text-xs text-muted py-2">本页没有可播放的视频或文件夹。</p>
                )}
                {top?.listing.entries.map((entry: CloudEntry) => (
                  <div key={entry.id} className="flex items-center gap-2 py-2">
                    <div className="min-w-0 flex-1">
                      <p title={entry.name} className="truncate">
                        {entry.name}
                      </p>
                      <span className="text-xs text-faint">{entry.folder ? '文件夹' : sizeText(entry.size)}</span>
                    </div>
                    <button
                      type="button"
                      className={entry.folder ? 'btn-ghost btn-sm' : 'btn-primary btn-sm'}
                      disabled={!!busyId}
                      onClick={() => (entry.folder ? void browse(entry.id, entry.name) : void play(entry))}
                    >
                      {entry.folder ? '打开 ›' : busyId === entry.id ? '转存中…' : '转存并播放'}
                    </button>
                  </div>
                ))}
              </div>
              {top && (top.listing.more || top.listing.page > 1) && (
                <div className="flex items-center justify-between">
                  {[-1, 1].map((delta) => (
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      key={delta}
                      disabled={!!busyId || (delta < 0 ? top.listing.page === 1 : !top.listing.more)}
                      onClick={() => void browse(top.listing.directory, top.name, top.listing.page + delta, true)}
                    >
                      {delta < 0 ? '上一页' : '下一页'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {state?.error && (
            <p className="text-xs text-red-500 animate-fade-in" role="alert">
              {state.error}
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function DrivePanel() {
  const [accounts, setAccounts] = useState<Drive[]>();
  const [error, setError] = useState('');
  const [input, setInput] = useState('');
  const [url, setUrl] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    api
      .drive('quark', 'status', {}, controller.signal)
      .then((s) => {
        if (controller.signal.aborted) return;
        setAccounts(s.connected);
        setError(s.warning || '');
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setAccounts([]);
          setError(message(e));
        }
      });
    return () => controller.abort();
  }, []);
  return (
    <div className="space-y-3">
      <h3 className="font-semibold text-sm">网盘账号</h3>
      <p className="text-xs text-muted leading-relaxed">
        勾选后加密保存，重启自动恢复。连续一年未使用或网盘授权失效后需重新登录。共用设备请取消勾选，使用后退出。
      </p>
      {error && (
        <p role="alert" className="text-xs text-red-500">
          {error}
        </p>
      )}
      {accounts &&
        driveIds.map((d) => (
          <Account key={d} drive={d} connected={accounts.includes(d)} onChange={setAccounts} />
        ))}
      <div className="border-t border-line pt-3 space-y-2">
        <h3 className="font-semibold text-sm">打开网盘分享</h3>
        <div className="flex gap-2">
          <input
            type="text"
            inputMode="url"
            autoComplete="off"
            className="input min-w-0 flex-1"
            aria-label="网盘分享链接或分享文字"
            value={input}
            placeholder="粘贴夸克、百度或 UC 分享链接（可含提取码）"
            onChange={(e) => {
              setInput(e.target.value);
              setUrl('');
            }}
          />
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={!parseShare(input.trim())}
            onClick={() => setUrl(input.trim())}
          >
            打开
          </button>
        </div>
        {input.trim() && !parseShare(input.trim()) && (
          <p className="text-xs text-muted">请填写支持的完整分享地址。</p>
        )}
        {url && accounts && (
          <ShareDriveBrowser key={url + accounts.join()} shares={[{ url }]} managed={accounts} />
        )}
      </div>
    </div>
  );
}
