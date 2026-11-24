import { expect, test, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { withContinuousFixture, createFrameFixture } from '../helpers/continuous-fixture';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { assetImageChoices } from '../../src/shared/asset-editing';
import { canvasFitScale, graphicMediaIds, imageLayout } from '../../src/features/editing/graphics';
import type { EditOutput } from '../../src/features/editing/types';
import { EditingService } from '../../src/features/editing/service';
import type { GraphicAsset } from '../../src/features/editing/graphics';
import type { GraphicCanvas } from '../../src/features/editing/graphic-canvas';
import { AssetDraftService } from '../../src/features/assets/draft-service';
import { removeAssetVersion } from '../../src/features/assets/version-removal';
import * as fileRemoval from '../../src/features/projects/project-removal';

const card: GraphicAsset = {
  id: 'local-card',
  origin: 'script',
  template: 'card',
  position: 'top-left',
  color: 'purple',
  lines: [{ id: 'line', text: '共享文字', atUs: 0 }],
};

test.each([
  { format: 'gif', frames: 1, startUs: 0, yellow: false },
  { format: 'gif', frames: 2, startUs: 0, yellow: true },
  { format: 'gif', frames: 2, startUs: 200000, yellow: false },
  { format: 'apng', frames: 2, startUs: 0, yellow: true },
  { format: 'apng', frames: 2, startUs: 200000, yellow: false },
])(
  '共享 $frames 帧 $format 从入点 $startUs 开始循环播放',
  async ({ format, frames, startUs, yellow }) =>
    withContinuousFixture(async (fixture) => {
      const videoId = fixture.video.id;
      const editor = new EditingService(
        fixture.db,
        fixture.projects,
        fixture.assets.media,
        () => {},
      );
      const source = await editor.import({
        videoId,
        kind: 'video',
        path: await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: false }),
      });
      const animation = join(fixture.root, format === 'gif' ? 'green.gif' : 'green.png');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-f',
        'lavfi',
        '-i',
        "color=lime:s=32x32:r=5,drawbox=c=yellow:t=fill:enable='eq(n,1)'",
        '-frames:v',
        String(frames),
        '-f',
        format,
        ...(format === 'gif' ? ['-loop', '-1'] : ['-plays', '1']),
        animation,
      ]);
      const asset = fixture.assets.create({
        projectId: fixture.project.id,
        type: 'other',
        name: '标志',
      });
      const version = await fixture.assets.addVersion(asset.id, animation);
      const copy = await editor.copySharedImage({ videoId, versionId: version.id });
      expect(copy.image?.format).toBe(format);
      if (frames === 2)
        expect(await editor.graphicImagePlayback(copy.image!.fileId)).toEqual({
          format,
          frameEndsUs: [200000, 400000],
        });
      const saved = editor.save({
        ...editor.get(videoId).document,
        clips: [
          {
            id: randomUUID(),
            track: 'video',
            sourceId: source.id,
            startUs: 0,
            inUs: 0,
            outUs: 1000000,
            volume: 1,
          },
        ],
        graphics: [
          {
            ...copy,
            image: { ...copy.image!, format: startUs ? undefined : copy.image!.format },
            startUs,
            endUs: 1000000,
            position: 'center',
            scale: 0.5,
          },
        ],
      });
      const output = editor.render({
        videoId,
        expectedRevision: saved.revision,
        purpose: 'export',
      });
      const result = () => fixture.db.require<EditOutput>('edit_output', output.id);
      await expect.poll(() => result().status, { timeout: 20000 }).not.toBe('running');
      expect(result().status, result().error).toBe('succeeded');
      const pixelPath = join(fixture.root, 'gif-pixel.rgb');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-ss',
        '0.7',
        '-i',
        fixture.assets.media.resolve(result().fileId!),
        '-vf',
        'crop=2:2:80:44',
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        pixelPath,
      ]);
      const pixel = readFileSync(pixelPath);
      expect(pixel[1]).toBeGreaterThan(180);
      // 两帧 GIF 每 0.2 秒切换绿、黄。在成片 0.7 秒取样，后移一帧时应看到绿色。
      if (yellow) expect(pixel[0]).toBeGreaterThan(180);
      else expect(pixel[0]).toBeLessThan(60);
    }),
);

