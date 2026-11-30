import { expect, test, vi } from 'vitest';
import { join } from 'node:path';
import {
  createFrameFixture,
  seedResult,
  withContinuousFixture,
} from '../helpers/continuous-fixture';
import { AgentEditingService } from '../../src/features/agent/editing-service';
import { EditingService, type SubtitleRecognition } from '../../src/features/editing/service';
import { resolveToolPath, runMediaTool } from '../../src/features/media/process';
import { isAllowedMethod } from '../../src/shared/api';
import type { EditDocument } from '../../src/features/editing/types';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

/** 采用第一段的生成结果，让本集满足进入剪辑的条件。 */
async function adoptFirstSegment(fixture: Fixture) {
  const segment = fixture.projects.workspace(fixture.video.id).segments[0];
  const result = await seedResult(
    fixture,
    segment.id,
    await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: true }),
  );
  fixture.db.put(
    'segment',
    segment.id,
    {
      ...segment,
      adoptedResultId: result.id,
      adoptedSelection: { resultId: result.id, inUs: 0, outUs: 1000000 },
      continuityState: 'confirmed',
    },
    segment.revision,
  );
  return segment;
}

function createServices(fixture: Fixture, recognition?: SubtitleRecognition) {
  const editing = new EditingService(
    fixture.db,
    fixture.projects,
    fixture.assets.media,
    () => {},
    recognition,
  );
  const agent = new AgentEditingService(fixture.db, fixture.projects, editing);
  return { editing, agent };
}

/** 读取已就绪的时间轴摘要；未就绪时直接让测试失败。 */
function openTimeline(agent: AgentEditingService, videoId: string) {
  const result = agent.getTimeline({ videoId });
  if (!('tracks' in result)) throw new Error('剪辑未就绪');
  return result;
}

test('剪辑相关方法在 agent 白名单中', () => {
  for (const method of [
    'getEditTimeline',
    'importEditMedia',
    'generateSubtitles',
    'renderVideo',
    'cancelRender',
    'exportSubtitles',
  ])
    expect(isAllowedMethod('agent.' + method)).toBe(true);
});

test('未就绪时只返回各段原因，不创建剪辑工程', async () =>
  withContinuousFixture(async (fixture) => {
    const { agent } = createServices(fixture);
    const result = agent.getTimeline({ videoId: fixture.video.id });
    expect(result.timeline).toBeNull();
    expect(result.readiness.ready).toBe(false);
    expect(result.readiness.blockedSegments[0]).toMatchObject({
      order: 1,
      issue: 'not_adopted',
    });
    expect(fixture.db.list<EditDocument>('edit', fixture.video.id)).toEqual([]);
    expect(() => agent.renderVideo({ videoId: fixture.video.id, purpose: 'preview' })).toThrow(
      '还不能进入剪辑',
    );
  }));

test(
  '就绪后返回时间轴摘要，音频铺为配乐并裁到成片时长',
  async () =>
    withContinuousFixture(async (fixture) => {
      const segment = await adoptFirstSegment(fixture);
      const { agent } = createServices(fixture);
      const timeline = agent.getTimeline({ videoId: fixture.video.id });
      expect(timeline.readiness.ready).toBe(true);
      expect(timeline).toMatchObject({
        durationSeconds: 1,
        tracks: [
          {
            track: 'video',
            clips: [{ segmentId: segment.id, start: 0, end: 1, in: 0, out: 1, volume: 1 }],
          },
        ],
        subtitles: { count: 0, job: null },
        outputs: [],
      });

      const audioPath = join(fixture.root, 'music.m4a');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=330:sample_rate=48000:duration=3',
        '-c:a',
        'aac',
        audioPath,
      ]);
      const first = await agent.importMedia({
        videoId: fixture.video.id,
        path: audioPath,
        kind: 'audio',
        placeAsMusic: true,
        volume: 0.5,
      });
      expect(first.music).toMatchObject({ start: 0, end: 1, volume: 0.5, replacedClipCount: 0 });
      const second = await agent.importMedia({
        videoId: fixture.video.id,
        path: audioPath,
        kind: 'audio',
        placeAsMusic: true,
      });
      expect(second.music?.replacedClipCount).toBe(1);
      const tracks = openTimeline(agent, fixture.video.id).tracks;
      expect(tracks.map((track) => track.track)).toEqual(['video', 'music']);
      expect(tracks[1].clips).toEqual([
        expect.objectContaining({ id: second.music!.clipId, end: 1, volume: 1 }),
      ]);
      await expect(
        agent.importMedia({
          videoId: fixture.video.id,
          path: audioPath,
          kind: 'video',
          placeAsMusic: true,
        }),
      ).rejects.toThrow('只有音频可以铺为配乐');
    }),
  60000,
);

