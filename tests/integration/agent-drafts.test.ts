import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { AssetService } from '../../src/features/assets/service';
import { AgentDraftService } from '../../src/features/agent/draft-service';
import type { ToolMedia } from '../../src/features/h3-tool/types';

const cleanup: (() => void)[] = [];

afterEach(() => {
  cleanup.splice(0).forEach((action) => action());
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mk-agent-drafts-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  const assets = new AssetService(db, join(root, 'media'));
  const events: unknown[] = [];
  const service = new AgentDraftService(db, (event) => events.push(event));
  cleanup.push(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  async function importMedia(name: string, kind: ToolMedia['kind']): Promise<ToolMedia> {
    const path = join(root, name);
    writeFileSync(path, 'fixture media');
    const file = await assets.media.importFile(path);
    return { fileId: file.id, name, kind };
  }
  return { service, events, importMedia };
}

test('image drafts are stored once, announced to the page and removed when taken', async () => {
  const { service, events, importMedia } = fixture();
  const reference = await importMedia('角色.png', 'image');
  const result = service.apply({
    kind: 'image',
    draft: { prompt: '雨夜霓虹街头的女主角', aspectRatio: '9:16', references: [reference] },
  });
  expect(result).toEqual({ kind: 'image', fields: ['prompt', 'aspectRatio', 'references'] });
  expect(events).toEqual([{ type: 'agent.draft', payload: { kind: 'image' } }]);
  expect(service.take({ kind: 'video' })).toBeNull();
  expect(service.take({ kind: 'image' })).toMatchObject({
    kind: 'image',
    draft: { prompt: '雨夜霓虹街头的女主角', aspectRatio: '9:16', references: [reference] },
  });
  expect(service.take({ kind: 'image' })).toBeNull();
});

test('video drafts convert reference tags and use the last shot as the duration', async () => {
  const { service, importMedia } = fixture();
  const firstFrame = await importMedia('首帧.png', 'image');
  const prop = await importMedia('道具.png', 'image');
  service.apply({
    kind: 'video',
    draft: {
      mode: 'FL2VA',
      prompt: '从 <Picture 1> 开始，女主回头',
      firstFrame,
      shots: [
        { start: 0, end: 2, text: '女主回头' },
        { start: 2, end: 6, text: '镜头推近 <Picture 1>' },
      ],
    },
  });
  const stored = service.take({ kind: 'video' });
  expect(stored?.kind).toBe('video');
  const draft = stored!.draft as { prompt: string; seconds: number; shots: { text: string }[] };
  // 缺少尾帧时允许推送，由用户在界面补齐。
  expect(draft.prompt).toContain(`(${firstFrame.fileId})`);
  expect(draft.seconds).toBe(6);
  expect(draft.shots[1].text).toContain(`(${firstFrame.fileId})`);

  // 参考模式按 references 的顺序编号；首尾帧模式不使用参考图，引用参考图会报错。
  service.apply({
    kind: 'video',
    draft: { mode: 'Reference', prompt: '女主拿起 <Picture 1>', references: [prop] },
  });
  const referenceDraft = service.take({ kind: 'video' })!.draft as { prompt: string };
  expect(referenceDraft.prompt).toContain(`(${prop.fileId})`);
  expect(() =>
    service.apply({
      kind: 'video',
      draft: { mode: 'FL2VA', prompt: '<Picture 2>', firstFrame, references: [prop] },
    }),
  ).toThrow('未提供的素材');
});

test('rejects unknown media, mismatched kinds, missing tags and invalid timelines', async () => {
  const { service, importMedia } = fixture();
  const audio = await importMedia('旁白.wav', 'audio');
  expect(() =>
    service.apply({
      kind: 'image',
      draft: {
        prompt: '海边',
        references: [{ fileId: randomUUID(), name: '不存在', kind: 'image' }],
      },
    }),
  ).toThrow('不存在');
  expect(() =>
    service.apply({ kind: 'image', draft: { prompt: '海边', references: [audio] } }),
  ).toThrow('类型');
  expect(() =>
    service.apply({ kind: 'video', draft: { mode: 'T2VA', prompt: '参考 <Picture 1>' } }),
  ).toThrow();
  expect(() =>
    service.apply({
      kind: 'video',
      draft: {
        mode: 'T2VA',
        prompt: '海边奔跑',
        shots: [
          { start: 0, end: 2, text: '起跑' },
          { start: 3, end: 5, text: '冲线' },
        ],
      },
    }),
  ).toThrow();
  expect(() =>
    service.apply({ kind: 'video', draft: { mode: 'T2VA', prompt: '海边', seconds: 30 } }),
  ).toThrow();
});
