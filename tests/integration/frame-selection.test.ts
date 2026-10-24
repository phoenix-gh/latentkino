import { test, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { FrameService } from '../../src/features/media/frame-service';
import { resolveToolPath } from '../../src/features/media/process';
for (const kind of ['cfr', 'vfr', 'offset'] as const)
  test(`accurate ${kind} frame extraction and boundary provenance`, async () =>
    withContinuousFixture(async (f) => {
      const segment = f.projects.workspace(f.video.id).segments[0],
        path = await createFrameFixture({ directory: f.root, kind, audio: false }),
        result = await seedResult(f, segment.id, path),
        frames = new FrameService(f.db, f.assets);
      const page = await frames.page({ videoId: f.video.id, resultId: result.id, aroundIndex: 0 });
      expect(page.points[0].ptsUs).toBe(0);
      expect(page.total).toBeGreaterThan(12);
      if (kind === 'offset')
        expect((await frames.index(f.video.id, result.id)).originUs).toBeGreaterThanOrEqual(2e6);
      const [a, b] = await Promise.all([
        frames.extract({ videoId: f.video.id, resultId: result.id, index: 5 }),
        frames.extract({ videoId: f.video.id, resultId: result.id, index: 5 }),
      ]);
      expect(a.version.id).toBe(b.version.id);
      expect(a.point.index).toBe(5);
      const pixel = execFileSync(
        resolveToolPath('ffmpeg'),
        [
          '-v',
          'error',
          '-i',
          f.assets.media.resolve(a.version.fileId),
          '-vf',
          'scale=1:1',
          '-frames:v',
          '1',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgb24',
          'pipe:1',
        ],
        { windowsHide: true },
      );
      expect(pixel[0]).toBeGreaterThan(pixel[2] + 80);
      const last = await frames.extract({
        videoId: f.video.id,
        resultId: result.id,
        index: page.total - 1,
      });
      expect(last.point.endUs).toBeGreaterThan(last.point.ptsUs);
      await expect(
        frames.extract({ videoId: f.video.id, resultId: result.id, index: page.total }),
      ).rejects.toThrow();
      await expect(frames.page({ videoId: 'wrong', resultId: result.id })).rejects.toThrow();
    }));
