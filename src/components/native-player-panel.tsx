'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { SkipMarkPanel } from './skip-mark-panel';
import { nativeSkipTracker } from '@/lib/skip-times';
import { SEGMENT_LABELS, type SkipMark, type ResolvedSegment } from '@/lib/skip-marks';
import { formatTime } from '@/lib/utils';

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
export function desktopInvoke(): Invoke | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { libreDesktop?: { invoke: Invoke } }).libreDesktop?.invoke;
}

export function useNativePlayerAvailable() {
  const [available, setAvailable] = useState(false);
  useEffect(() => { setAvailable(Boolean(desktopInvoke())); }, []);
  return available;
}

export function takeLaunchTitle() {
  return desktopInvoke()?.<string | null>('take_launch_title');
}

export async function openDesktopFile() {
  const value = await desktopInvoke()?.<string | null>('open_file');
  if (!value) return;
  const [url, title] = value.split('|');
  return '/watch?' + new URLSearchParams({ source: 'local-file', url, title }).toString();
}

type Playback = {
  running: boolean; connected: boolean; error?: string; buffering?: boolean; bufferSeconds?: number; position: number; duration: number;
  ended: boolean; paused: boolean; volume: number; speed?: number; hardwareDecoder: string | null;
};

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

interface Props {
  url: string;
  adFilter: boolean;
  episodeKey: string;
  markKey: string;
  skipMark?: SkipMark;
  autoSkipSegments: boolean;
  hidden: boolean;
  getRestorePosition: () => Promise<number>;
  onProgress: (position: number, duration: number) => void;
  onEnded: () => void;
  onUseWeb?: () => void;
}

