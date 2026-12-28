import { describe, expect, it } from 'vitest';
import { buildSkipTimes, nativeSkipTracker, readSkipTimes } from './skip-times';
import { resolveSegments, type SkipMark, type SkipSegment } from './skip-marks';

const mark: SkipMark = {
  enabled: true, updatedAt: 1,
  segments: [{ type: 'opening', start: 0, end: 90 }, { type: 'ending', start: 1140, end: -1, tail: 60 }],
};

describe('剧集片头片尾设置', () => {
  it('片尾填片尾开始位置（绝对秒数），回显也按本集位置', () => {
    const result = buildSkipTimes('1：30', '1140', 1200);
    expect(result).toEqual({ segments: mark.segments });
    expect(readSkipTimes(mark, 1800)).toEqual({ intro: '90', outro: '1740' });
    expect(resolveSegments(mark, 1800)[1]).toEqual({ type: 'ending', start: 1740, end: 1800 });
  });
  it('支持时长未就绪时预设（绝对位置），仍保护短集', () => {
    const result = buildSkipTimes('90','1140',0);
    if ('error' in result) throw Error(result.error);
    // 拿不到时长时退化为纯绝对位置：不随集时长缩放，但短集不生效
    expect(resolveSegments({ ...mark, ...result }, 1800)[1].start).toBe(1140);
    expect(resolveSegments({ ...mark, ...result }, 70)).toEqual([]);
  });
  it('填 0 或清空可单独关闭，旧中段记录不丢失', () => {
    const middle: SkipSegment = { type: 'middle', start: 200, end: 240 };
    const previous = [...mark.segments, middle];
    expect(buildSkipTimes('0','',1200, previous)).toEqual({ segments: [middle] });
    expect(buildSkipTimes('0','1140',1200, previous)).toEqual({ segments: [middle, mark.segments[1]] });
    expect(buildSkipTimes('90','0',1200, previous)).toEqual({ segments: [mark.segments[0], middle] });
    expect(previous).toHaveLength(3);
  });
  it('兼容旧版不带 tail 的绝对起点片尾', () => {
    const old: SkipMark = { ...mark, segments: [{ type: 'ending', start: 1125, end: -1 }] };
    expect(readSkipTimes(old, 1200).outro).toBe('1125');
  });
  it.each([['-5','0'],['1:60','0'],['foo','0'],['0','NaN'],['90','30'],['1160','60'],['90','1200'],['1201','0']])(
    '拒绝非法、越界或重叠的时长 %s / %s', (intro, outro) => {
      expect(buildSkipTimes(intro,outro,1200)).toHaveProperty('error');
    });
  it('片尾位置合法但太贴近结尾时按最短长度拒绝', () => {
    expect(buildSkipTimes('0','1199.5',1200)).toHaveProperty('error');
  });
});

describe('mpv 播放位置采样', () => {
  it('只跳一次片头，不重复拉回用户手动回看的位置', () => {
    const t=nativeSkipTracker();
    expect(t.sample(mark,true,0,1200,false)?.action).toBe('prompt');
    expect(t.sample(mark,true,0.3,1200,true)?.action).toBe('seek');
    expect(t.sample(mark,true,0.5,1200,true)).toBeNull();
    t.seek(3);
    expect(t.sample(mark,true,3.2,1200,true)).toBeNull();
    expect(nativeSkipTracker().sample(mark,true,2,1200,true)?.action).toBe('seek');
  });
  it('恢复中间进度，忽略打开时的旧帧', () => {
    const t=nativeSkipTracker();
    t.seek(500);
    expect(t.sample(mark,true,1,1200,true)).toBeNull();
    expect(t.sample(mark,true,500,1200,true)).toBeNull();
  });
  it('连续跨过片尾才可以自动结束', () => {
    const t=nativeSkipTracker();
    t.sample(mark,true,1139.8,1200,true);
    expect(t.sample(mark,true,1140.2,1200,true)?.action).toBe('finish');
    expect(t.sample(mark,true,1140.8,1200,true)?.action).not.toBe('finish');
  });
  it('拖动几秒进入片尾不会误触结束，手动模式只提示', () => {
    const t=nativeSkipTracker();
    t.sample(mark,true,1139,1200,true);
    t.seek(1141);
    expect(t.sample(mark,true,1141,1200,true)?.action).toBe('prompt');
    expect(t.sample(mark,false,1,1200,true)?.action).toBe('prompt');
    expect(t.sample({ ...mark,enabled:false },true,1,1200,true)).toBeNull();
  });
  it('拖动后时间被关键帧修正时也不会永久禁用后续跳过', () => {
    const t=nativeSkipTracker();
    t.seek(200);
    for(let i=0;i<8;i++)t.sample(mark,true,210+i,1200,true);
    t.sample(mark,true,1139.8,1200,true);
    expect(t.sample(mark,true,1140.2,1200,true)?.action).toBe('finish');
  });
});

describe('片尾改为开始秒数后的跨集保护', () => {
  it('长剧 27 分钟记录 2 分钟片尾，套到 5 分钟特辑上整条不生效', () => {
    const result = buildSkipTimes('90', '1500', 1620);
    if ('error' in result) throw Error(result.error);
    const ending = result.segments.find((s) => s.type === 'ending')!;
    expect(ending.start).toBe(1500);
    expect(ending.tail).toBe(120);
    // 同长度/更长的一集按绝对起点生效
    expect(resolveSegments({ ...mark, ...result }, 1620)[1]).toEqual({ type: 'ending', start: 1500, end: 1620 });
    // 5 分钟特辑：120s 片尾超过 25% 上限，片尾不生效（只保留片头）
    const short = resolveSegments({ ...mark, ...result }, 300);
    expect(short.some((s) => s.type === 'ending')).toBe(false);
  });
  it('片尾开始位置落在片头里会被重叠校验拒绝', () => {
    expect(buildSkipTimes('90', '60', 1200)).toHaveProperty('error');
  });
});
