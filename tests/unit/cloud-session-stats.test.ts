import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/storage/database';
import {
  computeSessionCost,
  formatSessionCost,
  formatSessionDuration,
  formatVideoSeconds,
} from '../../src/shared/cloud-sessions';
import {
  listCloudSessions,
  recordCloudSessionEnd,
  recordCloudSessionStart,
} from '../../src/features/cloud/session-tracker';
import { cloudKey } from '../../src/features/cloud/types';

function withTempDb(run: (db: ReturnType<typeof openDatabase>) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cloud-sessions-'));
  const db = openDatabase(join(dir, 'studio.sqlite'));
  try {
    run(db);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('cloud session stats', () => {
  it('computes cost and formats duration, cost, and video seconds', () => {
    expect(computeSessionCost(3_600_000, 2.5)).toBe(2.5);
    expect(computeSessionCost(1_800_000, 3)).toBe(1.5);
    expect(computeSessionCost(1_800_000, undefined)).toBeUndefined();
    expect(formatSessionDuration(45_000)).toBe('45 秒');
    expect(formatSessionDuration(125_000)).toBe('2 分 5 秒');
    expect(formatSessionDuration(5_400_000)).toBe('1 小时 30 分');
    expect(formatSessionCost(2.5, 'CNY')).toBe('¥2.50');
    expect(formatSessionCost(12.345, 'credits')).toBe('12.35 积分');
    expect(formatVideoSeconds(15)).toBe('15 秒');
    expect(formatVideoSeconds(12.34)).toBe('12.3 秒');
  });

  it('tracks xiangong boot-to-shutdown duration, cost, and completed video output', () => {
    withTempDb((db) => {
      const binding = {
        provider: 'xiangong' as const,
        accountId: 'acc-1',
        instanceId: 'inst-1',
        autoShutdown: false,
      };
      const targetKey = cloudKey(binding);
      const serviceId = 'svc-xiangong-1';
      db.put('comfy_service', serviceId, {
        name: 'Xiangong 4090',
        baseUrl: 'http://127.0.0.1:8188',
        headers: [],
        enabled: true,
        cloud: binding,
      });

      const nowMs = Date.now();
      const startIso = new Date(nowMs - 3_590_000).toISOString();
      const liveNowMs = Date.parse(startIso) + 3_600_000;
      const endIso = new Date(Date.parse(startIso) + 5_400_000).toISOString();
      recordCloudSessionStart(db, {
        provider: 'xiangong',
        targetKey,
        instanceId: 'inst-1',
        serviceId,
        label: 'RTX 4090',
        unitPricePerHour: 2.4,
        priceUnit: 'CNY',
        startedAt: startIso,
      });

      // 会话期间完成的视频任务（有真实媒体时长）
      db.put('result', 'res-video-1', {
        jobId: 'job-video-1',
        projectId: 'p1',
        fileId: 'f1',
        info: {
          width: 1280,
          height: 720,
          durationSeconds: 5.5,
          fps: 24,
          videoCodec: 'h264',
          hasAudio: true,
        },
      });
      db.put('job', 'job-video-1', {
        projectId: 'p1',
        status: 'succeeded',
        correlationId: 'c1',
        sourceRevision: 1,
        resultIds: ['res-video-1'],
        snapshot: {
          serviceId,
          execution: {
            provider: 'xiangong',
            serviceName: 'Xiangong 4090',
            baseUrl: 'http://127.0.0.1:8188',
            instanceId: 'inst-1',
          },
          workflow: { outputType: 'video' } as any,
          videoSpec: { width: 1280, height: 720, fps: 24, aspectRatio: '16:9' },
          prompt: '',
          prompts: { zh: '', en: '' },
          description: '',
          references: [],
          plannedSeconds: 5,
          seed: 1,
        },
      });

      // 会话期间完成的图片任务（不应计入完成视频）
      db.put('job', 'job-image-1', {
        projectId: 'p1',
        status: 'succeeded',
        correlationId: 'c2',
        sourceRevision: 1,
        resultIds: [],
        snapshot: {
          serviceId,
          workflow: { outputType: 'image' } as any,
          videoSpec: { width: 1280, height: 720, fps: 24, aspectRatio: '16:9' },
          prompt: '',
          prompts: { zh: '', en: '' },
          description: '',
          references: [],
          plannedSeconds: 0,
          seed: 2,
        },
      });

      // 运行中实时汇总（距离开始正好 1 小时）
      const live = listCloudSessions(db, { provider: 'xiangong', targetKey }, liveNowMs);
      expect(live).toHaveLength(1);
      expect(live[0].active).toBe(true);
      expect(live[0].durationMs).toBe(3_600_000);
      expect(live[0].estimatedCost).toBe(2.4);
      expect(live[0].completedVideos).toBe(1);
      expect(live[0].totalVideoSeconds).toBe(5.5);

      // 关机固化（总计 1.5 小时）
      const closed = recordCloudSessionEnd(db, targetKey, { endedAt: endIso });
      expect(closed).toHaveLength(1);
      expect(closed[0].durationMs).toBe(5_400_000);
      expect(closed[0].estimatedCost).toBe(3.6);
      expect(closed[0].completedVideos).toBe(1);
      expect(closed[0].totalVideoSeconds).toBe(5.5);
    });
  });

  it('tracks colab sessions with hourly credits and matches jobs by colabRuntimeId', () => {
    withTempDb((db) => {
      const startIso = '2026-11-27T03:00:00.000Z';
      const endIso = '2026-11-27T03:30:00.000Z';
      recordCloudSessionStart(db, {
        provider: 'colab',
        targetKey: 'colab',
        instanceId: 'mk-video-studio-a100-1234',
        label: 'A100 · 默认规格',
        unitPricePerHour: 13.08,
        priceUnit: 'credits',
        startedAt: startIso,
      });

      db.put('result', 'res-colab-1', {
        jobId: 'job-colab-1',
        projectId: 'p1',
        fileId: 'f2',
        info: {
          width: 1280,
          height: 720,
          durationSeconds: 8,
          fps: 24,
          videoCodec: 'h264',
          hasAudio: false,
        },
      });
      db.put('job', 'job-colab-1', {
        projectId: 'p1',
        status: 'succeeded',
        colabRuntimeId: 'mk-video-studio-a100-1234',
        correlationId: 'c3',
        sourceRevision: 1,
        resultIds: ['res-colab-1'],
        snapshot: {
          execution: {
            provider: 'colab',
            serviceName: 'Google Colab',
            baseUrl: '',
          },
          workflow: { outputType: 'video' } as any,
          videoSpec: { width: 1280, height: 720, fps: 24, aspectRatio: '16:9' },
          prompt: '',
          prompts: { zh: '', en: '' },
          description: '',
          references: [],
          plannedSeconds: 8,
          seed: 3,
        },
      });

      const closed = recordCloudSessionEnd(db, 'colab', { endedAt: endIso });
      expect(closed).toHaveLength(1);
      expect(closed[0].durationMs).toBe(1_800_000);
      expect(closed[0].estimatedCost).toBe(6.54);
      expect(closed[0].priceUnit).toBe('credits');
      expect(closed[0].completedVideos).toBe(1);
      expect(closed[0].totalVideoSeconds).toBe(8);
    });
  });
});
