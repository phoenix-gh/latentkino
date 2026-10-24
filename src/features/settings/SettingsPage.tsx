import { StylePresets } from '../styles/StylePresets';
import { INSTANCE_STATUS } from '../cloud/types';
import { InspectionDetails, WorkflowWarning } from '../workflows/WorkflowWarning';
import { GenerationDefaults } from './GenerationDefaults';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../../components/ui/tabs';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardAction,
} from '../../components/ui/card';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { PromptSettings } from '../prompts/PromptSettings';
import { PromptTemplatesEditor } from '../prompts/PromptTemplatesEditor';
import React, { useState, useEffect } from 'react';
import {
  Palette,
  Plus,
  Server,
  BrainCircuit,
  Workflow as WorkflowIcon,
  HardDrive,
  Check,
  Play,
  Cloud,
  Trash2,
} from 'lucide-react';
import type {
  Settings,
  Provider,
  ComfyService,
  Workflow,
  Project,
  Workspace,
  AssetRef,
  Job,
  GenerationResult,
} from '../../shared/domain';
import { Button, Field, Modal, Empty, Status, unwrap, type ViewProps } from '../../renderer/ui';
import { ProviderEditor, ComfyServiceEditor } from './ProviderEditor';
import { WorkflowEditor } from '../workflows/WorkflowEditor';
import { AssetPicker } from '../assets/AssetLibrary';
import { PreviewModal } from '../history/HistoryDrawer';
export function SettingsPage({
  initialTab = 'llm',
  onCloud,
  settings,
  project,
  workspace,
  setGuard,
  onDirtyChange,
  ...view
}: ViewProps & {
  initialTab?: string;
  onCloud?: () => void;
  settings: Settings;
  project?: Project;
  workspace?: Workspace;
  setGuard?: (fn: ((next: () => void) => void) | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [tab, setTab] = useState(initialTab),
    [provider, setProvider] = useState<Provider | null | undefined>(),
    [service, setService] = useState<ComfyService | null | undefined>(),
    [workflow, setWorkflow] = useState<Workflow | null | undefined>(),
    [trial, setTrial] = useState<Workflow>(),
    [message, setMessage] = useState('');
  const [styleDirty, setStyleDirty] = useState(false);
  const [defaultsDirty, setDefaultsDirty] = useState(false),
    [templateDirty, setTemplateDirty] = useState(false),
    [showRemoved, setShowRemoved] = useState(false);
  const [removingService, setRemovingService] = useState<ComfyService>();
  const visibleWorkflows = showRemoved ? (settings.removedWorkflows ?? []) : settings.workflows;
  useEffect(() => {
    onDirtyChange?.(templateDirty || defaultsDirty || styleDirty);
    setGuard?.(
      templateDirty || defaultsDirty || styleDirty
        ? (next) => {
            if (confirm('当前设置有未保存修改，确认离开并放弃吗？')) next();
          }
        : null,
    );
    return () => {
      setGuard?.(null);
      onDirtyChange?.(false);
    };
  }, [templateDirty, defaultsDirty, styleDirty]);
  const tabs = [
    ['llm', 'LLM 提供商', BrainCircuit],
    ['comfy', 'ComfyUI 服务', Server],
    ['workflow', '工作流', WorkflowIcon],
    ['prompts', '提示词模板', BrainCircuit],
    ['styles', '视频风格', Palette],
    ['storage', '存储', HardDrive],
  ] as const;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>模型与工作流</h1>
          <p>连接生成服务，配置工作流与统一参数。</p>
        </div>
        {tab === 'llm' && (
          <Button primary onClick={() => setProvider(null)}>
            <Plus size={17} />
            新增提供商
          </Button>
        )}
        {tab === 'comfy' && (
          <Button primary onClick={() => setService(null)}>
            <Plus size={17} />
            新增服务
          </Button>
        )}
        {tab === 'workflow' && (
          <Button primary disabled={!settings.services.length} onClick={() => setWorkflow(null)}>
            <Plus size={17} />
            新增工作流
          </Button>
        )}
      </div>
      <Tabs
        value={tab}
        onValueChange={(key) => {
          if (
            (templateDirty || defaultsDirty || styleDirty) &&
            key !== tab &&
            !confirm('当前设置有未保存修改，确认离开并放弃吗？')
          )
            return;
          setTab(key);
          setMessage('');
        }}
      >
        <TabsList variant="line" className="settings-tabs">
          {tabs.map(([key, label, Icon]) => (
            <TabsTrigger key={key} value={key}>
              <Icon />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {message && <div className="inline-notice">{message}</div>}
        <TabsContent value="llm">
          {' '}
          {tab === 'llm' &&
            (!settings.providers.length ? (
              <Empty
                title="添加第一个 LLM 提供商"
                description="支持多个 OpenAI 兼容服务，每个提供商可以配置多个模型。"
              >
                <Button primary onClick={() => setProvider(null)}>
                  新增提供商
                </Button>
              </Empty>
            ) : (
              <div className="settings-list">
                {settings.providers.map((p) => (
                  <Card key={p.id}>
                    <CardHeader>
                      <CardTitle>{p.name}</CardTitle>
                      <CardDescription>
                        {p.baseUrl} · {p.apiType === 'responses' ? 'Responses' : 'Chat Completions'}
                      </CardDescription>
                      <CardAction className="row">
                        <Badge variant="secondary">{p.enabled ? '已启用' : '已停用'}</Badge>
                        <Button small onClick={() => setProvider(p)}>
                          编辑
                        </Button>
                      </CardAction>
                    </CardHeader>
                    <CardContent>
                      {p.models.map((m) => (
                        <div className="configured-model" key={m.id}>
                          <BrainCircuit size={20} />
                          <div>
                            <strong>{m.name || m.model}</strong>
                            <small>{m.model}</small>
                          </div>
                          {settings.defaultModelRef?.providerId === p.id &&
                          settings.defaultModelRef.modelId === m.id ? (
                            <span className="success-text">
                              <Check size={14} />
                              默认模型
                            </span>
                          ) : (
                            <Button
                              small
                              disabled={view.busy || !p.enabled}
                              onClick={() =>
                                void view.run(async () => {
                                  await unwrap(
                                    window.studio.settings.setDefaultModel({
                                      providerId: p.id,
                                      modelId: m.id,
                                    }),
                                  );
                                  await view.refresh();
                                })
                              }
                            >
                              设为默认
                            </Button>
                          )}
                          <Button
                            small
                            disabled={view.busy || !p.enabled}
                            onClick={() =>
                              view.run(async () => {
                                await unwrap(
                                  window.studio.settings.testModel({
                                    providerId: p.id,
                                    modelId: m.id,
                                  }),
                                );
                                setMessage(`${p.name} / ${m.name} 连接测试通过。`);
                              })
                            }
                          >
                            测试连接
                          </Button>
                        </div>
                      ))}
                      {!p.models.length && <p className="muted">编辑提供商以添加模型。</p>}
                    </CardContent>
                  </Card>
                ))}
              </div>
            ))}
        </TabsContent>
        <TabsContent value="comfy">
          {' '}
          {tab === 'comfy' &&
            (!settings.services.length ? (
              <Empty
                title="连接 ComfyUI"
                description="添加本机或远程服务，然后导入图片与视频工作流。"
              >
                <Button primary onClick={() => setService(null)}>
                  新增服务
                </Button>
              </Empty>
            ) : (
              <div className="settings-list">
                {settings.services.map((s) => (
                  <section className="panel" key={s.id} aria-label={`ComfyUI 服务：${s.name}`}>
                    <div className="section-heading">
                      <div>
                        <h2>
                          {s.name}{' '}
                          {s.cloud && (
                            <Badge variant="secondary">
                              <Cloud size={13} />云 GPU · 仙宫云
                            </Badge>
                          )}
                        </h2>
                        <p className="muted">{s.baseUrl}</p>
                        {s.cloud && (
                          <div className="workflow-summary">
                            <span>
                              账号：{settings.cloudConnections?.[s.id]?.accountName ?? '仙宫云'}
                            </span>
                            <span>实例：{s.cloud.instanceId}</span>
                            <span>
                              GPU：{settings.cloudConnections?.[s.id]?.gpuModel ?? s.name}
                            </span>
                            <span>
                              {INSTANCE_STATUS[settings.cloudConnections?.[s.id]?.status ?? ''] ??
                                '尚未读取状态'}
                            </span>
                            <span>由云 GPU 管理 · 只读</span>
                          </div>
                        )}
                      </div>
                      <div className="row">
                        {s.cloud ? (
                          <Button small onClick={onCloud} disabled={!onCloud}>
                            管理云 GPU
                          </Button>
                        ) : (
                          <Button small onClick={() => setService(s)}>
                            编辑
                          </Button>
                        )}
                        <Button small disabled={view.busy} onClick={() => setRemovingService(s)}>
                          <Trash2 size={14} />
                          删除
                        </Button>
                        <Button
                          small
                          primary={settings.activeComfyServiceId === s.id}
                          disabled={view.busy || !s.enabled}
                          aria-pressed={settings.activeComfyServiceId === s.id}
                          title={
                            settings.activeComfyServiceId === s.id
                              ? '取消默认，恢复按工作流绑定的服务'
                              : '将新生成任务发送到此服务'
                          }
                          onClick={() =>
                            view.run(async () => {
                              const serviceId =
                                settings.activeComfyServiceId === s.id ? undefined : s.id;
                              await unwrap(
                                window.studio.settings.setActiveComfyService({ serviceId }),
                              );
                              await view.refresh();
                              setMessage(
                                serviceId
                                  ? `已将 ${s.name} 设为默认 ComfyUI，新任务将使用此服务。`
                                  : '已取消默认服务，恢复按工作流绑定的服务生成。',
                              );
                            })
                          }
                        >
                          {settings.activeComfyServiceId === s.id ? (
                            <>
                              <Check size={14} />
                              默认
                            </>
                          ) : (
                            '设为默认'
                          )}
                        </Button>
                        <Button
                          small
                          disabled={view.busy}
                          onClick={() =>
                            void view.run(async () => {
                              const result = await unwrap(
                                window.studio.settings.testComfy({ serviceId: s.id }),
                              );
                              setMessage(`${s.name} 连接成功，读取到 ${result.nodeCount} 类节点。`);
                            })
                          }
                        >
                          测试连接
                        </Button>
                      </div>
                    </div>
                  </section>
                ))}
              </div>
            ))}
        </TabsContent>
        <TabsContent value="workflow">
          <GenerationDefaults settings={settings} onDirtyChange={setDefaultsDirty} {...view} />{' '}
          {tab === 'workflow' && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={showRemoved}
                onChange={(e) => setShowRemoved(e.target.checked)}
              />
              查看已移除工作流
            </label>
          )}
          {tab === 'workflow' &&
            (!visibleWorkflows.length ? (
              <Empty
                title={showRemoved ? '暂无已移除工作流' : '导入生成工作流'}
                description={
                  showRemoved
                    ? '移除的工作流可在这里恢复。'
                    : '为图片与视频工作流设置统一参数映射，再绑定到项目。'
                }
              >
                <Button
                  primary
                  disabled={!settings.services.length}
                  onClick={() => setWorkflow(null)}
                >
                  新增工作流
                </Button>
                {!settings.services.length && <p>请先新增 ComfyUI 服务。</p>}
              </Empty>
            ) : (
              <div className="settings-list">
                {visibleWorkflows
                  .slice()
                  .reverse()
                  .map((w) => (
                    <section className="panel" key={w.id}>
                      <div className="section-heading">
                        <div>
                          <h2>{w.name}</h2>
                          <p className="muted">
                            {w.outputType === 'image' ? '图片' : '视频'} ·{' '}
                            {
                              settings.services.find(
                                (s) => s.id === (settings.activeComfyServiceId || w.serviceId),
                              )?.name
                            }{' '}
                            · {new Date(w.createdAt).toLocaleString()}
                          </p>
                        </div>
                        <div className="row">
                          {w.enabled ? (
                            <>
                              <Button small disabled={view.busy} onClick={() => setWorkflow(w)}>
                                编辑
                              </Button>
                              <Button
                                small
                                disabled={view.busy}
                                onClick={() =>
                                  void view.run(async () => {
                                    if (
                                      !confirm(
                                        `移除工作流“${w.name}”？将从生成选择中移除，并清除项目中的默认绑定。历史记录和已有任务保留，可在已移除列表恢复。`,
                                      )
                                    )
                                      return;
                                    await unwrap(
                                      window.studio.workflows.remove({
                                        workflowId: w.id,
                                        revision: w.revision,
                                      }),
                                    );
                                    await view.refresh();
                                    setMessage(`已移除 ${w.name}，可在“查看已移除工作流”中恢复。`);
                                  })
                                }
                              >
                                移除
                              </Button>
                            </>
                          ) : (
                            <Button
                              small
                              disabled={view.busy}
                              onClick={() =>
                                void view.run(async () => {
                                  await unwrap(
                                    window.studio.workflows.restore({
                                      workflowId: w.id,
                                      revision: w.revision,
                                    }),
                                  );
                                  await view.refresh();
                                  setMessage(
                                    `已恢复 ${w.name}，如需作为项目默认工作流，请重新选择。`,
                                  );
                                })
                              }
                            >
                              恢复
                            </Button>
                          )}
                          <Button
                            small
                            disabled={view.busy || !w.enabled}
                            onClick={() =>
                              void view.run(async () => {
                                const report = await unwrap(
                                  window.studio.workflows.check({ workflowId: w.id }),
                                );
                                await view.refresh();
                                setMessage(
                                  `${w.name}：${report.issues.length ? '发现 ' + report.issues.length + ' 项提示，请查看检查详情。' : '节点与模型检查通过。'}`,
                                );
                              })
                            }
                          >
                            检查节点与模型
                          </Button>
                          <Button
                            small
                            disabled={!project || !w.enabled}
                            onClick={() => setTrial(w)}
                          >
                            <Play size={14} />
                            试运行
                          </Button>
                        </div>
                      </div>
                      <div className="workflow-summary">
                        <span>{w.mappings.length} 项参数映射</span>
                        <span>{w.outputNodes.length} 个成品输出节点</span>
                        {w.outputType === 'video' && <span>单次最长 {w.maxSeconds} 秒</span>}
                        <span>最多 {w.maxReferences} 张参考图</span>
                      </div>
                      {settings.inspections
                        ?.filter(
                          (r) =>
                            r.workflowId === w.id &&
                            r.serviceId === (settings.activeComfyServiceId || w.serviceId),
                        )
                        .map((r) => (
                          <details key={r.id} className="workflow-inspection">
                            <summary>
                              {r.issues.length
                                ? `⚠ ${r.issues.length} 项检查提示`
                                : '节点与模型检查通过'}{' '}
                              · 查看详情
                            </summary>
                            <InspectionDetails report={r} />
                          </details>
                        ))}
                    </section>
                  ))}
              </div>
            ))}
        </TabsContent>
        <TabsContent value="prompts">
          {' '}
          {(tab === 'prompts' || tab === 'h3') && (
            <PromptSettings {...view} onDirtyChange={setTemplateDirty} />
          )}
        </TabsContent>
        <TabsContent value="styles">
          {tab === 'styles' && (
            <StylePresets
              presets={settings.stylePresets ?? []}
              onDirtyChange={setStyleDirty}
              {...view}
            />
          )}
        </TabsContent>
        <TabsContent value="storage">
          {' '}
          {tab === 'storage' && (
            <section className="panel settings-form">
              <h2>媒体存储</h2>
              <Field label="图片、生成视频与成片目录">
                <Input value={settings.mediaRoot} readOnly />
              </Field>
              <Button
                disabled={view.busy}
                onClick={() =>
                  void view.run(async () => {
                    await unwrap(window.studio.system.chooseMediaRoot());
                    await view.refresh();
                  })
                }
              >
                选择存储目录
              </Button>
              <p className="muted">
                新媒体写入所选目录，旧文件仍按原位置读取。备份时请同时保留应用数据与媒体目录。
              </p>
            </section>
          )}
        </TabsContent>
      </Tabs>
      {removingService && (
        <Modal
          title="删除 ComfyUI 连接"
          onClose={() => {
            if (!view.busy) setRemovingService(undefined);
          }}
        >
          <p>删除“{removingService.name}”？</p>
          <p className="muted">
            删除后将从服务列表移除。已有素材、任务历史和工作流会保留，绑定此连接的工作流需要重新选择服务。
            {removingService.cloud ? '此操作不会关机或销毁云实例，运行中的实例仍可能计费。' : ''}
          </p>
          <div className="modal-actions">
            <Button disabled={view.busy} onClick={() => setRemovingService(undefined)}>
              取消
            </Button>
            <Button
              primary
              disabled={view.busy}
              onClick={() =>
                view.run(async () => {
                  await unwrap(
                    window.studio.settings.removeComfyService({
                      serviceId: removingService.id,
                      revision: removingService.revision,
                    }),
                  );
                  setRemovingService(undefined);
                  await view.refresh();
                })
              }
            >
              确认删除
            </Button>
          </div>
        </Modal>
      )}
      {provider !== undefined && (
        <ProviderEditor
          provider={provider ?? undefined}
          onClose={() => setProvider(undefined)}
          {...view}
        />
      )}{' '}
      {service !== undefined && (
        <ComfyServiceEditor
          service={service ?? undefined}
          onClose={() => setService(undefined)}
          {...view}
        />
      )}{' '}
      {workflow !== undefined && (
        <WorkflowEditor
          workflow={workflow ?? undefined}
          settings={settings}
          onClose={() => setWorkflow(undefined)}
          {...view}
        />
      )}{' '}
      {trial && project && (
        <TrialDialog
          workflow={trial}
          project={project}
          workspace={workspace}
          {...view}
          onClose={() => setTrial(undefined)}
        />
      )}
    </>
  );
}
function TrialDialog({
  workflow,
  project,
  workspace,
  onClose,
  ...view
}: ViewProps & {
  workflow: Workflow;
  project: Project;
  workspace?: Workspace;
  onClose: () => void;
}) {
  const [text, setText] = useState(
      JSON.stringify(
        {
          prompt: '清晨阳光照进森林，镜头缓慢前进。',
          width: project.defaultSpec.width,
          height: project.defaultSpec.height,
          fps: project.defaultSpec.fps,
          durationSeconds: Math.min(5, workflow.maxSeconds),
        },
        null,
        2,
      ),
    ),
    [refs, setRefs] = useState<AssetRef[]>([]),
    [picker, setPicker] = useState(false),
    [job, setJob] = useState<Job>(),
    [results, setResults] = useState<GenerationResult[]>([]),
    [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!job) return;
    const refresh = () =>
      void unwrap(window.studio.jobs.get({ jobId: job.id })).then((x) => {
        setJob(x.job);
        setResults(x.results);
      });
    return window.studio.subscribe(refresh);
  }, [job?.id]);
  return (
    <>
      <Modal title="工作流试运行" wide onClose={onClose}>
        <p className="muted">
          将实际提交到 {workflow.name}。试运行使用当前项目的素材，不改变视频编辑内容。
        </p>
        <Field label="统一参数（JSON）">
          <Textarea
            className="code-input"
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
        <div className="row">
          <Button disabled={!workspace} onClick={() => setPicker(true)}>
            选择参考图 · {refs.length}
          </Button>
          <WorkflowWarning workflowId={workflow.id} />
          <Button
            primary
            disabled={
              view.busy ||
              (!!job &&
                [
                  'created',
                  'waiting_instance',
                  'waiting_service',
                  'uploading',
                  'submitting',
                  'queued',
                  'running',
                  'downloading',
                  'unknown',
                ].includes(job.status))
            }
            onClick={() =>
              void view.run(async () => {
                const parameters = JSON.parse(text);
                setJob(
                  await unwrap(
                    window.studio.jobs.trial({
                      projectId: project.id,
                      workflowId: workflow.id,
                      parameters,
                      references: refs,
                    }),
                  ),
                );
              })
            }
          >
            确认并试运行
          </Button>
        </div>
        {job && (
          <div className="trial-status">
            <Status value={job.status} />
            {job.error && <p className="inline-error">{job.error}</p>}
            {results.map((r) => (
              <Button key={r.id} onClick={() => setPreview(r.id)}>
                预览输出
              </Button>
            ))}
          </div>
        )}
      </Modal>
      {picker && workspace && (
        <AssetPicker
          workspace={workspace}
          selected={refs}
          onApply={setRefs}
          onClose={() => setPicker(false)}
        />
      )}{' '}
      {preview && (
        <PreviewModal resultId={preview} run={view.run} onClose={() => setPreview(undefined)} />
      )}
    </>
  );
}
