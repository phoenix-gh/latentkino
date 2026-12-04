import { expect, test } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';
import { cloudKey, type XiangongComfyState } from '../../src/features/cloud/types';
import { setCloudPlugin } from '../../src/features/comfy/source-catalog';
import { modelPresets } from '../../src/shared/colab-library';

test('仙宫云连接设置支持 SSH 环境探测、共享插件安装与模型下载管理', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(60000);
    const existingRepo = 'https://github.com/kijai/ComfyUI-KJNodes';
    const installRepo = 'https://github.com/rgthree/rgthree-comfy';
    setCloudPlugin(fixture.db, existingRepo, true);

    const account = fixture.db.put('cloud_account', 'xg-account', {
      provider: 'xiangong',
      name: '仙宫演示账号',
      hasToken: false,
    }).data;
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const binding = {
      provider: 'xiangong' as const,
      accountId: account.id,
      instanceId: 'xg-inst-1',
      autoShutdown: false,
    };
    const service = settings.saveComfyService({
      name: '仙宫 4090',
      baseUrl: 'http://127.0.0.1:8188',
      headers: [],
      enabled: true,
      cloud: binding,
    });
    fixture.db.put('cloud_runtime', cloudKey(binding), {
      accountId: account.id,
      instanceId: binding.instanceId,
      instance: {
        id: binding.instanceId,
        name: 'GPU 4090',
        status: 'running',
        gpuModel: 'RTX 4090',
        pricePerHour: 1.99,
        sshAvailable: true,
      },
      checkedAt: new Date().toISOString(),
      events: [],
    });

    const app = await launchDesktop(fixture.root);
    try {
      await app.evaluate(
        ({ ipcMain }, { serviceId, existing, toInstall }) => {
          const original = (ipcMain as any)._invokeHandlers.get('studio:request');
          let state: XiangongComfyState = {
            serviceId,
            instanceId: 'xg-inst-1',
            plugins: [{ repo: existing, installed: true }],
            pluginJobs: [],
            modelJobs: [],
            queuedJobIds: [],
            preparingGeneration: false,
            restartPending: false,
            restartingComfy: false,
          };
          ipcMain.removeHandler('studio:request');
          ipcMain.handle('studio:request', async (event, method, input) => {
            if (method === 'cloud.refresh') return { ok: true, value: { ready: true } };
            if (method === 'cloud.xiangongState') return { ok: true, value: state };
            if (method === 'cloud.xiangongInspect') {
              state = {
                ...state,
                environment: {
                  comfyDir: '/root/ComfyUI',
                  pythonPath: '/opt/conda/bin/python',
                  modelsDir: '/root/ComfyUI/models',
                  customNodesDir: '/root/ComfyUI/custom_nodes',
                  installedRepos: [existing.toLowerCase()],
                  installedFolders: ['comfyui-kjnodes'],
                  comfyRunning: true,
                  checkedAt: new Date().toISOString(),
                },
              };
              return { ok: true, value: state };
            }
            if (method === 'cloud.xiangongLibrary') {
              const change = input.change;
              if (change.kind === 'plugin' && change.repo === toInstall) {
                state = {
                  ...state,
                  plugins: [
                    ...state.plugins.filter((item) => item.repo !== change.repo),
                    { repo: change.repo, installed: change.installed },
                  ],
                  pluginJobs: [
                    {
                      id: 'plugin-job-1',
                      kind: 'plugin',
                      repo: change.repo,
                      installed: change.installed,
                      status: 'done',
                      lines: ['10:00:00  安装插件 rgthree-comfy', '10:00:02  ComfyUI 已重启并就绪'],
                    },
                  ],
                  environment: state.environment
                    ? {
                        ...state.environment,
                        installedRepos: [
                          ...state.environment.installedRepos,
                          change.repo.toLowerCase(),
                        ],
                      }
                    : undefined,
                };
                return {
                  ok: true,
                  value: { applied: true, restarted: true, restartPending: false },
                };
              }
              if (change.kind === 'downloadModel') {
                state = {
                  ...state,
                  modelJobs: [
                    {
                      id: 'model-job-1',
                      kind: 'downloadModel',
                      category: change.category,
                      name: change.name,
                      status: 'done',
                    },
                  ],
                };
                return { ok: true, value: { applied: true } };
              }
            }
            const result = await original(event, method, input);
            if (method === 'cloud.list' && result.ok) {
              result.value.comfyStates = { [serviceId]: state };
            }
            return result;
          });
        },
        { serviceId: service.id, existing: existingRepo, toInstall: installRepo },
      );

      const page = await app.firstWindow();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      const card = page.getByRole('region', { name: '云实例：仙宫 4090' });
      await card.getByRole('button', { name: '连接设置', exact: true }).click();

      const dialog = page.getByRole('dialog', { name: '云 GPU 连接设置' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText('ComfyUI 目录：/root/ComfyUI')).toBeVisible();
      await expect(dialog.getByText('Python：/opt/conda/bin/python')).toBeVisible();

      // 切换到共享插件列表：能看到已同步的共享插件和实例安装状态，并可安装新插件查看日志。
      await dialog.getByRole('button', { name: '插件列表', exact: true }).click();
      const existingGroup = dialog.getByRole('group', { name: 'kijai/ComfyUI-KJNodes' });
      await expect(existingGroup).toContainText('已加入 · 实例已装');
      const installGroup = dialog.getByRole('group', { name: 'rgthree/rgthree-comfy' });
      await installGroup.getByRole('button', { name: '安装', exact: true }).click();
      await expect(dialog.getByLabel('插件执行日志')).toContainText('ComfyUI 已重启并就绪');

      // 切换到模型列表：仙宫云不显示 Colab 专属的 Drive 缓存和开机清单按钮，可直接触发模型下载。
      await dialog.getByRole('button', { name: '模型列表', exact: true }).click();
      await expect(dialog.getByRole('button', { name: '加入开机清单' })).toHaveCount(0);
      const firstModel = modelPresets[0].model;
      const modelGroup = dialog.getByRole('group', {
        name: `${firstModel.category}/${firstModel.name}`,
      });
      await modelGroup.getByRole('button', { name: '立即下载', exact: true }).click();
      await expect(modelGroup).toContainText('下载完成');
    } finally {
      await app.close();
    }
  }));
