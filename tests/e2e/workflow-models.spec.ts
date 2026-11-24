import { openWorkflowSection } from './helpers/workflow-editor';
import { expect, test } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { chooseCloudProvider } from './helpers/cloud';

test('从 ComfyUI 侧栏维护插件源，Colab 安装列表引用同一仓库', async () =>
  withContinuousFixture(async (fixture) => {
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '插件源', exact: true }).click();
      await page.getByRole('button', { name: '添加插件源' }).click();
      await page.getByLabel('GitHub 仓库地址').fill('https://github.com/fixture/example.git');
      await page.getByRole('button', { name: '保存插件源' }).click();
      const original = page.getByRole('group', { name: 'fixture/example', exact: true });
      await original.getByRole('button', { name: '编辑' }).click();
      await page.getByLabel('GitHub 仓库地址').fill('https://github.com/fixture/updated');
      await page.getByRole('button', { name: '保存插件源' }).click();
      await expect(original).toHaveCount(0);
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await chooseCloudProvider(page, 'Google Colab');
      const colab = page.getByRole('dialog', { name: 'Colab 设置' });
      await colab.getByRole('button', { name: '插件列表' }).click();
      await expect(
        colab.getByRole('group', { name: 'fixture/updated' }).getByRole('button', { name: '安装' }),
      ).toBeDisabled();
      await colab.getByRole('button', { name: '管理插件源' }).click();
      const updated = page.getByRole('group', { name: 'fixture/updated', exact: true });
      await updated.getByRole('button', { name: '移除' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '移除来源' }).click();
      await expect(updated).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));

test('未连接 Colab 时工作流可核对模型、补录到共享列表并保存手工调整', async () =>
  withContinuousFixture(async (fixture) => {
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '工作流', exact: true }).click();
      await page.getByRole('button', { name: '新增工作流', exact: true }).first().click();
      const navigation = page.getByRole('tablist', { name: '工作流编辑分类' });
      await expect(navigation).toHaveAttribute('aria-orientation', 'vertical');
      await expect(navigation.getByRole('tab')).toHaveText([
        '常规设置',
        '工作流',
        '依赖模型',
        '参数设置',
      ]);
      await expect(navigation.getByRole('tab', { selected: true })).toHaveText('常规设置');
      await page.getByLabel('工作流名称', { exact: true }).fill('模型目录验证');
      const known = 'minimax_h3_audio_vae_fp32.safetensors';
      const missing = 'project/extra.safetensors';
      await navigation.getByRole('tab', { name: '常规设置' }).focus();
      await page.keyboard.press('ArrowDown');
      await expect(navigation.getByRole('tab', { selected: true })).toHaveText('工作流');
      await page.getByLabel('工作流 API JSON').fill('{');
      await openWorkflowSection(page, '依赖模型');
      await page.getByRole('button', { name: '保存工作流', exact: true }).click();
      await expect(navigation.getByRole('tab', { selected: true })).toHaveText('工作流');
      await expect(page.getByLabel('工作流 API JSON')).toHaveValue('{');
      await page.getByLabel('工作流 API JSON').fill(
        JSON.stringify({
          output: { class_type: 'SaveVideo', inputs: { vae: ['vae', 0], lora: ['lora', 0] } },
          vae: { class_type: 'VAELoader', inputs: { vae_name: known } },
          lora: { class_type: 'LoraLoader', inputs: { lora_name: missing } },
        }),
      );
      await openWorkflowSection(page, '依赖模型');
      const section = page.getByRole('region', { name: '依赖模型' });
      await expect(section.getByRole('group', { name: known })).toContainText('已收录');
      const custom = section.getByRole('group', { name: missing });
      await expect(custom).toContainText('未收录');
      await custom.getByRole('button', { name: '补录地址' }).click();
      await page.getByLabel('HTTPS 下载地址').fill('https://example.org/model.safetensors');
      await page.getByRole('button', { name: '保存到模型列表' }).click();
      await expect(custom).toContainText('已收录');
      await section
        .getByRole('group', { name: known })
        .getByRole('button', { name: '移除' })
        .click();
      await section.getByRole('button', { name: '手动添加' }).click();
      await page.getByLabel('模型文件名').fill('custom.gguf');
      await page.getByRole('button', { name: '添加依赖', exact: true }).click();
      await openWorkflowSection(page, '常规设置');
      await expect(page.getByLabel('工作流名称', { exact: true })).toHaveValue('模型目录验证');
      await page.getByRole('button', { name: '保存工作流', exact: true }).click();
      await page
        .getByRole('region', { name: '工作流：模型目录验证' })
        .getByRole('button', { name: '编辑' })
        .click();
      await openWorkflowSection(page, '依赖模型');
      await expect(custom).toContainText('已收录');
      await expect(section.getByRole('group', { name: known })).toHaveCount(0);
      await expect(section.getByRole('group', { name: 'custom.gguf' })).toContainText('未收录');
      await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await chooseCloudProvider(page, 'Google Colab');
      const colab = page.getByRole('dialog', { name: 'Colab 设置' });
      await colab.getByRole('button', { name: '模型列表' }).click();
      const registered = colab.getByRole('group', { name: 'loras/' + missing });
      await expect(registered).toBeVisible();
      await expect(registered.getByRole('button', { name: '立即下载' })).toBeDisabled();
      await colab.getByRole('button', { name: '管理模型源' }).click();
      await expect(page.getByRole('tab', { name: '模型源' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(page.getByRole('group', { name: missing })).toContainText(
        'https://example.org/model.safetensors',
      );
      await page.getByRole('button', { name: '添加模型源' }).click();
      const form = page.getByRole('dialog', { name: '添加模型源' });
      await form.getByLabel('HTTPS 下载地址').fill('https://example.org/custom.gguf');
      await selectOption(form.getByLabel('模型分类'), { label: 'diffusion_models' });
      await form.getByRole('button', { name: '保存模型源' }).click();
      await expect(page.getByRole('group', { name: 'custom.gguf' })).toContainText(
        'diffusion_models',
      );
      await page.getByRole('tab', { name: '工作流', exact: true }).click();
      await page
        .getByRole('region', { name: '工作流：模型目录验证' })
        .getByRole('button', { name: '编辑' })
        .click();
      await openWorkflowSection(page, '依赖模型');
      await expect(section.getByRole('group', { name: 'custom.gguf' })).toContainText('已收录');
    } finally {
      await app.close();
    }
  }));
