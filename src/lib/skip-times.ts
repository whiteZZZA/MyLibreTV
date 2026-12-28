import {
  endingTailSeconds, findActiveSegment, findCrossedEnding, resolveSegments, validateSegment,
  type ResolvedSegment, type SkipMark, type SkipSegment,
} from './skip-marks';

export function readSkipTimes(mark: SkipMark | undefined, duration: number) {
  const opening = mark?.segments.find(s => s.type === 'opening');
  const ending = mark?.segments.find(s => s.type === 'ending');
  // 片尾回显「本集片尾开始位置」（绝对秒数，与悬停填入一致）；
  // 带 tail 的标记按本集时长换算回绝对位置，历史绝对起点标记原样回显。
  const known = Number.isFinite(duration) && duration > 0;
  const tail = ending ? endingTailSeconds(ending) : null;
  const start = ending ? (known && tail !== null ? Math.max(0, duration - tail) : ending.start) : 0;
  return { intro: String(opening?.end ?? 0), outro: String(Math.round(start * 10) / 10) };
}

function seconds(raw: string) {
  const value = raw.trim().replace('：', ':');
  if (!value) return 0;
  if (/^\d{1,5}(?:\.\d)?$/.test(value)) return Number(value);
  const parts = /^(\d{1,3}):([0-5]\d)$/.exec(value);
  return parts ? Number(parts[1]) * 60 + Number(parts[2]) : NaN;
}

export function buildSkipTimes(
  intro: string, outro: string, duration: number, existing: SkipSegment[] = []
): { segments: SkipSegment[] } | { error: string } {
  const head = seconds(intro), tail = seconds(outro);
  if (!Number.isFinite(head) || !Number.isFinite(tail)) return { error: '请填秒数或分:秒，例如 90 或 1:30' };
  const known = Number.isFinite(duration) && duration > 0;
  if (known && tail >= duration) return { error: '片尾开始位置不能超过本集时长' };
  // Keep existing middle segments. Never erase unrelated history when updating the two fields.
  const segments = existing.filter(s => s.type === 'middle');
  if (head > 0) {
    const opening: SkipSegment = { type: 'opening', start: 0, end: head };
    const error = validateSegment(opening, duration, segments);
    if (error) return { error };
    segments.unshift(opening);
  }
  if (tail > 0) {
    // 片尾字段语义为「片尾从第几秒开始」（绝对位置，与悬停填入一致）。
    // 仍记录 tail = 本集时长 - 起点：跨集套用时按各集时长保护短片/特辑。
    const ending: SkipSegment = {
      type: 'ending', start: tail, end: -1,
      ...(known ? { tail: Math.round((duration - tail) * 10) / 10 } : {}),
    };
    const error = validateSegment(ending, duration, known ? segments : []);
    if (error) return { error };
    segments.push(ending);
  }
  return { segments };
}

export type SkipAction = { action: 'seek' | 'finish' | 'prompt'; segment: ResolvedSegment };

// mpv sends periodic snapshots, including the old position until a seek completes.
export function nativeSkipTracker() {
  const handled = new Set<string>();
  let previous = NaN;
  let target: number | undefined;
  let settling = 0;
  let previousMark: SkipMark | undefined;
  const id = (s: ResolvedSegment) => s.type + ':' + s.start + ':' + s.end;
  return {
    seek(value: number) {
      previous = NaN;
      target = value;
      settling = 0;
    },
    handled(segment: ResolvedSegment) {
      handled.add(id(segment));
    },
    sample(mark: SkipMark | undefined, auto: boolean, time: number, duration: number, advancing: boolean): SkipAction | null {
      if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) return null;
      if (mark !== previousMark) {
        previousMark = mark;
        previous = NaN;
      }
      if (target !== undefined) {
        // Ignore stale player snapshots while seeking. A seek into the credits never ends an episode.
        if (Math.abs(time - Math.max(0, Math.min(target, duration))) > 2 && (!advancing || ++settling < 6)) return null;
        target = undefined;
      }
      const prior = previous;
      previous = time;
      const segments = resolveSegments(mark, duration);
      if (auto && advancing && findCrossedEnding(segments, prior, time)) {
        const ending = segments.find(s => s.type === 'ending' && prior < s.start && time >= s.start);
        if (ending) return { action: 'finish', segment: ending };
      }
      const segment = findActiveSegment(segments, time);
      if (!segment || handled.has(id(segment))) return null;
      if (auto && advancing && segment.type !== 'ending') {
        handled.add(id(segment));
        previous = NaN;
        return { action: 'seek', segment };
      }
      return { action: 'prompt', segment };
    },
  };
}
