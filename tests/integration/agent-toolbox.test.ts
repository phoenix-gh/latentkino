import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { ProjectService } from '../../src/features/projects/service';
import { LlmClient } from '../../src/features/authoring/llm-client';
import { H3ToolService } from '../../src/features/h3-tool/service';
import { AgentToolboxService } from '../../src/features/agent/toolbox-service';
import { DEFAULT_H3_INPUT } from '../../src/features/h3-tool/types';
import { adapterTemplatePath } from '../../src/features/prompts/adapter-templates';
import { BUILTIN_ADAPTER_IDS } from '../../src/shared/prompt-adapter';
import { MODE_REQUIREMENTS } from '../../src/shared/generation-modes';

const cleanup: (() => void)[] = [];

afterEach(() => {
  cleanup.splice(0).forEach((action) => action());
});

/** 只配置文生视频和参考模式的 H3 工作流，用来检查能力说明会区分已配置和未配置的模式。 */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mk-agent-toolbox-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  const assets = new AssetService(db, join(root, 'media'));
  const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
  const connection = settings.saveComfyService({
    name: 'H3 server',
    baseUrl: 'http://127.0.0.1:1',
    headers: [],
    enabled: true,
  });
  db.put('workflow', randomUUID(), {
    name: 'H3',
    enabled: true,
    serviceId: connection.id,
    outputType: 'video',
    modes: ['T2VA', 'Reference'],
    template: {
      '1': {
        class_type: 'MiniMaxH3ReferenceToVideo',
        inputs: { prompt: '', length: 0, width: 0, height: 0 },
      },
      '3': { class_type: 'SaveVideo', inputs: {} },
    },
    mappings: [
      { source: 'prompt', nodeId: '1', input: 'prompt', required: true },
      { source: 'durationSeconds', nodeId: '1', input: 'length', transform: 'secondsToFrames' },
      { source: 'width', nodeId: '1', input: 'width' },
      { source: 'height', nodeId: '1', input: 'height' },
    ],
    minSeconds: 4,
    maxSeconds: 20,
    durationOptions: [],
    maxReferences: 9,
    outputNodes: ['3'],
    continuation: false,
  });
  const jobs = new GenerationService(db, new ProjectService(db), assets, settings, () => {});
  const tool = new H3ToolService(db, assets.media, settings, jobs, new LlmClient(), () => {});
  const service = new AgentToolboxService(db, settings, tool);
  cleanup.push(() => {
    jobs.stop();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { db, tool, service };
}

test('capabilities only report durations and resolutions for configured video modes', () => {
  const { service } = fixture();
  const capabilities = service.capabilities();
  const textToVideo = capabilities.video.modes.find((entry) => entry.mode === 'T2VA');
  const firstFrame = capabilities.video.modes.find((entry) => entry.mode === 'I2VA');
  // 工作流允许 20 秒，但 H3 工具上限是 15 秒，能力说明取两者的交集。
  expect(textToVideo).toMatchObject({
    configured: true,
    seconds: { min: 4, max: 15, options: [] },
    resolutions: ['480p', '720p'],
  });
  expect(firstFrame).toMatchObject({ configured: false, seconds: undefined, resolutions: [] });
  expect(capabilities.video.aspectRatios).toContain('9:16');
  expect(capabilities.video.referenceLimits).toEqual({ image: 9, video: 3, audio: 3 });
  expect(capabilities.image.resolutions).toEqual(['1K', '2K', '4K']);
});

test('prompt guide returns mode rules and the effective H3 rewrite template', () => {
  const { service } = fixture();
  const guide = service.promptGuide({ target: 'I2VA' });
  expect(guide).toMatchObject({
    target: 'I2VA',
    modeRequirements: MODE_REQUIREMENTS.I2VA,
    rewriteTemplate: {
      path: adapterTemplatePath(BUILTIN_ADAPTER_IDS.h3, 'I2VA'),
      customized: false,
    },
  });
  expect(service.promptGuide({ target: 'image' })).toMatchObject({ target: 'image' });
  expect(() => service.promptGuide({ target: 'unknown' })).toThrow();
});

test('history summarizes tool jobs without the full generation snapshot', async () => {
  const { db, tool, service } = fixture();
  const job = await tool.create({
    ...DEFAULT_H3_INPUT,
    prompt: '雨夜街头，女主角回头',
    aspectRatio: '9:16',
    seconds: 6,
  });
  const fileId = randomUUID();
  db.put('result', randomUUID(), { jobId: job.id, fileId }, undefined, job.id);
  const history = service.history({ kind: 'video' });
  expect(history.total).toBe(1);
  expect(history.items[0]).toMatchObject({
    jobId: job.id,
    prompt: '雨夜街头，女主角回头',
    mode: 'T2VA',
    aspectRatio: '9:16',
    seconds: 6,
    results: [{ fileId }],
  });
  expect(history.items[0]).not.toHaveProperty('snapshot');
  expect(service.history({ kind: 'image' }).total).toBe(0);
});
