import { test, expect, vi } from 'vitest';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import { KeyframeService } from '../../src/features/storyboard/keyframe-service';
import { keyframeReviewNotice } from '../../src/features/storyboard/plan-source';
import type { BoardShot } from '../../src/features/storyboard/types';
import type { Video } from '../../src/shared/domain';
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
  const keyframes = new KeyframeService(f.db, board, f.assets, {} as any);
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
      {
        title: 'First',
        description: 'opens letter',
        seconds: 5,
        shots: [
          { start: 0, end: 2, text: '林夏拆开信封' },
          { start: 2, end: 5, text: '林夏抬头看向窗外' },
        ],
      },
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
  /** 从素材里选一张图作为第 shotIndex 个分镜段第 beatIndex 个镜头的关键帧。 */
  async function pickKeyframe(shotIndex: number, beatIndex: number) {
    const shot = board.get({ videoId: video.id }).shots[shotIndex];
    return keyframes.pickKeyframeVersion({
      videoId: video.id,
      shotId: shot.id,
      beatId: shot.shots[beatIndex].id,
      versionId: characterVersion.id,
      expectedRevision: revision(),
    });
  }
  function setFirstFrame(shotIndex: number) {
    const shot = board.get({ videoId: video.id }).shots[shotIndex];
    return keyframes.setFirstFrame({
      videoId: video.id,
      shotId: shot.id,
      beatId: shot.shots[0].id,
      expectedRevision: revision(),
      enabled: true,
    });
  }
  return { video, author, board, characterVersion, revision, pickKeyframe, setFirstFrame };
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

test('an adopted first frame alone becomes first-frame generation', () =>
  withContinuousFixture(async (f) => {
    const context = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    await context.pickKeyframe(1, 0);
    const state = context.setFirstFrame(1);
    const keyframe = state.shots[1].shots[0].keyframe!;
    const [, second] = f.projects.workspace(context.video.id).segments;
    expect(second.generationMode).toBe('I2VA');
    expect(second.references).toEqual([
      { assetVersionId: keyframe.adoptedVersionId, role: 'first_frame', slot: 0, shotIndex: 0 },
    ]);
  }));

test('keyframes follow the references and precede the grid storyboard', () =>
  withContinuousFixture(async (f) => {
    const context = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    await context.pickKeyframe(0, 0);
    context.setFirstFrame(0);
    const state = await context.pickKeyframe(0, 1);
    const [first, second] = state.shots[0].shots.map((beat) => beat.keyframe!.adoptedVersionId);
    const { gridVersion } = await adoptGrid(f, context);
    const [segment] = f.projects.workspace(context.video.id).segments;
    expect(segment.generationMode).toBe('Reference');
    expect(segment.references).toEqual([
      { assetVersionId: context.characterVersion.id, role: 'character', slot: 0 },
      { assetVersionId: first, role: 'first_frame', slot: 1, shotIndex: 0 },
      { assetVersionId: second, role: 'keyframe', slot: 2, shotIndex: 1 },
      { assetVersionId: gridVersion.id, role: 'storyboard', slot: 3 },
    ]);
  }));