export function NativePlayerPanel(props: Props) {
  const { url, episodeKey, onUseWeb, adFilter } = props;
  const root = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  const [retry, setRetry] = useState(0);
  const [status, setStatus] = useState<Playback | null>(null);
  const [error, setError] = useState('');
  const current = useRef('');
  const latest = useRef<Playback | null>(null);

  const tracker = useRef(nativeSkipTracker());
  const finished = useRef(false);
  const [prompt, setPrompt] = useState<ResolvedSegment | null>(null);
  const invalidate = useRef<(() => void) | null>(null);
  useEffect(() => { invalidate.current?.(); }, [props.hidden]);

  function control(action: string, value?: number) {
    if (action === 'seek' && value !== undefined) {
      tracker.current.seek(value);
      finished.current = false;
      setPrompt(null);
    }
    void desktopInvoke()?.('control', { session: current.current, action, value }).catch(() => setError('播放器连接中断'));
  }
  const skip = useCallback((segment: ResolvedSegment) => {
    tracker.current.handled(segment);
    setPrompt(null);
    if (segment.type === 'ending') {
      if (finished.current) return;
      finished.current = true;
      control('finish');
      callbacks.current.onEnded();
    } else control('seek', segment.end);
  }, []);
  function fullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.current?.requestFullscreen().catch(() => setError('无法进入全屏'));
  }
  const toggle = useCallback(() => {
    if (finished.current || latest.current?.ended) {
      // A replay is a new viewing. Manual rewinds keep the previous skip history.
      tracker.current = nativeSkipTracker();
      control('seek', 0);
      control('play');
    } else control('pause');
  }, []);
  useEffect(() => {
    const invoke = desktopInvoke();
    if (!invoke) return;
    const session = current.current = crypto.randomUUID();
    let active = true, started = false;
    finished.current = false;
    tracker.current = nativeSkipTracker();
    setPrompt(null);
    let lastSave = 0, previousLayout = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    const episode = callbacks.current;
    setStatus(null);
    setError('');
    latest.current = null;
    function layout() {
      frame = 0;
      if (!active || !started || !screen.current) return;
      const { x, y, width: w, height: h } = screen.current.getBoundingClientRect();
      const top = document.fullscreenElement ? 0 : document.querySelector('header')?.getBoundingClientRect().bottom || 0;
      const hidden = callbacks.current.hidden || Boolean(document.querySelector('[role="dialog"][aria-modal="true"]')) || !latest.current?.connected;
      const args = { session, x, y, w, h, top, viewport: window.innerWidth, hidden };
      const key = JSON.stringify(args);
      if (key !== previousLayout) { previousLayout = key; void invoke!('layout', args); }
    }
    function scheduleLayout() {
      if (!frame && active && started) frame = requestAnimationFrame(layout);
    }
    invalidate.current = scheduleLayout;
    const sizes = new ResizeObserver(scheduleLayout);
    if (screen.current) sizes.observe(screen.current);
    const header = document.querySelector('header');
    if (header) sizes.observe(header);
    const dialogs = new MutationObserver(scheduleLayout);
    dialogs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal', 'role'] });
    window.addEventListener('resize', scheduleLayout);
    window.addEventListener('scroll', scheduleLayout, true);
    document.addEventListener('fullscreenchange', scheduleLayout);
    document.addEventListener('visibilitychange', scheduleLayout);
    async function poll() {
      if (!active) return;
      try {
        const value = await invoke!<Playback>('native_player_state', { session });
        if (!active) return;
        if (value.error) throw new Error(`原生引擎播放失败：${value.error}`);
        if (!value.running) throw new Error('原生引擎未能打开此视频，请重试或切回网页引擎。');
        const prior = latest.current;
        latest.current = value;
        if (!prior || prior.connected !== value.connected) scheduleLayout();
        if (!prior || !value.paused || !prior.paused || JSON.stringify(prior) !== JSON.stringify(value)) setStatus(value);
        if (value.ended && !finished.current) {
          finished.current = true;
          setPrompt(null);
          callbacks.current.onEnded();
        }
        let jumped = false;
        if (value.connected && !finished.current) {
          const { skipMark, autoSkipSegments } = callbacks.current;
          const decision = tracker.current.sample(skipMark, autoSkipSegments, value.position,
            value.duration, !value.buffering && !value.paused && value.position > 0);
          if (decision && decision.action !== 'prompt') {
            skip(decision.segment);
            jumped = true;
          } else setPrompt(decision?.segment ?? null);
        }
        if (!finished.current && !jumped && value.connected && value.duration > 0 && (!value.paused || !prior?.paused || prior.position !== value.position) && Date.now() - lastSave >= 3000) {
          callbacks.current.onProgress(value.position, value.duration);
          lastSave = Date.now();
        }
        timer = setTimeout(poll, document.hidden ? 1000 : 350);
      } catch (cause) {
        if (active) {
          latest.current = null;
          setStatus(null);
          setError(errorText(cause));
          void invoke!('native_player_stop', { session }).catch(() => {});
        }
      }
    }
    const cancel = new AbortController();
    async function prepare() {
      // 网盘本地代理在转码中/权限不足时会返回 JSON 错误；先预检一次，直接把可读原因给 UI，
      // 避免 mpv 拿到非 M3U8 内容后只报笼统的 loading failed。
      if (/\/api\/drive\/stream\//.test(url)) {
        // 只预检响应头：完整 GET 会开始下载整个网盘原文件。
        const response = await fetch(url, { headers: { Range: 'bytes=0-15' }, signal: cancel.signal });
        if (!response.ok) {
          let message = `网盘播放流请求失败 (${response.status})`;
          try { const data = await response.json(); if (data.error) message = data.error; } catch { /* ignore */ }
          await response.body?.cancel().catch(() => {});
          throw new Error(message);
        }
        await response.body?.cancel().catch(() => {});
      }
      if (!adFilter || retry || !/^https?:\/\/.*\.m3u8(?:[?#]|$)/i.test(url)) return url;
      try {
        const response = await fetch('/api/desktop-hls', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }), signal: cancel.signal,
        });
        if (!response.ok) return url;
        const { id } = await response.json();
        if (typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
          return location.origin + '/api/desktop-hls?id=' + id;
      } catch { /* playlist not available, keep direct playback */ }
      return url;
    }
    async function launch() {
      try {
        const [position, playbackUrl] = await Promise.all([episode.getRestorePosition(), prepare()]);
        if (!active) return;
        if (position > 0) tracker.current.seek(position);
        await invoke!('native_player_start', { session, url: playbackUrl, position });
        started = true;
        if (!active) { await invoke!('native_player_stop', { session }); return; }
        layout();
        await poll();
      } catch (cause) { if (active) setError(errorText(cause)); }
    }
    function keys(e: KeyboardEvent) {
      if (e.altKey || e.ctrlKey || e.metaKey || callbacks.current.hidden || (e.target as HTMLElement)?.matches('input,textarea,select,button')) return;
      const s = latest.current;
      if (!s) return;
      switch (e.key.toLowerCase()) {
        case ' ': toggle(); break;
        case 'f': fullscreen(); break;
        case 'arrowleft': control('seek', s.position - 5); break;
        case 'arrowright': control('seek', s.position + 5); break;
        case 'arrowup': control('volume', s.volume + 5); break;
        case 'arrowdown': control('volume', s.volume - 5); break;
        default: return;
      }
      e.preventDefault();
    }
    document.addEventListener('keydown', keys);
    void launch();
    return () => {
      active = false;
      cancel.abort();
      document.removeEventListener('keydown', keys);
      invalidate.current = null;
      sizes.disconnect();
      dialogs.disconnect();
      window.removeEventListener('resize', scheduleLayout);
      window.removeEventListener('scroll', scheduleLayout, true);
      document.removeEventListener('fullscreenchange', scheduleLayout);
      document.removeEventListener('visibilitychange', scheduleLayout);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      const s = latest.current;
      if (!finished.current && s?.connected && !s.ended && s.duration > 0) episode.onProgress(s.position, s.duration);
      if (started) void invoke('native_player_stop', { session }).catch(() => {});
    };
  }, [url, episodeKey, retry, adFilter, toggle, skip]);

  return (
    <div ref={root} className="h-full w-full flex flex-col text-white bg-black">
      <div ref={screen} className="min-h-0 flex-1 flex flex-col items-center justify-center gap-3 text-sm">
        {error ? <>
          <p role="alert">{error}</p>
          <p className="max-w-md px-4 text-xs text-white/60 text-center">
            部分片源需要 Referer、特殊请求头或网页代理，原生直连会被拦截。切回网页引擎通常可正常播放。
          </p>
          <div className="flex gap-4">
            <button className="btn-ghost btn-sm" onClick={() => setRetry(v => v + 1)}>重试</button>
            {onUseWeb && <button className="btn-primary btn-sm" onClick={onUseWeb}>切回网页引擎</button>}
          </div>
        </> : !status?.connected && <p>正在打开视频…</p>}
      </div>
      <div className="shrink-0 px-4 pb-3 pt-1 bg-zinc-950 text-xs">
        <input className="w-full accent-yellow-400" type="range" min="0" max={status?.duration || 1} step="0.1"
          aria-label="播放进度" disabled={!status?.duration} value={status?.position || 0}
          onChange={e => control('seek', Number(e.target.value))} />
        <div className="native-transport flex flex-wrap items-center gap-x-3 gap-y-1 mt-1">
          <button onClick={toggle}>{finished.current || status?.ended ? '重播' : status?.paused ? '播放' : '暂停'}</button>
          <span className="tabular-nums">{formatTime(status?.position || 0)} / {formatTime(status?.duration || 0)}</span>
          <div className="native-aux">
            <span className="ml-auto text-white/70">{status?.buffering ? '正在缓冲…' : status?.hardwareDecoder && status.hardwareDecoder !== 'no' ? status.hardwareDecoder : 'mpv'}</span>
            {status?.bufferSeconds != null && status.duration > 0 && /^https?:/i.test(url) &&
              <span className="tabular-nums text-white/70" title="可连续播放的缓存时长">缓存 {Math.floor(status.bufferSeconds)} 秒</span>}
            <select aria-label="播放速度" className="bg-black" value={status?.speed || 1} onChange={e => control('speed', Number(e.target.value))}>
              {[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map(v => <option key={v} value={v}>{v}×</option>)}
            </select>
            <input type="range" aria-label="音量" min="0" max="100" className="w-20 accent-yellow-400" value={status?.volume ?? 100} onChange={e => control('volume', Number(e.target.value))} />
            {prompt && <button className="text-yellow-300" onClick={() => skip(prompt)}>跳过{SEGMENT_LABELS[prompt.type]}</button>}
          </div>
          <SkipMarkPanel native key={props.markKey} markKey={props.markKey} getDuration={() => latest.current?.duration || 0} getCurrentTime={() => latest.current?.position || 0} />
          <button onClick={fullscreen}>全屏</button>
        </div>
      </div>
    </div>
  );
}
