import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { assert } from '../../shared/domain';
import type { EditSubtitle } from './subtitles';

// 分批保留邻句语境，并限制单次翻译的输入与输出长度。
const BATCH_SIZE = 24;
const replySchema = z.array(
  z.object({
    id: z.number().int(),
    text: z.string().trim().min(1).max(500),
  }),
);
export type TranslateSubtitleBatch = (lines: { id: number; text: string }[]) => Promise<string>;

/** 译文起初与原句对齐，生成独立 id 后就能单独移动、修改和删除。 */
export async function translateSubtitles(
  subtitles: EditSubtitle[],
  translate: TranslateSubtitleBatch,
  progress: (done: number) => void,
): Promise<EditSubtitle[]> {
  const translated: EditSubtitle[] = [];
  for (let offset = 0; offset < subtitles.length; offset += BATCH_SIZE) {
    progress(offset);
    const batch = subtitles.slice(offset, offset + BATCH_SIZE);
    const lines = batch.map((subtitle, index) => ({ id: offset + index + 1, text: subtitle.text }));
    const reply = await translate(lines);
    let parsed: unknown;
    try {
      parsed = JSON.parse(
        reply
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, ''),
      );
    } catch {
      // 非 JSON 与缺少译文使用同一个可重试错误。
    }
    const result = replySchema.safeParse(parsed);
    const byId = new Map(result.data?.map(({ id, text }) => [id, text.replace(/\s+/g, ' ')]));
    assert(
      result.success &&
        result.data.length === lines.length &&
        lines.every(({ id }) => byId.has(id)),
      'INVALID_SUBTITLE_TRANSLATION',
      '字幕翻译结果不完整，请重新生成。',
    );
    for (const [index, subtitle] of batch.entries()) {
      translated.push({
        ...subtitle,
        id: randomUUID(),
        track: 'translation',
        text: byId.get(lines[index].id)!,
      });
    }
  }
  return [...subtitles, ...translated];
}
