import { expect, test, vi } from 'vitest';
import { probeMedia } from '../../src/features/media/process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GenerationResult } from '../../src/shared/domain';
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

test(
  '读取与修改剪辑输出画布规格及原声/译文字幕样式',
  async () =>
    withContinuousFixture(async (fixture) => {
      await adoptFirstSegment(fixture);
      const { agent, editing } = createServices(fixture);

      const initial = openTimeline(agent, fixture.video.id);
      expect(initial.spec).toMatchObject({ aspectRatio: '16:9', width: 160, height: 90, fps: 24 });
      expect(initial.canvas).toMatchObject({
        ratio: 'source',
        scale: 1,
        x: 0.5,
        y: 0.5,
        outputWidth: 160,
        outputHeight: 90,
      });
      expect(initial.subtitles.style).toBeNull();
      expect(initial.subtitles.resolvedStyle).toMatchObject({
        color: '#FFFFFF',
        background: 'none',
        maxWidth: 0.88,
      });

      // 修改画布为 9:16 并设置字幕样式，验证局部合并与结果。
      const updated = agent.updateSettings({
        videoId: fixture.video.id,
        canvas: { ratio: '9:16', scale: 1.2, y: 0.3 },
        subtitleStyle: {
          color: '#ffe14d',
          background: '#000000',
          backgroundOpacity: 0.75,
          backgroundRadius: 0.5,
          maxWidth: 0.72,
        },
      });
      expect(updated.canvas).toMatchObject({ ratio: '9:16', scale: 1.2, x: 0.5, y: 0.3 });
      expect(updated.canvas.outputHeight).toBeGreaterThan(updated.canvas.outputWidth);
      expect(updated.subtitleStyle).toEqual({
        color: '#FFE14D',
        background: '#000000',
        backgroundOpacity: 0.75,
        backgroundRadius: 0.5,
        maxWidth: 0.72,
      });

      // 局部更新：只清除 color 覆盖，其余字幕样式保留。
      const patched = agent.updateSettings({
        videoId: fixture.video.id,
        subtitleStyle: { color: null, positionY: 0.85 },
      });
      expect(patched.subtitleStyle).toEqual({
        background: '#000000',
        backgroundOpacity: 0.75,
        backgroundRadius: 0.5,
        maxWidth: 0.72,
        positionY: 0.85,
      });

      // 没有译文轨时修改译文样式报错；有译文轨后可正常修改。
      expect(() =>
        agent.updateSettings({
          videoId: fixture.video.id,
          translationSubtitleStyle: { color: '#FFE14D' },
        }),
      ).toThrow(expect.objectContaining({ code: 'NO_TRANSLATION_TRACK' }));

      const doc = editing.get(fixture.video.id).document;
      editing.save({ ...doc, translationTrack: { language: 'en' } });
      const withTranslation = agent.updateSettings({
        videoId: fixture.video.id,
        translationSubtitleStyle: { color: '#FFE14D', background: '#000000' },
      });
      expect(withTranslation.translationStyle).toEqual({ color: '#FFE14D', background: '#000000' });

      // 传 null 重置画布和字幕样式。
      const reset = agent.updateSettings({
        videoId: fixture.video.id,
        canvas: null,
        subtitleStyle: null,
      });
      expect(reset.canvas).toMatchObject({ ratio: 'source', scale: 1, x: 0.5, y: 0.5 });
      expect(reset.subtitleStyle).toBeNull();
    }),
  60000,
);

/** 构造带合法 PNG 签名和指定宽高 IHDR 头的 dataUrl，供无浏览器环境的集成测试验证。 */
function fakePngDataUrl(width: number, height: number) {
  const bytes = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return 'data:image/png;base64,' + bytes.toString('base64');
}