test('带 EXIF 旋转的 JPEG 从共享和本地导入时均使用竖向显示尺寸', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const videoId = fixture.video.id;
    // 文件编码尺寸为 64×32，EXIF 方向 6 表示显示时顺时针旋转 90°。
    const path = resolve('tests/fixtures/visuals/portrait-exif-6.jpg');
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'other',
      name: '竖图',
    });
    const version = await fixture.assets.addVersion(asset.id, path);
    const shared = await editor.copySharedImage({ videoId, versionId: version.id });
    const local = await editor.importGraphicImage({ videoId, path });
    expect(shared.image).toMatchObject({ width: 32, height: 64 });
    expect(local).toMatchObject({ width: 32, height: 64 });
  }));

test('剪辑状态轮询不扫描共享图片版本和生成任务', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const list = vi.spyOn(fixture.db, 'list');
    const state = editor.get(fixture.video.id);
    expect(state).not.toHaveProperty('sharedImages');
    const scanned = list.mock.calls.map(([kind]) => kind);
    expect(scanned).not.toContain('asset_version');
    expect(scanned).not.toContain('job');
  }));

test('图片选择器识别共享来源、独立创作及未成功的候选版本', async () =>
  withContinuousFixture(async (fixture) => {
    const projectId = fixture.project.id;
    const videoId = fixture.video.id;
    const original = fixture.assets.create({ projectId, type: 'character', name: '共享角色' });
    const path = resolve('tests/fixtures/visuals/forest.png');
    const version = await fixture.assets.addVersion(original.id, path);
    const episode = fixture.assets.create({
      projectId,
      videoId,
      type: 'character',
      name: '本集角色',
    });
    fixture.db.put(
      'asset',
      episode.id,
      { ...episode, sourceAssetVersionId: version.id, adoptedVersionId: version.id },
      episode.revision,
    );
    const other = fixture.assets.create({ projectId, type: 'other', name: '片头' });
    const succeeded = await fixture.assets.addVersion(other.id, path);
    const failed = await fixture.assets.addVersion(other.id, path);
    for (const [candidate, status] of [
      [succeeded, 'succeeded'],
      [failed, 'failed'],
    ] as const) {
      const job = fixture.db.put('job', randomUUID(), { projectId, status }, 0, projectId).data;
      fixture.db.put(
        'asset_version',
        candidate.id,
        { ...candidate, sourceJobId: job.id },
        candidate.revision,
      );
    }
    const workspace = fixture.projects.workspace(videoId);
    expect(
      assetImageChoices(workspace, 'character').find((choice) => choice.assetId === episode.id)
        ?.versionId,
    ).toBe(version.id);
    expect(assetImageChoices(workspace, 'other').map((choice) => choice.versionId)).toEqual([
      succeeded.id,
    ]);
  }));

test('细长子画布按宽高同时适配，并可保存小于画面宽度 5% 的尺寸', async () =>
  withContinuousFixture(async (fixture) => {
    const canvas: GraphicCanvas = {
      name: '竖标',
      width: 32,
      height: 1080,
      layers: [
        { id: randomUUID(), kind: 'line', x: 0, y: 0, width: 32, height: 1080, fill: '#ff0000' },
      ],
    };
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const image = await editor.importGraphicImage({
      videoId: fixture.video.id,
      path: resolve('tests/fixtures/visuals/forest.png'),
    });
    const frame = { width: 1920, height: 1080 };
    const asset: GraphicAsset = {
      ...card,
      template: 'image',
      image: { ...image, width: 32, height: 1080 },
      canvas,
      scale: 0.8 * canvasFitScale(canvas, frame),
    };
    expect(asset.scale).toBeLessThan(0.05);
    const layout = imageLayout(asset, frame);
    expect(layout.height).toBe(864);
    expect(layout.top).toBeGreaterThanOrEqual(0);
    expect(layout.top + layout.height).toBeLessThanOrEqual(frame.height);
    const saved = editor.save({
      ...editor.get(fixture.video.id).document,
      graphicLibrary: [asset],
    });
    expect(saved.graphicLibrary?.[0].canvasScale).toBeCloseTo(0.8);
    expect(saved.graphicLibrary?.[0].scale).toBeUndefined();
  }));

