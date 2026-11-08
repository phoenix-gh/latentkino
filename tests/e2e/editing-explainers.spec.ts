import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { StoryboardService, type BRollDraft } from '../../src/features/storyboard/service';
import type { Segment, Video } from '../../src/shared/domain';
import { launchDesktop } from './helpers/desktop';

const SCRIPT = [
  'Max',
  "I didn't mean to!",
  "【B-roll】讲解：I didn't mean to",
  '【图文：角标｜第 3 集】',
].join('\n');

const EXPLAINER: BRollDraft = {
  marker: {
    index: 0,
    kind: '讲解',
    design: "I didn't mean to",
    key: "讲解：I didn't mean to",
    sourceLine: "I didn't mean to!",
  },
  title: "讲解 · I didn't mean to",
  description: '讲解',
  shots: [{ start: 0, end: 4, text: 'Max 说："It means: I did not do it on purpose."' }],
  seconds: 4,
  ambience: '',
  assetNames: [],
  graphic: { template: 'card', lines: ["I didn't mean to", 'Meaning: I did not do it on purpose'] },
};

test('按标注插入：V1 只铺主线，插入后讲解段位于原句说完处', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const video = f.db.require<Video>('video', f.video.id);
    f.db.put('video', video.id, { ...video, productionMode: 'storyboard' }, video.revision);
    f.db.put(
      'stage',
      randomUUID(),
      {
        videoId: video.id,
        stage: 'script',
        content: SCRIPT,
        status: 'confirmed',
        dependencyIds: [],
      },
      0,
      video.id,
    );
    f.db.put(
      'stage',
      randomUUID(),
      {
        videoId: video.id,
        stage: 'storyboard',
        content: [
          {
            title: '开场',
            description: '打翻牛奶',
            seconds: 1,
            ambience: '',
            shots: [
              { start: 0, end: 0.5, text: '近景，Max（男童声）说："Oops! I didn\'t mean to!"' },
              { start: 0.5, end: 1, text: 'Mia 叹气' },
            ],
          },
        ],
        status: 'pending_confirmation',
        dependencyIds: [],
      },
      0,
      video.id,
    );
    const board = new StoryboardService(
      f.db,
      f.projects,
      f.assets,
      {} as any,
      {} as any,
      {} as any,
    );
    board.get({ videoId: video.id });
    board.applyBRoll({
      videoId: video.id,
      drafts: [EXPLAINER],
      markerKeys: [EXPLAINER.marker.key],
    });
    for (const segment of f.projects.workspace(video.id).segments) {
      const path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true });
      const adopted = await seedResult(f, segment.id, path);
      const current = f.db.require<Segment>('segment', segment.id);
      f.db.put(
        'segment',
        segment.id,
        {
          ...current,
          adoptedResultId: adopted.id,
          adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
          continuityState: 'confirmed',
        },
        current.revision,
      );
    }

    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const videoClips = page.locator('.edit-timeline-clip.video');
      await expect(videoClips).toHaveCount(1);
      await expect(page.locator('.edit-source-roll')).toHaveText('B-roll');

      await page.getByRole('button', { name: '按标注插入', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '插入', exact: true })
        .click();
      await expect(page.getByText('已插入 1 段')).toBeVisible();
      await expect(videoClips).toHaveCount(3);
      await expect(videoClips.nth(1)).toHaveAttribute('aria-label', /讲解/);
      await expect(page.locator('.workbench-heading')).toContainText('有未保存修改');

      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(videoClips).toHaveCount(1);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
