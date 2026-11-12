/**
 * Reference 分镜段：角色设置了默认音色时，中栏角色素材卡片显示音色喇叭，
 * 可以本段不带音色，再恢复为角色默认。
 */
import { test, expect } from '@playwright/test';
import { join, resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { AuthoringService } from '../../src/features/authoring/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import { VoiceAssetService } from '../../src/features/assets/voice-service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';

test('Reference 段落的角色素材卡片显示音色喇叭，可改为不带入再恢复默认', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const old = fixture.projects.workspace(fixture.video.id).video;
    fixture.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
    const character = fixture.assets.create({
      projectId: fixture.project.id,
      name: '小明',
      type: 'character',
    });
    const image = await fixture.assets.addVersion(
      character.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const tone = join(fixture.root, 'tone.wav');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=6',
      tone,
    ]);
    const voice = fixture.assets.create({
      projectId: fixture.project.id,
      name: '小明的声音',
      type: 'voice',
    });
    await new VoiceAssetService(fixture.db, fixture.assets).importVoice({
      assetId: voice.id,
      path: tone,
      startSeconds: 0,
      endSeconds: 5,
    });
    const latestCharacter = fixture.db.require<{ revision: number }>('asset', character.id);
    fixture.assets.setDefaultVoice({
      assetId: character.id,
      expectedRevision: latestCharacter.revision,
      voiceAssetId: voice.id,
    });
    new AuthoringService(fixture.db, fixture.projects, {} as never, {} as never).save({
      videoId: fixture.video.id,
      stage: 'storyboard',
      content: [
        {
          title: '问候',
          description: `@[小明](${image.id})打招呼`,
          seconds: 5,
          shots: [{ start: 0, end: 5, text: `@[小明](${image.id})说你好` }],
          assetNames: ['小明'],
          referenceVersionIds: [image.id],
        },
      ],
    });
    // 先同步出分镜段，再改为参考素材生成并重新同步视频段落。
    const storyboard = new StoryboardService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      {} as never,
      {} as never,
      {} as never,
    );
    storyboard.get({ videoId: fixture.video.id });
    for (const shot of fixture.db.list<{ id: string; revision: number }>('board_shot'))
      fixture.db.put(
        'board_shot',
        shot.id,
        { ...shot, generationMode: 'Reference' },
        shot.revision,
      );
    storyboard.get({ videoId: fixture.video.id });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '视频创作', exact: true }).click();
      // 音色显示在中栏角色素材卡片的喇叭上，状态写在按钮名称里。
      const badge = page.getByRole('button', { name: /^音色 小明：/ });
      await expect(badge).toHaveAccessibleName('音色 小明：小明的声音 · S1 · 角色默认');

      await badge.click();
      await page.getByRole('menuitem', { name: '本段不带音色', exact: true }).click();
      await expect(badge).toHaveAccessibleName(/本段不带音色/);

      await badge.click();
      await page.getByRole('menuitem', { name: '恢复角色默认', exact: true }).click();
      await expect(badge).toHaveAccessibleName('音色 小明：小明的声音 · S1 · 角色默认');
    } finally {
      await app.close();
    }
  }));
