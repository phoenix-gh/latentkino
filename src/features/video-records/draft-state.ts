/** 视频制作记录草稿保留保存基线；临时身份不参与内容比较，切页不会把未保存内容误标为已保存。 */
import { DEFAULT_H3_INPUT, type H3ToolInput } from '../h3-tool/types';
import { h3ToolInputSchema } from '../h3-tool/schema';
import { emptyStoryboard } from '../h3-tool/storyboard-state';

// 当前制作草稿与保存基线的本地缓存键。
export const VIDEO_RECORD_DRAFT_KEY = 'h3-video-archive-v1';

export interface VideoRecordDraft {
  input: H3ToolInput;
  name?: string;
  savedInput: string;
  savedStamp?: string;
  selectedJobId?: string;
}

export function createVideoRecordInput(): H3ToolInput {
  return {
    ...structuredClone(DEFAULT_H3_INPUT),
    archiveId: crypto.randomUUID(),
    storyboard: emptyStoryboard(crypto.randomUUID()),
  };
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  return value;
}

export function videoRecordInputFingerprint(input: H3ToolInput): string {
  return JSON.stringify(
    canonicalValue({
      ...input,
      archiveId: undefined,
      storyboard: input.storyboard ? { ...input.storyboard, sessionId: undefined } : undefined,
    }),
  );
}

export function readVideoRecordDraft(stored: string | null): VideoRecordDraft {
  const fresh = createVideoRecordInput();
  const savedInput = videoRecordInputFingerprint(fresh);
  try {
    const decoded = JSON.parse(stored ?? 'null');
    const parsed = h3ToolInputSchema.safeParse(decoded?.input);
    if (parsed.success && parsed.data.archiveId) {
      return {
        input: { ...parsed.data, storyboard: parsed.data.storyboard ?? fresh.storyboard },
        savedInput: typeof decoded.savedInput === 'string' ? decoded.savedInput : savedInput,
        savedStamp: typeof decoded.savedStamp === 'string' ? decoded.savedStamp : undefined,
        name: typeof decoded.name === 'string' ? decoded.name : undefined,
        selectedJobId:
          typeof decoded.selectedJobId === 'string' ? decoded.selectedJobId : undefined,
      };
    }
  } catch {
    // 草稿损坏时从空白输入开始，不影响数据库中已保存的记录。
  }
  return { input: fresh, savedInput };
}
