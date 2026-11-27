/**
 * 分镜段参考素材的参考方式：保存在分镜段上，进入参考生视频的 H3 提示词。
 * 固定转换直接写进 retention_analysis；LLM 编写时随引用图片清单交给模型；改了参考方式，段落内容算作已改。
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
import type { Video } from '../../src/shared/domain';

let root: string;
let db: StudioDb;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-retention-'));
  db = openDatabase(join(root, 'db.sqlite'));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

async function setup(useLlm: boolean) {
  const projects = new ProjectService(db);
  const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
  settings.saveProvider({
    name: 'mock',
    baseUrl: 'http://localhost/v1',
    headers: [],
    enabled: true,
    models: [{ id: 'm', model: 'm', name: 'm', timeoutMs: 1000 }],
  });
  settings.setH3UseLlm(useLlm);
  db.put('workflow', 'wf-h3', {
    name: 'H3',
    enabled: true,
    outputType: 'video',
    modes: ['Reference'],
    template: { '1': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: {} } },
  });
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({ projectId: project.id, title: 'V' });
  // 视频绑定 H3 参考生视频工作流，分镜段才按参考生视频处理。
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
  const field = assets.create({
    projectId: project.id,
    type: 'scene',
    name: '草地',
    description: '开阔的草地',
  });
  const hero = assets.create({
    projectId: project.id,
    type: 'character',
    name: '小刺',
    brief: '小刺猬',
  });
  const fieldVersion = await assets.addVersion(field.id, imagePath);
  const heroVersion = await assets.addVersion(hero.id, imagePath);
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
          { start: 0, end: 4, text: `@[小刺](${heroVersion.id})跑过@[草地](${fieldVersion.id})` },
        ],
      },
    ],
  });
  const storyboard = new StoryboardService(
    db,
    projects,
    assets,
    settings,
    {} as never,
    {} as never,
  );
  const [shot] = storyboard.get({ videoId: video.id }).shots;
  const revision = () => db.require<Video>('video', video.id).revision;
  const segment = () => projects.workspace(video.id).segments[0];
  const saveRetention = () =>
    storyboard.save({
      videoId: video.id,
      expectedRevision: revision(),
      shots: [
        {
          ...shot,
          referenceRetention: {
            [fieldVersion.id]: { level: 'weak_reference', note: '只参考草地的色调和氛围。' },
          },
        },
      ],
    });
  const write = () =>
    author.generatePrompts({
      videoId: video.id,
      segmentId: segment().id,
      step: 'adapt',
      workflowId: 'wf-h3',
    });
  return { storyboard, video, segment, saveRetention, write, generate };
}

test('参考方式保存在分镜段上，改了以后段落内容算作已改', async () => {
  const { storyboard, video, segment, saveRetention } = await setup(false);
  const before = segment().planSource?.boardSignature;
  saveRetention();
  const [saved] = storyboard.get({ videoId: video.id }).shots;
  expect(Object.values(saved.referenceRetention ?? {})).toEqual([
    { level: 'weak_reference', note: '只参考草地的色调和氛围。' },
  ]);
  expect(segment().planSource?.boardSignature).not.toBe(before);
});

test('固定转换按参考方式写 retention_analysis，没设置的场景用系统默认部分保留', async () => {
  const { saveRetention, write } = await setup(false);
  let written = await write();
  expect(written.prompts.zh).toContain('partially_preserved - 保留参考图中环境的主要空间布局');
  saveRetention();
  written = await write();
  expect(written.prompts.zh).toContain('weak_reference - 只参考草地的色调和氛围。');
  expect(written.prompts.zh).toContain(
    'fully_preserved - 保留角色的外貌、体型、配色、服装和标志性特征',
  );
});

test('LLM 编写 H3 时，引用图片清单带上每张图的参考方式和说明', async () => {
  const { saveRetention, write, generate } = await setup(true);
  saveRetention();
  await write();
  const request = JSON.stringify((generate.mock.calls.at(-1) as unknown[])[2]);
  expect(request).toContain('weak_reference');
  expect(request).toContain('只参考草地的色调和氛围。');
  expect(request).toContain('fully_preserved');
});
