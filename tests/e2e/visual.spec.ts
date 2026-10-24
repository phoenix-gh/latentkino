import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
test('confirmed layout remains readable with real reference assets at desktop and compact window sizes', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-visual-')),
    db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    as = new AssetService(db, join(data, 'media')),
    p = ps.create({ name: '森林奇遇' }),
    v = ps.createVideo({ projectId: p.id, title: '发光的门' });
  const refs = [];
  for (const [file, name, type] of [
    ['character', '小夏', 'character'],
    ['forest', '森林入口', 'scene'],
    ['door', '木门', 'prop'],
  ] as const) {
    const a = as.create({ projectId: p.id, type, name, description: '视觉验证素材' }),
      version = await as.addVersion(a.id, resolve(`tests/fixtures/visuals/${file}.png`));
    refs.push({ assetVersionId: version.id, role: type, slot: refs.length });
  }
  let first = ps.workspace(v.id).segments[0];
  db.put(
    'segment',
    first.id,
    { ...first, title: '发现木门', plannedSeconds: 8, references: refs },
    first.revision,
  );
  const second = ps.newSegment(
    v.id,
    1,
    '推门进入',
    9,
    '女孩站在长满青苔的木门前，轻轻推开门。\n温暖的金色光线洒在她的脸上，她停顿片刻，望向门后的森林。\n镜头从侧后方缓慢跟随，捕捉她由迟疑转为惊喜的表情。\n保持人物外观与参考素材一致，动作自然连贯。',
  );
  db.put(
    'segment',
    second.id,
    {
      ...second,
      references: refs,
      prompts: {
        zh: '身穿黄色雨衣的女孩缓缓推开长满青苔的古老木门，金色光线照亮她的脸。她好奇地望向森林，随后迈步进入。镜头从侧后方平稳跟随，动作连续自然。保持参考素材中的人物外观与场景风格一致，柔和电影光线、森林环境音与轻微木门声，营造神秘而温暖的氛围。',
        en: 'A young explorer in a yellow raincoat gently opens an ancient moss-covered wooden door. Golden light falls on her face as she steps into the forest. Slow tracking shot from behind and to the side, capturing her expression changing from hesitation to delight. Keep the character and environment consistent with the reference materials. Soft cinematic lighting, forest ambience and a gentle wooden creak create a mysterious and warm atmosphere.',
        submitLanguage: 'en',
        syncState: 'synced',
      },
    },
    second.revision,
  );
  const third = ps.newSegment(v.id, 2, '遇见小鹿', 9);
  db.put('segment', third.id, { ...third, references: refs }, third.revision);
  db.put(
    'stage',
    'plan',
    { videoId: v.id, stage: 'plan', content: [], status: 'pending_confirmation' },
    0,
    v.id,
  );
  db.put(
    'video',
    v.id,
    {
      ...v,
      stageStates: {
        brief: 'confirmed',
        script: 'confirmed',
        storyboard: 'confirmed',
        assets: 'confirmed',
        plan: 'pending_confirmation',
      },
    },
    v.revision,
  );
  ps.createVideo({ projectId: p.id, title: '林间来客' });
  ps.createVideo({ projectId: p.id, title: '月光湖畔' });
  db.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [process.env.MK_STUDIO_TEST_APP ?? '.'],
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1672, height: 941 });
    await page.getByRole('button', { name: '生成方案', exact: true }).click();
    await page.getByTestId('segment-cards').getByRole('button').nth(1).click();
    await expect(page.getByLabel('镜头描述', { exact: true })).toContainText('');
    await page.waitForTimeout(300);
    const assertFilled = async () => {
      const bounds = await page.locator('.editor-columns').evaluate((element) => {
        const outer = element.getBoundingClientRect();
        return [...element.querySelectorAll(':scope>.editor-panel')].map((panel) =>
          Math.abs(panel.getBoundingClientRect().bottom - outer.bottom),
        );
      });
      for (const gap of bounds) expect(gap).toBeLessThanOrEqual(2);
    };
    await assertFilled();
    mkdirSync('docs/verification/screenshots', { recursive: true });
    await page.screenshot({ path: 'docs/verification/screenshots/workbench-1672.png' });
    await page.getByRole('button', { name: '历史', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '生成历史' })).toBeVisible();
    await page.screenshot({ path: 'docs/verification/screenshots/history-1672.png' });
    await page.getByRole('button', { name: '关闭历史' }).click();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByLabel('最终提示词 · 中文')).toBeVisible();
    await assertFilled();
    await page.screenshot({ path: 'docs/verification/screenshots/workbench-1280.png' });
    await page.setViewportSize({ width: 1672, height: 1000 });
    await page.getByLabel('当前段生成类型').selectOption('I2VA');
    await assertFilled();
    await page.getByRole('button', { name: '查看提示词警示' }).hover();
    await expect(page.getByRole('tooltip')).toBeVisible();
    await page.screenshot({ path: 'docs/verification/screenshots/prompt-warning-popover.png' });
    await expect(page.getByRole('button', { name: 'Log', exact: true })).toHaveCount(0);
  } finally {
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1;
      })
      .catch(() => {});
    await app.close();
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
