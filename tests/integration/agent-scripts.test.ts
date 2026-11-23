import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { LlmClient } from '../../src/features/authoring/llm-client';
import { AuthoringService } from '../../src/features/authoring/service';
import { PromptTemplateService } from '../../src/features/prompts/service';
import { AgentScriptService } from '../../src/features/agent/script-service';

const cleanup: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  cleanup.splice(0).forEach((action) => action());
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mk-agent-scripts-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
  const provider = settings.saveProvider({
    name: '测试模型',
    baseUrl: 'http://127.0.0.1:1/v1',
    apiType: 'chat-completions',
    apiKey: 'test-key',
    headers: [],
    enabled: true,
    models: [{ id: 'm1', name: 'M1', model: 'm1', timeoutMs: 30000 }],
  });
  settings.setDefaultModel({ providerId: provider.id, modelId: 'm1' });
  const llm = new LlmClient();
  const authoring = new AuthoringService(
    db,
    projects,
    settings,
    llm,
    new PromptTemplateService(db),
  );
  const events: unknown[] = [];
  const service = new AgentScriptService(db, projects, authoring, (event) => events.push(event));
  const project = projects.create({ name: '测试短剧', style: '电影感' });
  const video = projects.createVideo({ projectId: project.id, title: '第 1 集' });
  cleanup.push(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { db, projects, llm, authoring, service, project, video, events };
}

test('generateVideoScript saves brief immediately, runs asynchronously, and persists script on completion', async () => {
  const { db, llm, authoring, service, video, events } = fixture();
  let resolveLlm!: (value: string) => void;
  vi.spyOn(llm, 'generate').mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        resolveLlm = resolve;
      }),
  );

  const started = service.generateVideoScript({
    videoId: video.id,
    brief: '雨夜街头，女主发现旧照片。',
  });
  expect(started).toMatchObject({ videoId: video.id, status: 'running', briefSaved: true });
  // brief 立即落库，不等待模型返回。
  expect(db.require<{ brief: string }>('video', video.id).brief).toBe('雨夜街头，女主发现旧照片。');
  expect(service.getScriptGenerationStatus({ taskId: started.taskId })).toMatchObject({
    status: 'running',
    brief: '雨夜街头，女主发现旧照片。',
  });
  // 生成进行中禁止同一视频重复发起或直接覆盖。
  expect(() => service.generateVideoScript({ videoId: video.id, brief: '另一份创意' })).toThrow(
    '正在进行',
  );
  expect(() => service.saveVideoScript({ videoId: video.id, script: '直接覆盖' })).toThrow(
    '正在生成',
  );

  resolveLlm('[00-03s] 雨夜开场\n女主撑伞停在路灯下。');
  await vi.waitFor(() => {
    expect(service.getScriptGenerationStatus({ taskId: started.taskId }).status).toBe('succeeded');
  });

  const finished = service.getScriptGenerationStatus({ taskId: started.taskId });
  expect(finished.script).toBe('[00-03s] 雨夜开场\n女主撑伞停在路灯下。');
  expect(finished.stageRevisionId).toBeTruthy();
  expect(authoring.latest(video.id, 'script')?.content).toBe(
    '[00-03s] 雨夜开场\n女主撑伞停在路灯下。',
  );
  expect(events.filter((e: any) => e.type === 'video.updated')).toHaveLength(2);
});

test('generateVideoScript records failure when model fails and marks interrupted tasks after restart', async () => {
  const { db, projects, llm, authoring, service, video } = fixture();
  vi.spyOn(llm, 'generate').mockRejectedValue(new Error('模型超时'));

  const started = service.generateVideoScript({ videoId: video.id, brief: '测试失败' });
  await vi.waitFor(() => {
    expect(service.getScriptGenerationStatus({ taskId: started.taskId }).status).toBe('failed');
  });
  expect(service.getScriptGenerationStatus({ taskId: started.taskId }).error).toContain('模型超时');

  // 模拟后台进程重启：数据库里仍有 running 记录但新实例的 inFlight 中没有它。
  const restarted = new AgentScriptService(db, projects, authoring, () => {});
  const runningId = '00000000-0000-4000-8000-000000000099';
  db.put(
    'agent_script_task',
    runningId,
    { videoId: video.id, brief: '中断前创意', status: 'running' },
    0,
    video.id,
  );
  const interrupted = restarted.getScriptGenerationStatus({ taskId: runningId });
  expect(interrupted.status).toBe('failed');
  expect(interrupted.error).toContain('重启');
});

test('saveVideoScript directly saves brief and/or script and rejects continuous videos', () => {
  const { db, projects, authoring, service, project, video } = fixture();
  const both = service.saveVideoScript({
    videoId: video.id,
    brief: '直接填入的创意',
    script: '[00-05s] 开场\n主角登场。',
  });
  expect(both).toMatchObject({
    videoId: video.id,
    brief: '直接填入的创意',
    script: '[00-05s] 开场\n主角登场。',
  });
  expect(db.require<{ brief: string }>('video', video.id).brief).toBe('直接填入的创意');
  expect(authoring.latest(video.id, 'script')?.content).toBe('[00-05s] 开场\n主角登场。');

  // 只改 script 时不清空 brief。
  service.saveVideoScript({ videoId: video.id, script: '[00-05s] 第二版\n修改后的剧本。' });
  expect(db.require<{ brief: string }>('video', video.id).brief).toBe('直接填入的创意');
  expect(authoring.latest(video.id, 'script')?.content).toBe('[00-05s] 第二版\n修改后的剧本。');

  expect(() => service.saveVideoScript({ videoId: video.id })).toThrow('至少提供');

  const continuousVideo = projects.createVideo({
    projectId: project.id,
    title: '持续镜头测试',
    productionMode: 'continuous',
  });
  expect(() => service.saveVideoScript({ videoId: continuousVideo.id, brief: '不应允许' })).toThrow(
    '分镜制作模式',
  );
});
