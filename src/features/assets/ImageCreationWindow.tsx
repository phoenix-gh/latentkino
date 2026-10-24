import { assembleAssetImagePrompt } from '../../shared/asset-image-prompt';
import { ImagePromptPreview } from './ImagePromptPreview';
import React, { useEffect, useRef, useState } from 'react';
import { Sparkles, ImagePlus, Check, ArrowDownToLine, History } from 'lucide-react';
import type { Asset, Project, Settings } from '../../shared/domain';
import type { ImageCreation } from './image-types';
import {
  Button,
  Field,
  Modal,
  MediaImage,
  Status,
  unwrap,
  type ViewProps,
} from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { NativeSelect } from '../../components/ui/native-select';
import { WorkflowWarning } from '../workflows/WorkflowWarning';
import './images.css';

export function ImageCreationWindow({
  project,
  asset,
  onClose,
  ...view
}: ViewProps & { project: Project; asset?: Asset; onClose: () => void }) {
  const draftKey = `image-creation-draft:${project.id}:${asset?.id ?? 'new'}`;
  const [draft] = useState<
    Partial<{
      source: 'workflow' | 'openai';
      workflowId: string;
      providerId: string;
      model: string;
      name: string;
      type: Asset['type'];
      prompt: string;
      size: string;
    }>
  >(() => {
    try {
      return JSON.parse(localStorage.getItem(draftKey) ?? '{}');
    } catch {
      return {};
    }
  });
  const [settings, setSettings] = useState<Settings>(),
    [records, setRecords] = useState<ImageCreation[]>([]),
    [selectedId, setSelectedId] = useState(''),
    [selectedFile, setSelectedFile] = useState('');
  const [source, setSource] = useState<'workflow' | 'openai'>(draft.source ?? 'workflow'),
    [workflowId, setWorkflowId] = useState(draft.workflowId ?? project.imageWorkflowId ?? ''),
    [providerId, setProviderId] = useState(draft.providerId ?? ''),
    [model, setModel] = useState(draft.model ?? 'gpt-image-1.5');
  const [name, setName] = useState(draft.name ?? asset?.name ?? ''),
    [type, setType] = useState<Asset['type']>(draft.type ?? asset?.type ?? 'character'),
    [prompt, setPrompt] = useState(draft.prompt ?? asset?.prompt ?? ''),
    [size, setSize] = useState(draft.size ?? '1024x1024'),
    [pending, setPending] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(
        draftKey,
        JSON.stringify({ source, workflowId, providerId, model, name, type, prompt, size }),
      );
    } catch {
      /* Draft persistence must not interrupt generation. */
    }
  }, [draftKey, source, workflowId, providerId, model, name, type, prompt, size]);
  const alive = useRef(true),
    submitting = useRef(false);
  useEffect(() => {
    alive.current = true;
    let loading = false;
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const rows = await unwrap(window.studio.images.list({ projectId: project.id }));
        if (alive.current) setRecords(rows);
      } catch (error) {
        console.error('图片创作记录读取失败', error);
      } finally {
        loading = false;
      }
    };
    void view.run(async () => {
      const value = await unwrap(window.studio.settings.list());
      if (!alive.current) return;
      setSettings(value);
      setWorkflowId((id) => id || value.workflows.find((w) => w.outputType === 'image')?.id || '');
      setProviderId((id) => id || value.providers.find((p) => p.enabled)?.id || '');
    });
    void load();
    const unsubscribe = window.studio.subscribe(() => void load()),
      timer = setInterval(() => void load(), 2000);
    return () => {
      alive.current = false;
      unsubscribe();
      clearInterval(timer);
    };
  }, [project.id]);
  const visible = records
      .filter((r) => !asset || r.assetId === asset.id)
      .slice()
      .reverse(),
    current = records.find((r) => r.id === selectedId) ?? visible[0],
    fileId = current?.fileIds.includes(selectedFile) ? selectedFile : current?.fileIds[0];
  const active = current && !['succeeded', 'failed', 'interrupted'].includes(current.status);
  const create = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    try {
      await view.run(async () => {
        const record = await unwrap(
          window.studio.images.create({
            projectId: project.id,
            assetId: asset?.id,
            source,
            prompt,
            name,
            assetType: type,
            size,
            workflowId: source === 'workflow' ? workflowId : undefined,
            providerId: source === 'openai' ? providerId : undefined,
            model: source === 'openai' ? model : undefined,
          }),
        );
        if (alive.current) {
          setRecords((rows) => [...rows.filter((r) => r.id !== record.id), record]);
          setSelectedId(record.id);
          setSelectedFile('');
        }
      });
    } finally {
      submitting.current = false;
      if (alive.current) setPending(false);
    }
  };
  const save = () =>
    view.run(async () => {
      if (!current || !fileId) return;
      await unwrap(window.studio.images.save({ creationId: current.id, fileId }));
      const rows = await unwrap(window.studio.images.list({ projectId: project.id }));
      if (alive.current) setRecords(rows);
      await view.refresh();
    });
  return (
    <Modal title="图片创作" wide onClose={onClose}>
      <div className="image-studio">
        <section className="image-controls" aria-label="创作参数">
          <div className="image-intro">
            <span className="image-eyebrow">CREATE AN IMAGE</span>
            <h3>把想象变成素材</h3>
            <p>描述画面，生成后挑选满意的版本。</p>
          </div>
          <div className="image-source" role="group" aria-label="生成方式">
            <button
              aria-pressed={source === 'workflow'}
              onClick={() => {
                setSource('workflow');
                if (size === 'auto') setSize('1024x1024');
              }}
            >
              ComfyUI 工作流
            </button>
            <button aria-pressed={source === 'openai'} onClick={() => setSource('openai')}>
              线上 API
            </button>
          </div>
          {source === 'workflow' ? (
            <Field label="图片工作流">
              <NativeSelect value={workflowId} onChange={(e) => setWorkflowId(e.target.value)}>
                <option value="">选择工作流</option>
                {settings?.workflows
                  .filter((w) => w.outputType === 'image')
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
              </NativeSelect>
            </Field>
          ) : (
            <>
              <Field label="API 服务" hint="使用模型与工作流中已配置的服务地址和密钥。">
                <NativeSelect value={providerId} onChange={(e) => setProviderId(e.target.value)}>
                  <option value="">选择服务</option>
                  {settings?.providers
                    .filter((p) => p.enabled)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </NativeSelect>
              </Field>
              <Field label="图片模型">
                <Input
                  value={model}
                  placeholder="例如 gpt-image-1.5"
                  onChange={(e) => setModel(e.target.value)}
                />
              </Field>
            </>
          )}
          <div className="image-fields">
            <Field label="素材名称">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：雨夜街道"
              />
            </Field>
            <Field label="类型">
              <NativeSelect
                value={type}
                disabled={!!asset}
                onChange={(e) => setType(e.target.value as Asset['type'])}
              >
                <option value="character">角色</option>
                <option value="scene">场景</option>
                <option value="prop">道具</option>
              </NativeSelect>
            </Field>
          </div>
          <Field label="画面描述">
            <Textarea
              rows={7}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="描述主体外貌、环境布局或道具细节…"
            />
          </Field>
          <ImagePromptPreview
            disabled={!prompt.trim()}
            prompt={assembleAssetImagePrompt({ type, prompt, project })}
          />
          <Field label="图片尺寸">
            <NativeSelect value={size} onChange={(e) => setSize(e.target.value)}>
              <option value="1024x1024">1:1 · 1024 × 1024</option>
              <option value="1536x864">16:9 · 1536 × 864</option>
              <option value="864x1536">9:16 · 864 × 1536</option>
              <option value="1536x1024">3:2 · 1536 × 1024</option>
              <option value="1024x1536">2:3 · 1024 × 1536</option>
              {source === 'openai' && <option value="auto">由模型决定</option>}
            </NativeSelect>
          </Field>
          <div className="image-submit">
            {source === 'workflow' && <WorkflowWarning workflowId={workflowId} />}
            <Button
              primary
              loading={pending}
              disabled={
                view.busy ||
                !prompt.trim() ||
                !name.trim() ||
                (source === 'workflow' ? !workflowId : !providerId || !model.trim())
              }
              onClick={create}
            >
              <Sparkles size={16} />
              生成图片
            </Button>
          </div>
          <p className="image-footnote">
            关闭窗口后任务继续，结果保留在创作记录中。
            {source === 'openai' ? '费用由所选 API 服务收取。' : ''}
          </p>
        </section>
        <section className="image-output" aria-label="生成结果">
          <div className="section-heading">
            <h3>{current?.name ?? '画面预览'}</h3>
            {current && <Status value={current.status} />}
          </div>
          <div className="image-stage">
            {fileId ? (
              <MediaImage fileId={fileId} alt={current?.name} />
            ) : (
              <div className="image-stage-empty">
                <ImagePlus size={38} />
                <h3>
                  {current?.status === 'unknown'
                    ? '请求结果待核实'
                    : current?.status === 'failed'
                      ? '这次生成未完成'
                      : active
                        ? '正在准备你的画面'
                        : '让第一个画面在这里诞生'}
                </h3>
                <p>
                  {current?.error ??
                    (active
                      ? '可以关闭窗口，稍后回来查看。'
                      : '从左侧选择生成方式，写下你想要的画面。')}
                </p>
              </div>
            )}
          </div>
          {current?.recoveryAvailable && current.status === 'failed' && (
            <Button
              disabled={view.busy}
              onClick={() =>
                view.run(async () => {
                  await unwrap(window.studio.images.retryDownload({ creationId: current.id }));
                  setRecords(await unwrap(window.studio.images.list({ projectId: project.id })));
                })
              }
            >
              重新下载图片
            </Button>
          )}
          {fileId && (
            <>
              <div className="image-result-tools">
                <span className="muted">{current?.fileIds.length} 张图片</span>
                <div className="row">
                  <Button
                    small
                    onClick={() => view.run(() => unwrap(window.studio.media.saveAs({ fileId })))}
                  >
                    <ArrowDownToLine size={15} />
                    导出
                  </Button>
                  <Button
                    primary
                    small
                    disabled={view.busy || !!current?.saved[fileId]}
                    onClick={save}
                  >
                    {current?.saved[fileId] ? (
                      <>
                        <Check size={15} />
                        已存入素材
                      </>
                    ) : (
                      '存入素材'
                    )}
                  </Button>
                </div>
              </div>
              <div className="image-thumbnails">
                {current?.fileIds.map((id) => (
                  <button
                    key={id}
                    aria-label="选择生成图片"
                    aria-pressed={fileId === id}
                    onClick={() => setSelectedFile(id)}
                  >
                    <MediaImage fileId={id} />
                  </button>
                ))}
              </div>
            </>
          )}
          {current?.error && fileId && <p className="muted">{current.error}</p>}
          {current && (
            <ImagePromptPreview
              label="本次提交提示词"
              title="本次提交提示词"
              prompt={current.finalPrompt ?? current.prompt}
            />
          )}
          <div className="image-history-heading">
            <History size={15} />
            <span>创作记录</span>
            <span className="muted">{visible.length}</span>
          </div>
          <div className="image-history">
            {visible.length ? (
              visible.map((r) => (
                <button
                  key={r.id}
                  className={current?.id === r.id ? 'selected' : ''}
                  onClick={() => {
                    setSelectedId(r.id);
                    setSelectedFile('');
                  }}
                >
                  <MediaImage fileId={r.fileIds[0]} />
                  <span>
                    <strong>{r.name}</strong>
                    <small>
                      {r.source === 'workflow' ? 'ComfyUI' : r.model} ·{' '}
                      {new Date(r.createdAt).toLocaleTimeString()}
                    </small>
                  </span>
                  <Status value={r.status} />
                </button>
              ))
            ) : (
              <p className="muted">生成的图片会保存在这里，随时挑选和使用。</p>
            )}
          </div>
        </section>
      </div>
    </Modal>
  );
}
