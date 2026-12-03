import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { chooseCloudProvider } from './helpers/cloud';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelDownloadJob } from '../../src/shared/colab-library';

test('模型立即下载可在已有任务时排队、取消并重新下载', async () =>
  withContinuousFixture(async (fixture) => {
    const desktop = await launchDesktop(fixture.root);
    try {
      await desktop.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        const active: ModelDownloadJob = {
          kind: 'downloadModel',
          id: 'first',
          category: 'vae',
          name: 'minimax_h3_video_vae_int8_convrot.safetensors',
          status: 'running',
        };
        let next: ModelDownloadJob | undefined;
        let finishWaiting: (() => void) | undefined;
        ipcMain.once('fixture:download-completed', () => {
          active.status = 'done';
        });
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', async (event, method, input) => {
          if (!method.startsWith('cloud.colab')) return original(event, method, input);
          if (method === 'cloud.colabSpecs') return { ok: true, value: [] };
          if (method === 'cloud.colabLibrary' && input.kind === 'downloadModel') {
            const waiting = active.status === 'running';
            next = { ...input, id: 'second', status: waiting ? 'queued' : 'done' };
            if (waiting)
              await new Promise<void>((resolve) => {
                finishWaiting = resolve;
              });
            return { ok: true, value: { applied: !waiting, cancelled: waiting } };
          }
          if (method === 'cloud.colabLibrary' && input.kind === 'cancelModelDownload') {
            if (!next || next.id !== input.id || next.status !== 'queued')
              throw Error('排队任务不匹配');
            next.status = 'cancelled';
            finishWaiting!();
            return { ok: true, value: { applied: false, cancelled: true } };
          }
          return {
            ok: true,
            value: {
              email: 'fixture@example.org',
              phase: 'running',
              driveGranted: true,
              workspace: { id: 'project', name: '视频项目' },
              modelJobs: next ? [active, next] : [active],
              queuedJobIds: next?.status === 'queued' ? [next.id] : [],
              downloadingModel:
                active.status === 'running' ? active.category + '/' + active.name : undefined,
              task: active.status === 'running' ? '下载模型' : undefined,
              progress: '已下载 40%',
            },
          };
        });
      });
      const page = await desktop.firstWindow();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await page
        .getByRole('region', { name: 'Google Colab 平台' })
        .getByRole('button', { name: '设置' })
        .click();
      const dialog = page.getByRole('dialog', { name: 'Colab 设置' });
      await dialog.getByRole('button', { name: '模型列表' }).click();
      const first = dialog.getByRole('group', {
        name: 'vae/minimax_h3_video_vae_int8_convrot.safetensors',
      });
      const second = dialog.getByRole('group', {
        name: 'vae/minimax_h3_audio_vae_fp32.safetensors',
      });
      await expect(first.getByRole('button', { name: '下载中…' })).toBeDisabled();
      await expect(first).toContainText('已下载 40%');
      await second.getByRole('button', { name: '立即下载' }).click();
      await expect(second).toContainText('排队中 · 第 1 位');
      await expect(second.getByRole('button', { name: '取消排队' })).toBeEnabled();
      await dialog.getByRole('button', { name: '插件列表' }).click();
      await dialog.getByRole('button', { name: '模型列表' }).click();
      await second.getByRole('button', { name: '取消排队' }).click();
      await expect(second).toContainText('已取消');
      await expect(first).toContainText('已下载 40%');
      await desktop.evaluate(({ ipcMain }) => ipcMain.emit('fixture:download-completed'));
      await expect(first).toContainText('下载完成');
      await second.getByRole('button', { name: '立即下载' }).click();
      await expect(second).toContainText('下载完成');
      await expect(
        page.getByText('模型已就绪 · minimax_h3_audio_vae_fp32.safetensors'),
      ).toBeVisible();
    } finally {
      await desktop.close();
    }
  }));