test('旧竖屏子画布切横屏和跨集导入均按原来的 80% 缩放', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const videoId = fixture.video.id;
    const image = await editor.importGraphicImage({
      videoId,
      path: resolve('tests/fixtures/visuals/forest.png'),
    });
    const canvas: GraphicCanvas = {
      name: '竖幅',
      width: 90,
      height: 160,
      layers: [
        { id: randomUUID(), kind: 'line', x: 0, y: 0, width: 90, height: 10, fill: '#ff0000' },
      ],
    };
    const legacy: GraphicAsset = {
      id: randomUUID(),
      origin: 'manual',
      template: 'image',
      lines: [],
      image: { ...image, width: 90, height: 160 },
      canvas,
      scale: 0.8,
    };
    const document = editor.get(videoId).document;
    fixture.db.put(
      'edit',
      document.id,
      {
        ...document,
        canvas: { ratio: '9:16', scale: 1, x: 0.5, y: 0.5 },
        graphicLibrary: [legacy],
        graphics: [{ ...legacy, startUs: 0, endUs: 1000000 }],
      },
      document.revision,
    );
    const portrait = editor.get(videoId).document;
    const library = portrait.graphicLibrary![0];
    expect(library.canvasScale).toBe(0.8);
    const episode = fixture.projects.createVideo({
      projectId: fixture.project.id,
      title: '横屏集',
    });
    const projectId = fixture.project.id;
    const legacyShared = fixture.db.put(
      'shared_graphic',
      randomUUID(),
      { projectId, asset: legacy },
      0,
      projectId,
    ).data;
    const copyOld = () =>
      editor.copySharedGraphicAsset({ videoId: episode.id, sharedId: legacyShared.id });
    expect(copyOld().canvasScale).toBe(0.8);
    const landscape = editor.save({ ...portrait, canvas: undefined });
    const layout = imageLayout(landscape.graphics![0], { width: 1920, height: 1080 });
    expect(layout).toMatchObject({ width: 486, height: 864 });
    expect(copyOld().canvasScale).toBe(0.8);
    const shared = editor.shareGraphicAsset({ videoId, asset: library });
    const copy = editor.copySharedGraphicAsset({ videoId: episode.id, sharedId: shared.id });
    expect(imageLayout(copy, { width: 1920, height: 1080 })).toEqual(layout);
  }));

test('共享子画布复制时保留可编辑图片图层，源集删除后仍可使用', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const videoId = fixture.video.id;
    const path = resolve('tests/fixtures/visuals/forest.png');
    const source = await editor.importGraphicImage({ videoId, path });
    const dataUrl = 'data:image/png;base64,' + readFileSync(path).toString('base64');
    const canvas: GraphicCanvas = {
      name: '系列题头',
      width: source.width,
      height: source.height,
      layers: [
        {
          kind: 'image',
          id: randomUUID(),
          x: 0,
          y: 0,
          width: source.width,
          fileId: source.fileId,
          name: '背景',
          aspect: source.width / source.height,
        },
      ],
    };
    await expect(
      editor.saveGraphicCanvas({ videoId, canvas: { ...canvas, width: 32 }, dataUrl }),
    ).rejects.toMatchObject({ code: 'INVALID_MEDIA' });
    const image = await editor.saveGraphicCanvas({ videoId, canvas, dataUrl });
    const otherProject = fixture.projects.create({ name: '外部项目' });
    const foreignImage = await fixture.assets.media.importFile(path, {
      projectId: otherProject.id,
    });
    const audio = await fixture.assets.media.writeBuffer(Buffer.from('音频'), '.wav', {
      projectId: fixture.project.id,
    });
    for (const file of [foreignImage, audio]) {
      const invalid = {
        ...canvas,
        layers: canvas.layers.map((layer) => ({ ...layer, fileId: file.id })),
      };
      const asset: GraphicAsset = { ...card, template: 'image', canvas: invalid, image };
      await expect(
        editor.saveGraphicCanvas({ videoId, canvas: invalid, dataUrl }),
      ).rejects.toMatchObject({ code: 'INVALID_MEDIA' });
      expect(() => editor.shareGraphicAsset({ videoId, asset })).toThrow(
        '请选择当前项目可用的图片',
      );
      const document = editor.get(videoId).document;
      expect(() => editor.save({ ...document, graphicLibrary: [asset] })).toThrow(
        '请选择当前项目可用的图片',
      );
      expect(() =>
        editor.save({ ...document, graphics: [{ ...asset, startUs: 0, endUs: 1000000 }] }),
      ).toThrow('请选择当前项目可用的图片');
    }
    const shared = editor.shareGraphicAsset({
      videoId,
      asset: { id: randomUUID(), template: 'image', origin: 'manual', lines: [], canvas, image },
    });
    const next = fixture.projects.createVideo({ projectId: fixture.project.id, title: '第二集' });
    await fixture.projects.removeVideo({ videoId, expectedRevision: fixture.video.revision });
    const copy = editor.copySharedGraphicAsset({ videoId: next.id, sharedId: shared.id });
    expect(copy.canvas).toEqual(canvas);
    editor.removeSharedGraphicAsset({ videoId: next.id, sharedId: shared.id });
    expect(existsSync(fixture.assets.media.resolve(source.fileId))).toBe(true);
    editor.save({ ...editor.get(next.id).document, graphicLibrary: [copy] });
    expect(editor.get(next.id).document.graphicLibrary?.[0].canvas).toEqual(canvas);
  }));

