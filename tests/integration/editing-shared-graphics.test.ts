import { expect, test } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import type { GraphicAsset } from '../../src/features/editing/graphics';

const card: GraphicAsset = {
  id: 'local-card',
  origin: 'script',
  template: 'card',
  position: 'top-left',
  color: 'purple',
  lines: [{ id: 'line', text: '共享文字', atUs: 0 }],
};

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