test('修改本地隧道端口后从实际地址打开 Colab ComfyUI', async () =>
  withContinuousFixture(async (fixture) => {
    const desktop = await launchDesktop(fixture.root);
    try {
      await desktop.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        let port: number | null = null;
        const activeUrl = () => 'http://127.0.0.1:' + (port ?? 18188);
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', (event, method, input) => {
          if (!method.startsWith('cloud.colab')) return original(event, method, input);
          if (method === 'cloud.colabWorkflow' && input.action === 'setTunnelPort') {
            if (input.port === 8188)
              return {
                ok: false,
                error: {
                  code: 'COLAB_TUNNEL',
                  message: '端口 8188 已为本机 ComfyUI 预留，请选择其他端口。',
                },
              };
            port = input.port;
          }
          if (method === 'cloud.colabOpenLocal') {
            process.env.MK_STUDIO_TEST_OPENED_URL = activeUrl();
            return { ok: true, value: { url: activeUrl() } };
          }
          return {
            ok: true,
            value:
              method === 'cloud.colabSpecs'
                ? []
                : {
                    phase: 'running',
                    driveGranted: true,
                    email: 'fixture@example.org',
                    tunnelPort: port,
                    localUrl: activeUrl(),
                  },
          };
        });
      });
      const page = await desktop.firstWindow();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await page
        .getByRole('region', { name: 'Google Colab 平台' })
        .getByRole('button', { name: '设置' })
        .click();
      const dialog = page.getByRole('dialog', { name: 'Colab 设置' });
      const input = dialog.getByRole('textbox', { name: '监听端口' });
      const url = dialog.getByTitle('打开 Colab ComfyUI');
      await input.fill('8188');
      await dialog.getByRole('button', { name: '应用端口' }).click();
      await expect(page.getByText(/端口 8188 已为本机 ComfyUI 预留/)).toBeVisible();
      await expect(url).toHaveText('http://127.0.0.1:18188');
      await input.fill('19190');
      await input.press('Enter');
      await expect(url).toHaveText('http://127.0.0.1:19190');
      await url.click();
      await expect
        .poll(() => desktop.evaluate(() => process.env.MK_STUDIO_TEST_OPENED_URL))
        .toBe('http://127.0.0.1:19190');
      await input.fill('');
      await dialog.getByRole('button', { name: '应用端口' }).click();
      await expect(dialog.getByRole('button', { name: '重新连接', exact: true })).toBeVisible();
    } finally {
      await desktop.close();
    }
  }));

test('Colab 登录从应用配置打开 Google 授权，无需选择文件', async () =>
  withContinuousFixture(async (fixture) => {
    const resources = join(fixture.root, 'resources');
    mkdirSync(resources);
    writeFileSync(
      join(resources, 'colab-oauth.json'),
      JSON.stringify({
        installed: {
          client_id: 'fixture.apps.googleusercontent.com',
          client_secret: 'fixture',
        },
      }),
    );
    const desktop = await launchDesktop(fixture.root);
    try {
      await desktop.evaluate(({ app, shell }, root) => {
        app.getAppPath = () => root;
        shell.openExternal = async (href) => {
          const consent = new URL(href);
          if (
            consent.origin !== 'https://accounts.google.com' ||
            consent.searchParams.get('client_id') !== 'fixture.apps.googleusercontent.com'
          )
            throw Error('授权入口错误');
          const callback = new URL(consent.searchParams.get('redirect_uri')!);
          callback.searchParams.set('state', consent.searchParams.get('state')!);
          callback.searchParams.set('error', 'access_denied');
          await fetch(callback);
        };
      }, fixture.root);
      const page = await desktop.firstWindow();
      await page.evaluate(() => {
        // 隔离测试记录写入内容，保留用户系统剪贴板原有内容。
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text: string) => {
              document.body.dataset.copiedColabLink = text;
            },
          },
        });
      });
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await chooseCloudProvider(page, 'Google Colab');
      await page.getByRole('button', { name: '连接 Google 账号' }).click();
      const dialog = page.getByRole('dialog', { name: 'Google 账号授权' });
      const url = await dialog.getByLabel('Google 授权链接').inputValue();
      expect(new URL(url).searchParams.get('scope')?.split(' ')).toContain(
        'https://www.googleapis.com/auth/drive.file',
      );
      await dialog.getByRole('button', { name: '复制链接' }).click();
      await expect.poll(() => page.evaluate(() => document.body.dataset.copiedColabLink)).toBe(url);
      await dialog.getByRole('button', { name: '在浏览器打开' }).click();
      await expect(page.getByText('Google 授权已取消。', { exact: true })).toBeVisible();
      await expect(dialog).toBeHidden();
      await page.getByRole('button', { name: '连接 Google 账号' }).click();
      await dialog.getByRole('button', { name: '关闭Google 账号授权' }).click();
      await expect(dialog).toBeHidden();
    } finally {
      await desktop.close();
    }
  }));

