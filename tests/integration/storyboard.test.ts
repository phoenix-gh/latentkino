import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import {
  StoryboardService,
  keyframeSignature,
  storyboardImageNeedsReview,
  storyboardSignature,
} from '../../src/features/storyboard/service';
import { PromptTemplateService } from '../../src/features/prompts/service';
import { AuthoringService } from '../../src/features/authoring/service';
import type { BoardShot } from '../../src/features/storyboard/types';
import { shotImageJobActive, shotImageVersions } from '../../src/features/storyboard/board-view';
import type { Asset, Job, Video, Segment } from '../../src/shared/domain';

let root: string,
  db: StudioDb,
  projects: ProjectService,
  assets: AssetService,
  service: StoryboardService,
  video: Video;
const llm = { generate: vi.fn() },
  jobs = { generateAsset: vi.fn() };
const revision = () => db.require<Video>('video', video.id).revision;
const board = () => service.get({ videoId: video.id });
const save = (shots: BoardShot[]) =>
  service.save({ videoId: video.id, shots, expectedRevision: revision() });
const operation = (shot: BoardShot) => ({
  videoId: video.id,
  shotId: shot.id,
  expectedRevision: revision(),
});
function stage(content: unknown) {
  db.put(
    'stage',
    randomUUID(),
    {
      videoId: video.id,
      stage: 'storyboard',
      content,
      status: 'pending_confirmation',
      dependencyIds: [],
    },
    0,
    video.id,
  );
}
function initial() {
  stage([
    { title: 'Door', description: 'A girl opens a door', seconds: 5 },
    { title: 'Forest', description: 'The forest glows', seconds: 6 },
  ]);
  return board().shots;
}
async function version(assetId: string) {
  const path = join(root, randomUUID() + '.png');
  writeFileSync(
    path,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8xQAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  return assets.addVersion(assetId, path);
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-board-'));
  db = openDatabase(join(root, 'db.sqlite'));
  projects = new ProjectService(db);
  assets = new AssetService(db, join(root, 'media'));
  const project = projects.create({ name: 'Project' });
  video = projects.createVideo({ projectId: project.id, title: 'Video' });
  llm.generate.mockReset();
  jobs.generateAsset.mockReset();
  jobs.generateAsset.mockImplementation((input) => {
    const asset = db.require<Asset>('asset', input.assetId);
    return db.put(
      'job',
      randomUUID(),
      {
        assetId: asset.id,
        videoId: input.videoId,
        projectId: asset.projectId,
        status: 'created',
        snapshot: {
          references: structuredClone(input.references),
          parameters: input.parameters,
          prompt: asset.prompt,
          videoSpec: video.spec,
          workflow: {} as Job['snapshot']['workflow'],
          serviceId: 'test',
          prompts: { zh: asset.prompt, en: '', submitLanguage: 'zh', syncState: 'synced' },
          description: asset.description,
          plannedSeconds: 0,
          seed: 1,
        },
        resultIds: [],
        correlationId: randomUUID(),
        sourceRevision: asset.revision,
      },
      0,
      asset.id,
    ).data as Job;
  });
  service = new StoryboardService(
    db,
    projects,
    assets,
    { resolveModel: () => ({ provider: {}, model: {} }) } as any,
    llm as any,
    jobs,
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('legacy migration is repeatable and never attaches old generation shots', () => {
  const legacy = projects.workspace(video.id).shots,
    shots = initial();
  expect(board().shots).toEqual(shots);
  expect(shots.every((s) => !legacy.some((l) => l.id === s.id))).toBe(true);
  expect(shots.every((s) => !s.gridAssetId && !s.adoptedVersionId)).toBe(true);
  save([]);
  expect(board().shots).toEqual([]);
  expect(db.list<BoardShot>('board_shot', video.id)).toHaveLength(2);
});

test('save preserves IDs on reorder and rename, archives removals, and rejects stale revisions atomically', () => {
  const shots = initial(),
    oldRevision = revision();
  const changed = save([{ ...shots[1], title: 'Renamed' }, shots[0]]).shots;
  expect(changed.map((s) => s.id)).toEqual([shots[1].id, shots[0].id]);
  expect(() =>
    service.save({ videoId: video.id, shots: [], expectedRevision: oldRevision }),
  ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
  expect(board().shots).toEqual(changed);
  save([changed[0]]);
  expect(db.require<BoardShot>('board_shot', shots[0].id).active).toBe(false);
});

test('external replanning retains only exact unambiguous identities and archives unmatched records', () => {
  const original = initial();
  stage([
    { title: 'Forest', description: 'The forest glows', seconds: 8 },
    { title: 'Door', description: 'A different door', seconds: 4 },
  ]);
  const next = board().shots;
  expect(next[0].id).toBe(original[1].id);
  expect(next[0].seconds).toBe(8);
  expect(next[1].id).not.toBe(original[0].id);
  expect(db.require<BoardShot>('board_shot', original[0].id).active).toBe(false);
  expect(board().shots).toEqual(next);
  stage([
    { title: 'Forest', description: 'The forest glows', seconds: 5 },
    { title: 'Forest', description: 'The forest glows', seconds: 5 },
  ]);
  expect(board().shots.every((s) => s.id !== original[1].id)).toBe(true);
});

test('image jobs receive ordered immutable references and neither generation nor import automatically adopts', async () => {
  const shots = initial(),
    a = assets.create({
      projectId: video.projectId,
      type: 'character',
      name: 'Girl',
      description: 'Yellow coat',
    }),
    v = await version(a.id);
  const shot = save([
    {
      ...shots[0],
      gridPrompt: { zh: '女孩开门', en: 'Girl opens door' },
      referenceVersionIds: [v.id],
    },
    shots[1],
  ]).shots[0];
  const job = service.generateImage(operation(shot));
  expect(jobs.generateAsset.mock.calls[0][0]).toMatchObject({
    videoId: video.id,
    references: [{ assetVersionId: v.id, role: 'character', slot: 0 }],
    parameters: { boardSignature: expect.any(String) },
  });
  const current = board().shots[0];
  expect(current.adoptedVersionId).toBeUndefined();
  expect(db.require('asset', current.gridAssetId!)).toMatchObject({
    videoId: video.id,
    type: 'frame',
  });
  const image = await version(current.gridAssetId!);
  expect(board().shots[0].adoptedVersionId).toBeUndefined();
  service.adopt({ ...operation(current), versionId: image.id });
  expect(board().shots[0].adoptedVersionId).toBe(image.id);
  save(board().shots.map((s) => ({ ...s, referenceVersionIds: [] })));
  expect(job.snapshot.references).toEqual([{ assetVersionId: v.id, role: 'character', slot: 0 }]);
});

test('adoption requires owned readable images and successful current-source jobs; rename and reorder remain valid', async () => {
  const shots = initial(),
    shot = save([{ ...shots[0], gridPrompt: { zh: '门', en: 'Door' } }, shots[1]]).shots[0];
  const job = service.generateImage(operation(shot)),
    current = board().shots[0],
    image = await version(current.gridAssetId!);
  db.put('asset_version', image.id, { ...image, sourceJobId: job.id }, image.revision);
  expect(() => service.adopt({ ...operation(current), versionId: image.id })).toThrow(
    expect.objectContaining({ code: 'IMAGE_JOB_NOT_SUCCEEDED' }),
  );
  db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
  const all = board().shots;
  save([all[1], { ...all[0], title: 'Renamed' }]);
  service.adopt({ ...operation(current), versionId: image.id });
  expect(board().shots[1].adoptedVersionId).toBe(image.id);
  save(board().shots.map((s) => (s.id === current.id ? { ...s, description: 'Changed' } : s)));
  expect(() => service.adopt({ ...operation(current), versionId: image.id })).toThrow(
    expect.objectContaining({ code: 'STALE_IMAGE_SOURCE' }),
  );
  const other = assets.create({
      projectId: video.projectId,
      type: 'scene',
      name: 'Elsewhere',
      description: '',
    }),
    foreign = await version(other.id);
  expect(() => service.adopt({ ...operation(current), versionId: foreign.id })).toThrow(
    expect.objectContaining({ code: 'INVALID_IMAGE_VERSION' }),
  );
  const file = db.put('file', randomUUID(), { mime: 'video/mp4' }).data,
    invalid = assets.addFileVersion(current.gridAssetId!, file.id);
  expect(() => service.adopt({ ...operation(current), versionId: invalid.id })).toThrow(
    expect.objectContaining({ code: 'INVALID_MEDIA' }),
  );
});

test('failed queue submission rolls back frame creation and scopes references to the current video', async () => {
  const shots = initial(),
    shot = save([{ ...shots[0], gridPrompt: { zh: '门', en: 'Door' } }, shots[1]]).shots[0];
  jobs.generateAsset.mockImplementationOnce(() => {
    throw new Error('Unsupported references');
  });
  const before = revision();
  expect(() => service.generateImage(operation(shot))).toThrow('Unsupported references');
  expect(revision()).toBe(before);
  expect(board().shots[0].gridAssetId).toBeUndefined();
  const other = projects.createVideo({ projectId: video.projectId, title: 'Other' }),
    asset = db.put(
      'asset',
      randomUUID(),
      {
        projectId: video.projectId,
        videoId: other.id,
        type: 'character',
        name: 'Other',
        description: '',
        prompt: '',
      },
      0,
      video.projectId,
    ).data;
  const v = await version(asset.id);
  save([{ ...shot, referenceVersionIds: [v.id] }, shots[1]]);
  expect(board().assets.some((a) => a.id === asset.id)).toBe(false);
  expect(() => service.generateImage(operation(shot))).toThrow(
    expect.objectContaining({ code: 'VIDEO_MISMATCH' }),
  );
});

test('storyboard image prompt context sends concise assets in reference slot order', async () => {
  const shots = initial();
  const character = assets.create({
    projectId: video.projectId,
    type: 'character',
    name: 'Girl',
    brief: 'Yellow coat',
    prompt: 'Character image prompt',
    design: 'Private character design',
  });
  const scene = assets.create({
    projectId: video.projectId,
    videoId: video.id,
    type: 'scene',
    name: 'Forest',
    description: 'Glowing trees',
    prompt: 'Scene image prompt',
    design: 'Private scene design',
  });
  const characterVersion = await version(character.id);
  const sceneVersion = await version(scene.id);
  const shot = save([
    { ...shots[0], referenceVersionIds: [sceneVersion.id, characterVersion.id] },
    shots[1],
  ]).shots[0];
  const { values } = service.promptContext(operation(shot));
  const expectedReferences = [
    {
      id: scene.id,
      name: 'Forest',
      type: 'scene',
      description: 'Glowing trees',
      scope: 'episode',
    },
    {
      id: character.id,
      name: 'Girl',
      type: 'character',
      brief: 'Yellow coat',
      scope: 'shared',
    },
  ];
  expect(JSON.parse(String(values.assets))).toEqual(expectedReferences);
  expect(JSON.parse(String(values.reference_assets))).toEqual(expectedReferences);
  expect(JSON.parse(String(values.context_json)).references).toEqual(expectedReferences);
});

test('a shot never uses its own storyboard image as a reference', async () => {
  const shots = initial();
  const character = assets.create({
    projectId: video.projectId,
    type: 'character',
    name: 'Girl',
    brief: 'Yellow coat',
    prompt: '',
  });
  const characterVersion = await version(character.id);
  const ownImage = service.imageAsset({ videoId: video.id, shotId: shots[0].id });
  const ownVersion = await version(ownImage.id);
  const shot = board().shots[0];
  expect(() => save([{ ...shot, referenceVersionIds: [ownVersion.id] }, shots[1]])).toThrow(
    expect.objectContaining({ code: 'INVALID_REFERENCE' }),
  );
  // 旧数据中已误存的自身分镜图不提交，剩余参考图重新编号。
  db.put(
    'board_shot',
    shot.id,
    {
      ...shot,
      description: `@[Girl](${characterVersion.id}) opens the door`,
      referenceVersionIds: [ownVersion.id, characterVersion.id],
    },
    shot.revision,
  );
  const { values, references } = service.promptContext(operation(shot));
  expect(references.map((reference) => reference.id)).toEqual([character.id]);
  const context = JSON.parse(String(values.context_json));
  expect(context.shot.description).toBe('Girl（图1） opens the door');
  expect(String(values.context_json)).not.toContain(ownImage.id);
});

test('storyboard image prompt context only sends narrative shot fields', async () => {
  const shots = initial();
  const character = assets.create({
    projectId: video.projectId,
    type: 'character',
    name: 'Girl',
    brief: 'Yellow coat',
    prompt: '',
  });
  const characterVersion = await version(character.id);
  const shot = save([
    {
      ...shots[0],
      description: `@[Girl](${characterVersion.id}) opens the door`,
      referenceVersionIds: [characterVersion.id],
      gridPrompt: { zh: '旧图片提示词', en: 'old image prompt' },
    },
    shots[1],
  ]).shots[0];
  const { values } = service.promptContext(operation(shot));
  const context = JSON.parse(String(values.context_json));
  // 重新生成时不应看到旧图片提示词、记录编号或 @ 引用的版本编号。
  const narrativeFields = ['title', 'description', 'shots', 'transition', 'seconds', 'assetNames'];
  expect(Object.keys(context.shot).filter((key) => !narrativeFields.includes(key))).toEqual([]);
  expect(context.shot.description).toBe('Girl（图1） opens the door');
  expect(String(values.context_json)).not.toContain('old image prompt');
  expect(String(values.context_json)).not.toContain(characterVersion.id);
  expect(String(values.segment)).not.toContain(shot.id);
  expect(values).not.toHaveProperty('shot');
});

test('bilingual prompt generation uses current-shot context and cannot overwrite edits made while awaiting the LLM', async () => {
  const shots = initial();
  const request = vi.spyOn(PromptTemplateService.prototype, 'request');
  llm.generate.mockResolvedValueOnce('{"zh":"女孩开门","en":"Girl opens door"}');
  const state = await service.generatePrompt(operation(shots[0]));
  expect(state.shots[0].gridPrompt).toEqual({ zh: '女孩开门', en: 'Girl opens door' });
  expect(request.mock.calls[0][0]).toBe('storyboardGrid');
  let resolve!: (text: string) => void;
  llm.generate.mockImplementationOnce(
    () =>
      new Promise<string>((r) => {
        resolve = r;
      }),
  );
  const pending = service.generatePrompt(operation(state.shots[0]));
  save(state.shots.map((s) => ({ ...s, description: 'New edit' })));
  resolve('{"zh":"旧","en":"Old"}');
  await expect(pending).rejects.toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
  expect(board().shots[0].description).toBe('New edit');
  expect(board().shots[0].gridPrompt!.en).toBe('Girl opens door');
});

test('另一分镜段保存不会中断当前分镜图提示词生成', async () => {
  const shots = initial();
  let resolve!: (text: string) => void;
  llm.generate.mockImplementationOnce(
    () =>
      new Promise<string>((done) => {
        resolve = done;
      }),
  );
  const pending = service.generatePrompt(operation(shots[0]));
  const changed = save([shots[0], { ...shots[1], description: '第二段的新内容' }]);
  expect(changed.shots[0].revision).toBe(shots[0].revision);
  resolve('{"zh":"第一段图片","en":"First image"}');
  await pending;
  expect(board().shots[0].gridPrompt!.en).toBe('First image');
  expect(board().shots[1].description).toBe('第二段的新内容');
});

test('视频任务不会让没有图片素材的其他分镜显示为图片生成中', () => {
  const shots = initial();
  const segment = projects.workspace(video.id).segments[0];
  db.put(
    'job',
    randomUUID(),
    {
      videoId: video.id,
      segmentId: segment.id,
      projectId: video.projectId,
      status: 'running',
      snapshot: {},
      resultIds: [],
    },
    0,
    video.id,
  );
  expect(shotImageJobActive(projects.workspace(video.id), shots[1])).toBe(false);
});

test('分镜图提示词生成期间视频规格改变时拒绝旧结果', async () => {
  const shots = initial();
  let resolve!: (text: string) => void;
  llm.generate.mockImplementationOnce(
    () =>
      new Promise<string>((done) => {
        resolve = done;
      }),
  );
  const pending = service.generatePrompt(operation(shots[0]));
  const current = db.require<Video>('video', video.id);
  db.put('video', current.id, { ...current, brief: '已经变化' }, current.revision);
  resolve('{"zh":"旧图片","en":"old image"}');
  await expect(pending).rejects.toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
});

test('migration binds unique episode assets, preserves unresolved names, and permits text planning', async () => {
  const shared = assets.create({
      projectId: video.projectId,
      type: 'character',
      name: 'Girl',
      description: '',
    }),
    sharedVersion = await version(shared.id);
  assets.create({
    projectId: video.projectId,
    videoId: video.id,
    type: 'character',
    name: 'Girl',
    description: 'Episode outfit',
    sourceAssetVersionId: sharedVersion.id,
  });
  const scene = assets.create({
      projectId: video.projectId,
      videoId: video.id,
      type: 'scene',
      name: 'Forest',
      description: '',
    }),
    sceneVersion = await version(scene.id);
  assets.save({ ...scene, adoptedVersionId: sceneVersion.id });
  assets.create({
    projectId: video.projectId,
    videoId: video.id,
    type: 'prop',
    name: 'Missing picture',
    description: '',
  });
  for (const type of ['character', 'prop'] as const)
    assets.create({
      projectId: video.projectId,
      videoId: video.id,
      type,
      name: 'Ambiguous',
      description: '',
    });
  stage([
    {
      title: 'Scene',
      description: 'Girl in forest',
      seconds: 5,
      assetNames: ['Girl', 'Forest', 'Unknown', 'Missing picture', 'Ambiguous', 'Girl'],
    },
  ]);
  const shot = board().shots[0];
  expect(shot.referenceVersionIds).toEqual([sharedVersion.id, sceneVersion.id]);
  expect(shot.assetNames).toEqual(['Girl', 'Forest', 'Unknown', 'Missing picture', 'Ambiguous']);
  expect(shot.missingAssetNames).toEqual(['Unknown', 'Missing picture', 'Ambiguous']);
  llm.generate.mockResolvedValueOnce('{"zh":"女孩","en":"Girl"}');
  await service.generatePrompt(operation(shot));
  expect(() => service.generateImage(operation(shot))).toThrow(
    expect.objectContaining({ code: 'MISSING_INPUT' }),
  );
  expect(jobs.generateAsset).not.toHaveBeenCalled();
  expect(board().shots[0].assetNames).toEqual(shot.assetNames);
});

test('adoption signatures cover imported images and cannot be forged by save; replans expose review state', async () => {
  const [shot] = initial(),
    asset = service.imageAsset({ videoId: video.id, shotId: shot.id }),
    image = await version(asset.id);
  service.adopt({ ...operation(shot), versionId: image.id });
  const adopted = board().shots[0];
  expect(adopted.imageNeedsReview).toBe(false);
  expect(adopted.adoptedSourceSignature).toBe(
    storyboardSignature(adopted, db.require<Video>('video', video.id)),
  );
  save(board().shots.map((s) => ({ ...s, title: s.title + ' renamed' })));
  expect(board().shots[0].imageNeedsReview).toBe(false);
  save(
    board().shots.map((s) =>
      s.id === shot.id
        ? {
            ...s,
            description: 'Changed',
            adoptedSourceSignature: 'forged',
            imageNeedsReview: false,
          }
        : s,
    ),
  );
  const changed = board().shots[0];
  expect(changed.adoptedSourceSignature).toBe(adopted.adoptedSourceSignature);
  expect(changed.imageNeedsReview).toBe(true);
  expect(
    storyboardImageNeedsReview(
      db.require<BoardShot>('board_shot', shot.id),
      db.require<Video>('video', video.id),
    ),
  ).toBe(true);
  service.adopt({ ...operation(shot), versionId: image.id });
  expect(board().shots[0].imageNeedsReview).toBe(false);
  stage([
    {
      id: shot.id,
      title: 'Replanned',
      description: 'A new visual',
      seconds: 7,
      assetNames: ['Unprepared prop'],
    },
  ]);
  expect(board().shots[0]).toMatchObject({
    id: shot.id,
    adoptedVersionId: image.id,
    imageNeedsReview: true,
    missingAssetNames: ['Unprepared prop'],
  });
});

test('adopted images without a saved source signature require review', async () => {
  const [shot] = initial(),
    asset = service.imageAsset({ videoId: video.id, shotId: shot.id }),
    image = await version(asset.id),
    current = db.require<BoardShot>('board_shot', shot.id);
  db.put('board_shot', shot.id, { ...current, adoptedVersionId: image.id }, current.revision);
  expect(board().shots[0].imageNeedsReview).toBe(true);
  service.adopt({ ...operation(shot), versionId: image.id });
  expect(board().shots[0].imageNeedsReview).toBe(false);
});

test('clearAdoption removes only adoption, checks video revision, and retains image history for reuse', async () => {
  const [shot] = initial(),
    asset = service.imageAsset({ videoId: video.id, shotId: shot.id }),
    image = await version(asset.id);
  service.adopt({ ...operation(shot), versionId: image.id });
  const stale = operation(shot),
    state = service.clearAdoption(stale),
    cleared = state.shots[0];
  expect(cleared).toMatchObject({ gridAssetId: asset.id, imageNeedsReview: false });
  expect(cleared.adoptedVersionId).toBeUndefined();
  expect(cleared.adoptedSourceSignature).toBeUndefined();
  expect(db.require('asset_version', image.id)).toEqual(image);
  expect(() => service.clearAdoption(stale)).toThrow(
    expect.objectContaining({ code: 'REVISION_CONFLICT' }),
  );
  service.adopt({ ...operation(shot), versionId: image.id });
  expect(board().shots[0]).toMatchObject({ adoptedVersionId: image.id, imageNeedsReview: false });
  const other = projects.createVideo({ projectId: video.projectId, title: 'Other' });
  expect(() =>
    service.clearAdoption({ videoId: other.id, shotId: shot.id, expectedRevision: other.revision }),
  ).toThrow(expect.objectContaining({ code: 'VIDEO_MISMATCH' }));
});

// 规划结果里的素材名每次出现都写成编辑器可显示的 @ 引用标签，长名称不被拆开，重新规划仍按原文匹配同一分镜段。
test('imports planned shots as beats with mentions linked', async () => {
  const actor = assets.create({
    projectId: video.projectId,
    videoId: video.id,
    type: 'character',
    name: 'Girl',
    description: '',
  });
  const girl = await version(actor.id);
  assets.save({ ...actor, adoptedVersionId: girl.id });
  const place = assets.create({
    projectId: video.projectId,
    videoId: video.id,
    type: 'scene',
    name: 'Forest path',
    description: '',
  });
  const forest = await version(place.id);
  assets.save({ ...place, adoptedVersionId: forest.id });
  const planned = {
    title: 'Door',
    description: 'Girl stands on Forest path; Girl smiles',
    shots: [
      { start: 0, end: 2, text: 'Girl runs right' },
      { start: 2, end: 5, text: 'Girl stops' },
    ],
    transition: 'next starts at the door',
    ambience: '林间鸟鸣',
    seconds: 5,
    assetNames: ['Girl', 'Forest path', 'Unknown'],
  };
  stage([planned]);
  const shot = board().shots[0];
  expect(shot.description).toBe(
    `@[Girl](${girl.id}) stands on @[Forest path](${forest.id}); @[Girl](${girl.id}) smiles`,
  );
  expect(shot.shots[0]).toMatchObject({
    start: 0,
    end: 2,
    text: `@[Girl](${girl.id}) runs right`,
  });
  expect(shot.shots[0].id).toMatch(/^[0-9a-f-]{36}$/);
  expect(shot.transition).toBe('next starts at the door');
  expect(shot.ambience).toBe('林间鸟鸣');
  expect(shot.shots[0]).not.toHaveProperty('sfx');
  stage([planned]);
  expect(board().shots[0]).toMatchObject({ id: shot.id, description: shot.description });
});

test('replanning and renaming retain pinned v1 after the asset adopts v2; only new names bind', async () => {
  const actor = assets.create({
    projectId: video.projectId,
    videoId: video.id,
    type: 'character',
    name: 'Girl',
    description: '',
  });
  const v1 = await version(actor.id),
    v2 = await version(actor.id);
  const adopted = assets.save({ ...actor, adoptedVersionId: v1.id });
  stage([{ title: 'Door', description: 'Girl opens door', seconds: 5, assetNames: ['Girl'] }]);
  const shot = board().shots[0];
  expect(shot.referenceVersionIds).toEqual([v1.id]);
  assets.save({ ...adopted, adoptedVersionId: v2.id });
  stage([{ title: 'Door', description: 'Girl opens door', seconds: 5, assetNames: ['Girl'] }]);
  expect(board().shots[0]).toMatchObject({
    id: shot.id,
    referenceVersionIds: [v1.id],
    missingAssetNames: [],
  });
  stage([
    {
      id: shot.id,
      title: 'Renamed',
      description: 'Girl opens door',
      seconds: 5,
      assetNames: ['Girl'],
    },
  ]);
  expect(board().shots[0].referenceVersionIds).toEqual([v1.id]);
  const prop = assets.create({
      projectId: video.projectId,
      videoId: video.id,
      type: 'prop',
      name: 'Key',
      description: '',
    }),
    key = await version(prop.id);
  assets.save({ ...prop, adoptedVersionId: key.id });
  stage([
    {
      id: shot.id,
      title: 'Renamed',
      description: 'Girl opens door',
      seconds: 5,
      assetNames: ['Girl', 'Key'],
    },
  ]);
  expect(board().shots[0].referenceVersionIds).toEqual([v1.id, key.id]);
  stage([
    {
      id: shot.id,
      title: 'Renamed',
      description: 'Girl opens door',
      seconds: 5,
      assetNames: ['Girl', 'Key'],
      referenceVersionIds: [key.id, v1.id],
    },
  ]);
  expect(board().shots[0].referenceVersionIds).toEqual([key.id, v1.id]);
  stage([
    {
      id: shot.id,
      title: 'Renamed',
      description: 'Girl opens door',
      seconds: 5,
      assetNames: ['Girl'],
      referenceVersionIds: [],
    },
  ]);
  expect(board().shots[0]).toMatchObject({ referenceVersionIds: [], missingAssetNames: ['Girl'] });
});

test('explicit shared image references satisfy requested names without enabling automatic shared name binding', async () => {
  const shared = assets.create({
      projectId: video.projectId,
      type: 'character',
      name: 'Shared girl',
      description: '',
    }),
    v1 = await version(shared.id),
    v2 = await version(shared.id);
  assets.save({ ...shared, adoptedVersionId: v2.id });
  stage([
    { title: 'Door', description: 'Girl opens door', seconds: 5, assetNames: ['Shared girl'] },
  ]);
  const shot = board().shots[0];
  expect(shot).toMatchObject({ referenceVersionIds: [], missingAssetNames: ['Shared girl'] });
  const selected = save([
    { ...shot, referenceVersionIds: [v1.id], gridPrompt: { zh: '女孩', en: 'Girl' } },
  ]).shots[0];
  expect(selected.missingAssetNames).toEqual([]);
  const job = service.generateImage(operation(selected));
  expect(job.snapshot.references).toEqual([{ assetVersionId: v1.id, role: 'character', slot: 0 }]);
  const other = projects.createVideo({ projectId: video.projectId, title: 'Other' }),
    foreign = assets.create({
      projectId: video.projectId,
      videoId: other.id,
      type: 'character',
      name: 'Shared girl',
      description: '',
    }),
    foreignVersion = await version(foreign.id);
  const current = board().shots[0];
  save([{ ...current, referenceVersionIds: [foreignVersion.id] }]);
  expect(board().shots[0].missingAssetNames).toEqual(['Shared girl']);
  expect(() => service.generateImage(operation(current))).toThrow(
    expect.objectContaining({ code: 'MISSING_INPUT' }),
  );
});

test.each(['save', 'adopt', 'clear', 'prompt', 'replan', 'remove'] as const)(
  '%s updates only the changed segment in place and keeps its results',
  async (mutation) => {
    const [first] = initial(),
      asset = service.imageAsset({ videoId: video.id, shotId: first.id }),
      image = await version(asset.id);
    if (mutation === 'clear') service.adopt({ ...operation(first), versionId: image.id });
    const current = board().shots;
    const placeholder = db
      .list<Segment>('segment', video.id)
      .find((segment) => !segment.planSource?.boardShotId)!;
    // 分镜段同步出的段落各自已采用结果并确认。
    const adoptedSegment = (shot: BoardShot) => {
      const segment = projects
        .workspace(video.id)
        .segments.find((item) => item.planSource?.boardShotId === shot.id)!;
      return db.put(
        'segment',
        segment.id,
        {
          ...segment,
          adoptedResultId: randomUUID(),
          continuityState: 'confirmed' as const,
          confirmedRevision: segment.revision + 1,
        },
        segment.revision,
      ).data as Segment;
    };
    const changed = adoptedSegment(current[0]),
      unaffected = adoptedSegment(current[1]);
    if (mutation === 'save')
      save(current.map((s) => (s.id === first.id ? { ...s, description: 'New scene' } : s)));
    if (mutation === 'adopt') service.adopt({ ...operation(first), versionId: image.id });
    if (mutation === 'clear') service.clearAdoption(operation(first));
    if (mutation === 'prompt') {
      llm.generate.mockResolvedValueOnce('{"zh":"新画面","en":"New scene"}');
      await service.generatePrompt(operation(first));
    }
    if (mutation === 'replan') {
      stage([{ ...current[0], description: 'Replanned' }, current[1]]);
      board();
    }
    if (mutation === 'remove') save([current[1]]);
    const after = db.require<Segment>('segment', changed.id);
    if (mutation === 'prompt') {
      // 分镜图提示词只影响分镜图，不影响视频段落。
      expect(after).toEqual(changed);
    } else if (mutation === 'remove') {
      expect(after).toMatchObject({ active: false, adoptedResultId: changed.adoptedResultId });
    } else {
      expect(after).toMatchObject({
        active: true,
        adoptedResultId: changed.adoptedResultId,
        continuityState: 'needs_review',
      });
      expect(after.confirmedRevision).toBeUndefined();
    }
    // 其他分镜段的段落保留采用结果和确认状态，删除前一段只改变顺序。
    const kept = db.require<Segment>('segment', unaffected.id);
    expect(kept).toMatchObject({
      active: true,
      adoptedResultId: unaffected.adoptedResultId,
      continuityState: 'confirmed',
    });
    expect(kept.confirmedRevision).toBe(kept.revision);
    expect(db.require<Segment>('segment', placeholder.id).active).toBe(false);
    board();
    expect(db.require<Segment>('segment', changed.id).revision).toBe(after.revision);
    expect(db.require<Segment>('segment', unaffected.id).revision).toBe(kept.revision);
  },
);

function beats(...items: [number, number, string][]): BoardShot['shots'] {
  return items.map(([start, end, text]) => ({
    id: randomUUID(),
    start,
    end,
    text,
  }));
}

const GRID_BEATS = () => beats([0, 2, '女孩走到门前'], [2, 5, '女孩推开门']);

function gridShot(extra: Partial<BoardShot> = {}) {
  const shots = initial();
  return save([
    {
      ...shots[0],
      shots: GRID_BEATS(),
      transition: '门内是森林',
      seconds: 5,
      gridPrompt: { zh: '黑白宫格', en: 'sketch grid' },
      ...extra,
    },
    shots[1],
  ]).shots[0];
}

test('grid generation uses its own asset and prompt', () => {
  const shot = gridShot();
  service.generateImage(operation(shot));
  const saved = board().shots[0];
  const request = jobs.generateAsset.mock.calls.at(-1)![0];
  expect(saved.gridAssetId).toBeTruthy();
  expect(request.assetId).toBe(saved.gridAssetId);
  expect(request.parameters.boardImageKind).toBe('grid');
  expect(db.require<Asset>('asset', saved.gridAssetId!).prompt).toBe('sketch grid');
});

test('grid prompt context exposes one panel per beat', async () => {
  const girl = assets.create({
    projectId: video.projectId,
    type: 'character',
    name: 'Girl',
    brief: 'Yellow coat',
    prompt: '',
  });
  const girlVersion = await version(girl.id);
  const shot = gridShot({
    shots: beats([0, 2, `@[Girl](${girlVersion.id}) 走到门前`], [2, 5, '推门']),
    referenceVersionIds: [girlVersion.id],
  });
  const { values } = service.promptContext(operation(shot));
  expect(values.panel_count).toBe(2);
  expect(values.grid_rows).toBe(1);
  expect(values.grid_cols).toBe(2);
  const grid = JSON.parse(String(values.storyboard_grid));
  expect(grid.panels[0]).toEqual({
    index: 1,
    startSeconds: 0,
    endSeconds: 2,
    description: 'Girl（图1） 走到门前',
  });
  expect(JSON.parse(String(values.context_json)).grid).toEqual(grid);
});

test('grid prompt generation attaches reference images in reference order', async () => {
  const girl = assets.create({
    projectId: video.projectId,
    type: 'character',
    name: 'Girl',
    brief: 'Yellow coat',
    prompt: '',
  });
  const door = assets.create({
    projectId: video.projectId,
    type: 'prop',
    name: 'Door',
    description: 'Wooden door',
    prompt: '',
  });
  const girlVersion = await version(girl.id);
  const doorVersion = await version(door.id);
  const shot = gridShot({
    shots: beats(
      [0, 2, `@[Girl](${girlVersion.id}) 走到门前`],
      [2, 5, `推开 @[Door](${doorVersion.id})`],
    ),
    referenceVersionIds: [girlVersion.id, doorVersion.id],
  });
  llm.generate.mockResolvedValue('{"zh":"宫格","en":"grid"}');
  await service.generatePrompt(operation(shot));
  const gridMessages = llm.generate.mock.calls.at(-1)![2];
  expect(gridMessages[1].content[0].type).toBe('text');
  expect(gridMessages[1].content.slice(1)).toEqual(
    [girlVersion, doorVersion].map(() => ({
      type: 'image_url',
      image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) },
    })),
  );
});

test('prompt generation without references keeps a plain text request', async () => {
  const shots = initial();
  llm.generate.mockResolvedValueOnce('{"zh":"女孩开门","en":"Girl opens door"}');
  await service.generatePrompt(operation(shots[0]));
  expect(typeof llm.generate.mock.calls.at(-1)![2][1].content).toBe('string');
});

test('grid generation rejects beats shorter than a panel', () => {
  const shot = gridShot({ shots: beats([0, 1, '太短'], [1, 5, '够长']) });
  expect(() => service.generateImage(operation(shot))).toThrow(
    expect.objectContaining({ code: 'INVALID_PANELS' }),
  );
});

test('rejects saves whose beats are not contiguous', () => {
  const shots = initial();
  expect(() =>
    save([{ ...shots[0], shots: beats([0, 2, '一'], [3, 5, '二']), seconds: 5 }, shots[1]]),
  ).toThrow(expect.objectContaining({ code: 'INVALID_SHOTS' }));
});

test('adopting a grid version only needs review after grid-relevant edits', async () => {
  const shot = gridShot();
  const gridAsset = service.imageAsset(operation(shot));
  const gridVersion = await version(gridAsset.id);
  service.adopt({ ...operation(shot), versionId: gridVersion.id });
  expect(board().shots[0]).toMatchObject({
    adoptedVersionId: gridVersion.id,
    imageNeedsReview: false,
  });
  save([{ ...board().shots[0], title: '改名' }, board().shots[1]]);
  expect(board().shots[0].imageNeedsReview).toBe(false);
  save([{ ...board().shots[0], gridPrompt: { zh: '改宫格', en: 'grid 2' } }, board().shots[1]]);
  expect(board().shots[0].imageNeedsReview).toBe(true);
});

test("editing one beat only flags that beat's keyframe for review", async () => {
  const shot = gridShot();
  const keyframes = await Promise.all(
    shot.shots.map(async (beat) => {
      const asset = assets.create({
        projectId: video.projectId,
        videoId: video.id,
        type: 'frame',
        name: beat.text,
        description: '',
      });
      return { beat, asset, version: await version(asset.id) };
    }),
  );
  // 关键帧的采用只能由关键帧操作写入，这里直接写库构造已采用状态。
  const stored = db.require<BoardShot>('board_shot', shot.id);
  db.put(
    'board_shot',
    shot.id,
    {
      ...stored,
      shots: stored.shots.map((beat, index) => ({
        ...beat,
        keyframe: {
          assetId: keyframes[index].asset.id,
          prompt: { zh: '', en: '' },
          adoptedVersionId: keyframes[index].version.id,
          adoptedSignature: keyframeSignature(stored, beat, video),
          isFirstFrame: false,
        },
      })),
    },
    stored.revision,
  );
  const current = board().shots[0];
  expect(current.shots.map((beat) => beat.keyframe?.needsReview)).toEqual([false, false]);
  const edited = save([
    {
      ...current,
      shots: current.shots.map((beat, index) => (index === 1 ? { ...beat, text: '改了' } : beat)),
    },
    board().shots[1],
  ]).shots[0];
  expect(edited.shots.map((beat) => beat.keyframe?.needsReview)).toEqual([false, true]);
  const summary = save([{ ...edited, description: '新的简述' }, board().shots[1]]).shots[0];
  expect(summary.shots.map((beat) => beat.keyframe?.needsReview)).toEqual([true, true]);
});

test('saves cannot attach or swap keyframe images', () => {
  const shot = gridShot();
  expect(() =>
    save([
      {
        ...shot,
        shots: shot.shots.map((beat, index) =>
          index === 0
            ? {
                ...beat,
                keyframe: { assetId: 'x', prompt: { zh: '', en: '' }, isFirstFrame: true },
              }
            : beat,
        ),
      },
      board().shots[1],
    ]),
  ).toThrow(expect.objectContaining({ code: 'IMAGE_OPERATION_REQUIRED' }));
});

test('template preview renders the grid template with the shot layout', () => {
  const shot = gridShot();
  const author = new AuthoringService(db, projects, {} as any, llm as any);
  const preview = author.previewTemplate({
    videoId: video.id,
    operation: 'storyboardGrid',
    shotId: shot.id,
  });
  expect((preview.currentValues as Record<string, unknown>).panel_count).toBe(2);
  expect(preview.messages[1].content).toContain('排版：1 行 × 2 列，共 2 格');
});

test('grid image versions are listed per target', async () => {
  const shot = gridShot();
  const grid = await version(service.imageAsset(operation(shot)).id);
  const workspace = projects.workspace(video.id);
  const saved = board().shots[0];
  expect(shotImageVersions(workspace, saved).map((item) => item.id)).toEqual([grid.id]);
  expect(
    shotImageVersions(workspace, saved, { kind: 'keyframe', beatId: saved.shots[0].id }),
  ).toEqual([]);
});

test('planned shots with slightly wrong times keep their text and are re-tiled', () => {
  stage([
    {
      title: 'Slip',
      description: '计时有误的规划',
      seconds: 10,
      shots: [
        { start: 0, end: 3, text: '一' },
        { start: 3.5, end: 6, text: '二' },
        { start: 6, end: 9.5, text: '三' },
      ],
    },
  ]);
  const [shot] = board().shots;
  expect(shot.shots.map((beat) => [beat.start, beat.end, beat.text])).toEqual([
    [0, 3, '一'],
    [3, 5.5, '二'],
    [5.5, 10, '三'],
  ]);
});

test('segments saved before the ambience field still load and save', () => {
  const [shot] = initial();
  const stored = db.require<BoardShot>('board_shot', shot.id);
  const { ambience: _ambience, ...withoutAmbience } = stored;
  db.put('board_shot', shot.id, withoutAmbience, stored.revision);
  const loaded = board().shots[0];
  expect(loaded.ambience).toBe('');
  const saved = save([{ ...loaded, title: '改名' }, board().shots[1]]).shots[0];
  expect(saved).toMatchObject({ title: '改名', ambience: '' });
});
