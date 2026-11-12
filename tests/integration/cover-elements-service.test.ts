/**
 * 封面元素后台：保存时校验元素结构与图片文件，导入封面图片检查文件头，
 * 从项目素材取图只认本项目的版本，AI 摘要用系列文字元素。
 */
import { expect, test } from 'vitest';
import { copyFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { CoverService } from '../../src/features/cover/service';
import { AuthoringService } from '../../src/features/authoring/service';
import { newImageElement, newTextElement, type CoverElement } from '../../src/shared/cover';
import type { AssetVersion, Video } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

const FOREST = resolve('tests/fixtures/visuals/forest.png');

function coverService(fixture: Fixture, seen: unknown[] = []) {
  const settings = { resolveModel: () => ({ provider: {}, model: {} }) } as any;
  const llm = {
    generate: async (_provider: unknown, _model: unknown, messages: unknown) => {
      seen.push(messages);
      return JSON.stringify({
        scene: '画面',
        characters: [],
        headlines: [{ text: 'HI', emphasis: [] }],
      });
    },
  } as any;
  return new CoverService(fixture.db, fixture.projects, fixture.assets, settings, llm, {} as any);
}

function saveElements(fixture: Fixture, service: CoverService, elements: CoverElement[]) {
  const cover = service.get({ videoId: fixture.video.id });
  return service.save({
    videoId: fixture.video.id,
    expectedRevision: fixture.db.require<Video>('video', fixture.video.id).revision,
    cover: { ...cover, elements },
  });
}

/** PNG 的宽高在 IHDR：偏移 16、20 的两个大端 32 位整数。 */
function pngAspect(path: string) {
  const data = readFileSync(path);
  return data.readUInt32BE(16) / data.readUInt32BE(20);
}

test('保存拒绝越界字号', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const element = newTextElement({ text: 'EP.12', font: 'Arial Black' });
    expect(() =>
      saveElements(fixture, service, [{ ...element, style: { ...element.style, fontSize: 1000 } }]),
    ).toThrow(expect.objectContaining({ code: 'INVALID_COVER' }));
  }));

test('保存拒绝不存在的图片文件', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    expect(() =>
      saveElements(fixture, service, [newImageElement({ fileId: 'nope', name: 'logo' })]),
    ).toThrow(expect.objectContaining({ code: 'INVALID_MEDIA' }));
  }));

test('合法元素可保存并读回', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const file = await fixture.assets.media.importFile(FOREST);
    const elements: CoverElement[] = [
      newTextElement({ text: 'EP.12', font: 'Arial Black' }),
      newImageElement({ fileId: file.id, name: 'logo' }),
    ];
    saveElements(fixture, service, elements);
    expect(service.get({ videoId: fixture.video.id }).elements).toEqual(elements);
  }));

test('模板保存同样校验', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const template = service.getTemplate({ projectId: fixture.project.id });
    expect(() =>
      service.saveTemplate({
        projectId: fixture.project.id,
        expectedRevision: fixture.projects.workspace(fixture.video.id).project.revision,
        template: { ...template, elements: [newImageElement({ fileId: 'nope', name: 'logo' })] },
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_MEDIA' }));
  }));

test('导入图片检查文件头', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const fake = join(fixture.root, 'fake.webp');
    copyFileSync(FOREST, fake);
    await expect(
      service.importImage({ projectId: fixture.project.id, path: fake }),
    ).rejects.toMatchObject({ code: 'INVALID_MEDIA' });
    const result = await service.importImage({ projectId: fixture.project.id, path: FOREST });
    expect(fixture.db.get('file', result.fileId)).toBeTruthy();
    expect(result.name).toBe('forest');
    expect(result.aspect).toBeCloseTo(pngAspect(FOREST));
  }));

test('素材取图只认本项目版本', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'character',
      name: 'Leo',
      brief: '男孩',
    });
    const version = await fixture.assets.addVersion(asset.id, FOREST);
    const result = service.assetImage({ projectId: fixture.project.id, versionId: version.id });
    expect(result).toEqual({ fileId: version.fileId, name: 'Leo' });
    const stored = fixture.db.require<AssetVersion>('asset_version', version.id);
    fixture.db.put('asset_version', version.id, { ...stored, projectId: 'other' }, stored.revision);
    expect(() =>
      service.assetImage({ projectId: fixture.project.id, versionId: version.id }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE_VERSION' }));
  }));

test('提示词摘要用系列文字', async () =>
  withContinuousFixture(async (fixture) => {
    const seen: unknown[] = [];
    const service = coverService(fixture, seen);
    const old = fixture.projects.workspace(fixture.video.id).video;
    fixture.db.put('video', old.id, { ...old, brief: '蔬菜大战' }, old.revision);
    new AuthoringService(fixture.db, fixture.projects, {} as never, {} as never);
    const template = service.getTemplate({ projectId: fixture.project.id });
    service.saveTemplate({
      projectId: fixture.project.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).project.revision,
      template: {
        ...template,
        elements: [
          { ...newTextElement({ text: 'GRACE DAILY', font: 'Arial Black' }), role: 'brand' },
        ],
      },
    });
    await service.writeBrief({ videoId: fixture.video.id });
    expect(JSON.stringify(seen[0])).toContain('GRACE DAILY');
  }));
