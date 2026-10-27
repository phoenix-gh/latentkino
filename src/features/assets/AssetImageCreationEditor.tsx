import { imageSizeRatio } from '../../shared/image-generation';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, History, ImagePlus, Upload, ZoomIn, ArrowDownToLine } from 'lucide-react';
import { toast } from 'sonner';
import type { Asset, AssetVersion, Job, Project } from '../../shared/domain';
import { assetSummary, assetSummaryFields } from '../../shared/asset-content';
import {
  assetWithDraft,
  assetHistoryVersions,
  latestAssetCandidate,
} from '../../shared/asset-editing';
import { assetDesignSignature } from '../../shared/asset-template';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { registerUnsavedChanges, confirmAction } from '../../renderer/dialogs';
import {
  Button,
  Field,
  MediaImage,
  Modal,
  Status,
  unwrap,
  type ViewProps,
} from '../../renderer/ui';
import { Badge } from '../../components/ui/badge';
import { Textarea } from '../../components/ui/textarea';
import { canRetryImageDownload, ImageGenerationHint } from '../settings/ImageGenerationHint';
import type { AssetEditorState } from './asset-editor-state';
import type { ImageCreationDraft } from './image-creation-selection';
import { useAssetDraft } from './useAssetDraft';
import { useImageCreationOptions } from './useImageCreationOptions';
import { ImageCreationLayout } from './ImageCreationLayout';
import { ImageAssetHeading, ImageCreationDraftNote } from './ImageAssetIdentity';
import { ImageCreationEditorFrame } from './ImageCreationEditorFrame';
import { promptWithReferenceLabels } from './reference-description';
import { ImageDescriptionComposer } from './ImageDescriptionComposer';
import { ImageTemplateTools } from './ImageTemplateTools';
import './asset-image-creation.css';

type AssetImageCreationEditorProps = ViewProps & {
  videoId?: string;
  headerActions?: ReactNode;
  project: Project;
  asset: Asset;
  versions: AssetVersion[];
  jobs: Job[];
  onRefresh: () => Promise<void>;
  onClose: () => void;
  onHistory: () => void;
  onStateChange: (state: AssetEditorState) => void;
  onJob: (job: Job) => void;
};

