import { test, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { AuthoringService } from '../../src/features/authoring/service';
import { AssetService } from '../../src/features/assets/service';
import { StudioError } from '../../src/shared/domain';
import { createTextProgress } from '../../src/features/authoring/text-progress';

/** 一个已填创意、已有旧脚本的视频，模型调用由 generate 模拟。 */
async function withScriptVideo(
  generate: (...args: any[]) => Promise<string>,
  run: (input: { author: AuthoringService; videoId: string; db: any }) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), 'mk-script-stream-'));
  const db = openDatabase(join(root, 'db.sqlite'));
  try {
    const projects = new ProjectService(db);
    const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
    settings.saveProvider({
      name: 'mock',
      baseUrl: 'http://localhost/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 1000 }],
    });
    const project = projects.create({ name: 'P' });
    const video = projects.createVideo({ projectId: project.id, title: 'V', brief: '做蛋糕' });
    const author = new AuthoringService(db, projects, settings, { generate } as any);
    author.save({ videoId: video.id, stage: 'script', content: '旧脚本' });
    await run({ author, videoId: video.id, db });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test('生成脚本时把模型的流式文字交给进度回调，完成后保存完整脚本', () =>
  withScriptVideo(
    vi.fn(async (_provider, _model, _messages, _context, options) => {
      options?.onText?.('第一幕');
      options?.onText?.('第一幕\n第二幕');
      return '第一幕\n第二幕';
    }),
    async ({ author, videoId }) => {
      const progress: string[] = [];
      const saved = await author.generate(
        { videoId, stage: 'script' },
        { onText: (text) => progress.push(text) },
      );
      expect(progress).toEqual(['第一幕', '第一幕\n第二幕']);
      expect(saved.content).toBe('第一幕\n第二幕');
    },
  ));

test('写脚本时已有素材只带名称和类型，角色另带角色特点；不带 id、简述和范围', () =>
  withScriptVideo(
    vi.fn(async () => ''),
    async ({ author, videoId, db }) => {
      const video = db.require('video', videoId);
      const assets = new AssetService(db, '');
      const sam = assets.create({
        projectId: video.projectId,
        type: 'character',
        name: 'Sam',
        brief: '戴圆框眼镜的爸爸',
      });
      assets.updateTraits({
        assetId: sam.id,
        expectedRevision: sam.revision,
        traits: '性格：耐心',
      });
      assets.create({
        projectId: video.projectId,
        type: 'scene',
        name: '厨房',
        description: '明亮的家庭厨房',
      });
      const currentValues: Record<string, unknown> = author.templateContext({
        videoId,
        operation: 'script',
      }).currentValues;
      const expected = [
        { name: 'Sam', type: 'character', traits: '性格：耐心' },
        { name: '厨房', type: 'scene' },
      ];
      expect(JSON.parse(String(currentValues.assets))).toEqual(expected);
      expect(JSON.parse(String(currentValues.context_json)).assets).toEqual(expected);
    },
  ));

test('生成中途取消时不保存半截内容，脚本保持原样', () =>
  withScriptVideo(
    vi.fn(async (_provider, _model, _messages, _context, options) => {
      options?.onText?.('写到一半');
      throw new StudioError('LLM_CANCELLED', '已取消编写。');
    }),
    async ({ author, videoId }) => {
      await expect(
        author.generate({ videoId, stage: 'script' }, { onText: () => {} }),
      ).rejects.toMatchObject({ code: 'LLM_CANCELLED' });
      expect(author.latest(videoId, 'script')?.content).toBe('旧脚本');
    },
  ));

test('进度推送只发新增的文字：间隔内的多次更新合并成一段，结束时补发剩下的部分', () => {
  vi.useFakeTimers();
  try {
    const sent: string[] = [];
    const progress = createTextProgress((delta) => sent.push(delta), 50);
    progress.push('a');
    progress.push('ab');
    progress.push('abc');
    expect(sent).toEqual(['a']);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['a', 'bc']);
    progress.push('abcd');
    progress.flush();
    expect(sent).toEqual(['a', 'bc', 'd']);
    expect(sent.join('')).toBe('abcd');
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['a', 'bc', 'd']);
    // 取消后丢弃还没发出的内容。
    const stopped: string[] = [];
    const cancelled = createTextProgress((delta) => stopped.push(delta), 50);
    cancelled.push('x');
    cancelled.push('xy');
    cancelled.stop();
    cancelled.push('xyz');
    vi.advanceTimersByTime(500);
    expect(stopped).toEqual(['x']);
  } finally {
    vi.useRealTimers();
  }
});
