import { test, expect, vi } from 'vitest';
import { createServer, type IncomingMessage } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { EncryptedSecretStore } from '../../src/storage/secret-store';
import { RunningHubClient } from '../../src/features/cloud/runninghub-client';
import { RunningHubService } from '../../src/features/cloud/runninghub-service';
import { GenerationService } from '../../src/features/jobs/service';
import type { Job } from '../../src/shared/domain';

/** 模拟 RunningHub：记录提交内容，按测试设定返回繁忙、拒绝或成功。 */
async function fakeRunningHub() {
  const state = {
    createResponses: [] as { code: number; msg?: string; data?: unknown }[],
    submitted: [] as any[],
    uploads: 0,
    status: 'QUEUED',
  };
  const readBody = (req: IncomingMessage) =>
    new Promise<string>((done) => {
      let text = '';
      req.on('data', (chunk) => (text += chunk));
      req.on('end', () => done(text));
    });
  const server = createServer(async (req, res) => {
    const path = req.url!;
    const body = await readBody(req);
    res.setHeader('Content-Type', 'application/json');
    if (path !== '/output.png') expect(req.headers.authorization).toBe('Bearer rh-secret');
    if (path === '/uc/openapi/accountStatus')
      return void res.end(
        JSON.stringify({ code: 0, data: { remainCoins: '88', apiType: 'NORMAL' } }),
      );
    if (path === '/openapi/v2/queue/status')
      return void res.end(
        JSON.stringify({
          code: 0,
          data: { apiKeyType: 'NORMAL', concurrentLimit: 1, runningCount: '0', queuedCount: '0' },
        }),
      );
    if (path === '/openapi/v2/media/upload/binary') {
      state.uploads++;
      return void res.end(
        JSON.stringify({ code: 0, data: { fileName: 'openapi/ref.png', type: 'image' } }),
      );
    }
    if (path === '/api/openapi/getJsonApiFormat') {
      const requested = JSON.parse(body).workflowId;
      if (requested !== '1904136902449209346')
        return void res.end(JSON.stringify({ code: 380, msg: 'WORKFLOW_NOT_EXISTS' }));
      return void res.end(
        JSON.stringify({
          code: 0,
          data: {
            prompt: JSON.stringify({
              '6': { class_type: 'CLIPTextEncode', inputs: { text: 'panda', clip: ['4', 1] } },
              '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'x' } },
            }),
          },
        }),
      );
    }
    if (path === '/task/openapi/create') {
      state.submitted.push(JSON.parse(body));
      const next = state.createResponses.shift() ?? {
        code: 0,
        data: { taskId: 'task-1', taskStatus: 'QUEUED' },
      };
      return void res.end(JSON.stringify(next));
    }
    if (path === '/openapi/v2/query') {
      const port = (server.address() as any).port;
      return void res.end(
        JSON.stringify({
          taskId: JSON.parse(body).taskId,
          status: state.status,
          errorMessage: state.status === 'FAILED' ? 'node error' : '',
          results:
            state.status === 'SUCCESS'
              ? [{ url: `http://127.0.0.1:${port}/output.png`, outputType: 'png' }]
              : null,
        }),
      );
    }
    if (path === '/output.png') {
      res.setHeader('Content-Type', 'image/png');
      return void res.end(readFileSync(resolve('tests/fixtures/visuals/forest.png')));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  return { state, url, close: () => new Promise((done) => server.close(done)) };
}

async function setup(f: any, url: string) {
  const secrets = new EncryptedSecretStore(f.db, Buffer.alloc(32, 5));
  const settings = new SettingsService(f.db, f.root, secrets);
  const runningHub = new RunningHubService(
    f.db,
    secrets,
    () => {},
    (apiKey, options) => new RunningHubClient(apiKey, options, url),
  );
  const saved = await runningHub.save({ apiKey: 'rh-secret', instanceType: 'plus' });
  const workflow = f.db.put('workflow', 'wf', {
    name: 'image',
    serviceId: saved.serviceId,
    runningHubWorkflowId: '1904136902449209346',
    outputType: 'image',
    enabled: true,
    modes: ['T2VA'],
    template: { '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'x' } } },
    mappings: [],
    outputNodes: ['9'],
    maxSeconds: 10,
    durationOptions: [],
    maxReferences: 0,
  }).data;
  const jobs = new GenerationService(
    f.db,
    f.projects,
    f.assets,
    settings,
    () => {},
    undefined,
    undefined,
    runningHub,
  );
  const job = jobs.trial({
    projectId: f.project.id,
    workflowId: workflow.id,
    parameters: { prompt: 'hello' },
  });
  return { settings, runningHub, saved, jobs, job };
}

test('RunningHub settings create a read-only execution service and keep the key secret', async () =>
  withContinuousFixture(async (f) => {
    const hub = await fakeRunningHub();
    try {
      const { settings, runningHub, saved } = await setup(f, hub.url);
      const service = settings.resolveComfy(saved.serviceId);
      expect(service).toMatchObject({ runningHub: true, name: 'RunningHub', enabled: true });
      expect(JSON.stringify(f.db.list('runninghub_settings'))).not.toContain('rh-secret');
      expect(() =>
        settings.saveComfyService({ ...service, name: 'changed', revision: service.revision }),
      ).toThrow(expect.objectContaining({ code: 'CLOUD_SERVICE_READONLY' }));
      expect(settings.generationTarget(saved.serviceId)?.provider).toBe('runninghub');
      const status = await runningHub.status();
      expect(status).toMatchObject({
        configured: true,
        account: { remainCoins: '88' },
        queue: { apiKeyType: 'NORMAL', concurrentLimit: 1 },
      });
    } finally {
      await hub.close();
    }
  }));

test('a RunningHub task submits the compiled workflow, waits while queued and downloads the result', async () =>
  withContinuousFixture(async (f) => {
    const hub = await fakeRunningHub();
    try {
      const { jobs, job } = await setup(f, hub.url);
      await jobs.tick();
      expect(hub.state.submitted).toHaveLength(1);
      const submitted = hub.state.submitted[0];
      expect(submitted).toMatchObject({
        apiKey: 'rh-secret',
        workflowId: '1904136902449209346',
        instanceType: 'plus',
      });
      expect(JSON.parse(submitted.workflow)['9'].class_type).toBe('SaveImage');
      expect(f.db.require<Job>('job', job.id)).toMatchObject({
        status: 'queued',
        remotePromptId: 'task-1',
      });
      hub.state.status = 'RUNNING';
      await jobs.tick();
      expect(f.db.require<Job>('job', job.id).status).toBe('running');
      hub.state.status = 'SUCCESS';
      await jobs.tick();
      const done = f.db.require<Job>('job', job.id);
      expect(done.status).toBe('succeeded');
      expect(done.resultIds).toHaveLength(1);
      expect(hub.state.submitted).toHaveLength(1);
    } finally {
      await hub.close();
    }
  }));

test('a busy platform keeps the task waiting and resubmits only after the retry delay', async () =>
  withContinuousFixture(async (f) => {
    const hub = await fakeRunningHub();
    try {
      const { jobs, job } = await setup(f, hub.url);
      hub.state.createResponses.push({ code: 421, msg: 'TASK_QUEUE_MAXED' });
      await jobs.tick();
      const waiting = f.db.require<Job>('job', job.id);
      expect(waiting.status).toBe('waiting_service');
      expect(waiting.error).toContain('并发已满');
      expect(waiting.nextAttemptAt).toBeTruthy();
      await jobs.tick();
      expect(hub.state.submitted).toHaveLength(1);
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 31000);
      try {
        await jobs.tick();
      } finally {
        vi.restoreAllMocks();
      }
      expect(hub.state.submitted).toHaveLength(2);
      expect(f.db.require<Job>('job', job.id)).toMatchObject({
        status: 'queued',
        remotePromptId: 'task-1',
      });
    } finally {
      await hub.close();
    }
  }));

test('a rejected submission or failed task fails with the platform reason', async () =>
  withContinuousFixture(async (f) => {
    const hub = await fakeRunningHub();
    try {
      const { jobs, job } = await setup(f, hub.url);
      hub.state.createResponses.push({ code: 416, msg: 'NOT_ENOUGH_WALLET' });
      await jobs.tick();
      expect(f.db.require<Job>('job', job.id)).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('余额不足'),
      });
      const second = jobs.trial({
        projectId: f.project.id,
        workflowId: 'wf',
        parameters: { prompt: 'again' },
      });
      hub.state.status = 'FAILED';
      await jobs.tick();
      await jobs.tick();
      expect(f.db.require<Job>('job', second.id)).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('node error'),
      });
    } finally {
      await hub.close();
    }
  }));

