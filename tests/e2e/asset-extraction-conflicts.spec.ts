import { test, expect } from '@playwright/test';
import { withContinuousFixture, createFrameFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { continuousServer } from './helpers/continuous-server';
import { launchDesktop } from './helpers/desktop';
import { resolve } from 'node:path';

test('extracted same-name assets can skip, overwrite, or generate a new image version', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(150000);
    const old = f.projects.workspace(f.video.id).video;
    f.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
    const server = await continuousServer(
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const settings = new SettingsService(f.db, f.assets.media.root, {
      get: () => '',
      set: () => {},
    });
    settings.saveProvider({
      name: 'Mock',
      baseUrl: server.url + '/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 10000 }],
    });
    const comfy = settings.saveComfyService({
        name: 'Mock',
        baseUrl: server.url,
        headers: [],
        enabled: true,
      }),
      workflow = new WorkflowService(f.db).save({
        name: 'Images',
        serviceId: comfy.id,
        outputType: 'image',
        template: { '1': { class_type: 'SaveImage', inputs: { prompt: '' } } },
        mappings: [{ source: 'prompt', nodeId: '1', input: 'prompt', required: true }],
        outputNodes: ['1'],
        maxReferences: 0,
      });
    f.projects.save({ ...f.project, imageWorkflowId: workflow.id });
    new AuthoringService(f.db, f.projects, settings, {} as any).save({
      videoId: f.video.id,
      stage: 'script',
      content: '林间女孩走进森林。',
    });
    const asset = f.assets.create({
        projectId: f.project.id,
        videoId: f.video.id,
        type: 'character',
        name: '林间女孩',
        description: '旧外观',
        prompt: 'Old portrait',
      }),
      v = await f.assets.addVersion(asset.id, resolve('tests/fixtures/visuals/forest.png'));
    f.assets.save({ ...asset, adoptedVersionId: v.id });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow(),
        errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.evaluate(() => {
        window.confirm = () => true;
      });
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      for (const [i, choice] of ['放弃覆盖', '覆盖', '作为新版本'].entries()) {
        await page.getByRole('button', { name: '从脚本提取', exact: true }).click();
        await expect(page.getByLabel('条目 1 名称')).toHaveValue('林间女孩');
        if (i === 2)
          await page
            .locator('.ea-suggestion')
            .getByLabel('图片提示词', { exact: true })
            .fill('A girl wearing a new green raincoat');
        await page.getByRole('button', { name: '确认素材清单', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '处理同名资产', exact: true });
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByRole('button', { name: '应用选择并确认', exact: true }),
        ).toBeDisabled();
        await dialog.getByRole('button', { name: new RegExp('^' + choice + ' ') }).click();
        if (i === 2) {
          await page.screenshot({ path: '.cache/asset-conflicts-light.png' });
        }
        await dialog.getByRole('button', { name: '应用选择并确认', exact: true }).click();
        await expect(dialog).toHaveCount(0);
        const state = await page.evaluate(async (id) => {
          const r = await window.studio.videos.get({ videoId: id });
          if (!r.ok) throw Error(r.error.message);
          return r.value;
        }, f.video.id);
        const current = state.assets.filter((a) => a.name === '林间女孩');
        expect(current).toHaveLength(1);
        expect(current[0].id).toBe(asset.id);
        expect(current[0].adoptedVersionId).toBe(v.id);
        expect(current[0].prompt).toBe(
          i === 0
            ? 'Old portrait'
            : i === 1
              ? 'A girl in a yellow raincoat'
              : 'A girl wearing a new green raincoat',
        );
        if (i < 2) expect(state.jobs.filter((j) => j.assetId === asset.id)).toHaveLength(0);
      }
      await page.locator('.ea-card').filter({ hasText: '林间女孩' }).click();
      await expect(page.getByRole('button', { name: '预览版本 2', exact: true })).toBeVisible({
        timeout: 30000,
      });
      await page.getByRole('button', { name: '预览版本 2', exact: true }).click();
      await page.getByRole('button', { name: '采用此版本', exact: true }).click();
      await expect(
        page.getByRole('button', { name: '预览版本 2，已采用', exact: true }),
      ).toBeVisible();
      expect(server.submissions).toHaveLength(1);
      expect(server.submissions[0].inputs.prompt).toBe('A girl wearing a new green raincoat');
      expect(errors).toEqual([]);
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
      await server.close();
    }
  }));