test('keyframeReviewNotice names shots whose keyframe needs review', () =>
  withContinuousFixture(async (f) => {
    const context = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    await context.pickKeyframe(0, 1);
    const [shot, second] = context.board.get({ videoId: context.video.id }).shots;
    const video = () => f.db.require<Video>('video', context.video.id);
    expect(keyframeReviewNotice(shot, video())).toBeUndefined();
    context.board.save({
      videoId: context.video.id,
      expectedRevision: context.revision(),
      shots: [
        {
          ...shot,
          shots: shot.shots.map((beat, index) => (index === 1 ? { ...beat, text: '改了' } : beat)),
        },
        second,
      ],
    });
    const edited = f.db.require<BoardShot>('board_shot', shot.id);
    expect(keyframeReviewNotice(edited, video())).toBe('Shot 2 的关键帧需要复核');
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

/** 第一个分镜段采用一张宫格图（setup 中的两个镜头各 2 秒以上，可以排成宫格）。 */
async function adoptGrid(f: Fixture, context: Awaited<ReturnType<typeof setup>>) {
  const { video, board, revision } = context;
  const [shot, second] = board.get({ videoId: video.id }).shots;
  board.save({
    videoId: video.id,
    expectedRevision: revision(),
    shots: [{ ...shot, gridPrompt: { zh: '宫格', en: 'grid' } }, second],
  });
  const gridAsset = board.imageAsset({ videoId: video.id, shotId: shot.id });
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

test('the rewrite request carries the summary, the ambience and the keyframe list', () =>
  withContinuousFixture(async (f) => {
    const context = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    const [shot, second] = context.board.get({ videoId: context.video.id }).shots;
    context.board.save({
      videoId: context.video.id,
      expectedRevision: context.revision(),
      shots: [
        {
          ...shot,
          shots: shot.shots.map((beat, index) =>
            index === 0 ? { ...beat, text: '林夏嘶啦一声撕开信封' } : beat,
          ),
          ambience: '窗外的雨声',
          transition: '下一段在窗外',
        },
        second,
      ],
    });
    await context.pickKeyframe(0, 1);
    saveAdapterTemplate(f.db, {
      adapterId: BUILTIN_ADAPTER_IDS.genericVideo,
      mode: 'Reference',
      systemPrompt: 'guide',
      taskPrompt: '{{source_description}}\n---\n{{reference_assets}}',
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
    const task = generate.mock.calls[0][2]
      .filter((message: any) => message.role === 'user')
      .flatMap((message: any) =>
        Array.isArray(message.content)
          ? message.content
              .filter((part: any) => part.type === 'text')
              .map((part: any) => part.text)
          : [message.content],
      )
      .join('\n');
    const [description, references] = task.split('\n---\n');
    expect(description).toBe(
      '本段：林夏（图1） 拆开信封\n环境声：窗外的雨声\n00-02s：林夏嘶啦一声撕开信封\n02-05s：林夏抬头看向窗外',
    );
    // 任务提示词之后系统还会追加输出要求，引用清单只取第一行。
    expect(JSON.parse(references.split('\n')[0]).at(-1)).toMatchObject({
      number: 2,
      inputRole: 'keyframe',
      shot: 2,
    });
  }));

/** 准备一个只输出引用清单的改写模板，返回“改写一次并取出交给改写模型的引用清单”的函数。 */
function referenceListWriter(f: Fixture, videoId: string) {
  saveAdapterTemplate(f.db, {
    adapterId: BUILTIN_ADAPTER_IDS.genericVideo,
    mode: 'Reference',
    systemPrompt: 'guide',
    taskPrompt: '{{reference_assets}}',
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
  return async () => {
    const [first] = f.projects.workspace(videoId).segments;
    await author.generatePrompts({ videoId, segmentId: first.id, step: 'adapt', direct: true });
    const task = generate.mock.calls
      .at(-1)![2]
      .filter((message: any) => message.role === 'user')
      .flatMap((message: any) =>
        Array.isArray(message.content)
          ? message.content
              .filter((part: any) => part.type === 'text')
              .map((part: any) => part.text)
          : [message.content],
      )
      .join('\n');
    // 任务提示词之后系统还会追加输出要求，引用清单只取第一行。
    return JSON.parse(task.split('\n')[0]);
  };
}

test('视频提示词的引用清单里角色只带角色特点，外貌交给参考图，不带简单描述', () =>
  withContinuousFixture(async (f) => {
    const context = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    const character = f.projects
      .workspace(context.video.id)
      .assets.find((asset) => asset.name === '林夏')!;
    f.db.put(
      'asset',
      character.id,
      { ...character, brief: '穿黄色雨衣的短发女孩' },
      character.revision,
    );
    const adaptedReferences = referenceListWriter(f, context.video.id);
    const withoutTraits = await adaptedReferences();
    expect(withoutTraits[0]).toMatchObject({ name: '林夏', type: 'character' });
    expect(JSON.stringify(withoutTraits[0])).not.toContain('黄色雨衣');

    const current = f.db.require<any>('asset', character.id);
    f.assets.updateTraits({
      assetId: character.id,
      expectedRevision: current.revision,
      traits: '性格：胆小又好奇；声音：清脆的女童声',
    });
    const withTraits = await adaptedReferences();
    expect(withTraits[0]).toMatchObject({ traits: '性格：胆小又好奇；声音：清脆的女童声' });
    expect(JSON.stringify(withTraits[0])).not.toContain('黄色雨衣');
  }));

test('a segment with shots but no summary can still be written', () =>
  withContinuousFixture(async (f) => {
    const context = await setup(f, ['T2VA', 'I2VA', 'Reference']);
    const [shot, second] = context.board.get({ videoId: context.video.id }).shots;
    context.board.save({
      videoId: context.video.id,
      expectedRevision: context.revision(),
      shots: [{ ...shot, description: '' }, second],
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
    expect(generate).toHaveBeenCalledTimes(1);
    const segment = f.projects.workspace(context.video.id).segments[0];
    expect(() =>
      author.confirm({ videoId: context.video.id, stage: 'plan', segmentIds: [segment.id] }),
    ).not.toThrow();
  }));
