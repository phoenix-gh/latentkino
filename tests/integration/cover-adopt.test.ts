/**
 * 封面采用与导入：渲染结果存成 PNG 媒体文件、采用后项目列表用它作封面、导入字体与参考封面。
 */
import { expect, test } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { CoverService } from '../../src/features/cover/service';
import type { MediaFile, Video } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

/** 2×2 的透明 PNG。 */
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGNgYGD4z8DAwMDAAAAMAAEtZ1jVAAAAAElFTkSuQmCC';

function coverService(fixture: Fixture) {
  return new CoverService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    {} as never,
    {} as never,
    {} as never,
  );
}

test('保存渲染结果', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = coverService(fixture);
    const { fileId } = await covers.saveRender({
      videoId: fixture.video.id,
      dataUrl: `data:image/png;base64,${TINY_PNG}`,
    });
    expect(fixture.assets.media.resolve(fileId)).toMatch(/\.png$/);
    expect(fixture.db.require<MediaFile>('file', fileId).mime).toBe('image/png');
  }));

test('拒绝非 PNG 数据', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = coverService(fixture);
    await expect(
      covers.saveRender({ videoId: fixture.video.id, dataUrl: 'data:text/plain;base64,aGVsbG8=' }),
    ).rejects.toMatchObject({ code: 'INVALID_MEDIA' });
    await expect(
      covers.saveRender({ videoId: fixture.video.id, dataUrl: 'data:image/png;base64,aGVsbG8=' }),
    ).rejects.toMatchObject({ code: 'INVALID_MEDIA' });
  }));

test('采用后项目列表用封面', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = coverService(fixture);
    const { fileId } = await covers.saveRender({
      videoId: fixture.video.id,
      dataUrl: `data:image/png;base64,${TINY_PNG}`,
    });
    covers.adopt({
      videoId: fixture.video.id,
      expectedRevision: fixture.db.require<Video>('video', fixture.video.id).revision,
      fileId,
    });
    const summary = fixture.projects
      .videoSummaries(fixture.project.id)
      .find((item) => item.videoId === fixture.video.id)!;
    expect(summary.coverFileId).toBe(fileId);
    expect(summary.coverIsVideo).toBe(false);
  }));

test('视频列表摘要返回最新可播放成片文件，且忽略预览产物', async () =>
  withContinuousFixture(async (fixture) => {
    const readExportFileId = () =>
      fixture.projects
        .videoSummaries(fixture.project.id)
        .find((item) => item.videoId === fixture.video.id)?.exportFileId;
    expect(readExportFileId()).toBeUndefined();
    fixture.db.put(
      'composition',
      'comp-preview',
      {
        videoId: fixture.video.id,
        resultIds: [],
        purpose: 'preview',
        status: 'succeeded',
        confirmed: false,
        fileId: 'preview-file',
      },
      0,
      fixture.video.id,
    );
    expect(readExportFileId()).toBeUndefined();
    fixture.db.put(
      'composition',
      'comp-export',
      {
        videoId: fixture.video.id,
        resultIds: [],
        purpose: 'export',
        status: 'succeeded',
        confirmed: true,
        fileId: 'legacy-export-file',
      },
      0,
      fixture.video.id,
    );
    expect(readExportFileId()).toBe('legacy-export-file');
    fixture.db.put(
      'edit_output',
      'edit-export',
      {
        videoId: fixture.video.id,
        editId: 'edit-1',
        editRevision: 1,
        signature: 'sig-1',
        purpose: 'export',
        includeSubtitles: true,
        status: 'succeeded',
        fileId: 'edit-export-file',
      },
      0,
      fixture.video.id,
    );
    expect(readExportFileId()).toBe('edit-export-file');
  }));

test('导入字体', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = coverService(fixture);
    // 字体文件只校验 TrueType 文件头，内容不解析。
    const fontPath = join(fixture.root, 'Luckiest Guy.ttf');
    writeFileSync(fontPath, Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.alloc(60)]));
    const font = await covers.importFont({ projectId: fixture.project.id, path: fontPath });
    expect(font.family).toBe('Luckiest Guy');
    expect(fixture.db.require<MediaFile>('file', font.fileId).mime).toBe('font/ttf');
  }));

