import { afterEach, expect, test, vi } from 'vitest';
import { existsSync, readFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { ProjectService } from '../../src/features/projects/service';
import { LlmClient } from '../../src/features/authoring/llm-client';
import { ComfyClient } from '../../src/features/jobs/comfy-client';
import { H3ToolService } from '../../src/features/h3-tool/service';
import { ToolStoryboardService } from '../../src/features/h3-tool/storyboard-service';
import {
  emptyStoryboard,
  boardSignature,
  setStoryboardTarget,
} from '../../src/features/h3-tool/storyboard-state';
import { DEFAULT_H3_INPUT, type ToolMedia } from '../../src/features/h3-tool/types';
import type { Job, Workflow } from '../../src/shared/domain';
import { adapterTemplatePath } from '../../src/features/prompts/adapter-templates';
import { effectiveTemplate } from '../../src/features/prompts/overrides';
import {
  KEYFRAME_START_RULE,
  KEYFRAME_END_RULE,
} from '../../src/features/prompts/operations/output-contracts';
import { BUILTIN_ADAPTER_IDS } from '../../src/shared/prompt-adapter';
import { WorkflowService } from '../../src/features/workflows/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { copyFile } from 'node:fs/promises';
import { FavoritesService } from '../../src/features/favorites/service';

const cleanup: (() => void)[] = [];
test('批量粘贴失败时清理本批导入的素材，保留剪贴板文件原件', async () => {
  const { root, db, tool } = fixture();
  const source = join(root, '参考.wav');
  writeFileSync(source, 'audio fixture');
  const before = db.list('file');
  await expect(
    tool.importMedia({
      toolKind: 'h3-video',
      clipboardFiles: [
        { path: source },
        { name: '损坏的截图.png', bytes: Uint8Array.from([1, 2, 3]) },
      ],
    }),
  ).rejects.toThrow();
  expect(db.list('file')).toEqual(before);
  expect(existsSync(source)).toBe(true);
  expect(
    readdirSync(join(root, 'media'), { recursive: true, withFileTypes: true }).filter((entry) =>
      entry.isFile(),
    ),
  ).toHaveLength(0);
});
test('imports favorites as independent tool inputs and rejects incompatible media', async () => {
  const { root, db, assets, tool } = fixture();
  const path = join(root, 'favorite.wav');
  writeFileSync(path, 'audio fixture');
  const file = await assets.media.importFile(path);
  const favorite = db.put('favorite', randomUUID(), {
    fileId: file.id,
    kind: 'audio',
    name: '收藏音频',
    sourceKey: 'fixture',
  }).data;
  await expect(
    tool.importFavorites({ favoriteIds: [favorite.id], imagesOnly: true }),
  ).rejects.toThrow('图片');
  await expect(tool.importFavorites({ favoriteIds: [randomUUID()] })).rejects.toThrow();
  const recordId = randomUUID();
  const [selected] = await tool.importFavorites({ favoriteIds: [favorite.id], recordId });
  expect(selected).toMatchObject({ name: '收藏音频', kind: 'audio' });
  expect(selected.fileId).not.toBe(file.id);
  const importedPath = assets.media.resolve(selected.fileId);
  await new FavoritesService(db, assets.media).remove({ favoriteId: favorite.id });
  expect(existsSync(importedPath)).toBe(true);
  expect(existsSync(join(file.root, file.relativePath))).toBe(false);
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup.splice(0).forEach((action) => action());
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mk-h3-tool-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  const assets = new AssetService(db, join(root, 'media'));
  const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
  const connection = settings.saveComfyService({
    name: 'H3 server',
    baseUrl: 'http://127.0.0.1:1',
    headers: [],
    enabled: true,
  });
  const workflow = db.put('workflow', randomUUID(), {
    name: 'H3',
    enabled: true,
    serviceId: connection.id,
    outputType: 'video',
    modes: ['T2VA', 'I2VA', 'L2VA', 'FL2VA', 'Reference'],
    template: {
      '1': {
        class_type: 'MiniMaxH3ReferenceToVideo',
        inputs: { prompt: '', length: 0, width: 0, height: 0, 'ref_videos.ref_video_1': ['2', 0] },
      },
      '2': { class_type: 'VHS_LoadVideo', inputs: { video: '' } },
      '3': { class_type: 'SaveVideo', inputs: {} },
    },
    mappings: [
      { source: 'prompt', nodeId: '1', input: 'prompt', required: true },
      { source: 'durationSeconds', nodeId: '1', input: 'length', transform: 'secondsToFrames' },
      { source: 'width', nodeId: '1', input: 'width' },
      { source: 'height', nodeId: '1', input: 'height' },
    ],
    listBindings: [
      {
        source: 'referenceVideos',
        mediaKind: 'video',
        nodeId: '1',
        inputPattern: 'ref_videos.ref_video_{n}',
        startIndex: 1,
        loader: { nodeId: '2', input: 'video' },
      },
    ],
    minSeconds: 4,
    maxSeconds: 15,
    durationOptions: [],
    maxReferences: 9,
    outputNodes: ['3'],
    continuation: false,
  }).data as Workflow;
  const jobs = new GenerationService(db, new ProjectService(db), assets, settings, () => {});
  const llm = new LlmClient();
  const tool = new H3ToolService(db, assets.media, settings, jobs, llm, () => {});
  cleanup.push(() => {
    jobs.stop();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, db, assets, settings, jobs, llm, tool, workflow };
}

test.each(['png', 'mp4', 'wav'])(
  'favorites keep independent %s files and deduplicate concurrent requests',
  async (extension) => {
    const { root, db, assets, tool } = fixture();
    const path = join(root, `result.${extension}`);
    writeFileSync(path, 'fixture media');
    const source = await assets.media.importFile(path);
    const job = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '收藏测试' });
    const result = db.put(
      'result',
      randomUUID(),
      { jobId: job.id, fileId: source.id },
      undefined,
      job.id,
    ).data;
    const favorites = new FavoritesService(db, assets.media);
    await expect(favorites.add({ resultId: result.id })).rejects.toThrow('只能收藏');
    db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
    const [first, duplicate] = await Promise.all([
      favorites.add({ resultId: result.id }),
      favorites.add({ resultId: result.id }),
    ]);
    expect(first.id).toBe(duplicate.id);
    expect(first.fileId).not.toBe(source.id);
    expect(favorites.list()).toHaveLength(1);
    const copyPath = assets.media.resolve(first.fileId);
    await tool.remove({ jobId: job.id });
    expect(existsSync(join(source.root, source.relativePath))).toBe(false);
    expect(existsSync(copyPath)).toBe(true);
    expect(new FavoritesService(db, assets.media).list()[0]).toMatchObject({
      id: first.id,
      prompt: job.snapshot.prompt,
    });
    const removed = await favorites.remove({ favoriteId: first.id });
    expect(removed.failedFiles).toEqual([]);
    expect(existsSync(copyPath)).toBe(false);
    expect(favorites.list()).toEqual([]);
  },
);

test.each(['h3-video', 'h3-image'] as const)(
  '收藏 %s 独立保留实际提交的参考素材和顺序',
  async (kind) => {
    const { db, assets, tool } = fixture();
    const job = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '复现作品' });
    const first = await assets.media.writeBuffer(Buffer.from('reference one'), '.png');
    const last = await assets.media.writeBuffer(Buffer.from('reference two'), '.jpg');
    const output = await assets.media.writeBuffer(
      Buffer.from('result'),
      kind === 'h3-video' ? '.mp4' : '.png',
    );
    const media: ToolMedia[] = [first, last].map((file, index) => ({
      fileId: file.id,
      name: '参考' + index,
      kind: 'image',
    }));
    db.put('job', job.id, {
      ...job,
      status: 'succeeded',
      snapshot: {
        ...job.snapshot,
        tool: { kind, media, input: { ...DEFAULT_H3_INPUT, mode: 'FL2VA' } },
      },
    });
    const result = db.put(
      'result',
      randomUUID(),
      { jobId: job.id, fileId: output.id },
      undefined,
      job.id,
    ).data;
    const favorites = new FavoritesService(db, assets.media);
    const saved = await favorites.add({ resultId: result.id });
    expect(saved.references?.map((reference) => reference.name)).toEqual(
      media.map((reference) => reference.name),
    );
    expect(saved.references?.map((reference) => reference.role)).toEqual(
      kind === 'h3-video' ? ['first', 'last'] : [undefined, undefined],
    );
    const paths = saved.references!.map((reference, index) => {
      expect(reference.fileId).not.toBe(media[index].fileId);
      return assets.media.resolve(reference.fileId);
    });
    await tool.remove({ jobId: job.id });
    expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual([
      'reference one',
      'reference two',
    ]);
    expect(new FavoritesService(db, assets.media).list()[0].references).toEqual(saved.references);
    await favorites.remove({ favoriteId: saved.id });
    expect(paths.some((path) => existsSync(path))).toBe(false);
    expect(existsSync(join(first.root, first.relativePath))).toBe(true);
  },
);

