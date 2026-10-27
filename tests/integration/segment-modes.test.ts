import { HistoryService } from '../../src/features/history/service';
import { test, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { AuthoringService } from '../../src/features/authoring/service';
import { PromptAdapterService } from '../../src/features/prompts/adapter-service';
import { BUILTIN_ADAPTER_IDS } from '../../src/shared/prompt-adapter';
import { MODE_REQUIREMENTS } from '../../src/shared/generation-modes';
import { GenerationService } from '../../src/features/jobs/service';
import { AssetService } from '../../src/features/assets/service';
import type { Segment, Mode } from '../../src/shared/domain';
test('segment modes use the adapter rewrite for their own mode without hidden rules, validate images before LLM calls and retain edits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-segment-mode-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      settings = new SettingsService(db, root, { get: () => '', set: () => {} }),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V', brief: '门' });
    settings.saveProvider({
      name: 'mock',
      baseUrl: 'http://localhost/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'm', model: 'm', name: 'm', timeoutMs: 1000 }],
    });
    // 每种生成类型使用适配器中各自的改写模板。
    const adapters = new PromptAdapterService(db);
    const copy = adapters.create({
      sourceVersionId: `${BUILTIN_ADAPTER_IDS.genericVideo}:v1`,
      name: '逐类型',
    });
    const adapter = adapters.saveVersion({
      adapterId: copy.id,
      expectedRevision: copy.revision,
      rewrites: Object.fromEntries(
        (Object.keys(MODE_REQUIREMENTS) as Mode[]).map((mode) => [
          mode,
          {
            systemPrompt: `custom ${mode}`,
            taskPrompt: '{{generation_mode}} / {{mode_requirements}} / {{reference_assets}}',
          },
        ]),
      ),
    });
    const adapterVersionId = adapter.versions.at(-1)!.id;
    const generate = vi.fn(async () => JSON.stringify({ zh: '开门', en: 'Open the door' })),
      author = new AuthoringService(db, ps, settings, { generate } as any);
    db.put('video', v.id, { ...v, stageStates: { assets: 'confirmed' } }, v.revision);
    author.save({ videoId: v.id, stage: 'plan', content: [] });
    const assetService = new AssetService(db, join(root, 'media')),
      refs = [];
    for (const [slot, role] of ['first_frame', 'last_frame'].entries()) {
      const path = join(root, 'image' + slot + '.png');
      writeFileSync(
        path,
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=',
          'base64',
        ),
      );
      const asset = assetService.create({
          projectId: p.id,
          type: 'frame',
          name: '图' + slot,
          description: '门',
        }),
        version = await assetService.addVersion(asset.id, path);
      refs.push({ assetVersionId: version.id, role, slot });
    }
    for (const mode of Object.keys(MODE_REQUIREMENTS) as Mode[]) {
      let s = ps.workspace(v.id).segments[0];
      s = ps.saveSegment({
        ...s,
        generationMode: mode,
        description: '手工描述',
        references:
          mode === 'T2VA' ? refs : mode === 'I2VA' ? [refs[0]] : mode === 'L2VA' ? [refs[1]] : refs,
      });
      await author.generatePrompts({
        videoId: v.id,
        segmentId: s.id,
        step: 'adapt',
        adapterVersionId,
      });
      const messages = generate.mock.calls.at(-1) as any;
      expect(messages[2][0].content).toBe(`custom ${mode}`);
      const text =
        typeof messages[2][1].content === 'string'
          ? messages[2][1].content
          : messages[2][1].content[0].text;
      expect(text).toContain(MODE_REQUIREMENTS[mode]);
      expect(text).toContain(mode);
      expect(ps.workspace(v.id).segments[0]).toMatchObject({
        generationMode: mode,
        promptsForMode: mode,
        description: '手工描述',
        references: s.references,
      });
      if (mode === 'T2VA') expect(messages[2][1].content.endsWith(' / []')).toBe(true);
    }
    const before = generate.mock.calls.length,
      s = ps.workspace(v.id).segments[0];
    ps.saveSegment({ ...s, generationMode: 'FL2VA', references: [refs[0]] });
    await expect(
      author.generatePrompts({ videoId: v.id, segmentId: s.id, step: 'adapt', adapterVersionId }),
    ).rejects.toMatchObject({ code: 'MISSING_INPUT' });
    expect(generate).toHaveBeenCalledTimes(before);
    expect(ps.workspace(v.id).segments[0].prompts.zh).toBe('开门');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('mixed-mode batch uses compatible workflows per segment and rolls back every job when a later segment is invalid', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-batch-mode-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      settings = new SettingsService(db, root, { get: () => '', set: () => {} }),
      assets = new AssetService(db, join(root, 'media')),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V' }),
      first = ps.workspace(v.id).segments[0],
      second = ps.newSegment(v.id, 1, '第二段', 5, '门');
    const service = settings.saveComfyService({
      name: 'mock',
      baseUrl: 'http://localhost:8188',
      headers: [],
      enabled: true,
    });
    for (const mode of ['T2VA', 'I2VA'])
      db.put('workflow', mode, {
        name: mode,
        enabled: true,
        outputType: 'video',
        serviceId: service.id,
        modes: [mode],
        template: { '1': { class_type: 'SaveVideo', inputs: {} } },
        mappings: [],
        outputNodes: ['1'],
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 2,
      });
    db.put('asset', 'a', { projectId: p.id, name: '门' }, 0, p.id);
    db.put('file', 'f', { mime: 'image/png' });
    db.put('asset_version', 'r', { projectId: p.id, assetId: 'a', fileId: 'f' }, 0, 'a');
    for (const [s, mode] of [
      [first, 'T2VA'],
      [second, 'I2VA'],
    ] as [Segment, Mode][])
      db.put(
        'segment',
        s.id,
        {
          ...s,
          generationMode: mode,
          plannedSeconds: 5,
          prompts: { zh: '门', en: 'Door', submitLanguage: 'en', syncState: 'synced' },
          references: [{ assetVersionId: 'r', role: 'first_frame', slot: 0 }],
          confirmedRevision: s.revision + 1,
        },
        s.revision,
      );
    db.put('video', v.id, { ...v, stageStates: { plan: 'confirmed' } }, v.revision);
    const jobs = new GenerationService(db, ps, assets, settings, () => {}),
      input = {
        videoId: v.id,
        segmentIds: [first.id, second.id],
        workflowIds: { T2VA: 'T2VA', I2VA: 'T2VA' },
      };
    expect(() => jobs.enqueue(input)).toThrow(expect.objectContaining({ code: 'MODE_MISMATCH' }));
    expect(db.list('job')).toHaveLength(0);
    const result = jobs.enqueue({ ...input, workflowIds: { T2VA: 'T2VA', I2VA: 'I2VA' } });
    expect(result.map((j) => j.snapshot.mode)).toEqual(['T2VA', 'I2VA']);
    expect(result[0].snapshot.references).toEqual([]);
    expect(result[1].snapshot.references).toHaveLength(1);
    for (const job of result) db.put('job', job.id, { ...job, status: 'failed' }, job.revision);
    const legacy = db.require<Segment>('segment', first.id);
    db.put(
      'segment',
      legacy.id,
      { ...legacy, generationMode: undefined, confirmedRevision: legacy.revision + 1 },
      legacy.revision,
    );
    const mixed = jobs.enqueue({
      videoId: v.id,
      segmentIds: [second.id, first.id],
      mode: 'I2VA',
      workflowIds: { T2VA: 'T2VA', I2VA: 'I2VA' },
    });
    expect(mixed.map((j) => j.snapshot.mode)).toEqual(['I2VA', 'T2VA']);
    const current = ps.workspace(v.id).segments.find((s) => s.id === first.id)!;
    ps.saveSegment({ ...current, generationMode: 'I2VA' });
    db.put(
      'result',
      'result',
      { videoId: v.id, segmentId: first.id, jobId: mixed[1].id },
      0,
      mixed[1].id,
    );
    const restored = new HistoryService(db, ps).restore({ videoId: v.id, resultId: 'result' });
    expect(restored).toMatchObject({
      generationMode: 'T2VA',
      promptsForMode: 'T2VA',
      references: [],
    });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('single-frame generation does not populate the opposite endpoint in a multi-mode workflow', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-endpoint-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      settings = new SettingsService(db, root, { get: () => '', set: () => {} }),
      assets = new AssetService(db, join(root, 'media')),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V' }),
      s = ps.workspace(v.id).segments[0],
      service = settings.saveComfyService({
        name: 'mock',
        baseUrl: 'http://localhost:8188',
        headers: [],
        enabled: true,
      });
    db.put('asset', 'a', { projectId: p.id }, 0, p.id);
    db.put('file', 'f', { mime: 'image/png' });
    db.put('asset_version', 'r', { projectId: p.id, assetId: 'a', fileId: 'f' }, 0, 'a');
    const wf = db.put('workflow', 'wf', {
      name: 'multi',
      enabled: true,
      outputType: 'video',
      serviceId: service.id,
      modes: ['I2VA', 'L2VA'],
      template: { '1': { class_type: 'Frames', inputs: { first: '', last: '' } } },
      mappings: [
        { source: 'firstFrame', nodeId: '1', input: 'first', required: true },
        { source: 'lastFrame', nodeId: '1', input: 'last', required: true },
      ],
      outputNodes: ['1'],
      maxSeconds: 10,
      durationOptions: [],
      maxReferences: 2,
    }).data;
    db.put('video', v.id, { ...v, stageStates: { plan: 'confirmed' } }, v.revision);
    const jobs = new GenerationService(db, ps, assets, settings, () => {});
    for (const mode of ['I2VA', 'L2VA'] as const) {
      const current = db.require<Segment>('segment', s.id);
      db.put(
        'segment',
        s.id,
        {
          ...current,
          generationMode: mode,
          plannedSeconds: 5,
          prompts: { zh: '门', en: 'door', submitLanguage: 'en', syncState: 'synced' },
          references: [
            { assetVersionId: 'r', role: mode === 'I2VA' ? 'first_frame' : 'last_frame', slot: 0 },
          ],
          confirmedRevision: current.revision + 1,
        },
        current.revision,
      );
      expect(() =>
        jobs.enqueue({ videoId: v.id, segmentIds: [s.id], mode, workflowId: wf.id }),
      ).toThrow(mode === 'I2VA' ? '缺少必需参数：lastFrame' : '缺少必需参数：firstFrame');
      expect(db.list('job')).toHaveLength(0);
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
