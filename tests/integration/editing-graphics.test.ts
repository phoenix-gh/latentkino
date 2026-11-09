import { expect, test } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import type { EditGraphic } from '../../src/features/editing/graphics';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

async function adoptedClipFixture(f: Fixture) {
  const segment = f.projects.workspace(f.video.id).segments[0];
  const result = await seedResult(
    f,
    segment.id,
    await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
  );
  f.db.put(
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

const card = (patch: Partial<EditGraphic> = {}): EditGraphic => ({
  id: 'g1',
  template: 'card',
  startUs: 0,
  endUs: 600000,
  lines: [{ id: 'l1', text: 'WORD', atUs: 0, rows: ['WORD'], widthEm: 3 }],
  ...patch,
});

test('图文随剪辑工程保存：校验模板、时长和逐行出现时刻，清空后不写字段', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const document = editor.get(f.video.id).document;
    const saved = editor.save({ ...document, graphics: [card()] });
    expect(editor.get(f.video.id).document.graphics).toEqual([card()]);
    // 字体只接受预设字体：名字会写进 ASS 覆盖标签。
    const withFont = editor.save({ ...saved, graphics: [card({ font: 'KaiTi' })] });
    expect(editor.get(f.video.id).document.graphics?.[0].font).toBe('KaiTi');
    expect(() =>
      editor.save({ ...withFont, graphics: [card({ font: 'Arial}{\\b0' as never })] }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_GRAPHIC' }));
    // 自定义位置：中心按画面比例保存，超出 0–1 拒绝。
    const withCenter = editor.save({
      ...withFont,
      graphics: [card({ center: { x: 0.25, y: 0.7 } })],
    });
    expect(editor.get(f.video.id).document.graphics?.[0].center).toEqual({ x: 0.25, y: 0.7 });
    expect(() =>
      editor.save({ ...withCenter, graphics: [card({ center: { x: 1.2, y: 0.5 } })] }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_GRAPHIC' }));
    for (const bad of [
      card({ endUs: 100000 }),
      card({ template: 'banner' as never }),
      card({ lines: [{ id: 'l1', text: 'late', atUs: 600000 }] }),
      card({ lines: [] }),
    ])
      expect(() => editor.save({ ...withCenter, graphics: [bad] })).toThrow(
        expect.objectContaining({ code: 'INVALID_GRAPHIC' }),
      );
    editor.save({ ...withCenter, graphics: [] });
    expect('graphics' in editor.get(f.video.id).document).toBe(false);
  }));

test(
  '导出成片时把文字卡烧进画面：黄色圆角底只在图文时段出现',
  async () =>
    withContinuousFixture(async (f) => {
      await adoptedClipFixture(f);
      const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
      const saved = editor.save({ ...editor.get(f.video.id).document, graphics: [card()] });
      const rendered = editor.render({
        videoId: f.video.id,
        expectedRevision: saved.revision,
        purpose: 'export',
      });
      await expect
        .poll(() => editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)?.status, {
          timeout: 30000,
        })
        .toBe('succeeded');
      const output = f.assets.media.resolve(
        editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)!.fileId!,
      );
      // 素材是纯红、纯蓝画面；文字卡的黄底是画面里唯一的黄色。
      expect(await yellowPixels(output, f.root, 0.4)).toBeGreaterThan(20);
      expect(await yellowPixels(output, f.root, 0.8)).toBe(0);
    }),
  30000,
);

test('从剧本提取图文素材：每个标记一个素材，带出处提示，不放到时间轴上', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    f.db.put(
      'stage',
      randomUUID(),
      {
        videoId: f.video.id,
        stage: 'script',
        status: 'confirmed',
        dependencyIds: [],
        content: [
          '第 3 场　内景. 厨房 - 上午',
          'Max',
          "I didn't mean to!",
          "【词汇卡：I didn't mean to — Meaning: I did not do it on purpose】",
          '妈妈推门进来。',
          '【图文：角标｜LATER IN THIS EPISODE...】',
        ].join('\n'),
      },
      0,
      f.video.id,
    );
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const { assets } = editor.scriptGraphicAssets({ videoId: f.video.id });
    expect(assets).toHaveLength(2);
    expect(assets[0]).toMatchObject({
      origin: 'script',
      template: 'card',
      hint: "第 3 场 · I didn't mean to!",
      lines: [
        { text: "I didn't mean to", atUs: 0 },
        { text: 'Meaning: I did not do it on purpose', atUs: 1000000 },
      ],
    });
    expect(assets[1]).toMatchObject({ template: 'corner', hint: '第 3 场 · 妈妈推门进来。' });
    // 素材随工程保存，时间轴不变。
    const saved = editor.save({ ...editor.get(f.video.id).document, graphicLibrary: assets });
    expect(saved.graphicLibrary).toHaveLength(2);
    expect(saved.graphics).toBeUndefined();
  }));