test('参考文件缺失时撤回收藏的所有副本，修复后可重试', async () => {
  const { root, db, assets, tool } = fixture();
  const job = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '复制失败' });
  const output = await assets.media.writeBuffer(Buffer.from('result'), '.mp4');
  const reference = await assets.media.writeBuffer(Buffer.from('reference'), '.png');
  const fileRecord = db.require('file', reference.id);
  db.remove('file', reference.id);
  db.put('job', job.id, {
    ...job,
    status: 'succeeded',
    snapshot: {
      ...job.snapshot,
      tool: {
        ...job.snapshot.tool,
        media: [{ fileId: reference.id, name: '参考', kind: 'image' }],
      },
    },
  });
  const result = db.put(
    'result',
    randomUUID(),
    { jobId: job.id, fileId: output.id },
    undefined,
    job.id,
  ).data;
  const favorites = new FavoritesService(db, assets.media);
  const files = db.list('file');
  await expect(favorites.add({ resultId: result.id })).rejects.toThrow();
  expect(favorites.list()).toEqual([]);
  expect(db.list('file')).toEqual(files);
  expect(
    readdirSync(join(root, 'media'), { recursive: true, withFileTypes: true }).filter((entry) =>
      entry.isFile(),
    ),
  ).toHaveLength(2);
  db.put('file', reference.id, fileRecord);
  expect((await favorites.add({ resultId: result.id })).references).toHaveLength(1);
});

test('旧收藏按原结果补回实际提交的提示词和参考素材，来源缺失时仍保留收藏', async () => {
  const { db, assets, tool } = fixture();
  const job = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '原始草稿' });
  const prompt = '实际提交的第一行\n第二行';
  const reference = await assets.media.writeBuffer(Buffer.from('legacy reference'), '.png');
  const media = [
    { fileId: reference.id, name: '旧参考', kind: 'image' },
    { fileId: randomUUID(), name: '已删除参考', kind: 'image' },
  ];
  db.put('job', job.id, {
    ...job,
    status: 'succeeded',
    snapshot: { ...job.snapshot, prompt, tool: { ...job.snapshot.tool, media } },
  });
  const resultId = randomUUID();
  const output = await assets.media.writeBuffer(Buffer.from('legacy output'), '.mp4');
  db.put('result', resultId, { jobId: job.id, fileId: output.id }, undefined, job.id);
  const legacy = { name: '旧收藏', kind: 'video', fileId: randomUUID() };
  const recovered = db.put('favorite', randomUUID(), {
    ...legacy,
    sourceKey: createHash('sha256').update(resultId).digest('hex'),
  }).data;
  const missing = db.put('favorite', randomUUID(), { ...legacy, sourceKey: 'missing' }).data;
  new FavoritesService(db, assets.media);
  await tool.remove({ jobId: job.id });
  const favorites = new FavoritesService(db, assets.media).list();
  expect(favorites.find((item) => item.id === recovered.id)).toMatchObject({
    prompt,
    references: [media[0]],
  });
  expect(readFileSync(assets.media.resolve(reference.id), 'utf8')).toBe('legacy reference');
  expect(favorites.find((item) => item.id === missing.id)).toMatchObject({
    fileId: legacy.fileId,
    prompt: '',
  });
});

test('removing a favorite keeps its original generation result and file', async () => {
  const { root, db, assets, tool } = fixture();
  const path = join(root, 'original.png');
  writeFileSync(path, 'fixture media');
  const source = await assets.media.importFile(path);
  const job = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '保留原结果' });
  db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
  const result = db.put(
    'result',
    randomUUID(),
    { jobId: job.id, fileId: source.id },
    undefined,
    job.id,
  ).data;
  const favorites = new FavoritesService(db, assets.media);
  const favorite = await favorites.add({ resultId: result.id });
  await favorites.remove({ favoriteId: favorite.id });
  expect(db.get('result', result.id)).toBeDefined();
  expect(existsSync(assets.media.resolve(source.id))).toBe(true);
});

