/**
 * 封面采用与导入：渲染结果存成 PNG 媒体文件、采用后项目列表用它作封面、导入字体与参考封面。
 */
import { expect, test } from 'vitest';
import { writeFileSync } from 'node:fs';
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