test(
  '后台生成字幕，完成后合并进剪辑工程；运行中拒绝重复启动',
  async () =>
    withContinuousFixture(async (fixture) => {
      await adoptFirstSegment(fixture);
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { agent, editing } = createServices(fixture, {
        recognizer: () => ({
          cacheKey: 'agent:test',
          transcribe: async () => {
            await gate;
            return [{ startMs: 100, endMs: 600, text: 'Hello agent' }];
          },
        }),
      });
      const started = await agent.generateSubtitles({ videoId: fixture.video.id });
      expect(started.job.status).toBe('running');
      await expect(agent.generateSubtitles({ videoId: fixture.video.id })).rejects.toThrow(
        '字幕正在生成',
      );
      // 识别期间界面保存过剪辑工程，合并时应基于最新修订。
      const document = editing.get(fixture.video.id).document;
      editing.save({ ...document, audioTracks: ['sfx'] });
      release();
      await expect
        .poll(() => openTimeline(agent, fixture.video.id).subtitles.job?.status)
        .toBe('succeeded');
      const timeline = openTimeline(agent, fixture.video.id);
      expect(timeline.subtitles).toMatchObject({
        count: 1,
        job: { subtitleCount: 1, saved: true, failures: [] },
      });
      const saved = editing.get(fixture.video.id).document;
      expect(saved.subtitles?.map((subtitle) => subtitle.text)).toEqual(['Hello agent']);
      expect(saved.audioTracks).toEqual(['sfx']);
    }),
  60000,
);

test(
  '没有识别模型时立即返回错误',
  async () =>
    withContinuousFixture(async (fixture) => {
      await adoptFirstSegment(fixture);
      const { agent } = createServices(fixture);
      await expect(agent.generateSubtitles({ videoId: fixture.video.id })).rejects.toMatchObject({
        code: 'SUBTITLE_MODEL_MISSING',
      });
      expect(openTimeline(agent, fixture.video.id).subtitles.job).toBeNull();
    }),
  60000,
);

test(
  '生成成片时由后台量出字幕排版，有字幕默认烧录',
  async () =>
    withContinuousFixture(async (fixture) => {
      await adoptFirstSegment(fixture);
      const { agent, editing } = createServices(fixture);
      const execute = vi
        .spyOn(editing as unknown as { execute: (...args: unknown[]) => Promise<void> }, 'execute')
        .mockResolvedValue(undefined);
      const document = editing.get(fixture.video.id).document;
      editing.save({
        ...document,
        subtitles: [{ id: 'line', startUs: 0, endUs: 800000, text: 'WWWW '.repeat(12).trim() }],
        subtitleStyle: { backgroundRadius: 0.5 },
      });
      const result = agent.renderVideo({ videoId: fixture.video.id, purpose: 'preview' });
      expect(result.output).toMatchObject({
        purpose: 'preview',
        status: 'running',
        includeSubtitles: true,
        matchesCurrentEdit: true,
      });
      const layouts = execute.mock.calls[0][3] as Record<string, { rows: string[]; width: number }>;
      expect(layouts.line.rows.length).toBeGreaterThan(1);
      expect(layouts.line.width).toBeGreaterThan(0);
      // 不烧字幕时不需要排版。
      const latest = editing.get(fixture.video.id);
      for (const output of latest.outputs)
        fixture.db.put(
          'edit_output',
          output.id,
          { ...output, status: 'cancelled' },
          output.revision,
        );
      agent.renderVideo({
        videoId: fixture.video.id,
        purpose: 'preview',
        includeSubtitles: false,
      });
      expect(execute.mock.calls[1][3]).toEqual({});
    }),
  60000,
);

test(
  '采用段落前已存在空剪辑工程，采用后再读取时间轴会自动按已采用结果回填 V1',
  async () =>
    withContinuousFixture(async (fixture) => {
      const { agent, editing } = createServices(fixture);
      // 模拟在段落尚未采用前打开过剪辑页，留下空剪辑工程。
      const empty = editing.get(fixture.video.id);
      expect(empty.document.clips).toEqual([]);

      await adoptFirstSegment(fixture);
      const timeline = openTimeline(agent, fixture.video.id);
      expect(timeline.tracks.find((track) => track.track === 'video')?.clips).toHaveLength(1);
      expect(timeline.durationSeconds).toBeGreaterThan(0);

      // 同一来源签名下手动清空时间轴后，不应再自动回填。
      const latest = editing.get(fixture.video.id).document;
      editing.save({ ...latest, clips: [] });
      const cleared = openTimeline(agent, fixture.video.id);
      expect(cleared.tracks).toEqual([]);
    }),
  60000,
);