test('speech workflows coexist, defaults are validated and real audio output is persisted', async () => {
  const { root, db, settings, tool, jobs, workflow } = fixture();
  const workflows = new WorkflowService(db);
  const first = workflows.save({
    name: '中文音色',
    outputType: 'audio',
    serviceId: workflow.serviceId,
    template: {
      '1': { class_type: 'SpeechSynthesis', inputs: { text: '', voice: 'one' } },
      '2': { class_type: 'SaveAudio', inputs: { audio: ['1', 0] } },
    },
    mappings: [{ source: 'prompt', nodeId: '1', input: 'text', required: true }],
    modes: [],
  });
  const second = workflows.save({ ...first, id: undefined, name: '英文音色' });
  expect(second.id).not.toBe(first.id);
  expect(first.outputNodes).toEqual(['2']);
  expect(() => settings.setSpeechWorkflow({ workflowId: workflow.id })).toThrow('语音');
  settings.setSpeechWorkflow({ workflowId: first.id });
  expect(settings.list().speechWorkflowId).toBe(first.id);
  expect(() => tool.generateSpeech({ text: ' ' })).toThrow('配音');
  const selected = tool.generateSpeech({ text: 'Hello', workflowId: second.id });
  expect(selected.snapshot.workflow?.id).toBe(second.id);
  await jobs.cancel({ jobId: selected.id });
  const job = tool.generateSpeech({ text: '你好世界' });
  const submit = vi.spyOn(ComfyClient.prototype, 'submit').mockResolvedValue('speech-remote');
  await jobs.tick();
  expect(submit.mock.calls[0][0]['1'].inputs.text).toBe('你好世界');
  const source = join(root, 'speech.wav');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    source,
  ]);
  vi.spyOn(ComfyClient.prototype, 'query').mockResolvedValue({
    state: 'completed',
    history: {
      outputs: { '2': { audio: [{ filename: 'speech.wav', type: 'output', subfolder: '' }] } },
    },
  });
  vi.spyOn(ComfyClient.prototype, 'download').mockImplementation(async (_, target) => {
    await copyFile(source, target);
  });
  await jobs.tick();
  expect(db.require<Job>('job', job.id).status).toBe('succeeded');
  const history = tool.list({ kind: 'speech', successfulOnly: true });
  expect(history.total).toBe(1);
  expect(history.items[0].results[0].info?.hasAudio).toBe(true);
  expect(history.items[0].results[0].info?.durationSeconds).toBeCloseTo(1, 1);
  expect(db.list('project')).toHaveLength(0);
});

test.each(['h3-video', 'h3-image'] as const)(
  'removes %s history, generated files and derived caches while preserving input files',
  async (kind) => {
    const { root, db, assets, tool } = fixture();
    const sourcePath = join(root, 'source.mp4');
    writeFileSync(sourcePath, 'fixture');
    const inputFile = await assets.media.importFile(sourcePath);
    const job = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '删除历史' });
    const output = await assets.media.importFile(sourcePath, { tool: kind, productionId: job.id });
    const thumbnail = await assets.media.importFile(sourcePath);
    const proxy = await assets.media.importFile(sourcePath);
    const resultId = randomUUID();
    db.put(
      'result',
      resultId,
      { jobId: job.id, projectId: job.projectId, fileId: output.id },
      0,
      job.id,
    );
    db.put('thumbnail', `thumbnail-${output.id}`, { fileId: thumbnail.id });
    db.put('preview', `preview-${output.id}`, { fileId: proxy.id });
    db.put('waveform', `waveform-${output.id}`, { peaks: [1] });
    db.put(
      'job',
      job.id,
      {
        ...job,
        status: 'succeeded',
        resultIds: [resultId],
        snapshot: {
          ...job.snapshot,
          tool: { ...job.snapshot.tool!, kind },
          references: [{ fileId: inputFile.id }],
        },
      },
      job.revision,
    );
    const removed = await tool.remove({ jobId: job.id });
    expect(removed.failedFiles).toEqual([]);
    expect(removed.removedFiles).toBe(3);
    expect(db.get('job', job.id)).toBeUndefined();
    expect(db.get('result', resultId)).toBeUndefined();
    for (const file of [output, thumbnail, proxy]) {
      expect(db.get('file', file.id)).toBeUndefined();
      expect(existsSync(join(file.root, file.relativePath))).toBe(false);
    }
    expect(db.get('thumbnail', `thumbnail-${output.id}`)).toBeUndefined();
    expect(db.get('preview', `preview-${output.id}`)).toBeUndefined();
    expect(db.get('waveform', `waveform-${output.id}`)).toBeUndefined();
    expect(existsSync(assets.media.resolve(inputFile.id))).toBe(true);
  },
);

test('success-only history filters before pagination and still resolves the selected running job', async () => {
  const { db, tool } = fixture();
  const success = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '成功视频' });
  db.put('job', success.id, { ...success, status: 'succeeded' }, success.revision);
  const failed = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '失败视频' });
  db.put('job', failed.id, { ...failed, status: 'failed' }, failed.revision);
  const running = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '生成中' });
  const history = tool.list({ successfulOnly: true, limit: 1, selectedId: running.id });
  expect(history.total).toBe(1);
  expect(history.items.map((item) => item.id)).toEqual([success.id]);
  expect(history.selected?.id).toBe(running.id);
  expect(tool.list({ successfulOnly: true, offset: 1 }).items).toEqual([]);
});

test.each(['h3-video', 'h3-image'] as const)(
  'refuses active, non-tool and externally used %s history without deleting data',
  async (kind) => {
    const { root, db, assets, tool } = fixture();
    const original = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '不可删除' });
    const job = db.put(
      'job',
      original.id,
      {
        ...original,
        snapshot: { ...original.snapshot, tool: { ...original.snapshot.tool!, kind } },
      },
      original.revision,
    ).data;
    await expect(tool.remove({ jobId: job.id })).rejects.toThrow(/进行/);
    db.put(
      'job',
      job.id,
      { ...job, status: 'succeeded', snapshot: { ...job.snapshot, tool: undefined } },
      job.revision,
    );
    await expect(tool.remove({ jobId: job.id })).rejects.toThrow(/工具/);
    const sourcePath = join(root, 'shared.mp4');
    writeFileSync(sourcePath, 'fixture');
    const output = await assets.media.importFile(sourcePath);
    const resultId = randomUUID();
    db.put(
      'result',
      resultId,
      { jobId: job.id, projectId: job.projectId, fileId: output.id },
      0,
      job.id,
    );
    const current = db.require<Job>('job', job.id);
    db.put(
      'job',
      job.id,
      { ...current, snapshot: job.snapshot, resultIds: [resultId] },
      current.revision,
    );
    db.put('test_usage', randomUUID(), { fileId: output.id });
    await expect(tool.remove({ jobId: job.id })).rejects.toThrow(/使用/);
    expect(db.get('job', job.id)).toBeDefined();
    expect(db.get('result', resultId)).toBeDefined();
    expect(existsSync(assets.media.resolve(output.id))).toBe(true);
  },
);

test('generates without creating projects, preserving exact raw prompt and immutable history', async () => {
  const { tool, db, llm, jobs } = fixture();
  const rewrite = vi.spyOn(llm, 'generate');
  const original = { ...DEFAULT_H3_INPUT, prompt: '  保留镜头，只替换角色  ' };
  const job = await tool.create(original);
  original.prompt = 'changed';
  expect(db.list('project')).toEqual([]);
  expect(db.list('video')).toEqual([]);
  expect(job.snapshot.prompt).toBe('  保留镜头，只替换角色  ');
  expect(job.snapshot.tool?.input.prompt).toBe('  保留镜头，只替换角色  ');
  expect(rewrite).not.toHaveBeenCalled();
  expect(tool.list({}).items[0].id).toBe(job.id);
  expect(jobs.list().items[0].projectName).toBe('工具箱');
});

