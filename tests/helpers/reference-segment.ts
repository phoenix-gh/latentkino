/**
 * 参考生视频（Reference）段落的共用测试环境：模拟 ComfyUI 服务，并准备带角色参考图、
 * 默认音色和已确认方案的段落。音色提交和任务排队重叠两组测试都基于它。
 */
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { withContinuousFixture } from './continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { VoiceAssetService } from '../../src/features/assets/voice-service';
import { detectListBindings } from '../../src/features/workflows/list-bindings';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import type { ApiWorkflow, Asset, Job } from '../../src/shared/domain';

export type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

/** 模拟服务收到的请求，以及测试可调整的服务端行为。 */
export interface ComfyRecord {
  uploads: string[];
  prompts: ApiWorkflow[];
  /** 接下来要以 400 拒绝的提交次数，模拟预传文件被服务清理。 */
  rejectPrompts: number;
  /** 服务端返回的任务编号，按提交顺序排列。 */
  promptIds: string[];
  /** 已执行完成、历史里带输出视频的任务编号；其余已提交任务视为正在执行。 */
  completed: Set<string>;
  /** 结果视频文件；/view 请求等待 downloadGate 放行后再返回，用于观察下载期间的提交。 */
  resultPath?: string;
  downloadGate?: Promise<void>;
  /** 提交和下载的先后记录：submit、download-start、download-end。 */
  events: string[];
}

export async function withComfy(run: (baseUrl: string, record: ComfyRecord) => Promise<void>) {
  const record: ComfyRecord = {
    uploads: [],
    prompts: [],
    rejectPrompts: 0,
    promptIds: [],
    completed: new Set(),
    events: [],
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', async () => {
      const body = Buffer.concat(chunks).toString('latin1');
      const historyId = request.url?.startsWith('/history/')
        ? decodeURIComponent(request.url.slice('/history/'.length))
        : undefined;
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/upload/image') {
        const name = /filename="([^"]+)"/.exec(body)?.[1] ?? 'unknown';
        record.uploads.push(name);
        response.end(JSON.stringify({ name, subfolder: '' }));
      } else if (request.url === '/prompt' && record.rejectPrompts > 0) {
        record.rejectPrompts -= 1;
        response.statusCode = 400;
        response.end(JSON.stringify({ error: 'invalid image' }));
      } else if (request.url === '/prompt') {
        const promptId = randomUUID();
        record.prompts.push(JSON.parse(body).prompt);
        record.promptIds.push(promptId);
        record.events.push('submit');
        response.end(JSON.stringify({ prompt_id: promptId }));
      } else if (historyId && record.completed.has(historyId)) {
        const video = { filename: 'result.mp4', subfolder: '', type: 'output' };
        response.end(
          JSON.stringify({
            [historyId]: { status: { completed: true }, outputs: { '1': { videos: [video] } } },
          }),
        );
      } else if (request.url?.startsWith('/view') && record.resultPath) {
        record.events.push('download-start');
        await record.downloadGate;
        response.setHeader('Content-Type', 'video/mp4');
        response.end(readFileSync(record.resultPath));
        record.events.push('download-end');
      } else if (request.url === '/queue') {
        const running = record.promptIds
          .filter((id) => !record.completed.has(id))
          .map((id, index) => [index, id]);
        response.end(JSON.stringify({ queue_running: running, queue_pending: [] }));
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

/** 准备一个已确认方案的 Reference 段落；withAudio 决定工作流是否接收参考音频。 */
export async function setupReferenceSegment(f: Fixture, baseUrl: string, withAudio: boolean) {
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
