/**
 * 一键生成的对象：没生成过的段落。已有提示词的直接提交，没有提示词的先写再提交；
 * 生成中、待采用、已采用和内容已改的段落不碰。
 */
import { expect, test } from 'vitest';
import type { Job, Segment, Workspace } from '../../src/shared/domain';
import { oneClickSegments } from '../../src/features/storyboard/board-production';

function segment(id: string, overrides: Partial<Segment> = {}): Segment {
  return {
    id,
    title: id,
    planSource: { boardShotId: `shot-${id}` },
    prompts: { zh: '', en: '', submitLanguage: 'zh' },
    ...overrides,
  } as Segment;
}

function workspace(
  segments: Segment[],
  jobs: Partial<Job>[] = [],
  resultSegmentIds: string[] = [],
) {
  return {
    segments,
    jobs,
    results: resultSegmentIds.map((segmentId, index) => ({
      id: `result-${index}`,
      segmentId,
      createdAt: '2026-11-06T00:00:00.000Z',
    })),
  } as unknown as Workspace;
}

test('已有提示词的段落直接提交，没有提示词的段落先写提示词', () => {
  const ready = segment('ready', {
    prompts: { zh: '画面', en: '', submitLanguage: 'zh' } as Segment['prompts'],
  });
  const empty = segment('empty');
  const englishOnly = segment('english-missing', {
    prompts: { zh: '只写了中文', en: '', submitLanguage: 'en' } as Segment['prompts'],
  });

  const result = oneClickSegments(workspace([ready, empty, englishOnly]));

  expect(result.ready.map((item) => item.id)).toEqual(['ready']);
  expect(result.needsPrompt.map((item) => item.id)).toEqual(['empty', 'english-missing']);
});

test('生成中、待采用、已采用、内容已改和未关联分镜段的段落不在一键生成范围内', () => {
  const running = segment('running');
  const generated = segment('generated');
  const adopted = segment('adopted', { adoptedResultId: 'result-x' });
  const changed = segment('changed', {
    adoptedResultId: 'result-y',
    continuityState: 'needs_review',
  });
  const orphan = segment('orphan', { planSource: undefined });

  const result = oneClickSegments(
    workspace(
      [running, generated, adopted, changed, orphan],
      [{ segmentId: 'running', status: 'running' }],
      ['generated'],
    ),
  );

  expect(result.ready).toEqual([]);
  expect(result.needsPrompt).toEqual([]);
});
