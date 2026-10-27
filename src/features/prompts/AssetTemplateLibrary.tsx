import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import React, { useEffect, useRef, useState } from 'react';
import { Copy, Eye, Plus, Save, Archive } from 'lucide-react';
import type { Asset, Project } from '../../shared/domain';
import {
  ASSET_TEMPLATE_STAGE_LABELS,
  ASSET_TEMPLATE_TYPE_LABELS,
  type AssetTemplateAssetType,
  type AssetTemplateListItem,
  type AssetTemplateStage,
  type AssetTemplateVersion,
} from '../../shared/asset-template';
import { Button, Field, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { NativeSelect } from '../../components/ui/native-select';
import { TemplateTextEditor } from './TemplateTextEditor';
import { buildTemplateEditorContext } from './placeholder-catalog';
import { ASSET_TEMPLATE_VARIABLES } from './asset-template-catalog';
import type { TemplatePreviewProvider } from './editor-types';
import './asset-template.css';

type Props = {
  project?: Project;
  asset?: Asset;
  initialAssetType?: AssetTemplateAssetType;
  initialStage?: AssetTemplateStage;
  onDirtyChange?: (dirty: boolean) => void;
};

/** 设置与资产入口共用模板管理，预览始终使用传入的资产草稿，不替用户保存。 */
export function AssetTemplateLibrary({
  project,
  asset,
  initialAssetType = 'character',
  initialStage = 'design',
  onDirtyChange,
}: Props) {
  const [templates, setTemplates] = useState<AssetTemplateListItem[]>([]);
  const [assetType, setAssetType] = useState(initialAssetType);
  const [stage, setStage] = useState(initialStage);
  const [selectedId, setSelectedId] = useState('');
  const [versionId, setVersionId] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [taskPrompt, setTaskPrompt] = useState('');
  const [baseline, setBaseline] = useState('');
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<{ system: string; task: string; label: string }>();
  const previewSequence = useRef(0);
  const alive = useRef(true);
  const selectedTemplate = templates.find((template) => template.id === selectedId);
  const filteredTemplates = templates.filter(
    (template) =>
      template.assetType === assetType &&
      template.stage === stage &&
      (showArchived || !template.archived || template.id === selectedId) &&
      `${template.name} ${template.description}`.toLowerCase().includes(search.toLowerCase()),
  );
  const editable =
    creating || (!!selectedTemplate && !selectedTemplate.builtin && !selectedTemplate.archived);
  const dirty =
    editable && baseline !== JSON.stringify([name, description, systemPrompt, taskPrompt]);
  const editorContext = buildTemplateEditorContext(`asset:${assetType}:${stage}`, {
    assetType,
    allowedVariables: ASSET_TEMPLATE_VARIABLES.map(([key]) => key),
    unavailableReason: asset ? '打开预览后读取当前资产草稿。' : '尚未选择具体资产，当前值不可用。',
  });

  useEffect(() => {
    alive.current = true;
    let live = true;
    void unwrap(window.studio.assetTemplates.list({ includeArchived: true }))
      .then((rows) => {
        if (!live) return;
        setTemplates(rows);
        const selectedVersionId =
          asset?.templateSelections?.[initialStage] ??
          project?.assetTemplateDefaults?.[initialAssetType]?.[initialStage];
        const initial =
          rows.find(
            (template) =>
              template.assetType === initialAssetType &&
              template.stage === initialStage &&
              template.versions.some((version) => version.id === selectedVersionId),
          ) ??
          rows.find(
            (template) =>
              template.assetType === initialAssetType && template.stage === initialStage,
          );
        if (initial)
          loadTemplate(
            initial,
            initial.versions.find((version) => version.id === selectedVersionId),
          );
      })
      .catch((error) => setNotice(error.message));
    return () => {
      live = false;
      alive.current = false;
      previewSequence.current++;
    };
  }, []);
  useEffect(() => {
    onDirtyChange?.(dirty);
    const unregisterUnsavedChanges = registerUnsavedChanges(() => dirty || pending);
    return () => {
      onDirtyChange?.(false);
      unregisterUnsavedChanges();
    };
  }, [dirty, pending, onDirtyChange]);

  function clearPreview() {
    previewSequence.current++;
    setPreview(undefined);
  }

  function loadTemplate(template: AssetTemplateListItem, requestedVersion?: AssetTemplateVersion) {
    const version = requestedVersion ?? template.versions.at(-1)!;
    setSelectedId(template.id);
    setVersionId(version.id);
    setAssetType(template.assetType);
    setStage(template.stage);
    setCreating(false);
    setName(template.name);
    setDescription(template.description);
    setSystemPrompt(version.systemPrompt);
    setTaskPrompt(version.taskPrompt);
    setBaseline(
      JSON.stringify([
        template.name,
        template.description,
        version.systemPrompt,
        version.taskPrompt,
      ]),
    );
    clearPreview();
  }

  async function discardAllowed() {
    return !dirty || (await confirmAction('模板有未保存修改，放弃并切换？'));
  }

  async function chooseTemplate(template: AssetTemplateListItem) {
    if (pending || !(await discardAllowed())) return;
    loadTemplate(template);
  }

  async function changeCategory(nextType: AssetTemplateAssetType, nextStage: AssetTemplateStage) {
    if (pending || (!creating && !(await discardAllowed()))) return;
    setAssetType(nextType);
    setStage(nextStage);
    clearPreview();
    if (!creating) {
      const first = templates.find(
        (template) =>
          template.assetType === nextType && template.stage === nextStage && !template.archived,
      );
      if (first) loadTemplate(first);
      else initializeTemplateDraft(nextType, nextStage);
    }
  }

  async function startNew(nextType = assetType, nextStage = stage, copy = false) {
    if (!copy && !(await discardAllowed())) return;
    initializeTemplateDraft(nextType, nextStage, copy);
  }

  function initializeTemplateDraft(
    nextType: AssetTemplateAssetType,
    nextStage: AssetTemplateStage,
    copy = false,
  ) {
    setCreating(true);
    setSelectedId('');
    setVersionId('');
    setAssetType(nextType);
    setStage(nextStage);
    const nextName = copy ? `${name}（副本）` : '';
    const nextDescription = copy ? description : '';
    const nextSystem = copy ? systemPrompt : '';
    const nextTask = copy ? taskPrompt : '{{asset_description}}';
    setName(nextName);
    setDescription(nextDescription);
    setSystemPrompt(nextSystem);
    setTaskPrompt(nextTask);
    setBaseline(JSON.stringify([nextName, nextDescription, nextSystem, nextTask]));
    clearPreview();
  }

  async function perform(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setNotice('');
    try {
      await action();
    } catch (error) {
      if (alive.current) setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      if (alive.current) setPending(false);
    }
  }

  async function saveTemplate() {
    await perform(async () => {
      const content = { name, description, systemPrompt, taskPrompt };
      const saved = creating
        ? await unwrap(window.studio.assetTemplates.create({ ...content, assetType, stage }))
        : await unwrap(
            window.studio.assetTemplates.saveVersion({
              ...content,
              templateId: selectedTemplate!.id,
              expectedRevision: selectedTemplate!.revision,
            }),
          );
      if (!alive.current) return;
      setTemplates((current) => [...current.filter((template) => template.id !== saved.id), saved]);
      loadTemplate(saved);
      setNotice('资产模板已保存，已有资产继续使用各自选择的版本。');
    });
  }

  async function archiveTemplate() {
    if (
      !selectedTemplate ||
      !(await confirmAction(`归档「${selectedTemplate.name}」？已有资产仍可读取原版本。`))
    )
      return;
    await perform(async () => {
      await unwrap(
        window.studio.assetTemplates.archive({
          templateId: selectedTemplate.id,
          expectedRevision: selectedTemplate.revision,
        }),
      );
      const rows = await unwrap(window.studio.assetTemplates.list({ includeArchived: true }));
      if (!alive.current) return;
      setTemplates(rows);
      const next = rows.find(
        (template) =>
          template.assetType === assetType && template.stage === stage && !template.archived,
      );
      if (next) loadTemplate(next);
      setNotice('模板已归档，原有版本引用已保留。');
    });
  }

  function requestPreview(mode: 'example' | 'current', pair = { systemPrompt, taskPrompt }) {
    return unwrap(
      window.studio.assetTemplates.preview({
        projectId: project?.id,
        assetId: asset?.id,
        assetType,
        stage,
        mode,
        ...pair,
        assetOverrides: asset
          ? {
              name: asset.name,
              type: asset.type,
              brief: asset.brief,
              description: asset.description,
              design: asset.design,
              prompt: asset.prompt,
              templateSelections: asset.templateSelections,
            }
          : undefined,
      }),
    );
  }

  function fieldPreview(field: 'systemPrompt' | 'taskPrompt'): TemplatePreviewProvider {
    return async ({ mode, template }) => {
      const result = await requestPreview(mode, { systemPrompt, taskPrompt, [field]: template });
      const system = result.messages?.[0].content;
      const task = result.messages?.[1].content;
      return {
        text: result.messages ? `系统提示词：\n${system}\n\n任务提示词：\n${task}` : undefined,
        system,
        task,
        descriptors: result.descriptors,
        values: result.values,
        errors: result.errors,
        unavailableReason: result.errors[0],
      };
    };
  }

  async function showPreview(mode: 'example' | 'current') {
    const sequence = ++previewSequence.current;
    await perform(async () => {
      const result = await requestPreview(mode);
      if (sequence !== previewSequence.current || !alive.current) return;
      if (!result.messages) throw Error(result.errors[0]);
      setPreview({
        system: result.messages[0].content,
        task: result.messages[1].content,
        label: mode === 'example' ? '示例内容' : '当前资产草稿',
      });
    });
  }

  return (
    <section className="asset-template-library" aria-label="资产模板管理">
      <NoticeToast message={notice} />
      <div className="section-heading">
        <div>
          <h2>资产模板库</h2>
          <p className="muted">
            按资产类型和环节独立选择。内置模板可复制，保存自定义模板会新增版本。
          </p>
        </div>
        <Button disabled={pending} onClick={() => startNew()}>
          <Plus size={16} />
          新建模板
        </Button>
      </div>
      <div className="asset-template-filters">
        <Field label="模板资产类型">
          <NativeSelect
            value={assetType}
            disabled={pending}
            onChange={(event) =>
              changeCategory(event.target.value as AssetTemplateAssetType, stage)
            }
          >
            {Object.entries(ASSET_TEMPLATE_TYPE_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="模板环节">
          <NativeSelect
            value={stage}
            disabled={pending}
            onChange={(event) =>
              changeCategory(assetType, event.target.value as AssetTemplateStage)
            }
          >
            {Object.entries(ASSET_TEMPLATE_STAGE_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="搜索资产模板">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="名称或用途"
          />
        </Field>
      </div>
      <label className="check-row">
        <input
          type="checkbox"
          checked={showArchived}
          onChange={(event) => setShowArchived(event.target.checked)}
        />
        显示归档模板
      </label>
      <div className="asset-template-workspace">
        <nav className="asset-template-list" aria-label="资产模板列表">
          {filteredTemplates.map((template) => (
            <button
              key={template.id}
              type="button"
              aria-label={`选择模板 ${template.name}`}
              aria-pressed={selectedId === template.id}
              onClick={() => chooseTemplate(template)}
            >
              <strong>{template.name}</strong>
              <span>
                {template.builtin ? '内置' : '自定义'} ·{' '}
                {ASSET_TEMPLATE_STAGE_LABELS[template.stage]}
                {template.archived ? ' · 已归档' : ''}
              </span>
              <small>{template.description}</small>
            </button>
          ))}
        </nav>
        <div className="asset-template-form">
          <div className="form-grid">
            <Field label="模板名称">
              <Input
                value={name}
                disabled={!editable || pending}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            {selectedTemplate && (
              <Field label="版本记录">
                <NativeSelect
                  value={versionId}
                  disabled={pending}
                  onChange={async (event) => {
                    const nextVersionId = event.target.value;
                    if (await discardAllowed())
                      loadTemplate(
                        selectedTemplate,
                        selectedTemplate.versions.find((version) => version.id === nextVersionId),
                      );
                  }}
                >
                  {selectedTemplate.versions.map((version) => (
                    <option key={version.id} value={version.id}>
                      v{version.version} · {new Date(version.createdAt).toLocaleString()}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            )}
          </div>
          <Field label="模板用途说明">
            <Textarea
              rows={2}
              value={description}
              disabled={!editable || pending}
              onChange={(event) => setDescription(event.target.value)}
            />
          </Field>
          <Field label="系统提示词">
            <TemplateTextEditor
              aria-label="系统提示词模板"
              className="code-input"
              rows={5}
              value={systemPrompt}
              readOnly={!editable}
              disabled={pending}
              editorContext={editorContext}
              previewProvider={fieldPreview('systemPrompt')}
              onChange={(event) => {
                setSystemPrompt(event.target.value);
                clearPreview();
              }}
            />
          </Field>
          <Field label="任务提示词">
            <TemplateTextEditor
              aria-label="任务提示词模板"
              className="code-input"
              rows={6}
              value={taskPrompt}
              readOnly={!editable}
              disabled={pending}
              editorContext={editorContext}
              previewProvider={fieldPreview('taskPrompt')}
              onChange={(event) => {
                setTaskPrompt(event.target.value);
                clearPreview();
              }}
            />
          </Field>
          <div className="row asset-template-actions">
            <Button disabled={pending} onClick={() => void showPreview('example')}>
              <Eye size={16} />
              示例预览
            </Button>
            <Button
              disabled={pending || !asset || asset.type !== assetType}
              title={!asset ? '从具体资产打开可查看当前值' : undefined}
              onClick={() => void showPreview('current')}
            >
              当前资产预览
            </Button>
            {selectedTemplate && (
              <Button disabled={pending} onClick={() => startNew(assetType, stage, true)}>
                <Copy size={16} />
                复制为自定义模板
              </Button>
            )}
            {editable && (
              <Button
                primary
                disabled={pending || !name.trim()}
                onClick={() => void saveTemplate()}
              >
                <Save size={16} />
                {creating ? '保存为新模板' : '保存新版本'}
              </Button>
            )}
            {selectedTemplate && !selectedTemplate.builtin && !selectedTemplate.archived && (
              <Button disabled={pending} onClick={() => void archiveTemplate()}>
                <Archive size={16} />
                归档模板
              </Button>
            )}
          </div>
          {preview && (
            <div className="asset-template-preview">
              <p className="muted">{preview.label} · 仅展开模板，不调用模型</p>
              <Field label="完整系统提示词预览">
                <Textarea rows={5} readOnly value={preview.system} />
              </Field>
              <Field label="完整任务提示词预览">
                <Textarea rows={6} readOnly value={preview.task} />
              </Field>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