test('退出会等待编辑器关闭时已提交但尚未完成的磁盘回收', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const session = { videoId: fixture.video.id, sessionId: randomUUID() };
    await editor.updateGraphicDraft({ ...session, action: 'open' });
    const image = await editor.importGraphicImage({
      ...session,
      path: resolve('tests/fixtures/visuals/forest.png'),
    });
    const path = fixture.assets.media.resolve(image.fileId);
    const unlink = fileRemoval.unlinkFiles;
    let finishIO!: () => void;
    const slowDisk = new Promise<void>((resolve) => {
      finishIO = resolve;
    });
    const spy = vi.spyOn(fileRemoval, 'unlinkFiles').mockImplementation(async (paths) => {
      if (paths.includes(path)) await slowDisk;
      return unlink(paths);
    });
    try {
      const closing = editor.updateGraphicDraft({ ...session, action: 'close' });
      let released = false;
      const exiting = editor.releaseWorkspaceDrafts().then(() => {
        released = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(fixture.db.get('file', image.fileId)).toBeUndefined();
      expect(existsSync(path)).toBe(true);
      expect(released).toBe(false);
      finishIO();
      await Promise.all([closing, exiting]);
      expect(existsSync(path)).toBe(false);
    } finally {
      finishIO();
      spy.mockRestore();
    }
  }));

test('临时导入与渲染按草稿、撤销历史和已保存副本的引用回收', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const videoId = fixture.video.id;
    const session = { videoId, sessionId: randomUUID() };
    const path = resolve('tests/fixtures/visuals/forest.png');
    const dataUrl = 'data:image/png;base64,' + readFileSync(path).toString('base64');
    await editor.updateGraphicDraft({ ...session, action: 'open' });
    const unused = await editor.importGraphicImage({ ...session, path });
    const unusedPath = fixture.assets.media.resolve(unused.fileId);
    await editor.updateGraphicDraft({ ...session, action: 'discard', fileIds: [unused.fileId] });
    expect(existsSync(unusedPath)).toBe(false);
    expect(fixture.db.get('file', unused.fileId)).toBeUndefined();

    const source = await editor.importGraphicImage({ ...session, path });
    const canvas: GraphicCanvas = {
      name: '片头',
      width: source.width,
      height: source.height,
      layers: [
        {
          id: randomUUID(),
          kind: 'image',
          fileId: source.fileId,
          aspect: source.width / source.height,
          width: source.width,
          x: 0,
          y: 0,
          name: '底图',
        },
      ],
    };
    const first = await editor.saveGraphicCanvas({ ...session, canvas, dataUrl });
    const firstPath = fixture.assets.media.resolve(first.fileId);
    const asset: GraphicAsset = { ...card, template: 'image', image: first, canvas };
    await editor.updateGraphicDraft({ ...session, action: 'discard', fileIds: [source.fileId] });
    await editor.updateGraphicDraft({
      ...session,
      action: 'sync',
      fileIds: graphicMediaIds([asset]),
    });
    expect(fixture.db.list('edit_canvas_render', videoId)).toHaveLength(0);
    const shared = editor.shareGraphicAsset({ videoId, asset });
    const second = await editor.saveGraphicCanvas({ ...session, canvas, dataUrl });
    const revised = { ...asset, image: second };
    await editor.updateGraphicDraft({
      ...session,
      action: 'sync',
      fileIds: graphicMediaIds([asset, revised]),
    });
    const saved = editor.save({ ...editor.get(videoId).document, graphicLibrary: [revised] });
    editor.removeSharedGraphicAsset({ videoId, sharedId: shared.id });
    expect(existsSync(firstPath)).toBe(true);
    await editor.updateGraphicDraft({
      ...session,
      action: 'sync',
      fileIds: graphicMediaIds([revised]),
    });
    expect(existsSync(firstPath)).toBe(false);
    const abandoned = await editor.saveGraphicCanvas({ ...session, canvas, dataUrl });
    const abandonedPath = fixture.assets.media.resolve(abandoned.fileId);
    // 重载后旧会话的异步 close 不能擦除新会话的撤销引用。
    const reopened = { ...session, sessionId: randomUUID() };
    await editor.updateGraphicDraft({ ...reopened, action: 'open' });
    expect(existsSync(abandonedPath)).toBe(false);
    await editor.updateGraphicDraft({
      ...reopened,
      action: 'sync',
      fileIds: graphicMediaIds([revised]),
    });
    await editor.updateGraphicDraft({ ...session, action: 'close' });
    const secondPath = fixture.assets.media.resolve(second.fileId);
    const sourcePath = fixture.assets.media.resolve(source.fileId);
    editor.save({ ...saved, graphicLibrary: [] });
    expect(existsSync(secondPath)).toBe(true);
    await editor.releaseWorkspaceDrafts();
    expect(existsSync(secondPath)).toBe(false);
    expect(existsSync(sourcePath)).toBe(false);
  }));

