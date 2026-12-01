import { expect, test } from 'vitest';
import { compileWorkflow, exposedParamKey } from '../../src/features/workflows/compiler';
import { BINDING_SOURCES } from '../../src/features/workflows/binding-rules';
import {
  DEFAULT_INSTRUMENTAL_LYRICS,
  isMusicWorkflow,
  isSpeechWorkflow,
  normalizeAudioCapabilities,
  resolveAudioCapabilities,
} from '../../src/features/workflows/audio-capabilities';
import type { Workflow } from '../../src/shared/domain';

test('BINDING_SOURCES 包含音乐工作流所需的 lyrics、negativePrompt、durationSeconds 与 seed', () => {
  expect(BINDING_SOURCES).toContain('prompt');
  expect(BINDING_SOURCES).toContain('lyrics');
  expect(BINDING_SOURCES).toContain('negativePrompt');
  expect(BINDING_SOURCES).toContain('durationSeconds');
  expect(BINDING_SOURCES).toContain('seed');
});

test('ComfyUI 音乐工作流编译支持绑定提示词、歌词、负面提示词、时长与种子', () => {
  const workflow: Pick<Workflow, 'template' | 'mappings'> = {
    template: {
      '1': {
        class_type: 'TextEncodeAceStepAudio',
        inputs: { tags: '', lyrics: '', negative: '' },
      },
      '2': {
        class_type: 'EmptyAceStepLatentAudio',
        inputs: { seconds: 10 },
      },
      '3': {
        class_type: 'KSampler',
        inputs: { seed: 0 },
      },
    },
    mappings: [
      { source: 'prompt', nodeId: '1', input: 'tags' },
      { source: 'lyrics', nodeId: '1', input: 'lyrics' },
      { source: 'negativePrompt', nodeId: '1', input: 'negative' },
      { source: 'durationSeconds', nodeId: '2', input: 'seconds' },
      { source: 'seed', nodeId: '3', input: 'seed' },
    ],
  };

  const compiled = compileWorkflow(workflow, {
    prompt: '110 BPM, warm acoustic guitar, instrumental only',
    lyrics: '[instrumental]',
    negativePrompt: 'vocals, singing',
    durationSeconds: 45,
    seed: 123456,
  });

  expect(compiled['1'].inputs).toEqual({
    tags: '110 BPM, warm acoustic guitar, instrumental only',
    lyrics: '[instrumental]',
    negative: 'vocals, singing',
  });
  expect(compiled['2'].inputs.seconds).toBe(45);
  expect(compiled['3'].inputs.seed).toBe(123456);
});

test('resolveAudioCapabilities 优先读取工作流显式能力，未配置时按映射自动推断', () => {
  // Stable Audio：未手动配置 audioCapabilities，只绑定了 prompt 与 durationSeconds
  const stableAudio = resolveAudioCapabilities({
    mappings: [
      { source: 'prompt', nodeId: '1', input: 'prompt' },
      { source: 'durationSeconds', nodeId: '2', input: 'seconds' },
    ],
  });
  expect(stableAudio).toEqual({
    role: undefined,
    supportsInstrumental: true,
    supportsLyrics: false,
    supportsDuration: true,
    supportsNegativePrompt: false,
    supportsSeed: false,
    instrumentalLyrics: DEFAULT_INSTRUMENTAL_LYRICS,
  });

  // MiniMax Music：显式声明音乐用途、支持歌词但无时长/种子，纯音乐占位清空
  const minimax = resolveAudioCapabilities({
    mappings: [
      { source: 'prompt', nodeId: '1', input: 'prompt' },
      { source: 'lyrics', nodeId: '1', input: 'lyrics' },
    ],
    audioCapabilities: {
      role: 'music',
      supportsInstrumental: true,
      supportsLyrics: true,
      supportsDuration: false,
      supportsNegativePrompt: false,
      supportsSeed: false,
      instrumentalLyrics: '',
    },
  });
  expect(minimax).toEqual({
    role: 'music',
    supportsInstrumental: true,
    supportsLyrics: true,
    supportsDuration: false,
    supportsNegativePrompt: false,
    supportsSeed: false,
    instrumentalLyrics: '',
  });
});

test('音频用途过滤：音乐制作与语音合成工作流互不干扰，未指定用途时两边兼容', () => {
  const musicOnly = {
    enabled: true,
    outputType: 'audio' as const,
    mappings: [],
    audioCapabilities: { role: 'music' as const },
  };
  const speechOnly = {
    enabled: true,
    outputType: 'audio' as const,
    mappings: [],
    audioCapabilities: { role: 'speech' as const },
  };
  const legacyAudio = {
    enabled: true,
    outputType: 'audio' as const,
    mappings: [],
  };

  expect(isMusicWorkflow(musicOnly)).toBe(true);
  expect(isSpeechWorkflow(musicOnly)).toBe(false);
  expect(isMusicWorkflow(speechOnly)).toBe(false);
  expect(isSpeechWorkflow(speechOnly)).toBe(true);
  expect(isMusicWorkflow(legacyAudio)).toBe(true);
  expect(isSpeechWorkflow(legacyAudio)).toBe(true);
  expect(normalizeAudioCapabilities('video', { role: 'music' })).toBeUndefined();
});

test('compileWorkflow 支持写入工作流自定义的暴露高级参数（BPM、调式、开关等）', () => {
  const compiled = compileWorkflow(
    {
      template: {
        '94': {
          class_type: 'TextEncodeAceStepAudio1.5',
          inputs: {
            tags: '',
            bpm: 95,
            keyscale: 'E minor',
            generate_audio_codes: true,
          },
        },
      },
      mappings: [{ source: 'prompt', nodeId: '94', input: 'tags' }],
      exposedParams: [
        { id: 'bpm', label: '节奏 BPM', nodeId: '94', input: 'bpm', type: 'number' },
        { id: 'key', label: '调式', nodeId: '94', input: 'keyscale', type: 'select' },
        {
          id: 'codes',
          label: '生成音频码',
          nodeId: '94',
          input: 'generate_audio_codes',
          type: 'boolean',
        },
      ],
    },
    {
      prompt: 'warm acoustic guitar',
      [exposedParamKey('bpm')]: 128,
      [exposedParamKey('key')]: 'C major',
      [exposedParamKey('codes')]: false,
    },
  );

  expect(compiled['94'].inputs).toEqual({
    tags: 'warm acoustic guitar',
    bpm: 128,
    keyscale: 'C major',
    generate_audio_codes: false,
  });
});