test('导入的字体文件头不对时拒绝', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = coverService(fixture);
    const fontPath = join(fixture.root, 'fake.ttf');
    writeFileSync(fontPath, 'not a font at all');
    await expect(
      covers.importFont({ projectId: fixture.project.id, path: fontPath }),
    ).rejects.toMatchObject({ code: 'INVALID_MEDIA' });
  }));

test('导入参考封面', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = coverService(fixture);
    const sample = await covers.importSample({
      projectId: fixture.project.id,
      path: resolve('tests/fixtures/visuals/forest.png'),
    });
    expect(fixture.db.require<MediaFile>('file', sample.fileId).mime).toBe('image/png');
  }));

test('删除历史封面版本会清理磁盘文件、回退预览并清除已采用状态', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = coverService(fixture);
    const samplePath = resolve('tests/fixtures/visuals/forest.png');
    const first = await covers.importBackground({
      videoId: fixture.video.id,
      expectedRevision: fixture.db.require<Video>('video', fixture.video.id).revision,
      platform: 'wechat',
      aspectRatio: '3:4',
      path: samplePath,
    });
    const firstVersionId = first.cover?.platforms?.wechat?.backgroundVersionId!;
    const second = await covers.importBackground({
      videoId: fixture.video.id,
      expectedRevision: first.revision,
      platform: 'wechat',
      aspectRatio: '3:4',
      path: samplePath,
    });
    const secondVersionId = second.cover?.platforms?.wechat?.backgroundVersionId!;
    const secondVersion = fixture.db.require<{ fileId: string }>('asset_version', secondVersionId);
    const secondFilePath = fixture.assets.media.resolve(secondVersion.fileId);

    const adopted = covers.adopt({
      videoId: fixture.video.id,
      expectedRevision: second.revision,
      fileId: secondVersion.fileId,
      platform: 'wechat',
    });
    expect(adopted.cover?.platforms?.wechat?.adoptedFileId).toBe(secondVersion.fileId);

    // 删除当前已采用的最新版，应自动回退预览到上一版并清空视频号采用标记与孤立文件。
    const afterDelete = await covers.removeVersion({
      videoId: fixture.video.id,
      expectedRevision: adopted.revision,
      versionId: secondVersionId,
      platform: 'wechat',
    });
    expect(afterDelete.cover?.platforms?.wechat?.backgroundVersionId).toBe(firstVersionId);
    expect(afterDelete.cover?.platforms?.wechat?.adoptedFileId).toBeUndefined();
    expect(afterDelete.cover?.adoptedFileId).toBeUndefined();
    expect(fixture.db.get('asset_version', secondVersionId)).toBeUndefined();
    expect(existsSync(secondFilePath)).toBe(false);

    // 若 YouTube 仍有已采用封面，删除视频号采用封面后顶层缩略图应回退保留 YouTube 封面。
    const ytImported = await covers.importBackground({
      videoId: fixture.video.id,
      expectedRevision: afterDelete.revision,
      platform: 'youtube',
      aspectRatio: '16:9',
      path: samplePath,
    });
    const ytVersionId = ytImported.cover?.platforms?.youtube?.backgroundVersionId!;
    const ytFileId = fixture.db.require<{ fileId: string }>('asset_version', ytVersionId).fileId;
    const ytAdopted = covers.adopt({
      videoId: fixture.video.id,
      expectedRevision: ytImported.revision,
      fileId: ytFileId,
      platform: 'youtube',
    });
    const firstFileId = fixture.db.require<{ fileId: string }>(
      'asset_version',
      firstVersionId,
    ).fileId;
    const wxAdopted = covers.adopt({
      videoId: fixture.video.id,
      expectedRevision: ytAdopted.revision,
      fileId: firstFileId,
      platform: 'wechat',
    });
    const afterWxDelete = await covers.removeVersion({
      videoId: fixture.video.id,
      expectedRevision: wxAdopted.revision,
      versionId: firstVersionId,
      platform: 'wechat',
    });
    expect(afterWxDelete.cover?.platforms?.wechat?.adoptedFileId).toBeUndefined();
    expect(afterWxDelete.cover?.adoptedFileId).toBe(ytFileId);
  }));

