'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useAppStore } from '@/lib/store';
import { buildSkipTimes, readSkipTimes } from '@/lib/skip-times';

interface Props {
  markKey: string;
  getDuration: () => number;
  /** 当前播放秒数：鼠标移入片头/片尾输入框时自动填入；缺省时隐藏该行为 */
  getCurrentTime?: () => number;
  native?: boolean;
}

export function SkipMarkPanel({ markKey, getDuration, getCurrentTime, native = false }: Props) {
  const mark = useAppStore(s => s.skipMarks[markKey]);
  const auto = useAppStore(s => s.autoSkipSegments);
  const [draft, setDraft] = useState<{ intro: string; outro: string } | null>(null);
  const [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLFormElement>(null);
  const id = useId();
  const open = draft !== null;
  const enabled = mark?.enabled && mark.segments.some(s => s.type !== 'middle');

  /** 当前播放秒数（保留 1 位小数）；视频未就绪时返回 null，不写入 */
  function secondsNow(): number | null {
    if (!getCurrentTime) return null;
    const value = getCurrentTime();
    if (!Number.isFinite(value) || value <= 0) return null;
    return Math.round(value * 10) / 10;
  }

  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!panel.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) setDraft(null);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setDraft(null);
      trigger.current?.focus();
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    const state = useAppStore.getState();
    const current = state.skipMarks[markKey];
    const result = buildSkipTimes(draft.intro, draft.outro, getDuration(), current?.segments);
    if ('error' in result) { setError(result.error); return; }
    state.setSkipMark(markKey, result.segments);
    if (current?.enabled === false && result.segments.some(s => s.type !== 'middle')) {
      state.setSkipMarkEnabled(markKey, true);
    }
    setDraft(null);
    trigger.current?.blur();
  }

  return (
    <div className={native ? 'skip-times-native' : 'skip-times-web'} data-open={open || undefined}
      onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
      <button type="button" ref={trigger} className="skip-times-trigger" data-enabled={enabled || undefined}
        aria-expanded={open} aria-controls={open ? id : undefined} title={open ? '取消编辑' : '设置跳过片头片尾'}
        onClick={() => {
          setError('');
          setDraft(open ? null : readSkipTimes(mark, getDuration()));
        }}>
        {native && open ? '取消' : '片头片尾'}
      </button>
      {draft && (
        <form ref={panel} id={id} className="skip-times-form" aria-label="跳过片头片尾" onSubmit={save}>
          <div className="skip-times-fields">
            {(['intro', 'outro'] as const).map(key => (
              <label key={key}>
                {key === 'intro' ? '片头' : '片尾'}
                <input type="text" inputMode="numeric" autoFocus={native && key === 'intro'} maxLength={7} autoComplete="off" placeholder="0"
                  aria-label={key === 'intro' ? '片头时长' : '片尾开始位置'} aria-describedby={id + '-tip'}
                  title={key === 'intro' ? '填片头长度（秒）；鼠标移入自动填入当前秒数' : '填片尾开始的秒数；鼠标移入自动填入当前秒数'}
                  value={draft[key]} onFocus={e => e.target.select()}
                  onMouseEnter={() => {
                    const now = secondsNow();
                    if (now !== null) { setError(''); setDraft({ ...draft, [key]: String(now) }); }
                  }}
                  onChange={e => { setError(''); setDraft({ ...draft, [key]: e.target.value }); }} />
                秒
              </label>
            ))}
            <button className="skip-times-save" type="submit">保存</button>
          </div>
          <div id={id + '-tip'} role={error ? 'alert' : undefined}>
            {error || (
              <>
                {auto ? '本剧通用；片尾填片尾开始的秒数，填 0 关闭对应项' : '自动跳过已关闭，播放时会显示跳过按钮'}
                {getCurrentTime && ' · 鼠标移入输入框自动填入当前秒数'}
              </>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
