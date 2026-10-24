import { unlinkSync, existsSync } from 'node:fs';
import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
test('expanded full video becomes three editable segments in one shot, without losing full content', async () =>
  withContinuousFixture(async (f) => {
    const w = f.projects.workspace(f.video.id);
    f.db.put(
      'video',
      w.video.id,
      {
        ...w.video,
        continuous: {
          firstMode: 'T2VA',
          motionIntent: '穿过树林，抵达溪边，沿溪前行',
          targetSeconds: 24,
        },
      },
      w.video.revision,
    );
    f.db.put('workflow', 'wf', {
      enabled: true,
      outputType: 'video',
      modes: ['T2VA', 'I2VA'],
      promptProfileId: 'h3',
      minSeconds: 1,
      maxSeconds: 10,
      durationOptions: [],
    });
    const presets = new PromptPresetService(f.db);
    presets.initializeVideo(f.video.id);
    let reply = JSON.stringify({
      segments: [
        { title: '树林', description: '穿过树林', seconds: 8 },
        { title: '溪边', description: '抵达溪边', seconds: 8 },
        { title: '沿溪', description: '沿溪前行', seconds: 8 },
      ],
    });
    let messages: any;
    const author = new ContinuousAuthoringService(
      f.db,
      f.projects,
      { resolveModel: () => ({ provider: {}, model: {} }) } as any,
      {
        generate: async (_p: any, _m: any, m: any) => {
          messages = m;
          return reply;
        },
      } as any,
      f.assets,
      presets,
    );
    const input = { videoId: f.video.id, operation: 'continuous:plan' as any, workflowId: 'wf' };
    expect((await author.generate(input)).applied).toBe(true);
    const planned = f.projects.workspace(f.video.id);
    expect(planned.segments.map((s) => s.description)).toEqual([
      '穿过树林',
      '抵达溪边',
      '沿溪前行',
    ]);
    expect(new Set(planned.segments.map((s) => s.shotId)).size).toBe(1);
    expect(planned.video.continuous?.motionIntent).toBe('穿过树林，抵达溪边，沿溪前行');
    expect(JSON.stringify(messages)).toContain('24');
    await expect(
      author.preview({
        videoId: f.video.id,
        segmentId: planned.segments[1].id,
        workflowId: 'wf',
        operation: 'continuous:first',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_OPERATION' });
    reply = JSON.stringify({ segments: [{ title: '超限', description: '错误', seconds: 30 }] });
    await expect(author.generate(input)).rejects.toMatchObject({ code: 'INVALID_PLAN' });
    expect(f.projects.workspace(f.video.id).segments.map((s) => s.id)).toEqual(
      planned.segments.map((s) => s.id),
    );
    const job = f.db.put(
      'job',
      'existing',
      { videoId: f.video.id, segmentId: planned.segments[0].id, status: 'running' },
      0,
      f.video.id,
    ).data;
    await expect(author.generate(input)).rejects.toMatchObject({ code: 'PLAN_IN_USE' });
    f.db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
    const old = planned.segments[0];
    f.db.put(
      'segment',
      old.id,
      {
        ...old,
        adoptedResultId: 'old-result',
        adoptedSelection: { resultId: 'old-result', inUs: 0, outUs: 8000000 },
        continuityState: 'confirmed',
      },
      old.revision,
    );
    f.db.put(
      'result',
      'old-result',
      { videoId: f.video.id, segmentId: old.id, fileId: 'old-media' },
      0,
      job.id,
    );
    reply = JSON.stringify({
      segments: [
        { title: '重新开始', description: '沿新路线前行', seconds: 8 },
        { title: '转向', description: '继续前行', seconds: 8 },
        { title: '抵达', description: '到达林间空地', seconds: 8 },
      ],
    });
    expect((await author.generate(input)).applied).toBe(true);
    const next = f.projects.workspace(f.video.id);
    expect(next.segments.map((s) => s.title)).toEqual(['重新开始', '转向', '抵达']);
    expect(
      next.segments.every(
        (s) => !s.adoptedResultId && !s.continuationSource && s.continuityState === 'draft',
      ),
    ).toBe(true);
    expect(next.segments.some((s) => planned.segments.some((old) => old.id === s.id))).toBe(false);
    expect(f.db.require<any>('segment', old.id)).toMatchObject({
      active: false,
      adoptedResultId: 'old-result',
    });
    expect(f.db.require<any>('result', 'old-result').fileId).toBe('old-media');
    expect(next.video.stageStates.plan).toBe('editing');
  }));
import { applyContinuousPlan } from '../../src/features/continuous/planning';
import { ContinuousService } from '../../src/features/continuous/service';
import { FrameService } from '../../src/features/media/frame-service';
import { createFrameFixture, seedResult } from '../helpers/continuous-fixture';
test('manual source selection prepares the existing planned next segment and discard retains its content', async () =>
  withContinuousFixture(async (f) => {
    applyContinuousPlan(f.db, f.projects, f.projects.workspace(f.video.id), [
      { title: '起步', description: '穿过树林', seconds: 1 },
      { title: '溪边', description: '抵达溪边', seconds: 1 },
      { title: '沿溪', description: '沿溪前行', seconds: 1 },
    ]);
    const planned = f.projects.workspace(f.video.id),
      frames = new FrameService(f.db, f.assets),
      service = new ContinuousService(f.db, f.projects, frames),
      path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      r = await seedResult(f, planned.segments[0].id, path);
    await service.adoptCandidate({
      videoId: f.video.id,
      segmentId: planned.segments[0].id,
      resultId: r.id,
      expectedRevision: planned.segments[0].revision,
    });
    const next = await service.prepareContinuation({
      videoId: f.video.id,
      sourceSegmentId: planned.segments[0].id,
      sourceResultId: r.id,
      frameIndex: 11,
      expectedRevision: f.projects.workspace(f.video.id).video.revision,
    });
    expect(next.id).toBe(planned.segments[1].id);
    expect(next.description).toBe('抵达溪边');
    expect(next.generationMode).toBe('I2VA');
    expect(f.projects.workspace(f.video.id).segments).toHaveLength(3);
    service.discardDraft({
      videoId: f.video.id,
      segmentId: next.id,
      expectedRevision: next.revision,
    });
    const reset = f.projects.workspace(f.video.id).segments[1];
    expect(reset.id).toBe(next.id);
    expect(reset.description).toBe('抵达溪边');
    expect(reset.continuationSource).toBeUndefined();
  }));
test('old video template snapshots gain only the new planning operation and keep custom templates', async () =>
  withContinuousFixture(async (f) => {
    const presets = new PromptPresetService(f.db),
      c = presets.initializeVideo(f.video.id);
    const operations = { ...c.bundle.operations };
    delete operations['continuous:plan'];
    operations['continuous:first'] = {
      systemPrompt: '保留自定义首段规则',
      taskPrompt: '{{context_json}}',
    };
    f.db.put(
      'video_prompt_config',
      c.id,
      { ...c, bundle: { ...c.bundle, operations } },
      c.revision,
    );
    const enriched = presets.getVideo(f.video.id);
    expect(enriched.bundle.operations['continuous:plan']).toBeDefined();
    expect(enriched.bundle.operations['continuous:first']?.systemPrompt).toBe('保留自定义首段规则');
    const saved = presets.saveAs({
      videoId: f.video.id,
      name: '包含拆分的旧套装',
      expectedRevision: enriched.revision,
    });
    expect(saved.bundle.operations['continuous:plan']).toBeDefined();
  }));
test('late planning response cannot overwrite a concurrently edited later planned part', async () =>
  withContinuousFixture(async (f) => {
    applyContinuousPlan(f.db, f.projects, f.projects.workspace(f.video.id), [
      { title: '一', description: '第一段', seconds: 1 },
      { title: '二', description: '第二段', seconds: 1 },
    ]);
    f.db.put('workflow', 'wf', {
      enabled: true,
      outputType: 'video',
      modes: ['T2VA'],
      promptProfileId: 'generic-video',
      minSeconds: 1,
      maxSeconds: 10,
      durationOptions: [],
    });
    let release!: (s: string) => void;
    const author = new ContinuousAuthoringService(
      f.db,
      f.projects,
      { resolveModel: () => ({ provider: {}, model: {} }) } as any,
      { generate: () => new Promise<string>((r) => (release = r)) } as any,
      f.assets,
    );
    const pending = author.generate({
      videoId: f.video.id,
      operation: 'continuous:plan',
      workflowId: 'wf',
    });
    await new Promise((r) => setTimeout(r, 10));
    const second = f.projects.workspace(f.video.id).segments[1];
    f.projects.saveSegment({ ...second, description: '请求期间的新编辑' });
    release(JSON.stringify({ segments: [{ title: '替换', description: '不能覆盖', seconds: 2 }] }));
    expect((await pending).applied).toBe(false);
    expect(f.projects.workspace(f.video.id).segments[1].description).toBe('请求期间的新编辑');
  }));
test('reselecting the same continuation frame repairs a missing reference attachment', async () =>
  withContinuousFixture(async (f) => {
    applyContinuousPlan(f.db, f.projects, f.projects.workspace(f.video.id), [
      { title: '一', description: '前行', seconds: 1 },
      { title: '二', description: '继续前行', seconds: 1 },
    ]);
    const frames = new FrameService(f.db, f.assets),
      service = new ContinuousService(f.db, f.projects, frames),
      path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      first = f.projects.workspace(f.video.id).segments[0],
      r = await seedResult(f, first.id, path);
    await service.adoptCandidate({
      videoId: f.video.id,
      segmentId: first.id,
      resultId: r.id,
      expectedRevision: first.revision,
    });
    const input = () => ({
      videoId: f.video.id,
      sourceSegmentId: first.id,
      sourceResultId: r.id,
      frameIndex: 11,
      expectedRevision: f.projects.workspace(f.video.id).video.revision,
    });
    const next = await service.prepareContinuation(input());
    f.db.put('segment', next.id, { ...next, references: [] }, next.revision);
    const repaired = await service.prepareContinuation(input());
    expect(repaired.id).toBe(next.id);
    expect(repaired.references).toEqual([
      { assetVersionId: repaired.continuationSource!.assetVersionId, role: 'first_frame', slot: 0 },
    ]);
    const old = f.db.require<any>('asset_version', repaired.references[0].assetVersionId);
    unlinkSync(f.assets.media.resolve(old.fileId));
    const rebuilt = await service.prepareContinuation(input());
    expect(rebuilt.references[0].assetVersionId).not.toBe(old.id);
    const frame = f.db.require<any>('asset_version', rebuilt.references[0].assetVersionId);
    expect(existsSync(f.assets.media.resolve(frame.fileId))).toBe(true);
    expect(f.projects.workspace(f.video.id).segments).toHaveLength(2);
  }));
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { CompositionService } from '../../src/features/media/composition-service';
import { join } from 'node:path';
test('different source, next clip and configured dimensions allow adoption, continuation and real export without changing specs', async () =>
  withContinuousFixture(async (f) => {
    const v = f.projects.workspace(f.video.id).video;
    f.projects.saveVideo({
      ...v,
      spec: { ...v.spec, aspectRatio: '9:16', width: 90, height: 160 },
    });
    const frames = new FrameService(f.db, f.assets),
      service = new ContinuousService(f.db, f.projects, frames),
      compose = new CompositionService(f.db, f.projects, f.assets.media, () => {}),
      clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
      first = f.projects.workspace(f.video.id).segments[0],
      r1 = await seedResult(f, first.id, clip);
    await service.adoptCandidate({
      videoId: f.video.id,
      segmentId: first.id,
      resultId: r1.id,
      expectedRevision: first.revision,
    });
    const second = await service.prepareContinuation({
      videoId: f.video.id,
      sourceSegmentId: first.id,
      sourceResultId: r1.id,
      frameIndex: 11,
      expectedRevision: f.projects.workspace(f.video.id).video.revision,
    });
    const portrait = join(f.root, 'portrait.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=90x160:r=24:d=1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      portrait,
    ]);
    const r2 = await seedResult(f, second.id, portrait),
      candidate = await service.adoptCandidate({
        videoId: f.video.id,
        segmentId: second.id,
        resultId: r2.id,
        expectedRevision: second.revision,
      });
    service.confirmSeam({
      videoId: f.video.id,
      segmentId: second.id,
      expectedRevision: candidate.revision,
    });
    const output = await compose.renderNow(compose.prepare(f.video.id));
    expect(output.status).toBe('succeeded');
    expect(output.info).toMatchObject({ width: 90, height: 160, hasAudio: true });
    expect(Math.abs(output.info!.durationSeconds - 1.5)).toBeLessThanOrEqual(1 / 24);
    expect(f.projects.workspace(f.video.id).video.spec).toMatchObject({
      aspectRatio: '9:16',
      width: 90,
      height: 160,
    });
  }));