test('存在进行中的封面生成或重绘任务时拒绝删除历史封面版本', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = coverService(fixture);
    const samplePath = resolve('tests/fixtures/visuals/forest.png');
    const imported = await covers.importBackground({
      videoId: fixture.video.id,
      expectedRevision: fixture.db.require<Video>('video', fixture.video.id).revision,
      platform: 'wechat',
      aspectRatio: '3:4',
      path: samplePath,
    });
    const versionId = imported.cover?.platforms?.wechat?.backgroundVersionId!;
    const assetId = imported.cover?.platforms?.wechat?.assetId!;
    fixture.db.put(
      'job',
      'active-refine-job',
      {
        projectId: fixture.project.id,
        videoId: fixture.video.id,
        assetId,
        status: 'running',
        correlationId: 'corr-1',
        sourceRevision: 0,
        resultIds: [],
        snapshot: {
          prompt: '微调重绘',
          references: [{ assetVersionId: versionId, role: 'frame', slot: 0 }],
          parameters: {},
        },
      },
      0,
      fixture.video.id,
    );
    await expect(
      covers.removeVersion({
        videoId: fixture.video.id,
        expectedRevision: imported.revision,
        versionId,
        platform: 'wechat',
      }),
    ).rejects.toMatchObject({ code: 'BUSY' });
  }));

test('保存封面时保留其他平台的服务端图片与采用记录，但允许清空未生图平台', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = coverService(fixture);
    const samplePath = resolve('tests/fixtures/visuals/forest.png');
    const imported = await covers.importBackground({
      videoId: fixture.video.id,
      expectedRevision: fixture.db.require<Video>('video', fixture.video.id).revision,
      platform: 'wechat',
      aspectRatio: '3:4',
      path: samplePath,
    });
    const wechatVersionId = imported.cover?.platforms?.wechat?.backgroundVersionId!;
    const wechatFileId = fixture.db.require<{ fileId: string }>(
      'asset_version',
      wechatVersionId,
    ).fileId;
    const adopted = covers.adopt({
      videoId: fixture.video.id,
      expectedRevision: imported.revision,
      fileId: wechatFileId,
      platform: 'wechat',
    });

    // 模拟只携带 B 站未生图草稿的保存请求（未带 wechat 键）：服务端已生图/采用的 wechat 仍应保留。
    const withBilibili = covers.save({
      videoId: fixture.video.id,
      expectedRevision: adopted.revision,
      cover: {
        ...adopted.cover!,
        platforms: {
          bilibili: {
            aspectRatio: '16:9',
            style: 'impact',
            scene: '',
            characterNames: [],
            headline: { text: '', emphasis: [] },
            headlines: [],
            layout: 'bottom',
            imagePrompt: 'B 站测试提示词',
            publishTitle: '',
            publishDescription: '',
          },
        },
      },
    });
    expect(withBilibili.cover?.platforms?.wechat?.adoptedFileId).toBe(wechatFileId);
    expect(withBilibili.cover?.platforms?.bilibili?.imagePrompt).toBe('B 站测试提示词');

    // 撤销清空未生图的 B 站后再次保存：B 站应被清除，而已有封面的 wechat 仍保留。
    const afterUndoBilibili = covers.save({
      videoId: fixture.video.id,
      expectedRevision: withBilibili.revision,
      cover: {
        ...withBilibili.cover!,
        platforms: undefined,
      },
    });
    expect(afterUndoBilibili.cover?.platforms?.bilibili).toBeUndefined();
    expect(afterUndoBilibili.cover?.platforms?.wechat?.adoptedFileId).toBe(wechatFileId);
  }));