test(
  '从同项目其他集复制顶部标题栏图文并替换文字图层，保存与移除均生效',
  async () =>
    withContinuousFixture(async (fixture) => {
      await adoptFirstSegment(fixture);
      const { agent, editing } = createServices(fixture);
      const sourceCanvas = {
        name: 'Title',
        width: 1080,
        height: 280,
        layers: [
          {
            id: randomUUID(),
            kind: 'line' as const,
            x: 386,
            y: 42,
            width: 3,
            height: 196,
            fill: '#999999',
          },
          {
            id: randomUUID(),
            kind: 'text' as const,
            x: 420,
            y: 137,
            width: 589,
            text: "It's upside down",
            size: 50,
            fill: '#f3aa44',
            font: 'Microsoft YaHei',
            bold: true,
            align: 'center' as const,
          },
          {
            id: randomUUID(),
            kind: 'text' as const,
            x: 571,
            y: 55,
            width: 287,
            text: 'A1 Level',
            size: 50,
            fill: '#ffffff',
            font: 'Microsoft YaHei',
            bold: true,
            align: 'center' as const,
          },
        ],
      };

      // 先在 EP1 上放好顶部标题栏图文。
      const savedOnEp1 = await agent.saveGraphic({
        videoId: fixture.video.id,
        canvas: sourceCanvas,
        center: { x: 0.5065, y: 0.2753 },
        canvasScale: 0.8,
        dataUrl: fakePngDataUrl(1080, 280),
      });
      const ep1Timeline = openTimeline(agent, fixture.video.id);
      expect(ep1Timeline.graphics).toHaveLength(1);
      expect(ep1Timeline.graphics[0]).toMatchObject({
        id: savedOnEp1.graphic.id,
        name: 'Title',
        canvasScale: 0.8,
      });

      // 新建同项目 EP2 并采用片段，从 EP1 复制标题栏并把英文标题换成 EP2 的标题。
      const ep2 = fixture.projects.createVideo({
        projectId: fixture.project.id,
        title: 'EP2',
        brief: '门打不开了',
        productionMode: 'continuous',
      });
      const ep2Segment = fixture.projects.workspace(ep2.id).segments[0];
      const ep1Segment = fixture.projects.workspace(fixture.video.id).segments[0];
      const ep1Result = fixture.db.require<GenerationResult>('result', ep1Segment.adoptedResultId!);
      const ep2Result = fixture.db.put(
        'result',
        randomUUID(),
        {
          jobId: randomUUID(),
          videoId: ep2.id,
          segmentId: ep2Segment.id,
          projectId: fixture.project.id,
          fileId: ep1Result.fileId,
          info: ep1Result.info,
        },
        0,
        ep2.id,
      ).data as GenerationResult;
      fixture.db.put(
        'segment',
        ep2Segment.id,
        {
          ...ep2Segment,
          adoptedResultId: ep2Result.id,
          adoptedSelection: ep1Segment.adoptedSelection
            ? { ...ep1Segment.adoptedSelection, resultId: ep2Result.id }
            : undefined,
          continuityState: 'confirmed',
        },
        ep2Segment.revision,
        ep2.id,
      );

      const prepared = agent.prepareGraphic({
        videoId: ep2.id,
        copyFrom: { videoId: fixture.video.id, graphicId: savedOnEp1.graphic.id },
        layerUpdates: [{ matchText: "It's upside down", text: "The door won't open" }],
      });
      expect(prepared.canvas).toBeDefined();
      const textLayer = prepared.canvas!.layers.find(
        (layer) => layer.kind === 'text' && layer.text === "The door won't open",
      );
      expect(textLayer).toBeDefined();

      const savedOnEp2 = await agent.saveGraphic({
        videoId: ep2.id,
        copyFrom: { videoId: fixture.video.id, graphicId: savedOnEp1.graphic.id },
        layerUpdates: [{ matchText: "It's upside down", text: "The door won't open" }],
        dataUrl: fakePngDataUrl(prepared.canvas!.width, prepared.canvas!.height),
      });
      expect(savedOnEp2.graphic.center).toEqual({ x: 0.5065, y: 0.2753 });
      expect(savedOnEp2.graphic.canvasScale).toBe(0.8);
      expect(savedOnEp2.graphic.startSeconds).toBe(0);
      expect(savedOnEp2.graphic.endSeconds).toBeGreaterThan(0);

      // 移除后时间轴图文清空。
      const removed = agent.removeGraphic({
        videoId: ep2.id,
        graphicId: savedOnEp2.graphic.id,
      });
      expect(removed.graphicCount).toBe(0);
      expect(editing.get(ep2.id).document.graphics ?? []).toHaveLength(0);
    }),
  60000,
);

