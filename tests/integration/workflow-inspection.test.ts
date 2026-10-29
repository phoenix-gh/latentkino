import { test, expect } from 'vitest';
import { inspectWorkflow } from '../../src/features/workflows/inspection';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { createRouter } from '../../src/runner/router';

test('inspection reports missing nodes and exact model paths without treating every enum as a model', () => {
  const report = inspectWorkflow(
    {
      '1': {
        class_type: 'UNETLoader',
        inputs: { unet_name: 'dir/model.safetensors', weight_dtype: 'fp16' },
      },
      '2': { class_type: 'Missing', inputs: {} },
      '3': { class_type: 'CustomLoader', inputs: { model_path: 'custom.bin' } },
    },
    {
      UNETLoader: {
        input: {
          required: { unet_name: [['other/model.safetensors']], weight_dtype: [['default']] },
        },
      },
      CustomLoader: { input: { required: { model_path: ['STRING'] } } },
    },
  );
  expect(report.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'model', nodeId: '1', value: 'dir/model.safetensors' }),
      expect.objectContaining({ kind: 'node', nodeId: '2' }),
      expect.objectContaining({ kind: 'unverified', nodeId: '3' }),
    ]),
  );
  expect(report.issues.some((i) => i.input === 'weight_dtype')).toBe(false);
});

test('matching model subpaths pass; dynamic model values remain unverified', () => {
  const report = inspectWorkflow(
    {
      '1': { class_type: 'LoraLoader', inputs: { lora_name: 'folder\\x.safetensors' } },
      '2': { class_type: 'VAELoader', inputs: { vae_name: ['3', 0] } },
      '3': { class_type: 'Text', inputs: { text: 'test' } },
    },
    {
      LoraLoader: { input: { required: { lora_name: [['folder/x.safetensors']] } } },
      VAELoader: { input: { required: { vae_name: [['x.safetensors']] } } },
      Text: { input: { required: { text: ['STRING'] } } },
    },
  );
  expect(report.issues).toHaveLength(1);
  expect(report.issues[0]).toMatchObject({ kind: 'unverified', nodeId: '2' });
});

test('ordinary MODEL and CLIP graph connections are not model file selections', () => {
  const report = inspectWorkflow(
    {
      '1': { class_type: 'KSampler', inputs: { model: ['2', 0] } },
      '2': { class_type: 'CLIPTextEncode', inputs: { clip: ['3', 0] } },
    },
    {
      KSampler: { input: { required: { model: ['MODEL'] } } },
      CLIPTextEncode: { input: { required: { clip: ['CLIP'] } } },
    },
  );
  expect(report.issues).toEqual([]);
  expect(report.modelCount).toBe(0);
});

test('a late inspection does not recreate reports after its workflow is deleted', async () =>
  withContinuousFixture(async (fixture) => {
    let releaseResponse = () => {};
    let reportRequested = () => {};
    const requestReceived = new Promise<void>((resolve) => {
      reportRequested = resolve;
    });
    const server = createServer((_request, response) => {
      releaseResponse = () =>
        response.end(JSON.stringify({ SaveVideo: { input: { required: {} } } }));
      reportRequested();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const application = createRouter(fixture.db, fixture.root, Buffer.alloc(32, 5), () => {});
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('测试服务没有监听本地端口。');
      const service = application.routes.settings.saveComfyService({
        name: '延迟检查服务',
        baseUrl: `http://127.0.0.1:${address.port}`,
        enabled: true,
        headers: [],
      });
      const workflow = application.routes.workflows.save({
        name: '检查期间删除',
        serviceId: service.id,
        outputType: 'video',
        template: { '1': { class_type: 'SaveVideo', inputs: {} } },
        mappings: [],
      });
      const inspection = application.routes.workflows.check({ workflowId: workflow.id });
      await requestReceived;
      application.routes.workflows.remove({ workflowId: workflow.id, revision: workflow.revision });
      releaseResponse();
      await expect(inspection).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(fixture.db.get('workflow', workflow.id)).toBeUndefined();
      expect(fixture.db.list('workflow_inspection')).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }));

test('manual inspection reports persist across edits until another manual check, without submission gates', async () =>
  withContinuousFixture(async (f) => {
    let available = false,
      broken = false;
    const server = createServer((req, res) =>
      res.end(
        JSON.stringify(
          broken
            ? null
            : {
                SaveVideo: {
                  input: { required: { unet_name: [available ? ['model.safetensors'] : []] } },
                },
              },
        ),
      ),
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const app = createRouter(f.db, f.root, Buffer.alloc(32, 5), () => {}),
        api = app.routes,
        s = api.settings.saveComfyService({
          name: 'test',
          baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
          headers: [],
          enabled: true,
        });
      let w = api.workflows.save({
        name: 'test',
        serviceId: s.id,
        outputType: 'video',
        modes: ['T2VA'],
        template: { '1': { class_type: 'SaveVideo', inputs: { unet_name: 'model.safetensors' } } },
        mappings: [],
        outputNodes: ['1'],
      });
      const otherService = api.settings.saveComfyService({
        name: '离线默认',
        baseUrl: 'http://127.0.0.1:1',
        headers: [],
        enabled: true,
      });
      api.settings.setActiveComfyService({ serviceId: otherService.id });
      const inherited = api.workflows.save({
        ...w,
        id: undefined,
        revision: undefined,
        serviceId: undefined,
      });
      const inheritedReport = await api.workflows.check({ workflowId: inherited.id });
      expect(inheritedReport.serviceId).toBe(otherService.id);
      expect(inheritedReport.issues[0].kind).toBe('connection');
      const overrideReport = await api.workflows.check({
        workflowId: inherited.id,
        serviceId: s.id,
      });
      expect(overrideReport.serviceId).toBe(s.id);
      expect(overrideReport.issues[0].kind).toBe('model');
      const report = await api.workflows.check({ workflowId: w.id });
      expect(report.serviceId).toBe(s.id);
      expect(report.issues).toHaveLength(1);
      available = true;
      w = api.workflows.save({ ...w, name: 'renamed' });
      expect(api.settings.list().inspections?.find((item) => item.workflowId === w.id)).toEqual(
        report,
      );
      expect(
        api.jobs.trial({
          projectId: f.project.id,
          workflowId: w.id,
          parameters: { prompt: 'test' },
        }).status,
      ).toBe('created');
      expect((await api.workflows.check({ workflowId: w.id })).issues).toEqual([]);
      broken = true;
      expect((await api.workflows.check({ workflowId: w.id })).issues[0].kind).toBe('connection');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));
