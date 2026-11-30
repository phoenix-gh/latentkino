/**
 * Reference 段落提交：角色默认音色写入任务快照，处理任务时按快照上传参考音频，
 * 并填入工作流的 ref_audios 列表；工作流不接收音频时不上传。
 */
import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { setupReferenceSegment, withComfy } from '../helpers/reference-segment';
import { HistoryService } from '../../src/features/history/service';
import type { Asset, AssetVersion, Job } from '../../src/shared/domain';

test('Reference 段落提交上传角色音色并写入快照', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl, record) => {
      const setup = await setupReferenceSegment(f, baseUrl, true);
      try {
        const job = setup.enqueue();

        expect(job.snapshot.voices).toEqual([
          expect.objectContaining({
            speakerAssetId: setup.character.id,
            voiceVersionId: setup.firstVoiceVersion.id,
            speaker: 'S1',
            audioNumber: 1,
          }),
        ]);
        await setup.jobs.tick();
        expect(record.uploads).toEqual([
          expect.stringMatching(/\.png$/),
          `${setup.firstVoiceVersion.fileId}.wav`,
        ]);
        const submitted = record.prompts[0];
        const audioSlot = submitted['2'].inputs['ref_audios.ref_audio_0'] as [string, number];
        expect(submitted[audioSlot[0]].inputs.audio).toBe(`${setup.firstVoiceVersion.fileId}.wav`);
      } finally {
        setup.jobs.stop();
      }
    }),
  ));

test('工作流无音频绑定时不上传不报错', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl, record) => {
      const setup = await setupReferenceSegment(f, baseUrl, false);
      try {
        const job = setup.enqueue();

        expect(job.snapshot.voices).toBeUndefined();
        await setup.jobs.tick();
        expect(record.uploads).toHaveLength(1);
        expect(record.prompts).toHaveLength(1);
      } finally {
        setup.jobs.stop();
      }
    }),
  ));

test('提交后更换音色版本，处理任务仍上传快照中的音色', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl, record) => {
      const setup = await setupReferenceSegment(f, baseUrl, true);
      try {
        setup.enqueue();
        const second = await setup.voices.importVoice({
          assetId: setup.voice.id,
          path: setup.tone,
          startSeconds: 1,
          endSeconds: 4,
        });
        setup.voices.adoptVoice({
          assetId: setup.voice.id,
          versionId: second.id,
          expectedRevision: f.db.require<Asset>('asset', setup.voice.id).revision,
        });

        await setup.jobs.tick();

        expect(record.uploads).toContain(`${setup.firstVoiceVersion.fileId}.wav`);
        expect(record.uploads).not.toContain(`${second.fileId}.wav`);
      } finally {
        setup.jobs.stop();
      }
    }),
  ));

test('音色文件缺失时阻止提交并指明角色', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl) => {
      const setup = await setupReferenceSegment(f, baseUrl, true);
      try {
        const version = f.db.require<AssetVersion>('asset_version', setup.firstVoiceVersion.id);
        unlinkSync(f.assets.media.resolve(version.fileId));

        expect(() => setup.enqueue()).toThrow(
          expect.objectContaining({
            code: 'MISSING_INPUT',
            message: expect.stringContaining('小明'),
          }),
        );
      } finally {
        setup.jobs.stop();
      }
    }),
  ));

test('恢复历史参数时按快照恢复音色，并记录当时的音色签名', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl) => {
      const setup = await setupReferenceSegment(f, baseUrl, true);
      try {
        const job = setup.enqueue();
        const result = f.db.put('result', randomUUID(), {
          jobId: job.id,
          videoId: f.video.id,
          segmentId: job.segmentId,
          projectId: f.project.id,
          fileId: setup.firstVoiceVersion.fileId,
        }).data as { id: string };
        const otherVoice = f.assets.create({
          projectId: f.project.id,
          type: 'voice',
          name: '另一个声音',
        });
        await setup.voices.importVoice({
          assetId: otherVoice.id,
          path: setup.tone,
          startSeconds: 0,
          endSeconds: 3,
        });
        f.assets.setDefaultVoice({
          assetId: setup.character.id,
          expectedRevision: f.db.require<Asset>('asset', setup.character.id).revision,
          voiceAssetId: otherVoice.id,
        });

        const restored = new HistoryService(f.db, f.projects).restore({
          videoId: f.video.id,
          resultId: result.id,
        });

        expect(restored.voiceOverrides).toEqual({ [setup.character.id]: setup.voice.id });
        expect(restored.promptsVoiceSignature).toBe(
          `${setup.character.id}:${setup.firstVoiceVersion.id}`,
        );
      } finally {
        setup.jobs.stop();
      }
    }),
  ));