test(
  'agent 通过 manageVariants、hiddenTracks 与 render(variantId) 操作多版式剪辑',
  async () =>
    withContinuousFixture(async (fixture) => {
      await adoptFirstSegment(fixture);
      const { agent, editing } = createServices(fixture);
      const initial = openTimeline(agent, fixture.video.id);
      expect(initial.variants).toEqual([]);
      expect(initial.hiddenTracks).toEqual([]);

      // 新增 9:16 版式并设置竖屏隐藏轨道与字幕样式
      const added = agent.manageVariants({
        videoId: fixture.video.id,
        action: 'add',
        ratio: '9:16',
      });
      expect(added.variants).toHaveLength(2);
      const portraitId = added.activeVariantId!;
      expect(added.canvas.ratio).toBe('9:16');

      const updatedPortrait = agent.updateSettings({
        videoId: fixture.video.id,
        hiddenTracks: ['video2', 'subtitle'],
        subtitleStyle: { maxWidth: 0.72 },
      });
      expect(updatedPortrait.hiddenTracks).toEqual(['video2', 'subtitle']);

      // 切回 16:9，两个版式互不覆盖
      const switchedBack = agent.manageVariants({
        videoId: fixture.video.id,
        action: 'switch',
        variantId: 'default',
      });
      expect(switchedBack.activeVariantId).toBe('default');
      expect(switchedBack.hiddenTracks).toEqual([]);
      expect(switchedBack.canvas.ratio).toBe('source');

      // 直接按 variantId 渲染 9:16 版式并校验输出尺寸与 matchesCurrentEdit
      const rendered = agent.renderVideo({
        videoId: fixture.video.id,
        purpose: 'export',
        variantId: portraitId,
      });
      expect(rendered.output.variantId).toBe(portraitId);

      for (let i = 0; i < 60; i++) {
        const timeline = openTimeline(agent, fixture.video.id);
        const out = timeline.outputs.find((item) => item.id === rendered.output.id);
        if (out && out.status !== 'running') {
          expect(out.status).toBe('succeeded');
          expect(out.matchesCurrentEdit).toBe(true);
          const info = await probeMedia(fixture.assets.media.resolve(out.fileId!));
          expect(info.height).toBeGreaterThan(info.width!);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      // 删除 9:16 版式后收起为单版式工程
      const removed = agent.manageVariants({
        videoId: fixture.video.id,
        action: 'remove',
        variantId: portraitId,
      });
      expect(removed.variants).toEqual([]);
      expect(removed.activeVariantId).toBeNull();
      expect(editing.get(fixture.video.id).document.variants).toBeUndefined();
    }),
  60000,
);

// 1x1 合法 PNG，用于测试普通图片图文导入。
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

test(
  'saveGraphic 完整支持文字图文、普通图片图文与子画布图文的全部属性编辑',
  async () =>
    withContinuousFixture(async (fixture) => {
      await adoptFirstSegment(fixture);
      const { agent, editing } = createServices(fixture);

      // 1. 文字图文（文字卡）：支持多行延迟、字体、自定义底色、文字色、背景不透明度、位置与轨道
      const preparedText = agent.prepareGraphic({
        videoId: fixture.video.id,
        template: 'card',
        lines: [
          { text: "It's upside down", atSeconds: 0 },
          { text: '倒过来了', atSeconds: 0.4 },
        ],
        font: 'Microsoft YaHei',
        background: '#1E293B',
        textColor: '#F8FAFC',
        backgroundOpacity: 0.75,
        position: 'left',
        track: 2,
        startSeconds: 0,
        endSeconds: 1,
      });
      expect(preparedText).toEqual({ needsRender: false });

      const textCard = await agent.saveGraphic({
        videoId: fixture.video.id,
        template: 'card',
        lines: [
          { text: "It's upside down", atSeconds: 0 },
          { text: '倒过来了', atSeconds: 0.4 },
        ],
        font: 'Microsoft YaHei',
        background: '#1E293B',
        textColor: '#F8FAFC',
        backgroundOpacity: 0.75,
        position: 'left',
        track: 2,
        startSeconds: 0,
        endSeconds: 1,
      });
      expect(textCard.graphic).toMatchObject({
        template: 'card',
        track: 2,
        position: 'left',
        font: 'Microsoft YaHei',
        color: 'custom',
        background: '#1E293B',
        textColor: '#F8FAFC',
        backgroundOpacity: 0.75,
      });
      const storedCard = editing
        .get(fixture.video.id)
        .document.graphics?.find((item) => item.id === textCard.graphic.id);
      expect(storedCard?.lines[0].rows?.length).toBeGreaterThan(0);
      expect(storedCard?.lines[0].widthEm).toBeGreaterThan(0);

      // 原地更新文字图文：重置字体/文字色/背景不透明度、设自定义 center 再切回 position 预设并换模板
      const withCenter = await agent.saveGraphic({
        videoId: fixture.video.id,
        graphicId: textCard.graphic.id,
        color: 'purple',
        font: null,
        textColor: null,
        backgroundOpacity: null,
        center: { x: 0.3, y: 0.4 },
      });
      expect(withCenter.graphic).toMatchObject({
        color: 'purple',
        center: { x: 0.3, y: 0.4 },
      });
      expect('font' in withCenter.graphic).toBe(false);
      expect('textColor' in withCenter.graphic).toBe(false);
      expect('backgroundOpacity' in withCenter.graphic).toBe(false);

      const switchedToTitle = await agent.saveGraphic({
        videoId: fixture.video.id,
        graphicId: textCard.graphic.id,
        template: 'title',
        position: 'top-right',
      });
      expect(switchedToTitle.graphic).toMatchObject({
        template: 'title',
        position: 'top-right',
      });
      expect('center' in switchedToTitle.graphic).toBe(false);

      // 2. 普通图片图文：支持 imagePath 导入、scale、opacity、position / center
      const logoPath = join(fixture.root, 'logo.png');
      writeFileSync(logoPath, Buffer.from(TINY_PNG_BASE64, 'base64'));
      const imageGraphic = await agent.saveGraphic({
        videoId: fixture.video.id,
        imagePath: logoPath,
        scale: 0.25,
        opacity: 0.8,
        position: 'bottom-right',
        track: 3,
      });
      expect(imageGraphic.graphic).toMatchObject({
        template: 'image',
        track: 3,
        scale: 0.25,
        opacity: 0.8,
        position: 'bottom-right',
        imageWidth: 1,
        imageHeight: 1,
      });

      const updatedImage = await agent.saveGraphic({
        videoId: fixture.video.id,
        graphicId: imageGraphic.graphic.id,
        scale: 0.4,
        opacity: null,
        center: { x: 0.85, y: 0.15 },
      });
      expect(updatedImage.graphic).toMatchObject({
        scale: 0.4,
        center: { x: 0.85, y: 0.15 },
      });
      expect('opacity' in updatedImage.graphic).toBe(false);

      // 3. 子画布图文：外层属性修改免重渲染；支持 canvasPatch / addLayers / layerUpdates 重排与删除
      const lineId = randomUUID();
      const titleLayerId = randomUUID();
      const createdCanvas = await agent.saveGraphic({
        videoId: fixture.video.id,
        canvas: {
          name: 'Header',
          width: 1080,
          height: 240,
          layers: [
            { id: lineId, kind: 'line', x: 100, y: 20, width: 4, height: 200, fill: '#999999' },
            {
              id: titleLayerId,
              kind: 'text',
              x: 140,
              y: 60,
              width: 800,
              text: 'Episode 1',
              size: 48,
              fill: '#ffffff',
              font: 'Microsoft YaHei',
              bold: true,
              align: 'left',
            },
          ],
        },
        opacity: 0.9,
        canvasScale: 0.85,
        dataUrl: fakePngDataUrl(1080, 240),
      });
      expect(createdCanvas.graphic).toMatchObject({
        opacity: 0.9,
        canvasScale: 0.85,
      });

      // 只改外层属性（opacity、canvasScale、center: null）时不需要重新渲染子画布
      const prepareOuterOnly = agent.prepareGraphic({
        videoId: fixture.video.id,
        graphicId: createdCanvas.graphic.id,
        opacity: 0.7,
        canvasScale: 0.6,
        position: 'top-left',
      });
      expect(prepareOuterOnly.needsRender).toBe(false);
      const updatedOuterOnly = await agent.saveGraphic({
        videoId: fixture.video.id,
        graphicId: createdCanvas.graphic.id,
        opacity: 0.7,
        canvasScale: 0.6,
        position: 'top-left',
      });
      expect(updatedOuterOnly.graphic).toMatchObject({
        opacity: 0.7,
        canvasScale: 0.6,
        position: 'top-left',
      });
      expect('center' in updatedOuterOnly.graphic).toBe(false);

      // 用 canvasPatch + layerUpdates（删除、重排）+ addLayers 修改子画布内容
      const subtitleLayerId = randomUUID();
      const preparedCanvasEdit = agent.prepareGraphic({
        videoId: fixture.video.id,
        graphicId: createdCanvas.graphic.id,
        canvasPatch: { name: 'Header v2', width: 1200, height: 300 },
        layerUpdates: [
          { layerId: lineId, remove: true },
          { layerId: titleLayerId, text: 'Episode 1 Revised', align: 'center' },
        ],
        addLayers: [
          {
            id: subtitleLayerId,
            index: 0,
            kind: 'text',
            x: 140,
            y: 160,
            width: 800,
            text: 'A1 Level',
            size: 32,
            fill: '#f3aa44',
          },
        ],
      });
      expect(preparedCanvasEdit.needsRender).toBe(true);
      expect(preparedCanvasEdit.canvas).toMatchObject({
        name: 'Header v2',
        width: 1200,
        height: 300,
      });
      expect(preparedCanvasEdit.canvas?.layers.map((layer) => layer.id)).toEqual([
        subtitleLayerId,
        titleLayerId,
      ]);

      const savedCanvasEdit = await agent.saveGraphic({
        videoId: fixture.video.id,
        graphicId: createdCanvas.graphic.id,
        canvasPatch: { name: 'Header v2', width: 1200, height: 300 },
        layerUpdates: [
          { layerId: lineId, remove: true },
          { layerId: titleLayerId, text: 'Episode 1 Revised', align: 'center' },
        ],
        addLayers: [
          {
            id: subtitleLayerId,
            index: 0,
            kind: 'text',
            x: 140,
            y: 160,
            width: 800,
            text: 'A1 Level',
            size: 32,
            fill: '#f3aa44',
          },
        ],
        dataUrl: fakePngDataUrl(1200, 300),
      });
      expect(savedCanvasEdit.graphic).toMatchObject({
        name: 'Header v2',
        imageWidth: 1200,
        imageHeight: 300,
      });
    }),
  60000,
);

test(
  '动态图文支持创建、缓存复用、motionProps 更新、MG 遮罩转场对齐、透明 WebM 导出与片段转场设置',
  async () =>
    withContinuousFixture(async (fixture) => {
      await adoptFirstSegment(fixture);
      const { agent, editing } = createServices(fixture);
      const timeline = openTimeline(agent, fixture.video.id);
      const firstClip = timeline.tracks.find((track) => track.track === 'video')!.clips[0];

      // 用 FFmpeg 生成一个真实的 0.8s 透明 VP9 WebM，验证保存与成片叠加。
      const motionWebmPath = join(fixture.root, 'motion-alpha.webm');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=0xFFAA00@0.6:s=320x180:d=0.8:r=15,format=yuva420p',
        '-c:v',
        'libvpx-vp9',
        '-pix_fmt',
        'yuva420p',
        '-auto-alt-ref',
        '0',
        motionWebmPath,
      ]);

      const motionSpec = {
        name: '弹入要点卡',
        width: 320,
        height: 180,
        fps: 15,
        script: 'window.renderFrame = () => {};',
        propSchema: [{ key: 'title', label: '标题', type: 'text' as const, defaultValue: 'EP1' }],
        props: { title: 'EP1' },
      };

      // 1. 新建动态图文
      const preparedMotion = agent.prepareGraphic({
        videoId: fixture.video.id,
        motion: motionSpec,
        startSeconds: 0,
        endSeconds: 0.8,
      });
      expect(preparedMotion).toMatchObject({
        needsRender: true,
        renderKind: 'motion',
        durationSeconds: 0.8,
      });

      const savedMotion = await agent.saveGraphic({
        videoId: fixture.video.id,
        motion: motionSpec,
        startSeconds: 0,
        endSeconds: 0.8,
        motionVideoPath: motionWebmPath,
        posterDataUrl: fakePngDataUrl(320, 180),
      });
      expect(savedMotion.graphic).toMatchObject({
        name: '弹入要点卡',
        template: 'image',
        position: 'center',
        canvasScale: 0.8,
        motion: {
          name: '弹入要点卡',
          width: 320,
          height: 180,
          fps: 15,
          props: { title: 'EP1' },
        },
      });
      expect(savedMotion.graphic.motion?.videoFileId).toBeTruthy();

      // 2. 仅修改不透明度时命中 renderHash 缓存，无需重渲染
      const prepareOuterOnly = agent.prepareGraphic({
        videoId: fixture.video.id,
        graphicId: savedMotion.graphic.id,
        opacity: 0.85,
      });
      expect(prepareOuterOnly).toMatchObject({ needsRender: false, renderKind: 'motion' });
      const updatedOuter = await agent.saveGraphic({
        videoId: fixture.video.id,
        graphicId: savedMotion.graphic.id,
        opacity: 0.85,
      });
      expect(updatedOuter.graphic.opacity).toBe(0.85);
      expect(updatedOuter.graphic.motion?.videoFileId).toBe(
        savedMotion.graphic.motion?.videoFileId,
      );

      // 3. 局部修改 motionProps 会触发重新渲染并合并参数
      const preparePropEdit = agent.prepareGraphic({
        videoId: fixture.video.id,
        graphicId: savedMotion.graphic.id,
        motionProps: { title: 'EP2' },
      });
      expect(preparePropEdit).toMatchObject({ needsRender: true, renderKind: 'motion' });
      const updatedProp = await agent.saveGraphic({
        videoId: fixture.video.id,
        graphicId: savedMotion.graphic.id,
        motionProps: { title: 'EP2' },
        motionVideoPath: motionWebmPath,
        posterDataUrl: fakePngDataUrl(320, 180),
      });
      expect(updatedProp.graphic.motion?.props).toEqual({ title: 'EP2' });

      // 4. 在 V1 片段接缝上设置动态过场（type=motion，不占图文轨）
      const preparedTransition = agent.prepareTransition({
        videoId: fixture.video.id,
        clipId: firstClip.id,
        type: 'motion',
        durationSeconds: 0.8,
        sound: 'whoosh',
        soundVolume: 0.7,
        motion: { ...motionSpec, name: '斜切过场' },
      });
      expect(preparedTransition).toMatchObject({ needsRender: true, durationSeconds: 0.8 });

      const withMotionTransition = await agent.setTransition({
        videoId: fixture.video.id,
        clipId: firstClip.id,
        type: 'motion',
        durationSeconds: 0.8,
        sound: 'whoosh',
        soundVolume: 0.7,
        motion: { ...motionSpec, name: '斜切过场' },
        motionVideoPath: motionWebmPath,
        posterDataUrl: fakePngDataUrl(320, 180),
      });
      expect(withMotionTransition.transition).toMatchObject({
        type: 'motion',
        durationSeconds: 0.8,
        sound: 'whoosh',
        soundVolume: 0.7,
        motion: { name: '斜切过场' },
      });

      // 只改音效音量时命中动态过场缓存，无需重渲染
      const prepareSoundOnly = agent.prepareTransition({
        videoId: fixture.video.id,
        clipId: firstClip.id,
        type: 'motion',
        soundVolume: 0.5,
      });
      expect(prepareSoundOnly).toMatchObject({ needsRender: false });

      // 5. 带动态图文与动态过场的成片导出成功
      const rendered = agent.renderVideo({ videoId: fixture.video.id, purpose: 'export' });
      let finalStatus = rendered.output.status;
      for (let attempt = 0; attempt < 80; attempt++) {
        const current = openTimeline(agent, fixture.video.id);
        const output = current.outputs.find((item) => item.id === rendered.output.id);
        if (output && output.status !== 'running') {
          finalStatus = output.status;
          expect(output.status).toBe('succeeded');
          expect(output.fileId).toBeTruthy();
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(finalStatus).toBe('succeeded');

      const clearedTransition = await agent.setTransition({
        videoId: fixture.video.id,
        clipId: firstClip.id,
        type: null,
      });
      expect(clearedTransition.transition).toBeNull();
      expect(editing.get(fixture.video.id).document.clips[0].transitionOut).toBeUndefined();

      // 6. 使用内置 motionPresetId 直接创建动态图文与动态过场（无需手写脚本）
      const timelineWithPresets = openTimeline(agent, fixture.video.id);
      expect(timelineWithPresets.motionPresets.map((item) => item.id)).toContain('callout-card');
      expect(timelineWithPresets.motionPresets.map((item) => item.id)).toContain('slash-wipe');

      const presetGraphic = agent.prepareGraphic({
        videoId: fixture.video.id,
        motionPresetId: 'stat-highlight',
        motionProps: { label: '风险倍数', value: 5 },
        startSeconds: 0,
        endSeconds: 0.8,
      });
      expect(presetGraphic).toMatchObject({
        needsRender: true,
        renderKind: 'motion',
        motion: { name: '高亮数据卡', props: { label: '风险倍数', value: 5 } },
      });

      const presetTransition = agent.prepareTransition({
        videoId: fixture.video.id,
        clipId: firstClip.id,
        type: 'motion',
        motionPresetId: 'circle-iris',
        motionProps: { ringColor: '#F59E0B' },
      });
      expect(presetTransition).toMatchObject({
        needsRender: true,
        durationSeconds: 0.8,
        motion: { name: '圆形光圈', props: { ringColor: '#F59E0B' } },
      });

      // 7. 画面融合转场（dissolve / slide / wipe）：设置后保持总时长不变并能成功导出
      const currentDoc = editing.get(fixture.video.id).document;
      const duplicatedClip = {
        ...currentDoc.clips[0],
        id: randomUUID(),
        startUs: currentDoc.clips[0].outUs,
        transitionOut: undefined,
      };
      editing.save({ ...currentDoc, clips: [currentDoc.clips[0], duplicatedClip] });
      const withDissolve = await agent.setTransition({
        videoId: fixture.video.id,
        clipId: firstClip.id,
        type: 'dissolve',
        durationSeconds: 0.4,
      });
      expect(withDissolve.transition).toMatchObject({ type: 'dissolve', durationSeconds: 0.4 });
      const blendRender = agent.renderVideo({ videoId: fixture.video.id, purpose: 'export' });
      let blendStatus = blendRender.output.status;
      for (let attempt = 0; attempt < 80; attempt++) {
        const current = openTimeline(agent, fixture.video.id);
        const output = current.outputs.find((item) => item.id === blendRender.output.id);
        if (output && output.status !== 'running') {
          blendStatus = output.status;
          expect(output.status).toBe('succeeded');
          expect(output.durationSeconds).toBeCloseTo(2, 1);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(blendStatus).toBe('succeeded');
    }),
  60000,
);