test('missing keyframe fails before rewriting or creating any job', async () => {
  const { tool, db, llm } = fixture();
  const rewrite = vi.spyOn(llm, 'generate');
  await expect(
    tool.create({ ...DEFAULT_H3_INPUT, prompt: '开门', mode: 'FL2VA', autoRewrite: true }),
  ).rejects.toThrow('首帧');
  expect(rewrite).not.toHaveBeenCalled();
  expect(db.list('job')).toEqual([]);
});

test('manual shot timeline is submitted and preserved in history', async () => {
  const { tool } = fixture();
  const shots = [
    { id: 'one', start: 0, end: 2, text: '开门' },
    { id: 'two', start: 2, end: 5, text: '跟随人物向前' },
  ];
  const job = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '进入房间', shots });
  expect(job.snapshot.prompt).toContain('02-05s：跟随人物向前');
  expect(job.snapshot.tool?.input.shots).toEqual(shots);
  expect(job.snapshot.tool?.input.prompt).toBe('进入房间');
});

test('storyboard prompts reuse the grid template and image jobs remain outside projects', async () => {
  const fixtureState = fixture();
  const { db, assets, settings, tool, llm, workflow } = fixtureState;
  const board = new ToolStoryboardService(db, assets.media, settings, llm, tool);
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  const rewrite = vi
    .spyOn(llm, 'generate')
    .mockResolvedValue(JSON.stringify({ zh: '两格黑白素描', en: 'two panel pencil storyboard' }));
  const input = {
    ...DEFAULT_H3_INPUT,
    prompt: '开门后走进房间',
    seconds: 6,
    shots: [
      { id: 'one', start: 0, end: 3, text: '开门' },
      { id: 'two', start: 3, end: 6, text: '走进房间' },
    ],
    storyboard: emptyStoryboard(randomUUID()),
  };
  const generated = await board.writePrompt({ input, target: { kind: 'grid' } });
  expect(generated.prompt.zh).toBe('两格黑白素描');
  expect(JSON.stringify(rewrite.mock.calls[0][2])).toContain('黑白铅笔');
  const messages = rewrite.mock.calls[0][2];
  const context = JSON.parse(String(messages.at(-1)?.content).trim().split('\n').at(-1)!);
  expect(context.target).toEqual({ kind: 'grid' });
  expect(context).not.toHaveProperty('shot');
  expect(context.purpose).not.toMatch(/第一瞬间|开始|结束|尾帧/);
  expect(String(messages[0].content)).not.toMatch(/shot\.frame|第一瞬间|尾帧/);
  const imageWorkflow = db.put('workflow', randomUUID(), { ...workflow, outputType: 'image' }).data;
  settings.setImageGenerationDefaults({ source: 'workflow', workflowId: imageWorkflow.id });
  const withPrompt = setStoryboardTarget(
    input,
    { kind: 'grid' },
    {
      prompt: generated.prompt,
      promptSignatures: { zh: generated.signature, en: generated.signature },
      imports: [],
    },
  );
  const job = board.generateImage({ input: withPrompt, target: { kind: 'grid' } });
  expect(job.snapshot.prompt).toBe(generated.prompt.zh);
  const chineseInput = setStoryboardTarget(
    withPrompt,
    { kind: 'grid' },
    {
      ...withPrompt.storyboard!.grid,
      language: 'zh',
      prompt: { ...generated.prompt, zh: '按中文修改生成' },
    },
  );
  expect(
    board.generateImage({ input: chineseInput, target: { kind: 'grid' } }).snapshot.prompt,
  ).toBe('按中文修改生成');
  expect(job.snapshot.tool?.board?.signature).toBe(boardSignature(input, { kind: 'grid' }));
  expect(
    tool.list({ kind: 'h3-board', sessionId: input.storyboard.sessionId, targetKey: 'grid' }).items,
  ).toHaveLength(2);
  expect(db.list('project')).toHaveLength(0);
  expect(() =>
    board.generateImage({ input: { ...withPrompt, prompt: '改变故事' }, target: { kind: 'grid' } }),
  ).toThrow('重新编写');
  const changedStory = { ...chineseInput, prompt: '改变故事' };
  const refreshedChinese = setStoryboardTarget(
    changedStory,
    { kind: 'grid' },
    {
      ...changedStory.storyboard!.grid,
      language: 'en',
      promptSignatures: {
        ...changedStory.storyboard!.grid.promptSignatures,
        zh: boardSignature(changedStory, { kind: 'grid' }),
      },
    },
  );
  expect(() => board.generateImage({ input: refreshedChinese, target: { kind: 'grid' } })).toThrow(
    '重新编写',
  );
  expect(() =>
    board.generateImage({
      input: { ...withPrompt, shots: [{ id: 'short', start: 0, end: 1, text: '太短' }] },
      target: { kind: 'grid' },
    }),
  ).toThrow('至少');
});

test.each([
  {
    name: 'selected middle shot start in Chinese',
    target: { kind: 'keyframe', shotId: 'two' } as const,
    language: 'zh' as const,
    selectedShotIndex: 1,
    frame: 'start',
    timeSeconds: 2,
    earlier: ['开门'],
    next: '检查车门上的凹痕',
    frameRule: KEYFRAME_START_RULE,
    prompt: {
      zh: '人物右手在髋侧握棍，右肘弯曲，棍身斜向地面。',
      en: 'The figure holds the stick beside the right hip, right elbow bent and stick angled down.',
    },
  },
  {
    name: 'last shot end in English',
    target: { kind: 'last_frame' } as const,
    language: 'en' as const,
    selectedShotIndex: 2,
    frame: 'end',
    timeSeconds: 8,
    earlier: ['开门', '举棍，挥落，击中车门'],
    next: undefined,
    frameRule: KEYFRAME_END_RULE,
    prompt: {
      zh: '人物检查完车门上的凹痕，垂手站在车旁。',
      en: 'Having finished inspecting the dent, the figure stands beside the car with arms down.',
    },
  },
])('storyboard image prompt uses $name and reaches the image job unchanged', async (testCase) => {
  const { db, assets, settings, tool, llm, workflow } = fixture();
  const board = new ToolStoryboardService(db, assets.media, settings, llm, tool);
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  const rewrite = vi.spyOn(llm, 'generate').mockResolvedValue(JSON.stringify(testCase.prompt));
  const input = {
    ...DEFAULT_H3_INPUT,
    prompt: '人物开门后举棍击中车门，再检查凹痕',
    seconds: 8,
    shots: [
      { id: 'one', start: 0, end: 2, text: '开门' },
      { id: 'two', start: 2, end: 5, text: '举棍，挥落，击中车门' },
      { id: 'three', start: 5, end: 8, text: '检查车门上的凹痕' },
    ],
    storyboard: emptyStoryboard(randomUUID()),
  };
  const generated = await board.writePrompt({ input, target: testCase.target });
  const messages = rewrite.mock.calls[0][2];
  const context = JSON.parse(String(messages.at(-1)?.content));
  expect(context.shot).toEqual({
    summary: input.prompt,
    beat: input.shots[testCase.selectedShotIndex].text,
    frame: testCase.frame,
    frameNote: testCase.frameRule,
    timeSeconds: testCase.timeSeconds,
    earlier: testCase.earlier,
    ...(testCase.next ? { next: testCase.next } : {}),
  });
  expect(context.selectedShot).toEqual(input.shots[testCase.selectedShotIndex]);
  expect(context.shots).toEqual(input.shots);
  expect(context.target).toEqual(testCase.target);
  expect(context.purpose).toContain(testCase.frameRule);
  expect(String(messages[0].content)).toContain('开始的第一瞬间');
  expect(String(messages[0].content)).toContain('动作进行中的画面');
  expect(String(messages[0].content)).toContain('shot.frame 为 end');
  expect(generated.prompt).toEqual(testCase.prompt);
  const imageWorkflow = db.put('workflow', randomUUID(), { ...workflow, outputType: 'image' }).data;
  settings.setImageGenerationDefaults({ source: 'workflow', workflowId: imageWorkflow.id });
  const withPrompt = setStoryboardTarget(input, testCase.target, {
    language: testCase.language,
    prompt: generated.prompt,
    promptSignatures: { zh: generated.signature, en: generated.signature },
    imports: [],
  });
  const job = board.generateImage({ input: withPrompt, target: testCase.target });
  expect(job.snapshot.prompt).toBe(testCase.prompt[testCase.language]);
  expect(job.snapshot.workflow?.id).toBe(imageWorkflow.id);
  expect(job.snapshot.tool?.board?.target).toEqual(testCase.target);
  expect(rewrite).toHaveBeenCalledTimes(1);
});

