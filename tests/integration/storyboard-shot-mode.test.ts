import { test, expect } from 'vitest';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import type { Mode } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

// 两个镜头：第一个引用角色素材，第二个不引用；工作流支持的方式由参数决定。
async function setup(f: Fixture, modes: Mode[]) {
  const video = f.projects.createVideo({ projectId: f.project.id, title: 'Episode', brief: '' });
  const settings = new SettingsService(f.db, f.assets.media.root, { get: () => '', set: () => {} });
  const author = new AuthoringService(f.db, f.projects, settings, {} as any);
  const board = new StoryboardService(f.db, f.projects, f.assets, settings, {} as any, {} as any);
  const comfy = settings.saveComfyService({
    name: 'Mock',
    baseUrl: 'http://localhost:9999',
    headers: [],
    enabled: true,
  });
  const workflow = new WorkflowService(f.db).save({
    name: 'Video',
    serviceId: comfy.id,
    outputType: 'video',
    template: { '1': { class_type: 'SaveVideo', inputs: {} } },
    mappings: [],
    outputNodes: ['1'],
    maxSeconds: 10,
    modes,
  });
  f.projects.save({ ...f.project, videoWorkflowId: workflow.id });
  const character = f.assets.create({
    projectId: f.project.id,
    videoId: video.id,
    type: 'character',
    name: '林夏',
    description: '',
    prompt: '',
  });
  const characterVersion = await f.assets.addVersion(
    character.id,
    resolve('tests/fixtures/visuals/forest.png'),
  );
  author.save({
    videoId: video.id,
    stage: 'storyboard',
    content: [
      { title: 'First', description: 'opens letter', seconds: 5 },
      { title: 'Second', description: 'looks outside', seconds: 5 },
    ],
  });
  const [first, second] = board.get({ videoId: video.id }).shots;
  const revision = () => f.projects.workspace(video.id).video.revision;
  board.save({
    videoId: video.id,
    expectedRevision: revision(),
    shots: [
      {
        ...first,
        referenceVersionIds: [characterVersion.id],
        description: `@[林夏](${characterVersion.id}) 拆开信封`,
      },
      second,
    ],
  });
  return { video, author, board, characterVersion, revision };
}

test('shots with references plan as reference-to-video and mentions become numbered names', () =>
  withContinuousFixture(async (f) => {
    const { video, author, characterVersion } = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    await author.generate({ videoId: video.id, stage: 'plan' });
    const [first, second] = f.projects.workspace(video.id).segments;
    expect(first.generationMode).toBe('Reference');
    expect(first.references).toEqual([
      { assetVersionId: characterVersion.id, role: 'character', slot: 0 },
    ]);
    expect(first.description).toBe('林夏（图1） 拆开信封');
    expect(second.generationMode).toBe('T2VA');
  }));

test('without reference support the shot falls back to text and mentions become plain names', () =>
  withContinuousFixture(async (f) => {
    const { video, author } = await setup(f, ['T2VA', 'I2VA']);
    await author.generate({ videoId: video.id, stage: 'plan' });
    const [first] = f.projects.workspace(video.id).segments;
    expect(first.generationMode).toBe('T2VA');
    expect(first.description).toBe('林夏 拆开信封');
  }));

test('an adopted storyboard image becomes the first frame and keeps the chosen references', () =>
  withContinuousFixture(async (f) => {
    const { video, author, board, characterVersion, revision } = await setup(f, [
      'T2VA',
      'I2VA',
      'Reference',
    ]);
    const [shot] = board.get({ videoId: video.id }).shots;
    const image = board.imageAsset({ videoId: video.id, shotId: shot.id });
    const frame = await f.assets.addVersion(image.id, resolve('tests/fixtures/visuals/forest.png'));
    board.adopt({
      videoId: video.id,
      shotId: shot.id,
      versionId: frame.id,
      expectedRevision: revision(),
    });
    await author.generate({ videoId: video.id, stage: 'plan' });
    const [first] = f.projects.workspace(video.id).segments;
    expect(first.generationMode).toBe('I2VA');
    expect(first.references).toEqual([
      { assetVersionId: frame.id, role: 'first_frame', slot: 0 },
      { assetVersionId: characterVersion.id, role: 'character', slot: 1 },
    ]);
  }));

test('a manually chosen mode without its required input blocks segment planning', () =>
  withContinuousFixture(async (f) => {
    const { video, author, board, revision } = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    const shots = board.get({ videoId: video.id }).shots;
    board.save({
      videoId: video.id,
      expectedRevision: revision(),
      shots: shots.map((shot, index) =>
        index === 1 ? { ...shot, generationMode: 'I2VA' as const } : shot,
      ),
    });
    await expect(author.generate({ videoId: video.id, stage: 'plan' })).rejects.toThrow(
      '镜头 2「Second」：首帧生视频需要先采用一张分镜图。',
    );
    board.save({
      videoId: video.id,
      expectedRevision: revision(),
      shots: board
        .get({ videoId: video.id })
        .shots.map((shot, index) => (index === 1 ? { ...shot, generationMode: 'T2VA' } : shot)),
    });
    await author.generate({ videoId: video.id, stage: 'plan' });
    expect(f.projects.workspace(video.id).segments[0].generationMode).toBe('Reference');
  }));
