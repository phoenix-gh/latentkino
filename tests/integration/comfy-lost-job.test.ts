/**
 * ComfyUI 重启后内存里的历史清空：已提交的任务在队列和历史里都找不到，永远无法核实。
 * 这类任务应标记为失败并说明原因，不能一直占着同一服务、挡住后面排队的任务。
 */
import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import type { Job } from '../../src/shared/domain';

async function withComfy(
  history: (id: string, call: number) => unknown,
  run: (baseUrl: string, submitted: string[]) => Promise<void>,
) {
  const submitted: string[] = [];
  const historyCalls = new Map<string, number>();
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/prompt') {
      request.resume();
      const id = randomUUID();
      submitted.push(id);
      response.end(JSON.stringify({ prompt_id: id }));
    } else if (request.url?.startsWith('/history/')) {
      const id = request.url.slice('/history/'.length);
      const call = (historyCalls.get(id) ?? 0) + 1;
      historyCalls.set(id, call);
      response.end(JSON.stringify(history(id, call)));
    } else if (request.url === '/queue') {
      response.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
    } else response.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as any).port}`, submitted);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function setup(baseUrl: string) {
  const root = mkdtempSync(join(tmpdir(), 'mk-lost-job-'));
  const db = openDatabase(join(root, 'db.sqlite'));
  const projects = new ProjectService(db);
  const assets = new AssetService(db, join(root, 'media'));
  const settings = new SettingsService(db, root, { set: () => {}, get: () => '' });
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({ projectId: project.id, title: 'V' });
  const segment = projects.workspace(video.id).segments[0];
  const service = settings.saveComfyService({ name: 'test', baseUrl, headers: [], enabled: true });
  const workflow = {
    id: 'w',
    revision: 1,
    createdAt: '',
    updatedAt: '',
    name: 'video',
    serviceId: service.id,
    outputType: 'video' as const,
    modes: ['T2VA' as const],
    template: { '1': { class_type: 'SaveVideo', inputs: {} } },
    mappings: [],
    outputNodes: ['1'],
    maxSeconds: 10,
    durationOptions: [],
    maxReferences: 0,
    continuation: false,
    enabled: true,
  };
  const createJob = (overrides: Partial<Job>) =>
    db.put(
      'job',
      randomUUID(),
      {
        projectId: project.id,
        videoId: video.id,
        segmentId: segment.id,
        snapshot: {
          workflow,
          serviceId: service.id,
          videoSpec: { ...video.spec, width: 320, height: 180 },
          prompt: 'test',
          prompts: segment.prompts,
          description: 'test',
          references: [],
          plannedSeconds: 1,
          seed: 1,
        },
        correlationId: randomUUID(),
        sourceRevision: 1,
        resultIds: [],
        ...overrides,
      },
      0,
      segment.id,
    ).data as Job;
  const jobs = new GenerationService(db, projects, assets, settings, () => {});
  const cleanup = () => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { db, jobs, createJob, cleanup };
}

test('服务在队列和历史里都找不到已提交的任务时标记为失败，后面排队的任务继续提交', () =>
  withComfy(
    () => ({}),
    async (baseUrl, submitted) => {
      const { db, jobs, createJob, cleanup } = setup(baseUrl);
      try {
        const lost = createJob({ status: 'unknown', remotePromptId: 'gone' });
        const waiting = createJob({ status: 'created' });
        await jobs.tick();
        expect(db.require<Job>('job', lost.id)).toMatchObject({
          status: 'failed',
          error: expect.stringContaining('找不到'),
        });
        await jobs.tick();
        expect(submitted).toHaveLength(1);
        expect(db.require<Job>('job', waiting.id).status).toBe('queued');
      } finally {
        cleanup();
      }
    },
  ));

test('查询队列期间任务刚好完成时，再查一次历史，不误判为丢失', () =>
  withComfy(
    (id, call) =>
      call === 1 ? {} : { [id]: { status: { completed: true }, outputs: { '1': {} } } },
    async (baseUrl) => {
      const { db, jobs, createJob, cleanup } = setup(baseUrl);
      try {
        const job = createJob({ status: 'running', remotePromptId: 'just-finished' });
        await jobs.tick();
        // 历史里已完成但输出节点没有结果：走到“没有媒体结果”，而不是“找不到任务”。
        expect(db.require<Job>('job', job.id).error).toContain('没有媒体结果');
      } finally {
        cleanup();
      }
    },
  ));
