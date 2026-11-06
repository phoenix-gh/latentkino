import { describe, expect, it, test } from 'vitest';
import type { Workspace } from '../../src/shared/domain';
import { LAST_FRAME_ID, type BoardShot } from '../../src/features/storyboard/types';
import {
  boardReferences,
  capturedFrames,
  frameCaptureSources,
  keyframeAt,
  keyframeSourceAssets,
  shotWithReferences,
  targetAdoptedVersionId,
  targetAssetId,
} from '../../src/features/storyboard/board-view';

const framePoint = { index: 12, ptsUs: 500_000, endUs: 541_666 };

function workspace(): Workspace {
  return {
    video: { id: 'video-1' },
    assets: [
      { id: 'character', type: 'character', name: '栗栗', videoId: 'video-1' },
      { id: 'shot-image', type: 'frame', name: '分镜图', videoId: 'video-1' },
      { id: 'captured', type: 'frame', name: '第二段 · 0.50 秒', videoId: 'video-1' },
      { id: 'other-video', type: 'frame', name: '别集画面', videoId: 'video-2' },
    ],
    assetVersions: [
      { id: 'character-v1', assetId: 'character' },
      { id: 'shot-image-v1', assetId: 'shot-image' },
      { id: 'captured-v1', assetId: 'captured', sourceFramePoint: framePoint },
      { id: 'other-video-v1', assetId: 'other-video', sourceFramePoint: framePoint },
    ],
    segments: [
      { id: 'segment-1', planSource: { boardShotId: 'shot-1' }, adoptedResultId: 'result-1' },
      { id: 'segment-2', planSource: { boardShotId: 'shot-2' }, adoptedResultId: 'result-2' },
      { id: 'segment-3', planSource: { boardShotId: 'shot-3' } },
    ],
    results: [
      { id: 'result-1', fileId: 'file-1', segmentId: 'segment-1' },
      { id: 'result-2', fileId: 'file-2', segmentId: 'segment-2' },
    ],
  } as unknown as Workspace;
}

function shot(id: string, order: number, title: string): BoardShot {
  return {
    id,
    order,
    title,
    description: '',
    shots: [],
    transition: '',
    referenceVersionIds: [],
  } as unknown as BoardShot;
}

const shots = [
  shot('shot-1', 0, '第一段'),
  shot('shot-2', 1, '第二段'),
  shot('shot-3', 2, '第三段'),
];

describe('分镜截取画面', () => {
  it('只把本集手动截取的画面当作截取帧，分镜图和别集画面不算', () => {
    expect(capturedFrames(workspace()).map((asset) => asset.id)).toEqual(['captured']);
  });

  it('截取帧作为引用时能显示素材名，但不写进规划素材名称', () => {
    const current = { ...shots[2], referenceVersionIds: ['character-v1'] };
    const references = boardReferences(workspace(), {
      ...current,
      referenceVersionIds: ['captured-v1'],
    });
    expect(references[0].asset?.name).toBe('第二段 · 0.50 秒');

    const changed = shotWithReferences(workspace(), current, ['character-v1', 'captured-v1']);
    expect(changed.assetNames).toEqual(['栗栗']);
  });

  it('可截取的来源是其他已采用视频的分镜段，默认选当前段的上一段', () => {
    const sources = frameCaptureSources(workspace(), shots, 'shot-3');
    expect(sources.options.map((option) => option.shot.id)).toEqual(['shot-1', 'shot-2']);
    expect(sources.options[1]).toMatchObject({ resultId: 'result-2', fileId: 'file-2' });
    expect(sources.defaultShotId).toBe('shot-2');
  });

  it('第一段没有上一段时默认选第一个可用来源', () => {
    const sources = frameCaptureSources(workspace(), shots, 'shot-1');
    expect(sources.options.map((option) => option.shot.id)).toEqual(['shot-2']);
    expect(sources.defaultShotId).toBe('shot-2');
  });
});

describe('关键帧的图片来源', () => {
  it('列出本集截取画面和之前的关键帧图片，不含当前关键帧自己和别集的图', () => {
    const current = {
      ...shots[0],
      shots: [
        {
          id: 'beat-1',
          start: 0,
          end: 2,
          text: '',
          keyframe: { assetId: 'shot-image', prompt: { zh: '', en: '' }, isFirstFrame: false },
        },
      ],
    } as BoardShot;
    const names = keyframeSourceAssets(workspace(), current, 'beat-1').map((asset) => asset.id);
    expect(names).toEqual(['captured', 'character']);
    // 移除关键帧后，它的图片作为本集画面出现，可以再选回来。
    const removed = { ...current, shots: [{ ...current.shots[0], keyframe: undefined }] };
    expect(keyframeSourceAssets(workspace(), removed, 'beat-1').map((asset) => asset.id)).toEqual([
      'shot-image',
      'captured',
      'character',
    ]);
  });
});

test('段尾帧用保留 id 查找，素材和采用版本与镜头关键帧一致', () => {
  const lastFrame = {
    assetId: 'last-asset',
    prompt: { zh: '', en: '' },
    adoptedVersionId: 'last-version',
    isFirstFrame: false,
  };
  const shot = {
    shots: [{ id: 'b1', start: 0, end: 5, text: '' }],
    lastFrame,
  } as unknown as BoardShot;
  const target = { kind: 'keyframe', beatId: LAST_FRAME_ID } as const;
  expect(keyframeAt(shot, LAST_FRAME_ID)).toBe(lastFrame);
  expect(keyframeAt(shot, 'b1')).toBeUndefined();
  expect(targetAssetId(shot, target)).toBe('last-asset');
  expect(targetAdoptedVersionId(shot, target)).toBe('last-version');
});
