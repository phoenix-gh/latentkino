import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Check, History, ImagePlus, Sparkles } from 'lucide-react';
import type { Asset, Project } from '../../shared/domain';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { assetSummaryFields } from '../../shared/asset-content';
import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import { toast } from 'sonner';
import type { AssetEditorState } from './asset-editor-state';
import {
  Button,
  Field,
  MediaImage,
  Modal,
  Status,
  unwrap,
  type ViewProps,
} from '../../renderer/ui';
import { Textarea } from '../../components/ui/textarea';
import { ImageGenerationHint } from '../settings/ImageGenerationHint';
import type { ImageCreation } from './image-types';
import { resolveInitialImageContent, type ImageCreationDraft } from './image-creation-selection';
import { ImageCreationLayout } from './ImageCreationLayout';
import { ImageAssetHeading, ImageAssetFields, ImageCreationDraftNote } from './ImageAssetIdentity';
import { ImageCreationEditorFrame } from './ImageCreationEditorFrame';
import { promptWithReferenceLabels } from './reference-description';
import { ImageDescriptionComposer } from './ImageDescriptionComposer';
import { ImageTemplateTools } from './ImageTemplateTools';
import { useImageCreationOptions } from './useImageCreationOptions';
import { discardNewCreationContent, newCreationDraftKey } from './new-creation-draft';
import './images.css';

type StandaloneImageCreationEditorProps = ViewProps & {
  project: Project;
  asset?: Asset;
  onClose: () => void;
  onStateChange?: (state: AssetEditorState) => void;
};

