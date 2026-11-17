import { describe, expect, test } from 'vitest';
import {
  videoRecordInputFingerprint,
  createVideoRecordInput,
  readVideoRecordDraft,
} from '../../src/features/video-records/draft-state';

describe('video record editor state', () => {
  test('new records have independent identities and clean inputs', () => {
    const first = createVideoRecordInput();
    const second = createVideoRecordInput();
    expect(first.archiveId).not.toBe(second.archiveId);
    expect(first.storyboard!.sessionId).not.toBe(second.storyboard!.sessionId);
    expect(videoRecordInputFingerprint(first)).toBe(videoRecordInputFingerprint(second));
    first.references.push({ fileId: crypto.randomUUID(), name: '角色', kind: 'image' });
    expect(second.references).toEqual([]);
  });

  test('draft recovery preserves saved baselines and detects actual production edits', () => {
    const input = createVideoRecordInput();
    input.prompt = '开门';
    const savedInput = videoRecordInputFingerprint(input);
    const recovered = readVideoRecordDraft(
      JSON.stringify({
        input,
        savedInput,
        savedStamp: 'history-1',
        path: 'D:/视频档案/视频',
        name: '视频',
      }),
    );
    expect(recovered.savedInput).toBe(savedInput);
    expect(recovered.savedStamp).toBe('history-1');
    expect(recovered).not.toHaveProperty('path');
    recovered.input.storyboard!.grid.prompt.zh = '宫格提示词';
    expect(videoRecordInputFingerprint(recovered.input)).not.toBe(savedInput);
  });

  test('invalid storage falls back to a fresh record without a saved baseline', () => {
    const recovered = readVideoRecordDraft('{broken');
    expect(recovered.input.prompt).toBe('');
    expect(recovered).not.toHaveProperty('path');
    expect(videoRecordInputFingerprint(recovered.input)).toBe(recovered.savedInput);
  });
});