test('共享其他图片优先取已采纳版本，隔离项目并保留已导入的文件', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const projectId = fixture.project.id;
    const videoId = fixture.video.id;
    const asset = fixture.assets.create({ projectId, type: 'other', name: '片头标志' });
    const first = await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/character.png'),
    );
    const latest = await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const imageVersions = (episodeId: string) =>
      assetImageChoices(fixture.projects.workspace(episodeId), 'other').map(
        (image) => image.versionId,
      );
    expect(imageVersions(videoId)).toEqual([latest.id]);
    const drafts = new AssetDraftService(fixture.db);
    const adopted = drafts.adopt({
      assetId: asset.id,
      versionId: first.id,
      expectedRevision: asset.revision,
    });
    expect(imageVersions(videoId)).toEqual([first.id]);

    const otherProject = fixture.projects.create({ name: '另一项目' });
    const otherVideo = fixture.projects.createVideo({
      projectId: otherProject.id,
      title: '第一集',
    });
    expect(imageVersions(otherVideo.id)).toEqual([]);
    await expect(
      editor.copySharedImage({ videoId: otherVideo.id, versionId: first.id }),
    ).rejects.toMatchObject({ code: 'INVALID_SOURCE' });

    const copy = await editor.copySharedImage({ videoId, versionId: first.id });
    expect(copy.image).toMatchObject({ fileId: first.fileId, name: asset.name });
    expect(copy.image!.width).toBeGreaterThan(0);
    expect(copy.image!.height).toBeGreaterThan(0);
    const replacement = drafts.adopt({
      assetId: asset.id,
      versionId: latest.id,
      expectedRevision: adopted.revision,
    });
    await removeAssetVersion(fixture.db, { assetId: asset.id, versionId: first.id });
    fixture.assets.remove({ assetId: asset.id, revision: replacement.revision });
    expect(imageVersions(videoId)).toEqual([]);
    await expect(editor.copySharedImage({ videoId, versionId: latest.id })).rejects.toMatchObject({
      code: 'INVALID_SOURCE',
    });
    expect(existsSync(fixture.assets.media.resolve(first.fileId))).toBe(true);
    editor.save({ ...editor.get(videoId).document, graphicLibrary: [copy] });
    expect(editor.get(videoId).document.graphicLibrary).toEqual([copy]);
  }));

