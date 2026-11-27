import { isWritingCancelled } from '../authoring/useStreamingGeneration';
import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { imageSizeRatio } from '../../shared/image-generation';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, History, ImagePlus, Trash2, Upload, ZoomIn, ArrowDownToLine } from 'lucide-react';
import { toast } from 'sonner';
import type { Asset, AssetVersion, Job, Project } from '../../shared/domain';
import { assetSummary, assetSummaryFields } from '../../shared/asset-content';
import { assetWithDraft, assetHistoryVersions } from '../../shared/asset-editing';
import { assetDesignSignature } from '../../shared/asset-template';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import {
  Button,
  Field,
  MediaImage,
  Modal,
  Status,
  mediaUrl,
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
import { CharacterTraitsField } from './CharacterTraitsField';
import { CharacterVoiceField } from './CharacterVoiceField';
import { AssetReferenceRetentionField } from './AssetReferenceRetentionField';
import { supportsDefaultReferenceRetention } from '../../shared/reference-retention';
import './asset-image-creation.css';
import { ImageViewer } from '../../renderer/ImageViewer';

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
  const expansionRequest = useRef<{ id: string; cancelled: boolean } | undefined>(undefined);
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
  const [selectedVersionId, setSelectedVersionId] = useState<string>();
  const [zoom, setZoom] = useState<AssetVersion>();
  const alive = useRef(true);
  const locked = useRef(false);
  const initializedContent = useRef(false);

  const activeJob = jobs.find((job) => job.assetId === asset.id && isJobFollowUpActive(job));
  const latestJob = jobs.filter((job) => job.assetId === asset.id).at(-1);
  const recoverableJob = canRetryImageDownload(activeJob ?? latestJob)
    ? (activeJob ?? latestJob)
    : undefined;
  const history = assetHistoryVersions(asset, versions, jobs).slice().reverse();
  const latestVersionId = history[0]?.id;
  const previousLatestId = useRef(latestVersionId);
  const preview =
    (selectedVersionId ? history.find((version) => version.id === selectedVersionId) : undefined) ??
    history[0];
  const adopted = !!preview && preview.id === asset.adoptedVersionId;
  const canDeletePreview = !!preview && !adopted && preview.assetId === asset.id;
  const busy = !!pending;

  // 新生成或导入图片出现时自动切到最新版本，避免仍停在之前查看的旧图上。
  useEffect(() => {
    if (latestVersionId && latestVersionId !== previousLatestId.current) {
      setSelectedVersionId(undefined);
    }
    previousLatestId.current = latestVersionId;
  }, [latestVersionId]);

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
      dirty,
      pending: busy,
      flush: async () => {
        if (ready) await flush();
        return { dirty: false };
      },
    });
    return () => onStateChange({ dirty: false, pending: false });
  }, [dirty, busy, ready, flush, onStateChange]);
  useEffect(() => registerUnsavedChanges(() => dirty || locked.current), [dirty]);

  async function runAction(name: string, action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setPending(name);
    try {
      await action();
    } catch (reason) {
      if (!isWritingCancelled(reason))
        toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      locked.current = false;
      if (alive.current) setPending('');
    }
  }

  async function closeEditor() {
    await runAction('close', async () => {
      if (ready) await flush();
      onClose();
    });
  }

  async function expandDescription(request: { id: string; cancelled: boolean }) {
    const saved = await flush();
    if (request.cancelled) return;
    await unwrap(
      window.studio.authoring.generateAssetStage({
        assetId: asset.id,
        videoId,
        draftRevision: saved.revision,
        stage: 'design',
        requestId: request.id,
      }),
    );
    if (alive.current) {
      await editing.reload();
      setDescriptionOpen(false);
    }
    await onRefresh();
  }

  async function toggleExpansion() {
    const active = expansionRequest.current;
    if (active) {
      if (!(await confirmAction(uiText('确定取消当前提示词编写？')))) return;
      if (expansionRequest.current !== active) return;
      active.cancelled = true;
      await unwrap(window.studio.authoring.cancel({ requestId: active.id }));
      toast.info(uiText('已取消编写。'));
      return;
    }
    const request = { id: crypto.randomUUID(), cancelled: false };
    expansionRequest.current = request;
    try {
      await runAction('expand', () => expandDescription(request));
    } finally {
      if (expansionRequest.current === request) expansionRequest.current = undefined;
    }
  }

  async function generateImage() {
    if (!connection.target) throw Error(uiText('请选择图片模型或工作流。'));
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
        imageSize: connection.size,
      }),
    );
    setDraft({
      ...source,
      prompt: assembled.text,
      promptDesignRevision: assetDesignSignature(source.design),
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
    toast.success(uiText('已采纳为正式素材。'), { duration: 3500 });
  }

  async function removeVersion(version: AssetVersion) {
    if (
      !(await confirmAction(uiText('删除这个历史版本？删除后无法恢复。'), {
        confirmLabel: uiText('删除'),
      }))
    )
      return;
    await unwrap(
      window.studio.assets.removeVersion({
        assetId: asset.id,
        versionId: version.id,
      }),
    );
    if (selectedVersionId === version.id) setSelectedVersionId(undefined);
    if (zoom?.id === version.id) setZoom(undefined);
    await onRefresh();
    toast.success(uiText('已删除历史版本。'), { duration: 3500 });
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
        onExpand={asset.type === 'other' ? undefined : () => setDescriptionOpen(true)}
        onGenerate={() => void runAction('generate', generateImage)}
        expanding={pending === 'expand'}
        generating={pending === 'generate' || !!activeJob}
        disabled={busy || !ready}
        expandDisabled={!draft.name.trim()}
        generateDisabled={
          !draft.name.trim() || !draft.design?.trim() || !connection.valid || !!activeJob
        }
      />
      {asset.type === 'character' && (
        <>
          <CharacterTraitsField asset={asset} disabled={!ready} onSaved={onRefresh} />
          <CharacterVoiceField asset={asset} disabled={!ready} onSaved={onRefresh} />
        </>
      )}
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
                  ? uiText('保存失败')
                  : !ready
                    ? uiText('读取草稿…')
                    : saving
                      ? uiText('保存中…')
                      : dirty
                        ? uiText('{0} 秒后自动保存', secondsUntilSave ?? 10)
                        : uiText('已自动保存')
              }
              statusTitle={error || uiText('last edit · 最近编辑')}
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
                {uiText('重试保存')}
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
            />
            {supportsDefaultReferenceRetention(asset.type) && (
              <AssetReferenceRetentionField
                asset={asset}
                disabled={busy || !ready}
                onSaved={onRefresh}
              />
            )}
          </>
        }
      >
        <section
          role="complementary"
          aria-label={videoId ? uiText('素材编辑') : uiText('共享素材编辑')}
          className="asset-image-creation"
        >
          <ImageCreationLayout controls={controls}>
            <button
              type="button"
              className="image-stage image-asset-preview"
              disabled={!preview}
              aria-label={uiText('放大预览参考图')}
              onClick={() => setZoom(preview)}
            >
              {latestJob && (latestJob.status !== 'succeeded' || latestJob.followUpStoppedAt) && (
                <span className="image-stage-status">
                  <Status
                    value={latestJob.followUpStoppedAt ? uiText('已停止跟进') : latestJob.status}
                  />
                </span>
              )}
              {preview ? (
                <>
                  <MediaImage fileId={preview.fileId} alt={draft.name} />
                  <span className="image-asset-zoom">
                    <ZoomIn size={15} />
                    {uiText('放大预览')}
                  </span>
                </>
              ) : (
                <div className="image-stage-empty">
                  <ImagePlus size={38} />
                  <h3>
                    {activeJob ? uiText('正在准备你的画面') : uiText('让第一个画面在这里诞生')}
                  </h3>
                  <p>{latestJob?.error || uiText('填写画面描述，或从简单描述扩写后生成。')}</p>
                </div>
              )}
            </button>
            <div className="image-result-tools image-asset-actions">
              <span>
                {preview ? (adopted ? uiText('已采纳') : uiText('待采纳')) : uiText('暂无图片')}
              </span>
              <div className="row">
                <Button small onClick={onHistory}>
                  <History size={15} />
                  {uiText('生成历史')}
                </Button>
                <Button
                  small
                  disabled={busy || !ready}
                  onClick={() => runAction('import', importImage)}
                >
                  <Upload size={15} />
                  {uiText('导入图片')}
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
                    {uiText('导出')}
                  </Button>
                )}
                {canDeletePreview && preview && (
                  <Button
                    small
                    disabled={busy}
                    aria-label={uiText('删除当前历史版本')}
                    title={uiText('删除当前选中的历史版本')}
                    onClick={() => runAction('remove-version', () => removeVersion(preview))}
                  >
                    <Trash2 size={15} />
                  </Button>
                )}
                {recoverableJob ? (
                  <Button small disabled={busy} onClick={() => runAction('retry', retryDownload)}>
                    {uiText('重新下载图片')}
                  </Button>
                ) : (
                  preview &&
                  !adopted && (
                    <Button
                      primary
                      small
                      disabled={busy || !ready}
                      title={uiText('采纳当前选中的图片及生成时的完整快照，保留之后的最近编辑。')}
                      onClick={() => runAction('adopt', adoptImage)}
                    >
                      <Check size={15} />
                      {uiText('采纳')}
                    </Button>
                  )
                )}
              </div>
            </div>
            <div className="image-history-heading">
              <History size={15} />
              <span>{uiText('生成记录')}</span>
              <span className="muted">{history.length}</span>
            </div>
            <div className="image-asset-history">
              {history.map((version) => {
                const isSelected = preview?.id === version.id;
                return (
                  <button
                    type="button"
                    key={version.id}
                    className={isSelected ? 'is-selected' : undefined}
                    aria-pressed={isSelected}
                    aria-label={uiText(
                      '选择历史图片 {0}',
                      new Date(version.createdAt).toLocaleString(getInterfaceLanguage()),
                    )}
                    onClick={() => setSelectedVersionId(version.id)}
                  >
                    <MediaImage fileId={version.fileId} alt={draft.name} />
                    <span className="image-asset-history-meta">
                      <time dateTime={version.createdAt}>
                        {new Date(version.createdAt).toLocaleTimeString(getInterfaceLanguage())}
                      </time>
                      {version.id === asset.adoptedVersionId && (
                        <Badge variant="secondary">{uiText('已采纳')}</Badge>
                      )}
                    </span>
                  </button>
                );
              })}
              {!history.length && (
                <p className="muted">{uiText('生成或导入的图片会保存在这里。')}</p>
              )}
            </div>
          </ImageCreationLayout>
        </section>
      </ImageCreationEditorFrame>
      {descriptionOpen && (
        <Modal
          title={uiText('简单描述')}
          onClose={() => {
            if (!busy) setDescriptionOpen(false);
          }}
        >
          <Field label={uiText('简单描述')}>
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
              {uiText('关闭')}
            </Button>
            <Button
              primary
              loading={pending === 'expand'}
              cancelable={pending === 'expand'}
              disabled={
                pending !== 'expand' && (busy || !assetSummary(draft).trim() || !draft.name.trim())
              }
              onClick={() => void toggleExpansion()}
            >
              {pending === 'expand' ? uiText('取消编写') : uiText('扩写画面描述')}
            </Button>
          </div>
        </Modal>
      )}
      {zoom && (
        <Modal title={uiText('参考图预览')} wide onClose={() => setZoom(undefined)}>
          <ImageViewer src={mediaUrl(zoom.fileId)} alt={draft.name} />
        </Modal>
      )}
    </>
  );
}