test('a RunningHub workflow is fetched by its workflow ID as an API-format template', async () =>
  withContinuousFixture(async (f) => {
    const hub = await fakeRunningHub();
    try {
      const { runningHub } = await setup(f, hub.url);
      const fetched = await runningHub.fetchWorkflow(' 1904136902449209346 ');
      expect(fetched.workflowId).toBe('1904136902449209346');
      expect(fetched.template['6']).toMatchObject({
        class_type: 'CLIPTextEncode',
        inputs: { text: 'panda' },
      });
      await expect(runningHub.fetchWorkflow('123')).rejects.toThrow(/找不到这个工作流/);
      await expect(runningHub.fetchWorkflow('abc')).rejects.toThrow(/一串数字/);
    } finally {
      await hub.close();
    }
  }));

test('a workflow without a RunningHub workflow ID fails before submitting', async () =>
  withContinuousFixture(async (f) => {
    const hub = await fakeRunningHub();
    try {
      const { jobs, job } = await setup(f, hub.url);
      const stored = f.db.require<Job>('job', job.id);
      f.db.put(
        'job',
        job.id,
        {
          ...stored,
          snapshot: {
            ...stored.snapshot,
            workflow: { ...stored.snapshot.workflow!, runningHubWorkflowId: undefined },
          },
        },
        stored.revision,
      );
      await jobs.tick();
      expect(hub.state.submitted).toHaveLength(0);
      expect(f.db.require<Job>('job', job.id)).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('不是从 RunningHub 获取的'),
      });
    } finally {
      await hub.close();
    }
  }));
