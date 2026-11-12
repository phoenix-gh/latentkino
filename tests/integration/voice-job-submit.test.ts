/**
 * Reference 段落提交：角色默认音色写入任务快照，处理任务时按快照上传参考音频，
 * 并填入工作流的 ref_audios 列表；工作流不接收音频时不上传。
 */
import { expect, test } from 'vitest';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { VoiceAssetService } from '../../src/features/assets/voice-service';
import { HistoryService } from '../../src/features/history/service';
import { detectListBindings } from '../../src/features/workflows/list-bindings';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import type { ApiWorkflow, Asset, AssetVersion, Job } from '../../src/shared/domain';

interface ComfyRecord {
  uploads: string[];
  prompts: ApiWorkflow[];
}

async function withComfy(run: (baseUrl: string, record: ComfyRecord) => Promise<void>) {
  const record: ComfyRecord = { uploads: [], prompts: [] };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/upload/image') {
        const name = /filename="([^"]+)"/.exec(body)?.[1] ?? 'unknown';
        record.uploads.push(name);
        response.end(JSON.stringify({ name, subfolder: '' }));
      } else if (request.url === '/prompt') {
        record.prompts.push(JSON.parse(body).prompt);
        response.end(JSON.stringify({ prompt_id: randomUUID() }));
      } else if (request.url === '/queue') {
        response.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
      } else response.end('{}');
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`, record);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
}

/** 按 MiniMax H3 参考生视频裁剪：参考图和参考音频都是动态列表输入。 */
function referenceTemplate(withAudio: boolean): ApiWorkflow {
  return {
    '1': { class_type: 'SaveVideo', inputs: { video: ['2', 0] } },
    '2': {
      class_type: 'MiniMaxH3ReferenceToVideo',
      inputs: {
        prompt: '',
        'ref_images.ref_image_0': ['3', 0],
        ...(withAudio ? { 'ref_audios.ref_audio_0': ['4', 0] } : {}),
      },
    },
    '3': { class_type: 'LoadImage', inputs: { image: 'placeholder.png' } },
    ...(withAudio
      ? { '4': { class_type: 'LoadAudio', inputs: { audio: 'placeholder.wav' } } }
      : {}),
  };
}

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

async function setupVoiceSegment(f: Fixture, baseUrl: string, withAudio: boolean) {
  const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
  const service = settings.saveComfyService({ name: 'test', baseUrl, headers: [], enabled: true });
  const template = referenceTemplate(withAudio);
  const workflow = f.db.put('workflow', randomUUID(), {
    name: 'H3 参考',
    serviceId: service.id,
    outputType: 'video',
    enabled: true,
    modes: ['Reference'],
    template,
    mappings: [{ source: 'prompt', nodeId: '2', input: 'prompt' }],
    listBindings: detectListBindings(template),
    outputNodes: ['1'],
    maxSeconds: 10,
    maxReferences: 4,
    durationOptions: [],
  }).data as { id: string };
  const character = f.assets.create({ projectId: f.project.id, type: 'character', name: '小明' });
  const image = await f.assets.addVersion(
    character.id,
    resolve('tests/fixtures/visuals/forest.png'),
  );
  const tone = join(f.root, 'tone.wav');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=6',
    tone,
  ]);
  const voices = new VoiceAssetService(f.db, f.assets);
  const voice = f.assets.create({ projectId: f.project.id, type: 'voice', name: '小明的声音' });
  const firstVoiceVersion = await voices.importVoice({
    assetId: voice.id,
    path: tone,
    startSeconds: 0,
    endSeconds: 5,
  });
  f.assets.setDefaultVoice({
    assetId: character.id,
    expectedRevision: f.db.require<Asset>('asset', character.id).revision,
    voiceAssetId: voice.id,
  });
  // 持续镜头只支持 T2VA/I2VA；参考音频用于分镜制作的 Reference 段落。
  const video = f.projects.workspace(f.video.id).video;
  f.db.put(
    'video',
    video.id,
    {
      ...video,
      productionMode: 'storyboard',
      stageStates: { ...video.stageStates, plan: 'confirmed' },
    },
    video.revision,
  );
  const segment = f.projects.workspace(f.video.id).segments[0];
  const saved = f.projects.saveSegment({
    ...segment,
    generationMode: 'Reference',
    references: [{ assetVersionId: image.id, role: 'character', slot: 0 }],
    prompts: { zh: '小明说你好', en: 'Hi', submitLanguage: 'zh', syncState: 'synced' },
  });
  // 写入后的版本号会加一，确认版本与之对齐，表示方案已确认。
  f.db.put(
    'segment',
    saved.id,
    { ...saved, confirmedRevision: saved.revision + 1 },
    saved.revision,
  );
  // 修改段落会把方案阶段重置为未确认，测试直接视为已确认。
  const edited = f.projects.workspace(f.video.id).video;
  f.db.put(
    'video',
    edited.id,
    { ...edited, stageStates: { ...edited.stageStates, plan: 'confirmed' } },
    edited.revision,
  );
  const jobs = new GenerationService(f.db, f.projects, f.assets, settings, () => {});
  const enqueue = () =>
    jobs.enqueue({
      videoId: f.video.id,
      segmentIds: [segment.id],
      workflowIds: { Reference: workflow.id },
    })[0] as Job;
  return { jobs, voices, voice, character, image, firstVoiceVersion, tone, enqueue };
}

test('Reference 段落提交上传角色音色并写入快照', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl, record) => {
      const setup = await setupVoiceSegment(f, baseUrl, true);
      try {
        const job = setup.enqueue();

        expect(job.snapshot.voices).toEqual([
          expect.objectContaining({
            speakerAssetId: setup.character.id,
            voiceVersionId: setup.firstVoiceVersion.id,
            speaker: 'S1',
            audioNumber: 1,
          }),
        ]);
        await setup.jobs.tick();
        expect(record.uploads).toEqual([
          expect.stringMatching(/\.png$/),
          `${setup.firstVoiceVersion.fileId}.wav`,
        ]);
        const submitted = record.prompts[0];
        const audioSlot = submitted['2'].inputs['ref_audios.ref_audio_0'] as [string, number];
        expect(submitted[audioSlot[0]].inputs.audio).toBe(`${setup.firstVoiceVersion.fileId}.wav`);
      } finally {
        setup.jobs.stop();
      }
    }),
  ));

test('工作流无音频绑定时不上传不报错', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl, record) => {
      const setup = await setupVoiceSegment(f, baseUrl, false);
      try {
        const job = setup.enqueue();

        expect(job.snapshot.voices).toBeUndefined();
        await setup.jobs.tick();
        expect(record.uploads).toHaveLength(1);
        expect(record.prompts).toHaveLength(1);
      } finally {
        setup.jobs.stop();
      }
    }),
  ));

test('提交后更换音色版本，处理任务仍上传快照中的音色', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl, record) => {
      const setup = await setupVoiceSegment(f, baseUrl, true);
      try {
        setup.enqueue();
        const second = await setup.voices.importVoice({
          assetId: setup.voice.id,
          path: setup.tone,
          startSeconds: 1,
          endSeconds: 4,
        });
        setup.voices.adoptVoice({
          assetId: setup.voice.id,
          versionId: second.id,
          expectedRevision: f.db.require<Asset>('asset', setup.voice.id).revision,
        });

        await setup.jobs.tick();

        expect(record.uploads).toContain(`${setup.firstVoiceVersion.fileId}.wav`);
        expect(record.uploads).not.toContain(`${second.fileId}.wav`);
      } finally {
        setup.jobs.stop();
      }
    }),
  ));

test('音色文件缺失时阻止提交并指明角色', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl) => {
      const setup = await setupVoiceSegment(f, baseUrl, true);
      try {
        const version = f.db.require<AssetVersion>('asset_version', setup.firstVoiceVersion.id);
        unlinkSync(f.assets.media.resolve(version.fileId));

        expect(() => setup.enqueue()).toThrow(
          expect.objectContaining({
            code: 'MISSING_INPUT',
            message: expect.stringContaining('小明'),
          }),
        );
      } finally {
        setup.jobs.stop();
      }
    }),
  ));

test('恢复历史参数时按快照恢复音色，并记录当时的音色签名', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl) => {
      const setup = await setupVoiceSegment(f, baseUrl, true);
      try {
        const job = setup.enqueue();
        const result = f.db.put('result', randomUUID(), {
          jobId: job.id,
          videoId: f.video.id,
          segmentId: job.segmentId,
          projectId: f.project.id,
          fileId: setup.firstVoiceVersion.fileId,
        }).data as { id: string };
        const otherVoice = f.assets.create({
          projectId: f.project.id,
          type: 'voice',
          name: '另一个声音',
        });
        await setup.voices.importVoice({
          assetId: otherVoice.id,
          path: setup.tone,
          startSeconds: 0,
          endSeconds: 3,
        });
        f.assets.setDefaultVoice({
          assetId: setup.character.id,
          expectedRevision: f.db.require<Asset>('asset', setup.character.id).revision,
          voiceAssetId: otherVoice.id,
        });

        const restored = new HistoryService(f.db, f.projects).restore({
          videoId: f.video.id,
          resultId: result.id,
        });

        expect(restored.voiceOverrides).toEqual({ [setup.character.id]: setup.voice.id });
        expect(restored.promptsVoiceSignature).toBe(
          `${setup.character.id}:${setup.firstVoiceVersion.id}`,
        );
      } finally {
        setup.jobs.stop();
      }
    }),
  ));
