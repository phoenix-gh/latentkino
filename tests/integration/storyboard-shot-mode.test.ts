import { test, expect, vi } from 'vitest';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import type { Mode } from '../../src/shared/domain';
import { shotModeIssue } from '../../src/features/storyboard/shot-mode';
import { generationIssue } from '../../src/features/storyboard/board-production';
import { saveAdapterTemplate } from '../helpers/prompt-overrides';
import { BUILTIN_ADAPTER_IDS } from '../../src/shared/prompt-adapter';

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
    expect(shotModeIssue('I2VA', board.get({ videoId: video.id }).shots[1])).toBeTruthy();
    board.save({
      videoId: video.id,
      expectedRevision: revision(),
      shots: board
        .get({ videoId: video.id })
        .shots.map((shot, index) => (index === 1 ? { ...shot, generationMode: 'T2VA' } : shot)),
    });
    expect(f.projects.workspace(video.id).segments[0].generationMode).toBe('Reference');
  }));

const GRID_TIMELINE = '00-02s：林夏拆开信封\n02-05s：林夏抬头看向窗外';

/** 第一个分镜段改为宫格：合法时间线、宫格提示词，并采用一张宫格图。 */
async function adoptGrid(f: Fixture, context: Awaited<ReturnType<typeof setup>>) {
  const { video, board, revision } = context;
  const [shot, second] = board.get({ videoId: video.id }).shots;
  board.save({
    videoId: video.id,
    expectedRevision: revision(),
    shots: [
      {
        ...shot,
        motionIntent: GRID_TIMELINE,
        imageKind: 'grid',
        gridPrompt: { zh: '宫格', en: 'grid' },
      },
      second,
    ],
  });
  const gridAsset = board.imageAsset({ videoId: video.id, shotId: shot.id, kind: 'grid' });
  const gridVersion = await f.assets.addVersion(
    gridAsset.id,
    resolve('tests/fixtures/visuals/forest.png'),
  );
  board.adopt({
    videoId: video.id,
    shotId: shot.id,
    versionId: gridVersion.id,
    expectedRevision: revision(),
  });
  return { shotId: shot.id, gridAsset, gridVersion };
}

test('an adopted grid submits references first and the storyboard last', () =>
  withContinuousFixture(async (f) => {
    const context = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    const { gridVersion } = await adoptGrid(f, context);
    const [first] = f.projects.workspace(context.video.id).segments;
    expect(first.generationMode).toBe('Reference');
    expect(first.references).toEqual([
      { assetVersionId: context.characterVersion.id, role: 'character', slot: 0 },
      { assetVersionId: gridVersion.id, role: 'storyboard', slot: 1 },
    ]);
  }));

test('the rewrite prompt numbers the storyboard and forbids stitching it', () =>
  withContinuousFixture(async (f) => {
    const context = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    await adoptGrid(f, context);
    saveAdapterTemplate(f.db, {
      adapterId: BUILTIN_ADAPTER_IDS.genericVideo,
      mode: 'Reference',
      systemPrompt: 'guide',
      taskPrompt: '{{reference_assets}}\n---\n{{storyboard_grid}}\n---\n{{mode_requirements}}',
    });
    const generate = vi.fn(async (..._args: any[]) => JSON.stringify({ zh: '中', en: 'en' }));
    const settings = new SettingsService(f.db, f.assets.media.root, {
      get: () => '',
      set: () => {},
    });
    settings.saveProvider({
      name: 'mock',
      baseUrl: 'http://localhost/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 1000 }],
    });
    const author = new AuthoringService(f.db, f.projects, settings, { generate } as any);
    const [first] = f.projects.workspace(context.video.id).segments;
    await author.generatePrompts({
      videoId: context.video.id,
      segmentId: first.id,
      step: 'adapt',
      direct: true,
    });
    const messages = generate.mock.calls[0][2];
    const task = messages
      .filter((message: any) => message.role === 'user')
      .flatMap((message: any) =>
        Array.isArray(message.content)
          ? message.content
              .filter((part: any) => part.type === 'text')
              .map((part: any) => part.text)
          : [message.content],
      )
      .join('\n');
    const [references, grid, requirements] = task.split('\n---\n');
    const storyboard = JSON.parse(references).at(-1);
    expect(storyboard).toMatchObject({ number: 2, inputRole: 'storyboard', name: '故事板' });
    expect(JSON.parse(grid)).toMatchObject({ number: 2, rows: 1, cols: 2 });
    expect(JSON.parse(grid).panels).toHaveLength(2);
    expect(requirements).toContain(
      '图2 是宫格故事板，仅参考其镜头设计、动作节奏、景别和运镜，禁止直接拼接或复制故事板画面。',
    );
  }));

test('changing the adopted grid marks the adopted video for review', () =>
  withContinuousFixture(async (f) => {
    const context = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    const { shotId, gridAsset } = await adoptGrid(f, context);
    const [first] = f.projects.workspace(context.video.id).segments;
    f.db.put('segment', first.id, { ...first, adoptedResultId: 'result-1' }, first.revision);
    const another = await f.assets.addVersion(
      gridAsset.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    context.board.adopt({
      videoId: context.video.id,
      shotId,
      versionId: another.id,
      expectedRevision: context.revision(),
    });
    expect(f.projects.workspace(context.video.id).segments[0].continuityState).toBe('needs_review');
  }));

test('the storyboard counts toward the reference limit', () =>
  withContinuousFixture(async (f) => {
    const context = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    await adoptGrid(f, context);
    const [first] = f.projects.workspace(context.video.id).segments;
    const segment = { ...first, prompts: { ...first.prompts, en: 'prompt' } };
    expect(
      generationIssue(segment, {
        minSeconds: 1,
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 1,
      }),
    ).toBe('参考素材超过生成方案上限 1 张。');
  }));