/** 已有素材复用图片创作外观；last edit、生成快照和正式采纳仍由各自的服务管理。 */
export function AssetImageCreationEditor({
  videoId,
  headerActions,
  project,
  asset,
  versions,
  jobs,
  onRefresh,
  onClose,
  onHistory,
  onStateChange,
  onJob,
  ...view
}: AssetImageCreationEditorProps) {
  const editing = useAssetDraft(asset);
  const { draft, setDraft, dirty, ready, saving, error, secondsUntilSave, flush } = editing;
  const draftKey = `image-creation-draft:${project.id}:${asset.id}`;
  const [preferences] = useState<ImageCreationDraft>(() => {
    try {
      return JSON.parse(localStorage.getItem(draftKey) ?? '{}');
    } catch {
      return {};
    }
  });
  const connection = useImageCreationOptions(project, preferences, false);
  const [pending, setPending] = useState('');
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [templateDirty, setTemplateDirty] = useState(false);
  const [zoom, setZoom] = useState<AssetVersion>();
  const alive = useRef(true);
  const locked = useRef(false);
  const initializedContent = useRef(false);

  const activeJob = jobs.find((job) => job.assetId === asset.id && isJobFollowUpActive(job));
  const latestJob = jobs.filter((job) => job.assetId === asset.id).at(-1);
  const recoverableJob = canRetryImageDownload(activeJob ?? latestJob)
    ? (activeJob ?? latestJob)
    : undefined;
  const preview = latestAssetCandidate(asset, versions, jobs);
  const history = assetHistoryVersions(asset, versions, jobs).slice().reverse();
  const adopted = !!preview && preview.id === asset.adoptedVersionId;
  const busy = !!pending;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!ready || initializedContent.current) return;
    initializedContent.current = true;
    // 旧素材只有图片提示词时，用它作为初始画面描述；不读取旧窗口缓存覆盖数据库草稿。
    if (draft.design === undefined && draft.prompt) setDraft({ ...draft, design: draft.prompt });
  }, [ready, draft, setDraft]);
  useEffect(() => {
    if (!connection.ready) return;
    try {
      localStorage.setItem(
        draftKey,
        JSON.stringify({ ...preferences, ...connection.connectionDraft }),
      );
    } catch {
      // 连接偏好写入失败不影响数据库中的最近编辑与生成输入。
    }
  }, [draftKey, preferences, connection.ready, connection.connectionDraft]);
  useEffect(() => {
    onStateChange({
      dirty: dirty || templateDirty,
      pending: busy,
      flush: async () => {
        if (ready) await flush();
        return { dirty: templateDirty };
      },
    });
    return () => onStateChange({ dirty: false, pending: false });
  }, [dirty, templateDirty, busy, ready, flush, onStateChange]);
  useEffect(
    () => registerUnsavedChanges(() => dirty || templateDirty || locked.current),
    [dirty, templateDirty],
  );

  async function runAction(name: string, action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setPending(name);
    try {
      await action();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      locked.current = false;
      if (alive.current) setPending('');
    }
  }

  async function closeEditor() {
    await runAction('close', async () => {
      if (ready) await flush();
      if (templateDirty && !(await confirmAction('模板有未保存修改，放弃并关闭？'))) return;
      onClose();
    });
  }

  async function expandDescription() {
    const saved = await flush();
    await unwrap(
      window.studio.authoring.generateAssetStage({
        assetId: asset.id,
        videoId,
        draftRevision: saved.revision,
        stage: 'design',
      }),
    );
    if (alive.current) {
      await editing.reload();
      setDescriptionOpen(false);
    }
    await onRefresh();
  }

  async function generateImage() {
    if (!connection.target) throw Error('请选择图片模型或工作流。');
    const saved = await flush();
    const source = assetWithDraft(asset, saved);
    const assembled = await unwrap(
      window.studio.authoring.generateImageCreationStage({
        projectId: project.id,
        assetId: asset.id,
        draftRevision: saved.revision,
        assetType: source.type,
        name: source.name,
        stage: 'imagePrompt',
        brief: assetSummary(source),
        design: promptWithReferenceLabels(source.design ?? '', source.referenceImages),
        prompt: source.prompt,
        templateSelections: source.templateSelections,
      }),
    );
    setDraft({
      ...source,
      prompt: assembled.text,
      promptFormat: 'complete',
      promptDesignRevision: assetDesignSignature(source.design),
      templateSelections: {
        ...source.templateSelections,
        imagePrompt: assembled.templateVersionId,
      },
    });
    const submitted = await flush();
    const width = Number(connection.size.split('x')[0]);
    const height = Number(connection.size.split('x')[1]);
    const job = await unwrap(
      window.studio.jobs.generateAsset({
        assetId: asset.id,
        videoId,
        draftRevision: submitted.revision,
        ...(source.referenceImages?.length
          ? { references: [], referenceImageIds: source.referenceImages.map((image) => image.id) }
          : {}),
        imageGeneration: connection.target,
        parameters:
          Number.isFinite(width) && Number.isFinite(height)
            ? { width, height, size: connection.size, aspectRatio: imageSizeRatio(connection.size) }
            : { size: connection.size },
      }),
    );
    onJob(job);
    await onRefresh();
  }

  async function importImage() {
    const saved = await flush();
    await unwrap(window.studio.assets.import({ assetId: asset.id, draftRevision: saved.revision }));
    await onRefresh();
  }

  async function adoptImage() {
    if (!preview) return;
    await flush();
    await unwrap(
      window.studio.assets.adopt({
        assetId: asset.id,
        versionId: preview.id,
        expectedRevision: asset.revision,
      }),
    );
    await onRefresh();
    toast.success('已采纳为正式素材。', { duration: 3500 });
  }

  async function retryDownload() {
    if (!recoverableJob) return;
    const job = await unwrap(window.studio.jobs.retryImageDownload({ jobId: recoverableJob.id }));
    onJob(job);
    await onRefresh();
  }

  const controls = (
    <>
      <ImageDescriptionComposer
        projectId={project.id}
        references={draft.referenceImages ?? []}
        onReferencesChange={(referenceImages, description) =>
          setDraft({ ...draft, referenceImages, design: description ?? draft.design })
        }
        value={draft.design ?? ''}
        onChange={(design) => setDraft({ ...draft, design })}
        modelControl={connection.modelControl}
        sizeControl={connection.sizeControl}
        hint={
          <ImageGenerationHint
            project={project}
            settings={connection.settings}
            target={connection.target}
            spec={project.defaultSpec}
          />
        }
        onExpand={() => setDescriptionOpen(true)}
        onGenerate={() => void runAction('generate', generateImage)}
        expanding={pending === 'expand'}
        generating={pending === 'generate' || !!activeJob}
        disabled={busy || !ready}
        expandDisabled={!draft.name.trim()}
        generateDisabled={
          !draft.name.trim() || !draft.design?.trim() || !connection.valid || !!activeJob
        }
      />
      <ImageCreationDraftNote />
    </>
  );

  return (
    <>
      <ImageCreationEditorFrame
        onClose={() => void closeEditor()}
        identity={
          <div className="image-identity-group">
            <ImageAssetHeading
              name={draft.name}
              type={draft.type}
              status={
                error
                  ? '保存失败'
                  : !ready
                    ? '读取草稿…'
                    : saving
                      ? '保存中…'
                      : dirty
                        ? `${secondsUntilSave ?? 10} 秒后自动保存`
                        : '已自动保存'
              }
              statusTitle={error || 'last edit · 最近编辑'}
            />
            {error && (
              <Button
                small
                disabled={busy}
                onClick={() =>
                  runAction('save', async () => {
                    await editing.retrySave();
                  })
                }
              >
                重试保存
              </Button>
            )}
          </div>
        }
        headerActions={
          <>
            {headerActions}
            <ImageTemplateTools
              project={project}
              assetType={draft.type}
              selections={draft.templateSelections}
              onChange={(templateSelections) => setDraft({ ...draft, templateSelections })}
              asset={draft}
              disabled={busy || !ready}
              onDirtyChange={setTemplateDirty}
            />
          </>
        }
      >
        <section
          role="complementary"
          aria-label={videoId ? '素材编辑' : '共享素材编辑'}
          className="asset-image-creation"
        >
          <ImageCreationLayout controls={controls}>
            <button
              type="button"
              className="image-stage image-asset-preview"
              disabled={!preview}
              aria-label="放大预览参考图"
              onClick={() => setZoom(preview)}
            >
              {latestJob && (latestJob.status !== 'succeeded' || latestJob.followUpStoppedAt) && (
                <span className="image-stage-status">
                  <Status value={latestJob.followUpStoppedAt ? '已停止跟进' : latestJob.status} />
                </span>
              )}
              {preview ? (
                <>
                  <MediaImage fileId={preview.fileId} alt={draft.name} />
                  <span className="image-asset-zoom">
                    <ZoomIn size={15} />
                    放大预览
                  </span>
                </>
              ) : (
                <div className="image-stage-empty">
                  <ImagePlus size={38} />
                  <h3>{activeJob ? '正在准备你的画面' : '让第一个画面在这里诞生'}</h3>
                  <p>{latestJob?.error || '填写画面描述，或从简单描述扩写后生成。'}</p>
                </div>
              )}
            </button>
            <div className="image-result-tools image-asset-actions">
              <span>{preview ? (adopted ? '已采纳' : '待采纳') : '暂无图片'}</span>
              <div className="row">
                <Button small onClick={onHistory}>
                  <History size={15} />
                  生成历史
                </Button>
                <Button
                  small
                  disabled={busy || !ready}
                  onClick={() => runAction('import', importImage)}
                >
                  <Upload size={15} />
                  导入图片
                </Button>
                {preview && (
                  <Button
                    small
                    disabled={busy}
                    onClick={() =>
                      view.run(() => unwrap(window.studio.media.saveAs({ fileId: preview.fileId })))
                    }
                  >
                    <ArrowDownToLine size={15} />
                    导出
                  </Button>
                )}
                {recoverableJob ? (
                  <Button small disabled={busy} onClick={() => runAction('retry', retryDownload)}>
                    重新下载图片
                  </Button>
                ) : (
                  preview &&
                  !adopted && (
                    <Button
                      primary
                      small
                      disabled={busy || !ready}
                      title="采纳图片及生成时的完整快照，保留之后的最近编辑。"
                      onClick={() => runAction('adopt', adoptImage)}
                    >
                      <Check size={15} />
                      采纳
                    </Button>
                  )
                )}
              </div>
            </div>
            <div className="image-history-heading">
              <History size={15} />
              <span>生成记录</span>
              <span className="muted">{history.length}</span>
            </div>
            <div className="image-asset-history">
              {history.map((version) => (
                <button
                  type="button"
                  key={version.id}
                  aria-label={`查看生成图片 ${new Date(version.createdAt).toLocaleString()}`}
                  onClick={() => setZoom(version)}
                >
                  <MediaImage fileId={version.fileId} alt={draft.name} />
                  <span className="image-asset-history-meta">
                    <time dateTime={version.createdAt}>
                      {new Date(version.createdAt).toLocaleTimeString()}
                    </time>
                    {version.id === asset.adoptedVersionId && (
                      <Badge variant="secondary">已采纳</Badge>
                    )}
                  </span>
                </button>
              ))}
              {!history.length && <p className="muted">生成或导入的图片会保存在这里。</p>}
            </div>
          </ImageCreationLayout>
        </section>
      </ImageCreationEditorFrame>
      {descriptionOpen && (
        <Modal
          title="简单描述"
          onClose={() => {
            if (!busy) setDescriptionOpen(false);
          }}
        >
          <Field label="简单描述">
            <Textarea
              rows={9}
              disabled={busy}
              value={assetSummary(draft)}
              onChange={(event) =>
                setDraft({ ...draft, ...assetSummaryFields(draft.type, event.target.value) })
              }
            />
          </Field>
          <div className="modal-actions">
            <Button disabled={busy} onClick={() => setDescriptionOpen(false)}>
              关闭
            </Button>
            <Button
              primary
              loading={pending === 'expand'}
              disabled={busy || !assetSummary(draft).trim() || !draft.name.trim()}
              onClick={() => runAction('expand', expandDescription)}
            >
              扩写画面描述
            </Button>
          </div>
        </Modal>
      )}
      {zoom && (
        <Modal title="参考图预览" wide onClose={() => setZoom(undefined)}>
          <MediaImage fileId={zoom.fileId} className="full-preview" alt={draft.name} />
        </Modal>
      )}
    </>
  );
}