/** 未存入素材前只维护创作草稿；后台任务、结果和已存入关系继续使用原有图片创作记录。 */
export function StandaloneImageCreationEditor({
  project,
  asset,
  onClose,
  onStateChange,
  ...view
}: StandaloneImageCreationEditorProps) {
  const draftKey = asset
    ? `image-creation-draft:${project.id}:${asset.id}`
    : newCreationDraftKey(project.id);
  const [storedDraft] = useState<ImageCreationDraft>(() => {
    try {
      return JSON.parse(localStorage.getItem(draftKey) ?? '{}');
    } catch {
      return {};
    }
  });
  const [initialContent] = useState(() => resolveInitialImageContent(storedDraft, asset));
  const [name, setName] = useState(asset?.name ?? storedDraft.name ?? '');
  const [type, setType] = useState<Asset['type']>(asset?.type ?? storedDraft.type ?? 'character');
  const [brief, setBrief] = useState(initialContent.brief);
  const [design, setDesign] = useState(initialContent.design);
  const [referenceImages, setReferenceImages] = useState(storedDraft.referenceImages ?? []);
  const [finalPrompt, setFinalPrompt] = useState(initialContent.finalPrompt);
  const [templateSelections, setTemplateSelections] = useState(initialContent.templateSelections);
  const [records, setRecords] = useState<ImageCreation[]>([]);
  const [creationIds, setCreationIds] = useState<string[]>(() =>
    Array.isArray(storedDraft.creationIds) ? storedDraft.creationIds : [],
  );
  const [selectedId, setSelectedId] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [simpleDescription, setSimpleDescription] = useState('');
  const [expandOpen, setExpandOpen] = useState(false);
  const [expanding, setExpanding] = useState(false);
  const [pending, setPending] = useState(false);
  const alive = useRef(true);
  const submitting = useRef(false);
  // 新建创作存入素材后即完成，不再写回本机草稿，下次创作从空白开始。
  const draftFinished = useRef(false);
  const expansionPending = useRef(false);
  const expansionRequest = useRef<{ id: string; cancelled: boolean } | undefined>(undefined);
  const options = useImageCreationOptions(project, storedDraft, true);
  const visible = records
    .filter((record) => creationIds.includes(record.id) && (!asset || record.assetId === asset.id))
    .slice()
    .reverse();
  const current = visible.find((record) => record.id === selectedId) ?? visible[0];
  const fileId = current?.fileIds.includes(selectedFile) ? selectedFile : current?.fileIds[0];
  const active = current && isJobFollowUpActive(current);
  const controlsBusy = view.busy || pending || expanding;

  useEffect(() => {
    onStateChange?.({
      dirty: false,
      pending: pending || expanding,
      flush: async () => ({ dirty: false }),
    });
    return () => onStateChange?.({ dirty: false, pending: false });
  }, [pending, expanding, onStateChange]);
  useEffect(() => registerUnsavedChanges(() => submitting.current || expansionPending.current), []);

  useEffect(() => {
    if (draftFinished.current) return;
    try {
      localStorage.setItem(
        draftKey,
        JSON.stringify({
          // 配置仍在读取时也保存输入，连接字段先保留旧快照，避免覆盖原服务选择。
          ...(options.ready ? options.connectionDraft : storedDraft),
          name,
          type,
          brief,
          design,
          referenceImages,
          creationIds,
          templateSelections,
          finalPrompt,
        } satisfies ImageCreationDraft),
      );
    } catch {
      // 浏览器存储不可用时保留当前输入；不会提前创建或改写数据库中的素材。
    }
  }, [
    draftKey,
    options.ready,
    options.source,
    options.workflowId,
    options.providerId,
    options.modelId,
    options.model,
    options.manualApi,
    options.size,
    name,
    type,
    brief,
    design,
    referenceImages,
    creationIds,
    templateSelections,
    finalPrompt,
  ]);

  useEffect(() => {
    alive.current = true;
    let activeWindow = true;
    let loading = false;
    let hasActiveRecords = false;
    async function loadRecords() {
      if (loading) return;
      loading = true;
      try {
        const rows = await unwrap(window.studio.images.list({ projectId: project.id }));
        if (activeWindow && alive.current) {
          hasActiveRecords = rows.some(isJobFollowUpActive);
          setRecords(rows);
        }
      } catch (error) {
        console.error(uiText('图片创作记录读取失败'), error);
      } finally {
        loading = false;
      }
    }
    void loadRecords();
    const unsubscribe = window.studio.subscribe(() => void loadRecords());
    const timer = window.setInterval(() => {
      if (hasActiveRecords) void loadRecords();
    }, 2000);
    return () => {
      activeWindow = false;
      alive.current = false;
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [project.id]);

  function closeEditor() {
    onClose();
  }

  function openExpansion() {
    setSimpleDescription(brief);
    setExpandOpen(true);
  }

  async function expandDescription() {
    const active = expansionRequest.current;
    if (active) {
      if (!(await confirmAction(uiText('确定取消当前提示词编写？')))) return;
      if (expansionRequest.current !== active) return;
      active.cancelled = true;
      await unwrap(window.studio.authoring.cancel({ requestId: active.id }));
      toast.info(uiText('已取消编写。'));
      return;
    }
    if (expansionPending.current || !simpleDescription.trim()) return;
    const request = { id: crypto.randomUUID(), cancelled: false };
    expansionRequest.current = request;
    expansionPending.current = true;
    setExpanding(true);
    const submittedBrief = simpleDescription;
    setBrief(submittedBrief);
    try {
      await view.run(async () => {
        try {
          const result = await unwrap(
            window.studio.authoring.generateImageCreationStage({
              projectId: project.id,
              assetType: type,
              name,
              stage: 'design',
              brief: submittedBrief,
              design: promptWithReferenceLabels(design, referenceImages),
              prompt: finalPrompt,
              templateSelections,
              assetId: asset?.id,
              requestId: request.id,
            }),
          );
          if (!alive.current) return;
          setDesign(result.text);
          setExpandOpen(false);
        } catch (error) {
          if (!request.cancelled) throw error;
        }
      });
    } finally {
      expansionPending.current = false;
      if (expansionRequest.current === request) expansionRequest.current = undefined;
      if (alive.current) setExpanding(false);
    }
  }

  async function create() {
    if (submitting.current || !options.valid || !design.trim() || !name.trim()) return;
    submitting.current = true;
    setPending(true);
    try {
      await view.run(async () => {
        // 图片提示词仅按模板组装；主输入始终是画面描述，隐藏的提交正文独立保存。
        const composed = await unwrap(
          window.studio.authoring.generateImageCreationStage({
            projectId: project.id,
            assetType: type,
            name,
            stage: 'imagePrompt',
            brief,
            design: promptWithReferenceLabels(design, referenceImages),
            prompt: finalPrompt,
            templateSelections,
            assetId: asset?.id,
            imageSize: options.size,
          }),
        );
        if (alive.current) {
          setFinalPrompt(composed.text);
        }
        const record = await unwrap(
          window.studio.images.create({
            projectId: project.id,
            assetId: asset?.id,
            source: options.source,
            prompt: composed.text,
            name,
            assetType: type,
            brief,
            design,
            templateSelections,
            size: options.size,
            referenceImageIds: referenceImages.map((image) => image.id),
            workflowId: options.source === 'workflow' ? options.workflowId : undefined,
            providerId: options.source === 'openai' ? options.providerId : undefined,
            model: options.source === 'openai' ? options.model : undefined,
            modelId:
              options.source === 'openai' && !options.manualApi ? options.modelId : undefined,
          }),
        );
        if (alive.current) {
          setCreationIds((ids) => [...ids, record.id]);
          setRecords((rows) => [...rows.filter((existing) => existing.id !== record.id), record]);
          setSelectedId(record.id);
          setSelectedFile('');
        }
      });
    } finally {
      submitting.current = false;
      if (alive.current) setPending(false);
    }
  }

  function finishNewDraft() {
    draftFinished.current = true;
    discardNewCreationContent(project.id);
  }

  async function save() {
    await view.run(async () => {
      if (!current || !fileId) return;
      await unwrap(window.studio.images.save({ creationId: current.id, fileId }));
      if (!asset) finishNewDraft();
      const rows = await unwrap(window.studio.images.list({ projectId: project.id }));
      if (alive.current) setRecords(rows);
      await view.refresh();
    });
  }

  async function retryDownload() {
    if (!current) return;
    await view.run(async () => {
      await unwrap(window.studio.images.retryDownload({ creationId: current.id }));
      const rows = await unwrap(window.studio.images.list({ projectId: project.id }));
      if (alive.current) setRecords(rows);
    });
  }

  const templateAsset = asset
    ? {
        ...asset,
        name,
        type,
        ...assetSummaryFields(type, brief),
        design,
        prompt: finalPrompt,
        templateSelections,
      }
    : undefined;
  const templateTools = (
    <ImageTemplateTools
      project={project}
      assetType={type}
      selections={templateSelections}
      onChange={setTemplateSelections}
      asset={templateAsset}
      disabled={controlsBusy}
    />
  );
  const controls = (
    <>
      <ImageDescriptionComposer
        projectId={project.id}
        references={referenceImages}
        onReferencesChange={(images, description) => {
          setReferenceImages(images);
          if (description !== undefined) setDesign(description);
        }}
        value={design}
        onChange={setDesign}
        modelControl={options.modelControl}
        sizeControl={options.sizeControl}
        onExpand={type === 'other' ? undefined : openExpansion}
        onGenerate={() => void create()}
        expanding={expanding}
        generating={pending || !!active}
        disabled={controlsBusy}
        generateDisabled={!options.ready || !options.valid || !design.trim() || !name.trim()}
        hint={
          <ImageGenerationHint
            project={project}
            settings={options.settings}
            target={options.target}
            spec={project.defaultSpec}
            manualApi={
              options.source === 'openai' && options.manualApi
                ? { providerId: options.providerId, model: options.model, size: options.size }
                : undefined
            }
          />
        }
      />
      <ImageCreationDraftNote />
      {options.manualControls && (
        <fieldset disabled={controlsBusy} className="image-manual-wrapper">
          {options.manualControls}
        </fieldset>
      )}
    </>
  );

  return (
    <ImageCreationEditorFrame
      identity={
        asset ? (
          <ImageAssetHeading name={name} type={type} status={uiText('创作草稿')} />
        ) : (
          <ImageAssetFields
            name={name}
            type={type}
            disabled={controlsBusy}
            onNameChange={setName}
            onTypeChange={(nextType) => {
              setType(nextType);
              setTemplateSelections(undefined);
            }}
          />
        )
      }
      headerActions={templateTools}
      onClose={() => void closeEditor()}
    >
      <ImageCreationLayout controls={controls}>
        <div className="image-stage">
          {current && (current.status !== 'succeeded' || current.followUpStoppedAt) && (
            <span className="image-stage-status">
              <Status value={current.followUpStoppedAt ? uiText('已停止跟进') : current.status} />
            </span>
          )}
          {fileId ? (
            <MediaImage fileId={fileId} alt={current?.name} />
          ) : (
            <div className="image-stage-empty">
              <ImagePlus size={38} />
              <h3>
                {current?.followUpStoppedAt
                  ? uiText('已停止跟进')
                  : current?.status === 'unknown'
                    ? uiText('请求结果待核实')
                    : current?.status === 'failed'
                      ? uiText('这次生成未完成')
                      : active
                        ? uiText('正在准备你的画面')
                        : uiText('让第一个画面在这里诞生')}
              </h3>
              <p>
                {current?.error ??
                  (active
                    ? uiText('可以收起编辑器，稍后回来查看。')
                    : uiText('选择图片模型，写下你想要的画面。'))}
              </p>
            </div>
          )}
        </div>
        <div className="image-result-tools image-asset-actions">
          <span>{fileId ? current?.fileIds.length + uiText(' 张图片') : uiText('暂无图片')}</span>
          <div className="row">
            {current?.recoveryAvailable && current.status === 'failed' && (
              <Button small disabled={view.busy} onClick={() => void retryDownload()}>
                {uiText('重新下载图片')}
              </Button>
            )}
            {fileId && (
              <>
                <Button
                  small
                  disabled={view.busy}
                  onClick={() => view.run(() => unwrap(window.studio.media.saveAs({ fileId })))}
                >
                  <ArrowDownToLine size={15} />
                  {uiText('导出')}
                </Button>
                <Button
                  primary
                  small
                  disabled={view.busy || !!current?.saved[fileId]}
                  onClick={() => void save()}
                >
                  {current?.saved[fileId] ? (
                    <>
                      <Check size={15} />
                      {uiText('已存入素材')}
                    </>
                  ) : (
                    uiText('存入素材')
                  )}
                </Button>
              </>
            )}
          </div>
        </div>
        {visible.length > 0 && (
          <div className="image-history-heading">
            <History size={15} />
            <span>{uiText('生成记录')}</span>
            <span className="muted">{visible.length}</span>
          </div>
        )}
        {fileId && (
          <div className="image-thumbnails">
            {current?.fileIds.map((id) => (
              <button
                type="button"
                key={id}
                aria-label={uiText('选择生成图片')}
                aria-pressed={fileId === id}
                onClick={() => setSelectedFile(id)}
              >
                <MediaImage fileId={id} />
              </button>
            ))}
          </div>
        )}
        {visible.length > 0 && (
          <div className="image-history">
            {visible.map((record) => (
              <button
                type="button"
                key={record.id}
                className={current?.id === record.id ? 'selected' : ''}
                onClick={() => {
                  setSelectedId(record.id);
                  setSelectedFile('');
                }}
              >
                <MediaImage fileId={record.fileIds[0]} />
                <span>
                  <strong>{record.name}</strong>
                  <small>
                    {record.source === 'workflow' ? 'ComfyUI' : record.model} ·{' '}
                    {new Date(record.createdAt).toLocaleTimeString(getInterfaceLanguage())}
                  </small>
                </span>
                <Status value={record.followUpStoppedAt ? uiText('已停止跟进') : record.status} />
              </button>
            ))}
          </div>
        )}
        {current && (
          <details className="image-submission-details">
            <summary>{uiText('生成详情')}</summary>
            <dl>
              <dt>{uiText('实际提交提示词')}</dt>
              <dd>{current.finalPrompt ?? current.prompt}</dd>
              {current.error && (
                <>
                  <dt>{uiText('任务详情')}</dt>
                  <dd>{current.error}</dd>
                </>
              )}
            </dl>
          </details>
        )}
      </ImageCreationLayout>
      {expandOpen && (
        <Modal
          title={uiText('简单描述')}
          onClose={() => {
            if (!expanding) setExpandOpen(false);
          }}
        >
          <Field label={uiText('简单描述')}>
            <Textarea
              rows={6}
              value={simpleDescription}
              disabled={expanding}
              onChange={(event) => {
                setSimpleDescription(event.target.value);
                setBrief(event.target.value);
              }}
              placeholder={uiText('写下角色、场景或道具的简单想法…')}
            />
          </Field>
          <div className="modal-actions">
            <Button disabled={expanding} onClick={() => setExpandOpen(false)}>
              {uiText('关闭')}
            </Button>
            <Button
              primary
              loading={expanding}
              cancelable={expanding}
              disabled={!expanding && !simpleDescription.trim()}
              onClick={() => void expandDescription()}
            >
              <Sparkles size={15} />
              {expanding ? uiText('取消编写') : uiText('扩写画面描述')}
            </Button>
          </div>
        </Modal>
      )}
    </ImageCreationEditorFrame>
  );
}