test('图文轨数量与图片图文：轨道超出数量、图片缺文件时拒绝保存', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const document = editor.get(f.video.id).document;
    expect(() => editor.save({ ...document, graphics: [card({ track: 2 })] })).toThrow(
      expect.objectContaining({ code: 'INVALID_TRACK' }),
    );
    const saved = editor.save({
      ...document,
      graphicTrackCount: 2,
      graphics: [card({ track: 2 })],
    });
    expect(saved.graphicTrackCount).toBe(2);
    const missingImage = card({
      id: 'img',
      template: 'image',
      lines: [],
      image: { fileId: 'missing', width: 10, height: 10 },
    });
    expect(() => editor.save({ ...saved, graphics: [missingImage] })).toThrow();
  }));

test(
  '导出成片时叠加图片图文：在设定位置、只在图片时段出现，文字图文盖在上面',
  async () =>
    withContinuousFixture(async (f) => {
      await adoptedClipFixture(f);
      const logoPath = join(f.root, 'logo.png');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x00FF00:s=40x20',
        '-frames:v',
        '1',
        logoPath,
      ]);
      const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
      const image = await editor.importGraphicImage({ videoId: f.video.id, path: logoPath });
      expect(image).toMatchObject({ width: 40, height: 20, name: 'logo.png' });
      const saved = editor.save({
        ...editor.get(f.video.id).document,
        graphics: [
          {
            id: 'logo',
            template: 'image',
            lines: [],
            image,
            position: 'top-left',
            scale: 0.5,
            startUs: 0,
            endUs: 600000,
          },
        ],
      });
      const rendered = editor.render({
        videoId: f.video.id,
        expectedRevision: saved.revision,
        purpose: 'export',
      });
      await expect
        .poll(() => editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)?.status, {
          timeout: 30000,
        })
        .toBe('succeeded');
      const output = f.assets.media.resolve(
        editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)!.fileId!,
      );
      // 画面 160×90：图片宽 80（一半画面）、高 40，放在左上角边距 4 处；素材只有红、蓝。
      expect(await greenPixels(output, f.root, 0.3)).toBeGreaterThan(1500);
      expect(await greenPixels(output, f.root, 0.8)).toBe(0);
    }),
  30000,
);

async function greenPixels(path: string, directory: string, time: number) {
  const frame = join(directory, `image-${time}.rgb`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-ss',
    String(time),
    '-i',
    path,
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    frame,
  ]);
  const rgb = readFileSync(frame);
  let count = 0;
  for (let index = 0; index < rgb.length; index += 3)
    if (rgb[index] < 90 && rgb[index + 1] > 160 && rgb[index + 2] < 90) count++;
  return count;
}

test(
  '导出成片时文字卡背景按不透明度与画面混合',
  async () =>
    withContinuousFixture(async (f) => {
      await adoptedClipFixture(f);
      const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
      const saved = editor.save({
        ...editor.get(f.video.id).document,
        graphics: [card({ backgroundOpacity: 0.5 })],
      });
      const rendered = editor.render({
        videoId: f.video.id,
        expectedRevision: saved.revision,
        purpose: 'export',
      });
      await expect
        .poll(() => editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)?.status, {
          timeout: 30000,
        })
        .toBe('succeeded');
      const output = f.assets.media.resolve(
        editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)!.fileId!,
      );
      // 红色画面（255,0,0）上叠 50% 的黄底（255,225,77），色块里是两者的混合，约（255,112,38）。
      const frame = join(f.root, 'blend.rgb');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-ss',
        '0.2',
        '-i',
        output,
        '-frames:v',
        '1',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        frame,
      ]);
      const rgb = readFileSync(frame);
      let blended = 0;
      let solidYellow = 0;
      for (let index = 0; index < rgb.length; index += 3) {
        const [red, green, blue] = [rgb[index], rgb[index + 1], rgb[index + 2]];
        if (red > 220 && green > 80 && green < 150 && blue < 80) blended++;
        if (red > 220 && green > 200 && blue > 50 && blue < 110) solidYellow++;
      }
      expect(blended).toBeGreaterThan(20);
      expect(solidYellow).toBe(0);
    }),
  30000,
);

async function yellowPixels(path: string, directory: string, time: number) {
  const frame = join(directory, `graphic-${time}.rgb`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-ss',
    String(time),
    '-i',
    path,
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    frame,
  ]);
  const rgb = readFileSync(frame);
  let count = 0;
  for (let index = 0; index < rgb.length; index += 3)
    if (rgb[index] > 200 && rgb[index + 1] > 180 && rgb[index + 2] < 120) count++;
  return count;
}

test('手动添加的空音轨随工程保存；有片段的音轨不必记录，无效轨道名拒绝', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const document = editor.get(f.video.id).document;
    expect(document.audioTracks).toBeUndefined();
    const saved = editor.save({ ...document, audioTracks: ['sfx', 'sfx'] });
    expect(editor.get(f.video.id).document.audioTracks).toEqual(['sfx']);
    expect(() => editor.save({ ...saved, audioTracks: ['video2' as never] })).toThrow(
      expect.objectContaining({ code: 'INVALID_TRACK' }),
    );
    editor.save({ ...saved, audioTracks: [] });
    expect('audioTracks' in editor.get(f.video.id).document).toBe(false);
  }));