test('fast opening action keeps the keyframe before the first new action and preserves user edits', async () => {
  const { db, assets, settings, tool, llm, workflow } = fixture();
  const board = new ToolStoryboardService(db, assets.media, settings, llm, tool);
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  const rewrite = vi.spyOn(llm, 'generate').mockResolvedValue(
    JSON.stringify({
      zh: '男子右肘弯曲，持棍手位于右髋旁，女主躯干直立，肩膀位于髋部正上方。',
      en: 'The man holds the stick at his right hip with elbow bent; the woman stands upright.',
    }),
  );
  const input = {
    ...DEFAULT_H3_INPUT,
    prompt: '第一帧就在交手中，没有片头走路对峙。雨巷里女主与黑衣男子近身交手，连续动作快速衔接。',
    shots: [
      {
        id: 'sweep',
        start: 0,
        end: 5,
        text: '黑衣男子右手甩棍向女主太阳穴横扫，女主后仰闪避，随后抬腿反击。',
      },
    ],
    storyboard: emptyStoryboard(randomUUID()),
  };
  const target = { kind: 'keyframe', shotId: 'sweep' } as const;
  const generated = await board.writePrompt({ input, target });
  const messages = rewrite.mock.calls[0][2];
  const context = JSON.parse(String(messages.at(-1)?.content));
  const systemPrompt = String(messages[0].content);
  expect(context.shot.summary).toBe(input.prompt);
  expect(context.shot.beat).toBe(input.shots[0].text);
  expect(context.shot.frame).toBe('start');
  expect(context.shot.timeSeconds).toBe(0);
  expect(context.shot.frameNote).toBe(KEYFRAME_START_RULE);
  expect(context.purpose).toContain(KEYFRAME_START_RULE);
  // 视频可以直接进入交手，但起始图仍要还原横扫和后仰发生前的关节、持物与重心。
  expect(context.shot.frameNote).toContain('本镜头第一个新动作发生前的边界状态');
  expect(context.shot.frameNote).toContain('关节姿态、持物位置与重心');
  expect(context.shot.frameNote).toContain('不能画成这些动作刚开始或已经进行的姿态');
  expect(context.shot.frameNote).toContain('开场交手、没有铺垫等要求不改变这个取帧位置');
  expect(systemPrompt).toContain('手臂尚未伸到两人之间');
  expect(systemPrompt).toContain('闪避前的主体保持原有躯干和重心，而非已经后仰');
  expect(systemPrompt).toContain('不能只把“正在”改成“刚开始”');
  expect(systemPrompt).toContain('不能靠一句“尚未击中”掩盖已经挥击的姿态');
  expect(systemPrompt).not.toMatch(/如果镜头明确从正在进行的动作切入|不强行回退到动作之前/);
  const imageWorkflow = db.put('workflow', randomUUID(), { ...workflow, outputType: 'image' }).data;
  settings.setImageGenerationDefaults({ source: 'workflow', workflowId: imageWorkflow.id });
  const editedPrompt =
    '按用户修改：女主上身直立，双脚前后错开；男子屈肘将甩棍握在右髋旁，棍身朝下。';
  const withPrompt = setStoryboardTarget(input, target, {
    language: 'zh',
    prompt: { ...generated.prompt, zh: editedPrompt },
    promptSignatures: { zh: generated.signature, en: generated.signature },
    imports: [],
  });
  const job = board.generateImage({ input: withPrompt, target });
  expect(job.snapshot.prompt).toBe(editedPrompt);
  expect(rewrite).toHaveBeenCalledTimes(1);
});

test('shot rewrite preserves total duration and rejects invalid model output without changing history', async () => {
  const { tool, llm, settings, db } = fixture();
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  const rewrite = vi.spyOn(llm, 'generate').mockResolvedValueOnce(
    JSON.stringify({
      shots: [
        { start: 0, end: 2, text: '开门' },
        { start: 2, end: 5, text: '走进房间' },
      ],
    }),
  );
  const result = await tool.rewriteShots({ ...DEFAULT_H3_INPUT, prompt: '走进房间' });
  expect(result.shots.map((shot) => [shot.start, shot.end])).toEqual([
    [0, 2],
    [2, 5],
  ]);
  expect(result.shots[0].id).toBeTruthy();
  rewrite.mockResolvedValueOnce(
    JSON.stringify({ shots: [{ start: 0, end: 10, text: '错误时长' }] }),
  );
  await expect(tool.rewriteShots({ ...DEFAULT_H3_INPUT, prompt: '走进房间' })).rejects.toThrow(
    '时长',
  );
  expect(db.list('job')).toHaveLength(0);
});