test('共享图文按项目隔离，复制为本集独立手动素材，重复复制不复用 ID', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const second = fixture.projects.createVideo({ projectId: fixture.project.id, title: '第二集' });
    const shared = editor.shareGraphicAsset({ videoId: fixture.video.id, asset: card });
    expect(editor.get(second.id).sharedGraphicAssets).toEqual([shared]);
    const copy = editor.copySharedGraphicAsset({ videoId: second.id, sharedId: shared.id });
    const another = editor.copySharedGraphicAsset({ videoId: second.id, sharedId: shared.id });
    expect(copy).toMatchObject({ origin: 'manual', position: 'top-left', color: 'purple' });
    expect(new Set([card.id, shared.asset.id, copy.id, another.id]).size).toBe(4);
    expect(copy.lines[0].id).not.toBe(shared.asset.lines[0].id);
    copy.lines[0].text = '本集修改';
    editor.save({ ...editor.get(second.id).document, graphicLibrary: [copy] });
    expect(editor.get(second.id).sharedGraphicAssets[0].asset.lines[0].text).toBe('共享文字');
    expect(editor.get(second.id).document.graphicLibrary?.[0].lines[0].text).toBe('本集修改');

    const otherProject = fixture.projects.create({ name: '其他项目' });
    const otherVideo = fixture.projects.createVideo({
      projectId: otherProject.id,
      title: '其他集',
    });
    expect(editor.get(otherVideo.id).sharedGraphicAssets).toEqual([]);
    expect(() =>
      editor.copySharedGraphicAsset({ videoId: otherVideo.id, sharedId: shared.id }),
    ).toThrow();
    expect(() =>
      editor.removeSharedGraphicAsset({ videoId: otherVideo.id, sharedId: shared.id }),
    ).toThrow();
    editor.removeSharedGraphicAsset({ videoId: second.id, sharedId: shared.id });
    expect(editor.get(second.id).sharedGraphicAssets).toEqual([]);
    expect(editor.get(second.id).document.graphicLibrary).toEqual([copy]);
    expect(() =>
      editor.copySharedGraphicAsset({ videoId: second.id, sharedId: shared.id }),
    ).toThrow();
  }));

test('共享图文使用现有内容校验，拒绝空文字和丢失的图片', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    expect(() =>
      editor.shareGraphicAsset({ videoId: fixture.video.id, asset: { ...card, lines: [] } }),
    ).toThrow();
    expect(() =>
      editor.shareGraphicAsset({
        videoId: fixture.video.id,
        asset: {
          ...card,
          template: 'image',
          image: { fileId: 'missing', width: 100, height: 100 },
        },
      }),
    ).toThrow();
    expect(editor.get(fixture.video.id).sharedGraphicAssets).toEqual([]);
  }));

test('共享图片在删除来源集后仍可复制，删除项目时清理图片', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const path = join(fixture.root, 'logo.png');
    writeFileSync(path, 'fixture');
    const file = await fixture.assets.media.importFile(path);
    const asset: GraphicAsset = {
      id: 'logo',
      origin: 'manual',
      template: 'image',
      lines: [],
      image: { fileId: file.id, width: 100, height: 50, name: 'logo.png' },
    };
    editor.save({ ...editor.get(fixture.video.id).document, graphicLibrary: [asset] });
    const shared = editor.shareGraphicAsset({ videoId: fixture.video.id, asset });
    const second = fixture.projects.createVideo({ projectId: fixture.project.id, title: '第二集' });
    await fixture.projects.removeVideo({
      videoId: fixture.video.id,
      expectedRevision: fixture.video.revision,
    });
    expect(existsSync(join(file.root, file.relativePath))).toBe(true);
    const copy = editor.copySharedGraphicAsset({ videoId: second.id, sharedId: shared.id });
    expect(copy.image).toEqual(asset.image);
    editor.save({ ...editor.get(second.id).document, graphicLibrary: [copy] });
    await fixture.projects.removeProject({
      projectId: fixture.project.id,
      expectedRevision: fixture.project.revision,
    });
    expect(fixture.db.get('shared_graphic', shared.id)).toBeUndefined();
    expect(existsSync(join(file.root, file.relativePath))).toBe(false);
  }));

test('删除共享图片条目不破坏未保存副本，之后删除项目仍能清理图片', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const path = join(fixture.root, 'removed-logo.png');
    writeFileSync(path, 'fixture');
    const file = await fixture.assets.media.importFile(path);
    const asset: GraphicAsset = {
      id: 'logo',
      origin: 'manual',
      template: 'image',
      lines: [],
      image: { fileId: file.id, width: 100, height: 50 },
    };
    const shared = editor.shareGraphicAsset({ videoId: fixture.video.id, asset });
    const copy = editor.copySharedGraphicAsset({ videoId: fixture.video.id, sharedId: shared.id });
    editor.removeSharedGraphicAsset({ videoId: fixture.video.id, sharedId: shared.id });
    expect(editor.get(fixture.video.id).sharedGraphicAssets).toEqual([]);
    expect(existsSync(join(file.root, file.relativePath))).toBe(true);
    expect(copy.image?.fileId).toBe(file.id);
    await fixture.projects.removeProject({
      projectId: fixture.project.id,
      expectedRevision: fixture.project.revision,
    });
    expect(existsSync(join(file.root, file.relativePath))).toBe(false);
    expect(fixture.db.get('file', file.id)).toBeUndefined();
  }));
