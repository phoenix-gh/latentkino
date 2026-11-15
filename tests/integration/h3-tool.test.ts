import { afterEach, expect, test, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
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
import { DEFAULT_H3_INPUT } from '../../src/features/h3-tool/types';
import type { Job, Workflow } from '../../src/shared/domain';
import { adapterTemplatePath } from '../../src/features/prompts/adapter-templates';
import { effectiveTemplate } from '../../src/features/prompts/overrides';
import { BUILTIN_ADAPTER_IDS } from '../../src/shared/prompt-adapter';
import { WorkflowService } from '../../src/features/workflows/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { copyFile } from 'node:fs/promises';
import { FavoritesService } from '../../src/features/favorites/service';

const cleanup: (() => void)[] = [];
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
    expect(new FavoritesService(db, assets.media).list()[0].id).toBe(first.id);
    const removed = await favorites.remove({ favoriteId: first.id });
    expect(removed.failedFiles).toEqual([]);
    expect(existsSync(copyPath)).toBe(false);
    expect(favorites.list()).toEqual([]);
  },
);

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

test('removes tool history, generated files and derived caches while preserving input files', async () => {
  const { root, db, assets, tool } = fixture();
  const sourcePath = join(root, 'source.mp4');
  writeFileSync(sourcePath, 'fixture');
  const inputFile = await assets.media.importFile(sourcePath);
  const output = await assets.media.importFile(sourcePath);
  const thumbnail = await assets.media.importFile(sourcePath);
  const proxy = await assets.media.importFile(sourcePath);
  const job = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '删除历史' });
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
      snapshot: { ...job.snapshot, references: [{ fileId: inputFile.id }] },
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
});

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

test('refuses active, non-tool and externally used history without deleting data', async () => {
  const { root, db, assets, tool } = fixture();
  const job = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '不可删除' });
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
});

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