test('one-second generation and shot rewriting preserve exact duration and honor workflow limits', async () => {
  const { tool, llm, settings, db, workflow } = fixture();
  db.put('workflow', workflow.id, { ...workflow, minSeconds: undefined }, workflow.revision);
  const input = { ...DEFAULT_H3_INPUT, prompt: '一秒动作', seconds: 1 };
  const job = await tool.create(input);
  expect(job.snapshot.plannedSeconds).toBe(1);
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  vi.spyOn(llm, 'generate').mockResolvedValueOnce(
    JSON.stringify({ shots: [{ start: 0, end: 1, text: '一秒动作' }] }),
  );
  const rewritten = await tool.rewriteShots(input);
  expect(rewritten.shots.map((shot) => [shot.start, shot.end])).toEqual([[0, 1]]);
  const current = db.require<Workflow>('workflow', workflow.id);
  db.put('workflow', workflow.id, { ...current, minSeconds: 2 }, current.revision);
  await expect(tool.create(input)).rejects.toThrow('时长');
});

test('shot rewrite converts model reference labels to file-bound mentions', async () => {
  const { root, tool, llm, settings, assets } = fixture();
  const path = join(root, 'character.png');
  writeFileSync(path, 'fixture');
  const file = await assets.media.importFile(path);
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  const rewrite = vi
    .spyOn(llm, 'generate')
    .mockResolvedValueOnce(
      JSON.stringify({ shots: [{ start: 0, end: 5, text: '<Picture 1> 走进房间' }] }),
    );
  const input = {
    ...DEFAULT_H3_INPUT,
    mode: 'Reference' as const,
    prompt: '角色走进房间',
    references: [{ fileId: file.id, name: '角色.png', kind: 'image' as const }],
  };
  const result = await tool.rewriteShots(input);
  expect(result.shots[0].text).toBe(`@[角色](${file.id}) 走进房间`);
  rewrite.mockResolvedValueOnce(
    JSON.stringify({ shots: [{ start: 0, end: 5, text: '<Picture 2> 走进房间' }] }),
  );
  await expect(tool.rewriteShots(input)).rejects.toThrow('未提供');
});

test('unbound resolution and aspect ratio are rejected before rewriting instead of silently ignored', async () => {
  const { tool, db, workflow, llm } = fixture();
  db.put(
    'workflow',
    workflow.id,
    {
      ...workflow,
      mappings: workflow.mappings.filter(
        (mapping) => !['width', 'height', 'resolution', 'aspectRatio'].includes(mapping.source),
      ),
    },
    workflow.revision,
  );
  const rewrite = vi.spyOn(llm, 'generate');
  await expect(
    tool.create({ ...DEFAULT_H3_INPUT, prompt: '开门', autoRewrite: true }),
  ).rejects.toThrow('尺寸');
  expect(rewrite).not.toHaveBeenCalled();
  expect(db.list('job')).toEqual([]);
});

test('tool tasks use existing cancel-all and retain independent history', async () => {
  const { tool, jobs, db } = fixture();
  const job = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '开门' });
  await jobs.cancelAll();
  expect(db.require<Job>('job', job.id).cancelRequested).toBe(true);
  expect(tool.list({}).items[0].id).toBe(job.id);
});

test('image dialog tasks use the system image default without requiring a project', async () => {
  const { tool, db, settings, workflow } = fixture();
  const imageWorkflow = db.put('workflow', randomUUID(), {
    ...workflow,
    name: 'Images',
    outputType: 'image',
  }).data;
  settings.setImageGenerationDefaults({ source: 'workflow', workflowId: imageWorkflow.id });
  const job = await tool.generateImage({ prompt: '一个角色' });
  expect(job.snapshot.workflow?.outputType).toBe('image');
  expect(tool.list({ kind: 'h3-image' }).items[0].id).toBe(job.id);
  expect(tool.list({}).items).toHaveLength(0);
  expect(db.list('project')).toHaveLength(0);
});

test('image tool maps ratio and resolution to supported API sizes for text and reference images', async () => {
  const { tool, settings, root, assets } = fixture();
  const provider = settings.saveProvider({
    name: 'Image API',
    baseUrl: 'https://example.test/v1',
    enabled: true,
    headers: [],
    models: [
      {
        id: 'image',
        name: 'Image',
        model: 'configured-image',
        kind: 'image',
        timeoutMs: 60000,
        imageOptions: {
          sizes: ['1024x1024', '1536x864', '2048x1152', '4096x2304', '864x1536'],
          supportsReferences: true,
          maxReferences: 2,
        },
      },
    ],
  });
  const target = {
    source: 'openai' as const,
    modelRef: { providerId: provider.id, modelId: 'image' },
  };
  settings.setImageGenerationDefaults(target);
  const sourcePath = join(root, 'reference.png');
  writeFileSync(sourcePath, 'image fixture');
  const file = await assets.media.importFile(sourcePath);
  for (const mode of ['text', 'reference'] as const) {
    const references: ToolMedia[] =
      mode === 'reference' ? [{ fileId: file.id, name: 'reference.png', kind: 'image' }] : [];
    const job = await tool.generateImage({
      prompt: '横幅',
      aspectRatio: '16:9',
      resolution: '1K',
      references,
    });
    expect(job.snapshot.tool?.input.mode).toBe(mode === 'reference' ? 'Reference' : 'T2VA');
    expect(job.snapshot.tool?.input.references).toEqual(references);
    expect(job.snapshot.imageApi?.size).toBe('1536x864');
    expect(job.snapshot.videoSpec).toMatchObject({ width: 1536, height: 864, aspectRatio: '16:9' });
    expect(job.snapshot.tool?.imageOptions?.resolution).toBe('1K');
  }
  for (const [resolution, size] of [
    ['2K', '2048x1152'],
    ['4K', '4096x2304'],
  ] as const) {
    const job = await tool.generateImage({
      prompt: '横幅',
      aspectRatio: '16:9',
      resolution,
      target,
    });
    expect(job.snapshot.imageApi?.size).toBe(size);
  }
  const portrait = await tool.generateImage({
    prompt: '竖幅',
    aspectRatio: '9:16',
    resolution: '1K',
  });
  expect(portrait.snapshot.imageApi?.size).toBe('864x1536');
  expect(settings.list().imageGenerationDefaults).toEqual(target);
});

test('image tool submits chosen workflow and dimensions without changing global defaults', async () => {
  const { tool, db, settings, workflow, jobs } = fixture();
  const defaultWorkflow = db.put('workflow', randomUUID(), {
    ...workflow,
    outputType: 'image',
  }).data;
  const chosenWorkflow = db.put('workflow', randomUUID(), {
    ...workflow,
    outputType: 'image',
    name: 'Chosen image workflow',
  }).data;
  settings.setImageGenerationDefaults({ source: 'workflow', workflowId: defaultWorkflow.id });
  const target = { source: 'workflow' as const, workflowId: chosenWorkflow.id };
  const job = await tool.generateImage({
    prompt: '横幅',
    aspectRatio: '16:9',
    resolution: '4K',
    target,
  });
  expect(job.snapshot.workflow?.id).toBe(chosenWorkflow.id);
  expect(job.snapshot.videoSpec).toMatchObject({ width: 4096, height: 2304, aspectRatio: '16:9' });
  expect(job.snapshot.tool?.imageOptions).toEqual({
    aspectRatio: '16:9',
    resolution: '4K',
    target,
  });
  expect(settings.list().imageGenerationDefaults).toEqual({
    source: 'workflow',
    workflowId: defaultWorkflow.id,
  });
  const submit = vi.spyOn(ComfyClient.prototype, 'submit').mockResolvedValue('image-remote');
  await jobs.tick();
  expect(submit.mock.calls[0][0]['1'].inputs).toMatchObject({ width: 4096, height: 2304 });
  const portrait = await tool.generateImage({
    prompt: '竖幅',
    aspectRatio: '9:16',
    resolution: '2K',
  });
  expect(portrait.snapshot.videoSpec).toMatchObject({ width: 1152, height: 2048 });
  await expect(tool.generateImage({ prompt: '无效', aspectRatio: '0:1' })).rejects.toThrow();
});

