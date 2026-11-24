import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import {
  Download,
  ImagePlus,
  Info,
  LoaderCircle,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { confirmAction } from '../../renderer/dialogs';
import { Button, Modal, STATUS, Status, mediaUrl, unwrap } from '../../renderer/ui';
import { ImageViewer } from '../../renderer/ImageViewer';
import { NoticeToast } from '../../renderer/NoticeToast';
import { ToolImagePromptInput } from './ToolPromptInputs';
import { ToolReferenceImage } from './ToolReferenceImage';
import { useToolHistory } from './useToolHistory';
import { importPastedFiles, useToolMediaPaste } from './useToolMediaPaste';
import { toolMediaKind } from './media-formats';
import type { ToolHistoryItem, ToolMedia } from './types';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { ActionMenu } from '../../components/action-menu/ActionMenu';
import { FavoritePicker } from '../favorites/FavoritePicker';
import { FavoriteButton } from '../favorites/FavoriteButton';
import { ToolImageComparison, type ComparisonImage } from './ToolImageComparison';
import type { Settings, ImageGenerationTarget } from '../../shared/domain';
import { imageModelChoices, imageSizePromptText } from '../../shared/image-generation';
import { NativeSelect } from '../../components/ui/native-select';
import {
  IMAGE_TOOL_RATIOS,
  IMAGE_TOOL_RESOLUTIONS,
  imageToolApiSize,
  imageToolSpec,
  type ImageToolResolution,
} from './image-options';
import { useAgentDraft } from './useAgentDraft';
import type { AgentImageDraft } from '../agent/types';

type ImageDraft = {
  prompt: string;
  references: ToolMedia[];
  aspectRatio: string;
  resolution: ImageToolResolution;
  target?: ImageGenerationTarget;
};
const DRAFT_KEY = 'image-tool-draft-v1';
const EMPTY_IMAGE_DRAFT: ImageDraft = {
  prompt: '',
  references: [],
  aspectRatio: '1:1',
  resolution: '1K',
};

/** 接口未返回进度时只展示真实阶段，不用计时器伪造百分比。 */
function imageTaskLabel(job: ToolHistoryItem): string {
  if (job.followUpStoppedAt) return uiText('已停止跟进');
  if (job.cancelRequested && isJobFollowUpActive(job)) return uiText('取消中');
  const label = STATUS[job.status] ?? job.status;
  return job.status === 'running' && Number.isFinite(job.progress)
    ? `${label} · ${Math.round(Math.max(0, Math.min(100, job.progress!)))}%`
    : label;
}
function readDraft(): ImageDraft {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null');
    if (draft && typeof draft.prompt === 'string' && Array.isArray(draft.references))
      return {
        prompt: draft.prompt,
        references: draft.references,
        target: draft.target,
        aspectRatio: IMAGE_TOOL_RATIOS.includes(draft.aspectRatio) ? draft.aspectRatio : '1:1',
        resolution: IMAGE_TOOL_RESOLUTIONS.includes(draft.resolution) ? draft.resolution : '1K',
      };
  } catch {}
  return EMPTY_IMAGE_DRAFT;
}

