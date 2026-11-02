/**
 * 宫格故事板的格：从分镜段的动作说明（motionIntent）按约定格式解析，见 ADR-0004。
 *
 * 约定：以“00-02s：画面”开头的行为一格；紧随的“音效：”行归入该格音效，
 * “衔接：”行是与下一段的衔接说明、“剪辑保留：”行是整段的剪辑范围，都不属于任何一格，
 * 其他续行并入该格画面。
 * 界面徽标、宫格提示词与视频请求共用这里的结果，保证格数与时长只有一种算法。
 */

export interface StoryboardPanel {
  index: number;
  startSeconds: number;
  endSeconds: number;
  description: string;
  sfx?: string;
}

export type PanelParseResult =
  | { ok: true; panels: StoryboardPanel[]; rows: number; cols: number; transition?: string }
  | { ok: false; reason: string };

/** 每格至少 2 秒，否则动作做不完、画面会碎成幻灯片。 */
const MIN_PANEL_SECONDS = 2;
const TOLERANCE = 0.01;
const TIMED_LINE = /^(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)\s*s\s*[：:]\s*(.*)$/;
const SFX_LINE = /^音效\s*[：:]\s*(.*)$/;
const TRANSITION_LINE = /^衔接\s*[：:]\s*(.*)$/;
/** 剪辑保留范围是整段的剪辑说明，不属于任何一格。 */
const KEEP_LINE = /^剪辑保留\s*[：:]/;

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

export function parseStoryboardPanels(motionIntent: string, seconds: number): PanelParseResult {
  const panels: StoryboardPanel[] = [];
  const transitions: string[] = [];
  for (const rawLine of motionIntent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const timed = TIMED_LINE.exec(line);
    if (timed) {
      panels.push({
        index: panels.length + 1,
        startSeconds: Number(timed[1]),
        endSeconds: Number(timed[2]),
        description: timed[3].trim(),
      });
      continue;
    }
    if (KEEP_LINE.test(line)) continue;
    const transition = TRANSITION_LINE.exec(line);
    if (transition) {
      transitions.push(transition[1].trim());
      continue;
    }
    // 第一个时间段之前的文字是整体说明，不属于任何一格。
    const current = panels.at(-1);
    if (!current) continue;
    const sfx = SFX_LINE.exec(line);
    if (sfx) current.sfx = [current.sfx, sfx[1].trim()].filter(Boolean).join('；');
    else current.description = [current.description, line].filter(Boolean).join('\n');
  }

  if (!panels.length) return { ok: false, reason: '没有按“00-02s：画面”书写的镜头。' };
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
  return {
    ok: true,
    panels,
    ...gridLayout(panels.length),
    ...(transitions.length ? { transition: transitions.join('\n') } : {}),
  };
}