test('选择 Colab 机型、开机和确认释放', async () =>
  withContinuousFixture(async (fixture) => {
    const app = await launchDesktop(fixture.root);
    try {
      await app.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        const spec = { variant: 'VARIANT_CPU', accelerator: 'NONE', shape: 'SHAPE_STANDARD' };
        let granted = false;
        let delayRefresh = true;
        const state = {
          email: 'fixture@example.org',
          driveGranted: true,
          workspace: undefined as { id: string; name: string } | undefined,
          snapshot: undefined as { id: string; name: string } | undefined,
          library: {
            plugins: [],
            models: [] as { name: string; category: string; url: string; cache: boolean }[],
          },
          pluginJobs: [] as {
            id: string;
            repo: string;
            installed: boolean;
            status: string;
            lines: string[];
          }[],
          logs: {
            build: [] as string[],
            capture: [] as string[],
            upgrade: [] as string[],
            start: [] as string[],
          },
          phase: 'off',
          spec: undefined as typeof spec | undefined,
        };
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', async (event, method, input) => {
          if (!method.startsWith('cloud.colab')) return original(event, method, input);
          if (method === 'cloud.colabRefresh' && delayRefresh) {
            delayRefresh = false;
            await new Promise<void>((resolve) =>
              ipcMain.once('fixture:finish-refresh', () => resolve()),
            );
          }
          if (method === 'cloud.colabLibrary' && input.kind === 'plugin') {
            const first = state.pluginJobs.length === 0;
            const job = {
              id: first ? 'first' : 'second',
              repo: input.repo,
              installed: true,
              status: first ? 'running' : 'queued',
              lines: first ? ['Collecting fixture-dependency'] : [],
            };
            state.pluginJobs.push(job);
            await new Promise<void>((resolve) =>
              ipcMain.once('fixture:plugin-' + job.id, () => resolve()),
            );
            if (first) job.status = 'done';
            return { ok: true, value: { applied: first, cancelled: !first } };
          }
          if (method === 'cloud.colabLibrary' && input.kind === 'downloadModel') {
            if (
              input.category !== 'loras' ||
              input.name !== 'pika_h3_flex_ref2va_v1_bf16.safetensors'
            )
              throw Error('立即下载选择了错误的模型');
            return { ok: true, value: { applied: true } };
          }
          if (method === 'cloud.colabLibrary' && input.kind !== 'plugin') {
            const model = input.model ?? input;
            state.library.models = state.library.models.filter(
              (item) => item.name !== model.name || item.category !== model.category,
            );
            if (input.kind === 'selectModel') state.library.models.push(model);
            return { ok: true, value: { applied: false } };
          }
          if (method === 'cloud.colabCancelPlugin') {
            state.pluginJobs[1].status = 'cancelled';
            ipcMain.emit('fixture:plugin-second');
          }
          if (method === 'cloud.colabConnect') granted = true;
          if (method === 'cloud.colabSpecs')
            return granted
              ? { ok: true, value: [spec] }
              : {
                  ok: false,
                  error: { code: 'COLAB_PERMISSION_REQUIRED', message: '请补授 Colab 权限' },
                };
          if (method === 'cloud.colabPickDrive')
            state.workspace = { id: 'project', name: '视频项目' };
          if (method === 'cloud.colabWorkflow' && input.action === 'build') {
            state.logs.build.push('执行完成');
            state.snapshot = { id: 'snapshot', name: 'ComfyUI_bundle.tar.zst' };
          }
          if (method === 'cloud.colabWorkflow' && input.action === 'upgrade')
            state.logs.upgrade.push('快照已升级');
          if (method === 'cloud.colabWorkflow' && input.action === 'capture')
            state.logs.capture.push('已打包当前部署');
          if (method === 'cloud.colabWorkflow' && input.action === 'start')
            state.logs.start.push('本地隧道已连接');
          if (method === 'cloud.colabSelect') state.spec = input;
          if (method === 'cloud.colabStart') state.phase = 'running';
          if (method === 'cloud.colabStop') state.phase = 'off';
          return {
            ok: true,
            value: {
              ...state,
              queuedJobIds: state.pluginJobs
                .filter((job) => job.status === 'queued')
                .map((job) => job.id),
              runtimeId: state.phase === 'running' ? 'mk-video-studio-t4-0000abcd' : undefined,
            },
          };
        });
      });
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      const card = page.getByRole('region', { name: 'Google Colab 平台' });
      await expect(card.getByRole('button', { name: '开机' })).toBeDisabled();
      await card.getByRole('button', { name: '设置' }).click();
      const environment = page.getByRole('dialog', { name: 'Colab 设置' });
      await environment.getByRole('button', { name: '重新授权' }).click();
      await environment.getByRole('button', { name: '环境脚本' }).click();
      const scriptActions = environment.getByRole('group', { name: '运行环境脚本' });
      const build = scriptActions.getByRole('button', { name: '构建快照', exact: true });
      const upgrade = scriptActions.getByRole('button', { name: '升级快照', exact: true });
      const capture = scriptActions.getByRole('button', { name: '更新快照', exact: true });
      const start = scriptActions.getByRole('button', { name: '启动 ComfyUI', exact: true });
      const scriptLog = environment.getByLabel('环境脚本执行日志');
      await expect(build).toBeDisabled();
      await expect(capture).toBeDisabled();
      await environment.getByRole('button', { name: '前往连接配置' }).click();
      await expect(environment.getByRole('checkbox')).toHaveCount(0);
      await expect(environment.getByRole('button', { name: '同步成品到 Drive' })).toHaveCount(0);
      await environment.getByRole('button', { name: '选择工作目录' }).click();
      await expect(environment.getByText(/待初始化 · 未找到可用快照/)).toBeVisible();
      await selectOption(environment.getByLabel('Colab 机器型号'), { label: 'CPU · 默认规格' });
      await page.clock.install();
      await environment.getByRole('button', { name: '开机' }).click();
      await expect(environment.getByLabel('Colab 机器型号')).toBeDisabled();
      await environment.getByRole('button', { name: '环境脚本' }).click();
      await expect(upgrade).toBeDisabled();
      await expect(start).toBeDisabled();
      await page.clock.fastForward(30000);
      await expect
        .poll(() => app.evaluate(({ ipcMain }) => ipcMain.listenerCount('fixture:finish-refresh')))
        .toBe(1);
      await expect(build).toBeEnabled();
      await build.click();
      await app.evaluate(({ ipcMain }) => ipcMain.emit('fixture:finish-refresh'));
      await expect(scriptLog).toContainText('执行完成');
      await start.click();
      await expect(scriptLog).toContainText('本地隧道已连接');
      await capture.click();
      await expect(scriptLog).toContainText('已打包当前部署');
      await upgrade.click();
      await expect(scriptLog).toHaveText(
        '【构建快照】\n执行完成\n\n【启动 ComfyUI】\n本地隧道已连接\n\n【更新快照】\n已打包当前部署\n\n【升级快照】\n快照已升级',
      );
      await environment.getByRole('button', { name: '插件列表' }).click();
      await expect(environment.getByRole('group', { name: 'city96/ComfyUI-GGUF' })).toBeVisible();
      await expect(environment.getByRole('button', { name: '管理插件源' })).toBeVisible();
      const installs = environment.getByRole('button', { name: '安装', exact: true });
      await installs.first().click();
      await expect(environment.getByLabel('插件执行日志')).toContainText(
        'Collecting fixture-dependency',
      );
      await installs.first().click();
      await expect(environment.getByText('排队中 · 第 1 位', { exact: true })).toBeVisible();
      await environment.getByRole('button', { name: '取消排队' }).click();
      await expect(environment.getByText('已取消', { exact: true })).toBeVisible();
      await app.evaluate(({ ipcMain }) => ipcMain.emit('fixture:plugin-first'));

      await environment.getByRole('button', { name: '模型列表' }).click();
      await expect(environment.getByRole('button', { name: '管理模型源' })).toBeVisible();
      await expect(environment.locator('.colab-library-list').getByRole('heading')).toHaveCount(0);
      const presets = environment.getByRole('group', {
        name: /^(vae|diffusion_models|text_encoders|loras)\//,
      });
      await expect(presets).toHaveCount(12);
      const fastH3 = environment.getByRole('group', {
        name: 'diffusion_models/fasth3_omniref_8step_pruned_int8_convrot.safetensors',
      });
      await expect(fastH3).toContainText('diffusion_models · 22.21 GB');
      await expect(
        fastH3.getByTitle(
          'https://huggingface.co/FastVideo/FastH3-Omni-Comfy/resolve/main/diffusion_models/fasth3_omniref_8step_pruned_int8_convrot.safetensors',
        ),
      ).toBeVisible();
      const fastH3v2 = environment.getByRole('group', {
        name: 'diffusion_models/fastvideo_fasth3_8step_v2_pruned_int8_convrot.safetensors',
      });
      await expect(fastH3v2).toContainText('diffusion_models · 22.13 GB');
      await expect(
        fastH3v2.getByTitle(
          'https://huggingface.co/FastVideo/FastVideo-FastH3-Comfy/resolve/main/diffusion_models/fastvideo_fasth3_8step_v2_pruned_int8_convrot.safetensors',
        ),
      ).toBeVisible();
      const refModel = environment.getByRole('group', {
        name: 'loras/pika_h3_flex_ref2va_v1_bf16.safetensors',
      });
      for (const filename of [
        'minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors',
        'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
        'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors',
      ]) {
        const row = environment.getByRole('group', { name: 'loras/' + filename, exact: true });
        await expect(row).toContainText('loras · 1.96 GB');
        await expect(
          row.getByTitle(
            'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/loras/' + filename,
          ),
        ).toBeVisible();
      }
      await expect(refModel).toContainText('loras · 1.96 GB');
      await refModel.getByRole('button', { name: '立即下载' }).click();
      await expect(
        page.getByText('模型已就绪 · pika_h3_flex_ref2va_v1_bf16.safetensors'),
      ).toBeVisible();
      await refModel.getByRole('button', { name: '加入开机清单' }).click();
      await refModel.getByRole('checkbox').click();
      await expect(refModel.getByRole('checkbox')).toBeChecked();
      await refModel.getByRole('button', { name: '移出开机清单' }).click();
      await expect(refModel.getByRole('button', { name: '加入开机清单' })).toBeVisible();
      await expect(refModel.getByRole('checkbox', { name: '保存到 Drive' })).toHaveCount(0);
      await expect(environment.getByText(/视频项目/)).toBeVisible();
      await expect(environment.getByRole('button', { name: '更换工作目录' })).toBeHidden();
      await environment.getByRole('button', { name: '连接配置', exact: true }).click();
      await expect(environment.getByRole('button', { name: '更换工作目录' })).toHaveCount(0);
      await expect(environment.getByText(/已初始化 · ComfyUI_bundle.tar.zst/)).toBeVisible();
      await environment.getByRole('button', { name: '关闭Colab 设置' }).click();
      await card.getByRole('button', { name: '关机并释放' }).click();
      await page.getByRole('alertdialog').getByRole('button').first().click();
      await expect(card.getByText(/运行中/)).toBeVisible();
      await card.getByRole('button', { name: '关机并释放' }).click();
      await page.getByRole('alertdialog').getByRole('button').last().click();
      await expect(card.getByText(/已关机/)).toBeVisible();
    } finally {
      await app.close();
    }
  }));