test('board image references bind to a scalar firstFrame regardless of video mode', async () => {
  const { root, tool, db, settings, workflow, assets, jobs } = fixture();
  const path = join(root, 'source.png');
  writeFileSync(path, 'fixture');
  const file = await assets.media.importFile(path);
  const imageWorkflow = db.put('workflow', randomUUID(), {
    ...workflow,
    outputType: 'image',
    template: { '1': { class_type: 'LoadImage', inputs: { image: '' } } },
    mappings: [{ source: 'firstFrame', nodeId: '1', input: 'image', required: true }],
    listBindings: [],
    outputNodes: ['1'],
  }).data;
  settings.setImageGenerationDefaults({ source: 'workflow', workflowId: imageWorkflow.id });
  vi.spyOn(ComfyClient.prototype, 'upload').mockResolvedValue('uploaded/ref.png');
  const submit = vi.spyOn(ComfyClient.prototype, 'submit').mockResolvedValue('remote');
  const job = tool.queueToolImage({
    prompt: 'storyboard',
    toolInput: { ...DEFAULT_H3_INPUT, mode: 'Reference' },
    media: [{ fileId: file.id, kind: 'image', name: 'ref.png' }],
  });
  await jobs.tick();
  expect(submit.mock.calls[0][0]['1'].inputs.image).toBe('uploaded/ref.png');
  expect(db.require<Job>('job', job.id).status).toBe('queued');
});

test('rewrite failure never submits a video; successful rewrite keeps source and final prompt', async () => {
  const { tool, db, llm, settings } = fixture();
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  const rewrite = vi.spyOn(llm, 'generate').mockRejectedValueOnce(new Error('改写失败'));
  const input = { ...DEFAULT_H3_INPUT, prompt: '开门', autoRewrite: true };
  await expect(tool.create(input)).rejects.toThrow('改写失败');
  expect(db.list('job')).toEqual([]);
  rewrite.mockResolvedValueOnce(
    'integrated_multimodal_description: door opens\noverall_soundscape: quiet\nnon_diegetic_music: none',
  );
  const job = await tool.create(input);
  expect(job.snapshot.prompt).toContain('door opens');
  expect(job.snapshot.tool?.input.prompt).toBe('开门');
  expect(JSON.stringify(rewrite.mock.calls[1][2])).toContain('5.00');
  await tool.create(input);
  expect(rewrite).toHaveBeenCalledTimes(2);
});

test('successful H3 rewrites persist across service recreation and generation-only changes', async () => {
  const { tool, db, assets, settings, jobs, llm } = fixture();
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  const rewrite = vi
    .spyOn(llm, 'generate')
    .mockResolvedValue('integrated_multimodal_description: door opens');
  const input = { ...DEFAULT_H3_INPUT, prompt: '开门', autoRewrite: true };
  const first = await tool.create(input);
  const recreated = new H3ToolService(db, assets.media, settings, jobs, llm, () => {});
  const second = await recreated.create({ ...input, seed: 42, resolution: '480p' });
  expect(rewrite).toHaveBeenCalledTimes(1);
  expect(second.id).not.toBe(first.id);
  expect(second.snapshot.prompt).toBe(first.snapshot.prompt);
  expect(second.snapshot.seed).toBe(42);
  expect(second.snapshot.tool?.input.resolution).toBe('480p');
  const raw = await recreated.create({ ...input, autoRewrite: false });
  expect(raw.snapshot.prompt).toBe('开门');
  expect(rewrite).toHaveBeenCalledTimes(1);
});

test('H3 rewrite reuse invalidates for story, timeline, model and template changes', async () => {
  const { tool, db, settings, llm } = fixture();
  const selected = {
    provider: { id: 'provider', baseUrl: 'http://localhost' },
    model: { id: 'model', model: 'one' },
  };
  settings.resolveModel = vi.fn().mockImplementation(() => selected);
  const rewrite = vi
    .spyOn(llm, 'generate')
    .mockResolvedValue('integrated_multimodal_description: door opens');
  const input = { ...DEFAULT_H3_INPUT, prompt: '开门', autoRewrite: true };
  await tool.create(input);
  await tool.create({ ...input, prompt: '关门' });
  await tool.create({ ...input, seconds: 6 });
  await tool.create({ ...input, shots: [{ id: 'shot', start: 0, end: 5, text: '缓慢开门' }] });
  expect(rewrite).toHaveBeenCalledTimes(4);
  selected.model.model = 'two';
  await tool.create(input);
  expect(rewrite).toHaveBeenCalledTimes(5);
  const path = adapterTemplatePath(BUILTIN_ADAPTER_IDS.h3, 'T2VA');
  const original = effectiveTemplate(db, path).pair;
  db.put('prompt_override', `prompt-override:${path}`, {
    path,
    ...original,
    systemPrompt: original.systemPrompt + '\n保留环境声音。',
  });
  await tool.create(input);
  expect(rewrite).toHaveBeenCalledTimes(6);
});

test('reference file identity participates in H3 rewrite reuse even with identical labels', async () => {
  const { root, tool, settings, llm, assets } = fixture();
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  const rewrite = vi
    .spyOn(llm, 'generate')
    .mockResolvedValue('integrated_multimodal_description: follow reference');
  const firstPath = join(root, 'one.mp4');
  const secondPath = join(root, 'two.mp4');
  writeFileSync(firstPath, 'one');
  writeFileSync(secondPath, 'two');
  const first = await assets.media.importFile(firstPath);
  const second = await assets.media.importFile(secondPath);
  const input = {
    ...DEFAULT_H3_INPUT,
    mode: 'Reference' as const,
    prompt: '跟随参考运镜',
    autoRewrite: true,
  };
  await tool.create({ ...input, references: [{ fileId: first.id, name: '参考', kind: 'video' }] });
  await tool.create({ ...input, references: [{ fileId: second.id, name: '参考', kind: 'video' }] });
  await tool.create({ ...input, references: [{ fileId: second.id, name: '参考', kind: 'video' }] });
  expect(rewrite).toHaveBeenCalledTimes(2);
});

