/**
 * 角色音色进入参考生视频的提示词：固定转换写出 <Audio N> 定义，LLM 编写时随 reference_audios 交给模型；
 * 工作流不接收参考音频时不写；适配完成后记录音色签名，用于提示“音色已变化”。
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { AuthoringService } from '../../src/features/authoring/service';
import { AssetService } from '../../src/features/assets/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import type { Asset, ListBinding, Video } from '../../src/shared/domain';

let root: string;
let db: StudioDb;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-voice-prompts-'));
  db = openDatabase(join(root, 'db.sqlite'));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const AUDIO_BINDING: ListBinding = {
  source: 'referenceAudios',
  mediaKind: 'audio',
  nodeId: '1',
  inputPattern: 'ref_audios.ref_audio_{n}',
  startIndex: 0,
  loader: { nodeId: '2', input: 'audio' },
  required: false,
};

async function setup(options: { useLlm: boolean; acceptsAudio: boolean }) {
  const projects = new ProjectService(db);
  const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
  settings.saveProvider({
    name: 'mock',
    baseUrl: 'http://localhost/v1',
    headers: [],
    enabled: true,
    models: [{ id: 'm', model: 'm', name: 'm', timeoutMs: 1000 }],
  });
  settings.setH3UseLlm(options.useLlm);
  db.put('workflow', 'wf-h3', {
    name: 'H3',
    enabled: true,
    outputType: 'video',
    modes: ['Reference'],
    template: {
      '1': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: {} },
      '2': { class_type: 'LoadAudio', inputs: { audio: '' } },
    },
    listBindings: options.acceptsAudio ? [AUDIO_BINDING] : [],
  });
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({ projectId: project.id, title: 'V' });
  const created = db.require<Video>('video', video.id);
  db.put('video', video.id, { ...created, videoWorkflowId: 'wf-h3' }, created.revision);
  const assets = new AssetService(db, join(root, 'media'));
  const imagePath = join(root, 'reference.png');
  writeFileSync(
    imagePath,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lWQAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  const field = assets.create({ projectId: project.id, type: 'scene', name: '草地' });
  const hero = assets.create({ projectId: project.id, type: 'character', name: '小刺' });
  const fieldVersion = await assets.addVersion(field.id, imagePath);
  const heroVersion = await assets.addVersion(hero.id, imagePath);
  // 提示词只用到音色资料和采用版本，音频文件本身不参与，这里复用图片文件即可。
  const voice = assets.create({
    projectId: project.id,
    type: 'voice',
    name: '小刺的声音',
    description: '沙哑的少年音',
  });
  const file = await assets.media.importFile(imagePath);
  const voiceVersion = assets.addFileVersion(voice.id, file.id, undefined, null);
  const voiceAsset = db.require<Asset>('asset', voice.id);
  db.put(
    'asset',
    voice.id,
    { ...voiceAsset, adoptedVersionId: voiceVersion.id },
    voiceAsset.revision,
  );
  assets.setDefaultVoice({
    assetId: hero.id,
    expectedRevision: db.require<Asset>('asset', hero.id).revision,
    voiceAssetId: voice.id,
  });
  const generate = vi.fn(async (): Promise<string> =>
    JSON.stringify({ zh: '中文', en: 'English' }),
  );
  const author = new AuthoringService(db, projects, settings, { generate } as never);
  author.save({
    videoId: video.id,
    stage: 'storyboard',
    content: [
      {
        title: '草地',
        description: `@[小刺](${heroVersion.id})跑过@[草地](${fieldVersion.id})`,
        seconds: 4,
        generationMode: 'Reference',
        referenceVersionIds: [fieldVersion.id, heroVersion.id],
        shots: [
          {
            start: 0,
            end: 4,
            text: `@[小刺](${heroVersion.id})喊了一声@[草地](${fieldVersion.id})`,
          },
        ],
      },
    ],
  });
  new StoryboardService(db, projects, assets, settings, {} as never, {} as never).get({
    videoId: video.id,
  });
  const segment = () => projects.workspace(video.id).segments[0];
  const write = () =>
    author.generatePrompts({
      videoId: video.id,
      segmentId: segment().id,
      step: 'adapt',
      workflowId: 'wf-h3',
    });
  return { segment, write, generate, hero, voiceVersion };
}

test('固定转换为角色音色写出 Audio 定义，编号对应角色图片', async () => {
  const { write } = await setup({ useLlm: false, acceptsAudio: true });

  const written = await write();

  expect(written.prompts.zh).toContain('<Audio 1> 是 <Subject 2>（S1）的音色参考：沙哑的少年音。');
});

test('工作流不接收参考音频时不写 Audio 定义', async () => {
  const { write } = await setup({ useLlm: false, acceptsAudio: false });

  const written = await write();

  expect(written.prompts.zh).not.toContain('<Audio');
});

test('LLM 编写时 reference_audios 交给模型', async () => {
  const { write, generate } = await setup({ useLlm: true, acceptsAudio: true });

  await write();

  const request = JSON.stringify((generate.mock.calls.at(-1) as unknown[])[2]);
  expect(request).toContain('<Audio 1>');
  expect(request).toContain('<Subject 2>');
  expect(request).toContain('沙哑的少年音');
});

test('适配完成后记录音色签名', async () => {
  const { write, segment, hero, voiceVersion } = await setup({ useLlm: false, acceptsAudio: true });

  await write();

  expect(segment().promptsVoiceSignature).toBe(`${hero.id}:${voiceVersion.id}`);
});
