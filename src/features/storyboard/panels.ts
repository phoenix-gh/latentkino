/**
 * 宫格故事板的格：一个镜头一格，取自分镜段的镜头列表（ADR-0006 修订 ADR-0004）。
 * 界面徽标、宫格提示词与视频请求共用这里的结果，保证格数与时长只有一种算法。
 */

export interface StoryboardPanel {
  index: number;
  startSeconds: number;
  endSeconds: number;
  description: string;
}

export type PanelParseResult =
  | { ok: true; panels: StoryboardPanel[]; rows: number; cols: number }
  | { ok: false; reason: string };

/** 每格至少 2 秒，否则动作做不完、画面会碎成幻灯片。 */
const MIN_PANEL_SECONDS = 2;
const TOLERANCE = 0.01;

/** 常见格数使用固定排版，其余取接近正方形的行列。 */
const FIXED_LAYOUTS: Record<number, { rows: number; cols: number }> = {
  4: { rows: 2, cols: 2 },
  6: { rows: 2, cols: 3 },
  8: { rows: 2, cols: 4 },
  9: { rows: 3, cols: 3 },
  10: { rows: 2, cols: 5 },
  12: { rows: 3, cols: 4 },
};

export function gridLayout(count: number): { rows: number; cols: number } {
  const fixed = FIXED_LAYOUTS[count];
  if (fixed) return { ...fixed };
  const cols = Math.ceil(Math.sqrt(count));
  return { rows: Math.ceil(count / cols), cols };
}

function formatSeconds(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * 宫格的格直接取自分镜段的镜头列表：一个镜头一格，音效随格保留。
 * 宫格要求每格至少 2 秒、首尾相接、总长等于分镜段时长。
 */
export function panelsFromBeats(
  beats: readonly { start: number; end: number; text: string }[],
  seconds: number,
): PanelParseResult {
  if (!beats.length) return { ok: false, reason: '分镜段没有镜头。' };
  const panels: StoryboardPanel[] = beats.map((beat, index) => ({
    index: index + 1,
    startSeconds: beat.start,
    endSeconds: beat.end,
    description: beat.text,
  }));
  for (const [position, panel] of panels.entries()) {
    const expectedStart = position === 0 ? 0 : panels[position - 1].endSeconds;
    if (Math.abs(panel.startSeconds - expectedStart) > TOLERANCE)
      return {
        ok: false,
        reason: `第 ${panel.index} 格应从 ${formatSeconds(expectedStart)} 秒开始。`,
      };
    const length = panel.endSeconds - panel.startSeconds;
    if (length < MIN_PANEL_SECONDS - TOLERANCE)
      return {
        ok: false,
        reason: `第 ${panel.index} 格只有 ${formatSeconds(length)} 秒，每格至少 ${MIN_PANEL_SECONDS} 秒。`,
      };
  }
  const end = panels.at(-1)!.endSeconds;
  if (Math.abs(end - seconds) > TOLERANCE)
    return {
      ok: false,
      reason: `时间线到 ${formatSeconds(end)} 秒结束，分镜段时长为 ${formatSeconds(seconds)} 秒。`,
    };
  return { ok: true, panels, ...gridLayout(panels.length) };
}