test('simultaneous identical video requests share one rewrite and still create separate jobs', async () => {
  const { tool, settings, llm } = fixture();
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  const rewrite = vi
    .spyOn(llm, 'generate')
    .mockResolvedValue('integrated_multimodal_description: door opens');
  const input = { ...DEFAULT_H3_INPUT, prompt: '开门', autoRewrite: true };
  const jobs = await Promise.all([tool.create(input), tool.create(input)]);
  expect(rewrite).toHaveBeenCalledTimes(1);
  expect(jobs[0].id).not.toBe(jobs[1].id);
});

test('取消共享改写中的一条提交，另一条仍可入队并按原编号取消', async () => {
  const { tool, settings, llm, db } = fixture();
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  let finish!: (text: string) => void;
  const rewrite = vi.spyOn(llm, 'generate').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const input = { ...DEFAULT_H3_INPUT, prompt: '开门', autoRewrite: true };
  const firstId = randomUUID();
  const secondId = randomUUID();
  const first = tool.create({ ...input, requestId: firstId });
  const second = tool.create({ ...input, requestId: secondId });
  await tool.cancelSubmission({ requestId: firstId });
  await expect(first).rejects.toMatchObject({ code: 'H3_SUBMISSION_CANCELLED' });
  expect(db.list('job')).toHaveLength(0);
  finish('integrated_multimodal_description: the door opens');
  const queued = await second;
  expect(queued.id).toBe(secondId);
  expect(rewrite).toHaveBeenCalledTimes(1);
  await tool.cancelSubmission({ requestId: secondId });
  expect(db.require<Job>('job', secondId)).toMatchObject({
    cancelRequested: true,
    status: 'interrupted',
  });
  expect(db.list('job')).toHaveLength(1);
});

test('取消最后一条提交后立即重试，迟到的改写结果不能入队或写入缓存', async () => {
  const { tool, settings, llm, db } = fixture();
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  let finishCancelled!: (text: string) => void;
  const rewrite = vi
    .spyOn(llm, 'generate')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCancelled = resolve;
        }),
    )
    .mockResolvedValue('integrated_multimodal_description: new answer');
  const input = { ...DEFAULT_H3_INPUT, prompt: '开门', autoRewrite: true };
  const requestId = randomUUID();
  const first = tool.create({ ...input, requestId });
  await tool.cancelSubmission({ requestId });
  await expect(first).rejects.toMatchObject({ code: 'H3_SUBMISSION_CANCELLED' });
  const next = await tool.create(input);
  finishCancelled('integrated_multimodal_description: obsolete answer');
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(db.list('job')).toHaveLength(1);
  expect(next.snapshot.prompt).toContain('new answer');
  expect(db.list('h3_tool_rewrite')).toEqual([
    expect.objectContaining({ prompt: next.snapshot.prompt }),
  ]);
  expect(rewrite).toHaveBeenCalledTimes(2);
});

test('disabled shots stay in history but only enabled shots reach the LLM and video executor', async () => {
  const { tool, settings, llm, jobs, db } = fixture();
  settings.resolveModel = vi.fn().mockReturnValue({ provider: {}, model: {} });
  const rewrite = vi
    .spyOn(llm, 'generate')
    .mockResolvedValue('integrated_multimodal_description: selected action');
  const input = {
    ...DEFAULT_H3_INPUT,
    prompt: '只测试选中的动作',
    autoRewrite: true,
    seconds: 7,
    shots: [
      { id: 'off', start: 0, end: 3, text: '@[未选择素材](missing)', enabled: false },
      { id: 'on', start: 3, end: 7, text: '选中的动作' },
    ],
  };
  const job = await tool.create(input);
  expect(job.snapshot.plannedSeconds).toBe(4);
  expect(job.snapshot.videoSpec.targetSeconds).toBe(4);
  expect(job.snapshot.tool?.input.shots).toEqual(input.shots);
  expect(JSON.stringify(rewrite.mock.calls[0][2])).toContain('00-04s：选中的动作');
  expect(JSON.stringify(rewrite.mock.calls[0][2])).not.toContain('未选择素材');
  const submit = vi.spyOn(ComfyClient.prototype, 'submit').mockResolvedValue('remote');
  await jobs.tick();
  expect(submit.mock.calls[0][0]['1'].inputs.length).toBe(96);
  expect(db.require<Job>('job', job.id).status).toBe('queued');
  await tool.create({
    ...input,
    shots: input.shots.map((shot) =>
      shot.id === 'off' ? { ...shot, text: '修改停用镜头' } : shot,
    ),
  });
  expect(rewrite).toHaveBeenCalledTimes(1);
  const shortInput = {
    ...input,
    seconds: 5,
    shots: input.shots.map((shot) => (shot.id === 'on' ? { ...shot, end: 5 } : shot)),
  };
  await expect(tool.create(shortInput)).rejects.toThrow('时长');
  expect(shortInput.shots[1].end - shortInput.shots[1].start).toBe(2);
  expect(rewrite).toHaveBeenCalledTimes(1);
  await expect(
    tool.create({ ...input, shots: input.shots.map((shot) => ({ ...shot, enabled: false })) }),
  ).rejects.toThrow('启用');
  expect(rewrite).toHaveBeenCalledTimes(1);
});

test('reference video is uploaded and mapped in order by the existing executor', async () => {
  const { root, tool, jobs, assets, db } = fixture();
  const path = join(root, 'source.mp4');
  writeFileSync(path, 'fixture');
  const file = await assets.media.importFile(path);
  const upload = vi.spyOn(ComfyClient.prototype, 'upload').mockResolvedValue('uploaded/video.mp4');
  const submit = vi.spyOn(ComfyClient.prototype, 'submit').mockResolvedValue('remote');
  const job = await tool.create({
    ...DEFAULT_H3_INPUT,
    mode: 'Reference',
    prompt: '保留 <Video 1> 的动作',
    references: [{ fileId: file.id, name: 'source.mp4', kind: 'video' }],
  });
  await jobs.tick();
  expect(upload).toHaveBeenCalledTimes(1);
  const compiled = submit.mock.calls[0][0];
  expect(Object.values(compiled).some((node) => node.inputs.video === 'uploaded/video.mp4')).toBe(
    true,
  );
  expect(db.require<Job>('job', job.id).status).toBe('queued');
});

test('declared image with video MIME and missing media fail before generation', async () => {
  const { root, tool, assets } = fixture();
  const path = join(root, 'source.mp4');
  writeFileSync(path, 'fixture');
  const file = await assets.media.importFile(path);
  await expect(
    tool.create({
      ...DEFAULT_H3_INPUT,
      mode: 'I2VA',
      prompt: '开门',
      firstFrame: { fileId: file.id, name: 'fake.png', kind: 'image' },
    }),
  ).rejects.toThrow('类型');
  await expect(
    tool.create({
      ...DEFAULT_H3_INPUT,
      mode: 'Reference',
      prompt: '开门',
      references: [{ fileId: randomUUID(), name: 'missing', kind: 'video' }],
    }),
  ).rejects.toThrow();
});