export function ImageToolPage({ settings }: { settings: Settings }) {
  const [draft, setDraft] = useState(readDraft);
  const [pending, setPending] = useState(false);
  const [importing, setImporting] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [submittedTask, setSubmittedTask] = useState<ToolHistoryItem>();
  const [offset, setOffset] = useState(0);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const [comparing, setComparing] = useState(false);
  const [comparisonImages, setComparisonImages] = useState<ComparisonImage[]>([]);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [zoomFileId, setZoomFileId] = useState<string>();
  const [detailId, setDetailId] = useState<string>();
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [historyMenu, setHistoryMenu] = useState<{ left: number; top: number; resultId: string }>();
  const [removingId, setRemovingId] = useState('');
  const history = useToolHistory('h3-image', offset, { selectedId });
  const current =
    history.items.find((item) => item.id === selectedId) ??
    (history.selected?.id === selectedId ? history.selected : undefined) ??
    (submittedTask?.id === selectedId ? submittedTask : undefined) ??
    history.items[0];
  const fileId = current?.results[0]?.fileId;
  const detail = detailId ? history.items.find((item) => item.id === detailId) : undefined;
  const effectiveTarget = draft.target ?? settings.imageGenerationDefaults;
  const requestedSpec = imageToolSpec(draft.aspectRatio, draft.resolution);
  const selectedImageModel =
    effectiveTarget?.source === 'openai'
      ? imageModelChoices(settings).find(
          ({ provider, model }) =>
            provider.id === effectiveTarget.modelRef.providerId &&
            model.id === effectiveTarget.modelRef.modelId,
        )
      : undefined;
  const sizeDescription = selectedImageModel
    ? uiText(
        '实际提交尺寸：{0}。按模型支持尺寸匹配，优先保持比例，再匹配分辨率。',
        imageSizePromptText(imageToolApiSize(selectedImageModel.model, requestedSpec)),
      )
    : effectiveTarget?.source === 'workflow'
      ? uiText(
          '工作流尺寸：{0} × {1}，按长边计算分辨率。',
          requestedSpec.width,
          requestedSpec.height,
        )
      : uiText('请选择可用的生图方式。');
  const targets = [
    ...settings.workflows
      .filter((workflow) => workflow.enabled && workflow.outputType === 'image')
      .map((workflow) => ({
        label: `ComfyUI · ${workflow.name}`,
        value: JSON.stringify({ source: 'workflow', workflowId: workflow.id }),
      })),
    ...imageModelChoices(settings).map(({ provider, model }) => ({
      label: `${provider.name} · ${model.name || model.model}`,
      value: JSON.stringify({
        source: 'openai',
        modelRef: { providerId: provider.id, modelId: model.id },
      }),
    })),
  ];
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {}
  }, [draft]);
  useEffect(() => {
    if (history.error) showNotice(history.error);
  }, [history.error]);
  useAgentDraft({
    kind: 'image',
    enabled: true,
    onApply: applyAgentDraft,
    onError: showNotice,
  });
  useToolMediaPaste({
    disabled: importing,
    pickerSelector: favoritesOpen ? '.favorite-picker-grid' : undefined,
    onError: showNotice,
    onFiles: async (files) => {
      if (files.some((file) => toolMediaKind(file.name) !== 'image'))
        throw new Error(uiText('图片生成只接受参考图片。'));
      setImporting(true);
      try {
        const media = await importPastedFiles(files, 'h3-image');
        addReferences(media);
        setFavoritesOpen(false);
        showNotice(uiText('已添加 {0} 张参考图片。', media.length));
      } finally {
        setImporting(false);
      }
    },
  });
  function showNotice(message: string) {
    setNotice((current) => ({ message, sequence: current.sequence + 1 }));
  }
  /** 外部 agent 只覆盖它给出的字段，生图方式等其余输入保持不变。 */
  function applyAgentDraft(agentDraft: AgentImageDraft) {
    setDraft((current) => ({ ...current, ...agentDraft }));
    showNotice(uiText('已填入外部 agent 提供的提示词，请检查后生成。'));
  }
  function resetDraft() {
    setDraft(EMPTY_IMAGE_DRAFT);
    showNotice(uiText('已清空图片生成输入。'));
    document.getElementById('image-tool-prompt')?.focus();
  }
  function addReferences(media: ToolMedia[]) {
    setDraft((current) => ({
      ...current,
      references: [...current.references, ...media],
    }));
  }
  async function useHistoryImage(resultId: string) {
    if (importing) return;
    setImporting(true);
    try {
      const image = await unwrap(window.studio.h3Tool.importHistoryImage({ resultId }));
      addReferences([image]);
      showNotice(uiText('已加入参考图片。'));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }
  async function pickReferences() {
    if (importing) return;
    setImporting(true);
    try {
      const selection = await unwrap(
        window.studio.desktop.chooseFiles({
          title: uiText('选择参考图片'),
          kind: 'open',
          extensions: ['png', 'jpg', 'jpeg', 'webp'],
          multiple: true,
        }),
      );
      if (!selection?.paths.length) return;
      const media = await unwrap(
        window.studio.h3Tool.importMedia({
          paths: selection.paths,
          kind: 'image',
          toolKind: 'h3-image',
        }),
      );
      addReferences(media);
      setFavoritesOpen(false);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }
  async function generate() {
    if (pending) return;
    if (!draft.prompt.trim()) return showNotice(uiText('请先填写图片提示词。'));
    setPending(true);
    try {
      const job = await unwrap(window.studio.h3Tool.generateImage(draft));
      // 入队返回后立即显示任务，随后由真实历史和 job.updated 事件接管状态。
      setSubmittedTask({ ...job, results: [] });
      setSelectedId(job.id);
      setOffset(0);
      showNotice(uiText('图片任务已加入队列。'));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }
  async function save() {
    if (!fileId) return;
    try {
      await unwrap(window.studio.media.saveAs({ fileId, defaultName: '生成图片.png' }));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    }
  }
  function toggleComparison(image: ComparisonImage) {
    setComparisonImages((current) =>
      current.some((selected) => selected.id === image.id)
        ? current.filter((selected) => selected.id !== image.id)
        : [...current, image],
    );
  }

  async function deleteHistory(item: ToolHistoryItem) {
    if (removingId || isJobFollowUpActive(item)) return;
    setRemovingId(item.id);
    try {
      if (
        !(await confirmAction(
          uiText('删除这条图片生成历史及其生成文件？已导出的文件和输入参考图会保留。'),
          {
            title: uiText('删除图片历史'),
            confirmLabel: uiText('删除'),
          },
        ))
      )
        return;
      const removed = await unwrap(window.studio.h3Tool.remove({ jobId: item.id }));
      if (submittedTask?.id === item.id) setSubmittedTask(undefined);
      if (selectedId === item.id)
        setSelectedId(history.items.find((entry) => entry.id !== item.id)?.id ?? '');
      if (item.results.some((result) => result.fileId === zoomFileId)) setZoomFileId(undefined);
      setComparisonImages((images) => images.filter((image) => image.id !== item.id));
      // 删除分页最后一条时回到上一页，避免留在已经不存在的空页。
      if (history.items.length === 1 && offset) setOffset(Math.max(0, offset - 20));
      showNotice(
        removed.failedFiles.length
          ? uiText(
              '历史记录已删除，{0} 个文件未能删除，请检查文件占用。',
              removed.failedFiles.length,
            )
          : uiText('图片历史记录和生成文件已删除。'),
      );
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setRemovingId('');
    }
  }
  return (
    <section className="h3-tool-page image-tool-page">
      <div className="page-heading">
        <h1>{uiText('图片生成')}</h1>
      </div>
      <div className="h3-tool-layout">
        <section className="h3-tool-controls" aria-label={uiText('图片生成输入')}>
          <div className="image-tool-editor">
            <section>
              <div className="image-tool-references">
                {draft.references.map((media, index) => (
                  <div key={`${media.fileId}-${index}`}>
                    <ToolReferenceImage media={media} />
                    <button
                      className="image-tool-reference-remove"
                      aria-label={uiText('移除参考图片 {0}', index + 1)}
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          references: current.references.filter(
                            (_, position) => position !== index,
                          ),
                        }))
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="h3-material-placeholder"
                  title={uiText('选择参考图片，或按 Ctrl+V 粘贴')}
                  disabled={importing}
                  onClick={() => setFavoritesOpen(true)}
                >
                  <Plus size={23} />
                  <span>{importing ? uiText('正在添加…') : uiText('添加参考素材')}</span>
                </button>
              </div>
            </section>
            <div className="image-tool-prompt">
              <div className="image-tool-composer">
                <label className="image-tool-composer-label" htmlFor="image-tool-prompt">
                  {uiText('画面描述')}
                </label>
                <ToolImagePromptInput
                  className="rounded-none border-0 bg-transparent px-4 shadow-none focus-visible:ring-0 dark:bg-transparent"
                  id="image-tool-prompt"
                  aria-label={uiText('图片提示词')}
                  value={draft.prompt}
                  onValueChange={(prompt) => setDraft((current) => ({ ...current, prompt }))}
                  placeholder={uiText(
                    '描述画面内容、构图、风格；使用参考图时说明希望保留和修改的部分',
                  )}
                />
                <div className="image-tool-composer-toolbar">
                  <div className="image-tool-options">
                    <NativeSelect
                      className="border-0 bg-transparent shadow-none dark:bg-transparent"
                      aria-label={uiText('生图方式')}
                      value={draft.target ? JSON.stringify(draft.target) : ''}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          target: event.target.value ? JSON.parse(event.target.value) : undefined,
                        }))
                      }
                    >
                      <option value="">{uiText('默认生图方式')}</option>
                      {targets.map((target) => (
                        <option key={target.value} value={target.value}>
                          {target.label}
                        </option>
                      ))}
                    </NativeSelect>
                    <NativeSelect
                      className="border-0 bg-transparent shadow-none dark:bg-transparent"
                      aria-label={uiText('图片比例')}
                      value={draft.aspectRatio}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, aspectRatio: event.target.value }))
                      }
                    >
                      {IMAGE_TOOL_RATIOS.map((ratio) => (
                        <option key={ratio} value={ratio}>
                          {ratio}
                        </option>
                      ))}
                    </NativeSelect>
                    <NativeSelect
                      className="border-0 bg-transparent shadow-none dark:bg-transparent"
                      aria-label={uiText('图片分辨率')}
                      title={sizeDescription}
                      value={draft.resolution}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          resolution: event.target.value as ImageToolResolution,
                        }))
                      }
                    >
                      {IMAGE_TOOL_RESOLUTIONS.map((resolution) => (
                        <option key={resolution} value={resolution}>
                          {resolution}
                        </option>
                      ))}
                    </NativeSelect>
                    <span
                      className="icon-button"
                      role="img"
                      tabIndex={0}
                      title={sizeDescription}
                      aria-label={sizeDescription}
                    >
                      <Info size={14} />
                    </span>
                  </div>
                  <div className="image-tool-submit-actions">
                    <Button
                      disabled={pending || importing}
                      onClick={resetDraft}
                      title={uiText('清空描述和参考图，恢复默认生成参数')}
                    >
                      {uiText('清空')}
                    </Button>
                    <Button
                      primary
                      loading={pending}
                      disabled={pending || importing}
                      onClick={generate}
                    >
                      <Sparkles size={16} />
                      {uiText('生成图片')}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
        <aside className="h3-tool-output" aria-label={uiText('图片预览与生成历史')}>
          <section className="h3-preview-panel">
            <div className="h3-section-heading">
              <h2>{uiText('图片预览')}</h2>
            </div>
            <div className="h3-video-preview">
              {fileId ? (
                <button
                  className="image-tool-preview-button"
                  aria-label={uiText('放大查看生成图片')}
                  title={uiText('点击放大')}
                  onClick={() => setZoomFileId(fileId)}
                >
                  <img
                    className="image-tool-preview"
                    src={mediaUrl(fileId)}
                    alt={uiText('生成图片预览')}
                  />
                </button>
              ) : (
                <div className="h3-preview-empty">
                  {current && isJobFollowUpActive(current) ? (
                    <LoaderCircle size={32} className="spin" />
                  ) : (
                    <ImagePlus size={32} />
                  )}
                  {current ? (
                    <>
                      <strong role="status" aria-live="polite">
                        {uiText(imageTaskLabel(current))}
                      </strong>
                      <span>{current.snapshot.prompt}</span>
                      {current.error && (
                        <details className="image-tool-task-error">
                          <summary>{uiText('查看任务详情')}</summary>
                          {current.error}
                        </details>
                      )}
                    </>
                  ) : (
                    <span>{uiText('生成的图片会显示在这里')}</span>
                  )}
                </div>
              )}
            </div>
            <div className="h3-preview-toolbar">
              {current && (
                <>
                  <Status value={current.status} />
                  <div className="h3-preview-actions">
                    {current.status === 'succeeded' && current.results[0] && (
                      <FavoriteButton
                        key={current.results[0].id}
                        resultId={current.results[0].id}
                        onNotice={showNotice}
                      />
                    )}
                    <Button
                      small
                      title={uiText('恢复本次输入')}
                      onClick={() => {
                        const input = current.snapshot.tool!.input;
                        setDraft({
                          prompt: input.prompt,
                          references: input.references,
                          aspectRatio: current.snapshot.tool?.imageOptions?.aspectRatio ?? '1:1',
                          resolution: current.snapshot.tool?.imageOptions?.resolution ?? '1K',
                          target: current.snapshot.tool?.imageOptions?.target,
                        });
                      }}
                    >
                      <RotateCcw size={14} />
                      {uiText('恢复输入')}
                    </Button>
                    {fileId && (
                      <Button small onClick={save}>
                        <Download size={14} />
                        {uiText('保存图片')}
                      </Button>
                    )}
                  </div>
                </>
              )}
            </div>
          </section>
          <section className="h3-history-panel" aria-label={uiText('图片生成历史')}>
            <div className="h3-section-heading">
              <h2>{uiText('生成历史')}</h2>
              <div className="h3-history-comparison-actions">
                <small className="muted">
                  {comparing
                    ? uiText('已选 {0} 张', comparisonImages.length)
                    : uiText('{0} 次生成', history.total)}
                </small>
                {comparing && (
                  <Button
                    small
                    disabled={comparisonImages.length < 2}
                    onClick={() => setComparisonOpen(true)}
                  >
                    {uiText('滑动对比')}
                  </Button>
                )}
                <Button
                  small
                  disabled={!comparing && !history.items.some((item) => item.results[0])}
                  onClick={() => {
                    setComparing(!comparing);
                    setComparisonImages([]);
                  }}
                >
                  {comparing ? uiText('取消对比') : uiText('对比图片')}
                </Button>
              </div>
            </div>
            <div className="h3-history-list">
              {history.items.map((item, index) => (
                <div
                  key={item.id}
                  className="h3-history-card"
                  onContextMenu={(event) => {
                    const result = item.results[0];
                    if (!result || importing) return;
                    event.preventDefault();
                    setHistoryMenu({
                      left: event.clientX,
                      top: event.clientY,
                      resultId: result.id,
                    });
                  }}
                >
                  <button
                    className={`h3-history-item${current?.id === item.id ? ' selected' : ''}`}
                    aria-pressed={current?.id === item.id}
                    aria-label={uiText('查看图片任务 {0}', item.id)}
                    title={uiText('双击查看图片和提示词')}
                    onClick={() => setSelectedId(item.id)}
                    onDoubleClick={() => setDetailId(item.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        setSelectedId(item.id);
                        setDetailId(item.id);
                      }
                    }}
                  >
                    <div className="h3-history-cover">
                      {item.results[0] ? (
                        <img src={mediaUrl(item.results[0].fileId)} alt={uiText('历史生成图片')} />
                      ) : (
                        <span className="h3-history-placeholder">
                          {isJobFollowUpActive(item) ? (
                            <LoaderCircle size={24} className="spin" />
                          ) : (
                            <ImagePlus size={24} />
                          )}
                          <span>{uiText(imageTaskLabel(item))}</span>
                        </span>
                      )}
                    </div>
                    <div className="h3-history-caption">
                      <small>
                        {item.snapshot.mode === 'Reference' ? uiText('参考生图') : uiText('文生图')}
                      </small>
                      <small>
                        {new Date(item.createdAt).toLocaleString(getInterfaceLanguage())}
                      </small>
                    </div>
                  </button>
                  {comparing && (
                    <label className="h3-history-compare-select">
                      <input
                        type="checkbox"
                        aria-label={uiText('选择对比图片 {0}', item.id)}
                        checked={comparisonImages.some((image) => image.id === item.id)}
                        disabled={!item.results[0]}
                        onChange={() =>
                          toggleComparison({
                            id: item.id,
                            fileId: item.results[0].fileId,
                            label: uiText(
                              '图片 {0} · {1}',
                              offset + index + 1,
                              new Date(item.createdAt).toLocaleString(getInterfaceLanguage()),
                            ),
                          })
                        }
                      />
                      {uiText('对比')}
                    </label>
                  )}
                  {!comparing && (
                    <button
                      type="button"
                      className="h3-history-delete"
                      aria-label={uiText('删除图片历史')}
                      title={
                        isJobFollowUpActive(item)
                          ? uiText('任务结束后可删除')
                          : uiText('删除历史记录和生成文件')
                      }
                      disabled={!!removingId || isJobFollowUpActive(item)}
                      onClick={() => void deleteHistory(item)}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {history.total > 20 && (
              <div className="h3-history-paging">
                <Button small disabled={!offset} onClick={() => setOffset(offset - 20)}>
                  {uiText('上一页')}
                </Button>
                <Button
                  small
                  disabled={offset + 20 >= history.total}
                  onClick={() => setOffset(offset + 20)}
                >
                  {uiText('下一页')}
                </Button>
              </div>
            )}
          </section>
        </aside>
      </div>
      {favoritesOpen && (
        <FavoritePicker
          toolKind="h3-image"
          imagesOnly
          multiple
          onLocalUpload={pickReferences}
          uploading={importing}
          onPick={addReferences}
          onClose={() => setFavoritesOpen(false)}
        />
      )}
      {historyMenu && (
        <ActionMenu
          left={historyMenu.left}
          top={historyMenu.top}
          label={uiText('历史图片操作')}
          actions={[
            {
              label: uiText('作为参考图片'),
              onSelect: () => void useHistoryImage(historyMenu.resultId),
            },
          ]}
          onClose={() => setHistoryMenu(undefined)}
        />
      )}
      <NoticeToast key={notice.sequence} message={notice.message} />
      {detail && (
        <Modal title={uiText('图片生成详情')} wide onClose={() => setDetailId(undefined)}>
          <div className="image-history-detail">
            <div className="image-history-detail-preview">
              {detail.results[0] ? (
                <img src={mediaUrl(detail.results[0].fileId)} alt={uiText('本次生成图片')} />
              ) : (
                <span className="muted">
                  {uiText(imageTaskLabel(detail))} {uiText('· 暂无生成图片')}
                </span>
              )}
            </div>
            <section aria-label={uiText('生成提示词')}>
              <h3>{uiText('提示词')}</h3>
              <p>
                {detail.snapshot.prompt ||
                  detail.snapshot.tool?.input.prompt ||
                  uiText('未记录提示词')}
              </p>
            </section>
          </div>
        </Modal>
      )}
      {zoomFileId && (
        <Modal title={uiText('生成图片大图预览')} wide onClose={() => setZoomFileId(undefined)}>
          <ImageViewer src={mediaUrl(zoomFileId)} alt={uiText('生成图片原图')} />
        </Modal>
      )}
      {comparisonOpen && (
        <ToolImageComparison images={comparisonImages} onClose={() => setComparisonOpen(false)} />
      )}
    </section>
  );
}
