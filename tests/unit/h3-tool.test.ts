import { describe, expect, test } from 'vitest';
import {
  activeToolMedia,
  resolveH3Workflow,
  validateH3Input,
  toolVideoSpec,
} from '../../src/features/h3-tool/rules';
import type { H3ToolInput, ToolMedia } from '../../src/features/h3-tool/types';
import type { Settings, Workflow } from '../../src/shared/domain';
import { compileWorkflow } from '../../src/features/workflows/compiler';
import {
  toolMentionChoices,
  toolPrompt,
  toolDescription,
} from '../../src/features/h3-tool/references';

const image = (fileId: string): ToolMedia => ({ fileId, name: fileId, kind: 'image' });
const input: H3ToolInput = {
  mode: 'T2VA',
  prompt: '一扇门缓缓打开',
  autoRewrite: false,
  resolution: '720p',
  aspectRatio: '16:9',
  seconds: 5,
  references: [],
  seed: -1,
};

describe('H3 tool input rules', () => {
  test('accepts one-second videos and rejects durations outside one to fifteen seconds', () => {
    for (const seconds of [1, 1.5, 2, 3, 15])
      expect(() => validateH3Input({ ...input, seconds })).not.toThrow();
    for (const seconds of [0, 0.9, 15.1, NaN])
      expect(() => validateH3Input({ ...input, seconds })).toThrow('1～15');
  });
  test('generated material labels become stable mentions before editing or reordering', () => {
    const selected = {
      ...input,
      mode: 'Reference' as const,
      references: [image('one'), image('two')],
    };
    const text = toolDescription('跟随 <Picture 2>，保留 <Picture 1>', selected);
    expect(text).toBe('跟随 @[two](two)，保留 @[one](one)');
    expect(
      toolPrompt({ ...selected, references: [image('two'), image('one')], prompt: text }),
    ).toContain('跟随 <Picture 1>，保留 <Picture 2>');
    expect(() => toolDescription('<Video 9>', selected)).toThrow('Video 9');
  });
  test('shot timeline is included in submitted text and must match the generation duration', () => {
    const timed = {
      ...input,
      shots: [
        { id: 'one', start: 0, end: 2, text: '推开门' },
        { id: 'two', start: 2, end: 5, text: '走进房间' },
      ],
    };
    expect(toolPrompt(timed)).toContain('00-02s：推开门\n02-05s：走进房间');
    expect(() => validateH3Input({ ...timed, seconds: 8 })).toThrow('镜头');
    expect(() =>
      validateH3Input({ ...timed, shots: [{ id: 'one', start: 1, end: 5, text: '推门' }] }),
    ).toThrow('0 秒');
  });
  test('reference mentions use the current submission order while keeping raw input unchanged', () => {
    const selected = {
      ...input,
      mode: 'Reference' as const,
      references: [
        image('one'),
        { fileId: 'video', name: '运镜.mp4', kind: 'video' as const },
        image('two'),
      ],
      prompt: '保留 @[运镜](video)，替换为 @[two](two)',
    };
    expect(toolMentionChoices(selected).map((choice) => choice.label)).toEqual([
      'one',
      '运镜',
      'two',
    ]);
    expect(toolPrompt(selected)).toContain('保留 <Video 1>，替换为 <Picture 2>');
    expect(toolPrompt(selected)).toContain('<Picture 1>: fully_preserved');
    expect(
      toolPrompt({
        ...selected,
        references: [
          image('one'),
          selected.references[1],
          { ...image('two'), retention: { level: 'weak_reference', note: '只参考色调' } },
        ],
      }),
    ).toContain('<Picture 2>: weak_reference - 只参考色调');
    expect(selected.prompt).toContain('@[运镜]');
    expect(
      toolPrompt({
        ...selected,
        references: [image('two'), { fileId: 'video', name: '运镜.mp4', kind: 'video' }],
      }),
    ).toContain('保留 <Video 1>，替换为 <Picture 1>');
  });
  test('removed or inactive reference mentions cannot silently submit stale material labels', () => {
    expect(() => toolPrompt({ ...input, prompt: '@[已移除角色](missing)' })).toThrow('已移除角色');
  });
  test('unused scalar video and audio slots never retain files from an exported template', () => {
    const compiled = compileWorkflow(
      {
        template: {
          model: {
            class_type: 'MiniMaxH3ReferenceToVideo',
            inputs: { video: ['video', 0], audio: ['audio', 0], secondVideo: ['secondVideo', 0] },
          },
          video: { class_type: 'VHS_LoadVideo', inputs: { video: 'old.mp4' } },
          secondVideo: { class_type: 'VHS_LoadVideo', inputs: { video: 'extra.mp4' } },
          audio: { class_type: 'LoadAudio', inputs: { audio: 'old.wav' } },
        },
        mappings: [
          { source: 'referenceVideos', referenceIndex: 0, nodeId: 'video', input: 'video' },
          { source: 'referenceVideos', referenceIndex: 1, nodeId: 'secondVideo', input: 'video' },
          { source: 'referenceAudios', referenceIndex: 0, nodeId: 'audio', input: 'audio' },
        ],
      },
      { referenceVideos: ['selected.mp4'], referenceAudios: [] },
    );
    expect(compiled.video.inputs.video).toBe('selected.mp4');
    expect(compiled.audio).toBeUndefined();
    expect(compiled.secondVideo).toBeUndefined();
    expect(compiled.model.inputs).toEqual({ video: ['video', 0] });
  });
  test('text mode never submits stale references or keyframes', () => {
    expect(
      activeToolMedia({ ...input, firstFrame: image('first'), references: [image('ref')] }),
    ).toEqual([]);
    expect(() => validateH3Input(input)).not.toThrow();
  });
  test('each keyframe mode requires its own inputs at submission', () => {
    expect(() => validateH3Input({ ...input, mode: 'I2VA' })).toThrow('首帧');
    expect(() => validateH3Input({ ...input, mode: 'L2VA', firstFrame: image('first') })).toThrow(
      '尾帧',
    );
    expect(() => validateH3Input({ ...input, mode: 'FL2VA', firstFrame: image('first') })).toThrow(
      '尾帧',
    );
    expect(
      activeToolMedia({
        ...input,
        mode: 'L2VA',
        firstFrame: image('first'),
        lastFrame: image('last'),
      }),
    ).toEqual([image('last')]);
  });
  test('reference mode accepts video/audio without an image and enforces per-kind caps', () => {
    expect(() =>
      validateH3Input({
        ...input,
        mode: 'Reference',
        references: [{ fileId: 'v', name: 'v', kind: 'video' }],
      }),
    ).not.toThrow();
    expect(() => validateH3Input({ ...input, mode: 'Reference', references: [] })).toThrow(
      '参考素材',
    );
    expect(() =>
      validateH3Input({
        ...input,
        mode: 'Reference',
        references: Array.from({ length: 4 }, (_, index) => ({
          fileId: String(index),
          name: 'v',
          kind: 'video',
        })),
      }),
    ).toThrow('3');
  });
  test('rejects empty prompt, invalid duration, seed and unsupported resolution', () => {
    expect(() => validateH3Input({ ...input, prompt: '  ' })).toThrow('提示词');
    expect(() => validateH3Input({ ...input, seconds: 16 })).toThrow('时长');
    expect(() => validateH3Input({ ...input, seed: -2 })).toThrow('种子');
    expect(() => validateH3Input({ ...input, resolution: '4k' })).toThrow('分辨率');
  });
  test('video spec respects ratio and node size multiples', () => {
    const spec = toolVideoSpec(
      { ...input, aspectRatio: '9:16' },
      { widthMultiple: 32, heightMultiple: 32 },
    );
    expect(spec.width).toBeLessThan(spec.height);
    expect(spec.width % 32).toBe(0);
    expect(spec.height % 32).toBe(0);
  });
  test('automatically prefers the mode default but never chooses a non-H3 workflow', () => {
    const make = (id: string, h3 = true): Workflow => ({
      id,
      name: id,
      revision: 1,
      createdAt: '',
      updatedAt: '',
      outputType: 'video',
      enabled: true,
      modes: ['T2VA'],
      template: { '1': { class_type: h3 ? 'MiniMaxH3TextToVideo' : 'Other', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
      maxSeconds: 15,
      durationOptions: [],
      maxReferences: 9,
      continuation: false,
    });
    const settings = {
      workflows: [make('other', false), make('first'), make('preferred')],
      generationDefaults: { videoWorkflowIdsByMode: { T2VA: 'preferred' } },
    } as Settings;
    expect(resolveH3Workflow(settings, 'T2VA')?.id).toBe('preferred');
    expect(
      resolveH3Workflow({ ...settings, workflows: [make('other', false)] }, 'T2VA'),
    ).toBeUndefined();
  });
});
