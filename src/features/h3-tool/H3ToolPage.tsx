/** H3 独立工具单页：制作记录管理输入与历史，任务服务负责执行，不读取当前项目。 */
import { uiText } from '../../renderer/i18n/text';
import { useCallback, useEffect, useRef, useState } from 'react';
import { VideoRecordPicker } from '../video-records/VideoRecordPicker';
import { FavoritePicker } from '../favorites/FavoritePicker';
import {
  ChevronDown,
  Copy,
  FilePlus2,
  FolderOpen,
  Save,
  Sparkles,
  Square,
  WandSparkles,
} from 'lucide-react';
import type { Settings } from '../../shared/domain';
import { Button, copyText, unwrap } from '../../renderer/ui';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { NoticeToast } from '../../renderer/NoticeToast';
import { Input } from '../../components/ui/input';
import { ToolVideoPromptInput } from './ToolPromptInputs';
import { toolMentionChoices, toolPrompt } from './references';
import { toolGenerationInput, toolGenerationSeconds } from './shot-selection';
import { ToolShotEditor } from './ToolShotEditor';
import { ToolSeedControl } from './ToolSeedControl';
import type { ShotBeat } from '../storyboard/types';
import { NativeSelect } from '../../components/ui/native-select';
import { registerUnsavedChanges } from '../../renderer/dialogs';
import { ExecutionTarget } from '../cloud/ExecutionTarget';
import { H3_TOOL_MODES, type H3ToolInput, type ToolMedia, type ToolMediaKind } from './types';
import {
  activeToolMedia,
  resolveH3Workflow,
  toolResolutions,
  validateH3Input,
  validateToolMediaCounts,
} from './rules';
import { ToolMediaInputs, type ImageDestination } from './ToolMediaInputs';
import { MEDIA_EXTENSIONS, toolMediaKind } from './media-formats';
import { importPastedFiles } from './useToolMediaPaste';
import { ToolHistory } from './ToolHistory';
import { ToolStoryboardPanel } from './ToolStoryboardPanel';
import { boardTargetKey, emptyStoryboard, toolFrame } from './storyboard-state';
import type { ToolBoardTarget } from './types';
import { ToolImageDialog } from './ToolImageDialog';
import { useToolHistory } from './useToolHistory';
import { useVideoRecord } from '../video-records/useVideoRecord';
import { VideoRecordConfirmation } from '../video-records/VideoRecordConfirmation';
import { VideoRecordNameDialog } from '../video-records/VideoRecordNameDialog';
import { useAgentDraft } from './useAgentDraft';
import type { AgentVideoDraft } from '../agent/types';

export function H3ToolPage({
  settings,
  setGuard,
  onDirtyChange,
}: {
  settings: Settings;
  setGuard?: (guard: ((next: () => void) => void) | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [submissionId, setSubmissionId] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [outputTab, setOutputTab] = useState<'video' | 'storyboard'>('video');
  const [boardTarget, setBoardTarget] = useState<ToolBoardTarget>({ kind: 'grid' });
  const [rewriting, setRewriting] = useState(false);
  const [playbackRange, setPlaybackRange] = useState<{
    start: number;
    end: number;
    sequence: number;
  }>();
  const [importing, setImporting] = useState(false);
  const [boardBusy, setBoardBusy] = useState(false);
  const [imageDestination, setImageDestination] = useState<ImageDestination>();
  const [favoriteDestination, setFavoriteDestination] = useState<ImageDestination>();
  const [selectedId, setSelectedId] = useState('');
  const [offset, setOffset] = useState(0);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const [invalidField, setInvalidField] = useState('');
  const submitting = useRef(false);
  const cancelIntent = useRef('');
  const promptRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // 制作记录持有输入草稿；切换记录时由 resetRecordView 清理只属于上一条记录的视图状态。
  const showNotice = useCallback(
    (message: string) => setNotice((current) => ({ message, sequence: current.sequence + 1 })),
    [],
  );
  const resetRecordView = useCallback((selectedJobId?: string) => {
    setSelectedId(selectedJobId ?? '');
    setOffset(0);
    setPlaybackRange(undefined);
    setOutputTab('video');
    setBoardTarget({ kind: 'grid' });
    setImageDestination(undefined);
    setFavoriteDestination(undefined);
    setInvalidField('');
    setBoardBusy(false);
  }, []);
  const pending = !!submissionId || cancelling;
  const record = useVideoRecord({
    blocked:
      pending || rewriting || importing || boardBusy || !!imageDestination || !!favoriteDestination,
    selectedJobId: selectedId,
    onReset: resetRecordView,
    onNotice: showNotice,
  });
  const input = record.input;
  const setInput = record.setInput;
  const latestInput = useRef(input);
  latestInput.current = input;
  const history = useToolHistory('h3-video', offset, {
    successfulOnly: true,
    selectedId,
    recordId: record.recordId,
  });
  const workflow = resolveH3Workflow(settings, input.mode);
  const mentionChoices = toolMentionChoices(input);
  const controlsBusy = pending || rewriting || record.busy || !record.ready;
  const recordControlsBusy = controlsBusy || importing || boardBusy || !!imageDestination;
  const generationSeconds = toolGenerationSeconds(input.shots, input.seconds);
  const hasShots = !!input.shots?.length;
  const currentHistory =
    history.items.find((item) => item.id === selectedId) ??
    (history.selected?.id === selectedId ? history.selected : undefined) ??
    history.items[0];
  const resolutions = toolResolutions(workflow);
  const durationOptions =
    workflow?.durationOptions.filter((seconds) => seconds >= 1 && seconds <= 15) ?? [];
  useEffect(() => registerUnsavedChanges(() => submitting.current), []);
  useEffect(() => {
    onDirtyChange?.(record.dirty);
    return () => onDirtyChange?.(false);
  }, [record.dirty, onDirtyChange]);
  useEffect(() => {
    setGuard?.((next) => {
      if (!record.canLeave()) {
        showNotice(uiText('正在处理当前视频制作记录，请完成后再切换页面。'));
        return;
      }
      next();
    });
    return () => setGuard?.(null);
  }, [record.canLeave, setGuard, showNotice]);
  useEffect(() => {
    if (
      boardTarget.kind === 'keyframe' &&
      !input.shots?.some((shot) => shot.id === boardTarget.shotId)
    )
      setBoardTarget({ kind: 'grid' });
  }, [boardTarget, input.shots]);
  useEffect(() => {
    if (history.error) showNotice(history.error);
  }, [history.error, showNotice]);
  useEffect(() => {
    if (offset > 0 && offset >= history.total)
      setOffset(Math.max(0, Math.ceil(history.total / 20) - 1) * 20);
  }, [history.total, offset]);
  useAgentDraft({
    kind: 'video',
    enabled: record.ready && !record.busy,
    onApply: applyAgentDraft,
    onError: showNotice,
  });

  /**
   * 外部 agent 的草稿代表一份完整的提示词：给出的字段覆盖当前输入，镜头整体替换
   * （未给出镜头时清除原有镜头，避免旧镜头拼接到新提示词后面）。
   */
  function applyAgentDraft(agentDraft: AgentVideoDraft) {
    setInput((current) => {
      const shots = agentDraft.shots?.length ? agentDraft.shots : undefined;
      const shotIds = new Set(shots?.map((shot) => shot.id));
      return {
        ...current,
        ...agentDraft,
        shots,
        storyboard: current.storyboard && {
          ...current.storyboard,
          keyframes: Object.fromEntries(
            Object.entries(current.storyboard.keyframes).filter(([shotId]) => shotIds.has(shotId)),
          ),
        },
      };
    });
    setInvalidField('');
    showNotice(uiText('已填入外部 agent 提供的提示词，请检查后生成。'));
  }

  function updateInput(patch: Partial<H3ToolInput>) {
    setInput((current) => {
      if (patch.shots && current.storyboard) {
        const shotIds = new Set(patch.shots.map((shot) => shot.id));
        patch = {
          ...patch,
          storyboard: {
            ...current.storyboard,
            keyframes: Object.fromEntries(
              Object.entries(current.storyboard.keyframes).filter(([shotId]) =>
                shotIds.has(shotId),
              ),
            ),
          },
        };
      }
      if (
        patch.seconds !== undefined &&
        !patch.shots &&
        current.shots?.length &&
        Number.isFinite(patch.seconds)
      ) {
        return current;
      }
      return { ...current, ...patch };
    });
    setInvalidField('');
  }
  async function copyGeneralPrompt() {
    try {
      const prompt = toolPrompt(latestInput.current).trim();
      if (!prompt) {
        showNotice(uiText('请先填写提示词或镜头内容。'));
        return;
      }
      await copyText(prompt);
      showNotice(uiText('已复制通用提示词'));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    }
  }
  function addMedia(media: ToolMedia[], destination: ImageDestination) {
    setInput((current) =>
      destination === 'reference'
        ? { ...current, references: [...current.references, ...media] }
        : { ...current, [destination === 'first' ? 'firstFrame' : 'lastFrame']: media[0] },
    );
  }
  async function pasteMedia(files: File[]) {
    const kinds = files.map((file) => toolMediaKind(file.name));
    const useReferences = favoriteDestination
      ? favoriteDestination === 'reference'
      : input.mode === 'T2VA' || input.mode === 'Reference';
    const frames: ('first' | 'last')[] = [];
    if (useReferences) {
      const currentMedia = activeToolMedia({ ...input, mode: 'Reference' });
      validateToolMediaCounts([...currentMedia.map((item) => item.kind), ...kinds]);
    } else {
      if (kinds.some((kind) => kind !== 'image')) throw new Error(uiText('首帧和尾帧只接受图片。'));
      if (favoriteDestination === 'first' || favoriteDestination === 'last')
        frames.push(favoriteDestination);
      else if (input.mode === 'FL2VA') {
        if (!toolFrame(input, 'first')) frames.push('first');
        if (!toolFrame(input, 'last')) frames.push('last');
      } else frames.push(input.mode === 'L2VA' ? 'last' : 'first');
      if (files.length > frames.length)
        throw new Error(
          frames.length
            ? uiText('当前可粘贴 {0} 张帧图片。', frames.length)
            : uiText('首尾帧已齐，请先移除要替换的帧。'),
        );
    }
    setImporting(true);
    try {
      const media = await importPastedFiles(files, 'h3-video', record.recordId);
      setInput((current) => {
        if (useReferences)
          return { ...current, mode: 'Reference', references: [...current.references, ...media] };
        const next = { ...current };
        media.forEach((item, index) => {
          next[frames[index] === 'first' ? 'firstFrame' : 'lastFrame'] = item;
        });
        return next;
      });
      setInvalidField('');
      setFavoriteDestination(undefined);
      showNotice(
        input.mode === 'T2VA'
          ? uiText('已切换到参考模式并添加素材。')
          : uiText('已粘贴 {0} 份素材。', media.length),
      );
    } finally {
      setImporting(false);
    }
  }
  async function pickMedia(kind: ToolMediaKind, destination: ImageDestination) {
    if (importing) return;
    setImporting(true);
    try {
      const selection = await unwrap(
        window.studio.desktop.chooseFiles({
          title: uiText('选择生成素材'),
          kind: 'open',
          extensions: MEDIA_EXTENSIONS[kind],
          multiple: destination === 'reference',
        }),
      );
      if (!selection?.paths.length) return;
      const media = await unwrap(
        window.studio.h3Tool.importMedia({
          paths: selection.paths,
          kind,
          recordId: record.recordId,
          toolKind: 'h3-video',
        }),
      );
      addMedia(media, destination);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }
  function removeMedia(destination: ImageDestination, index?: number) {
    if (destination === 'reference')
      updateInput({ references: input.references.filter((_, current) => current !== index) });
    else {
      const storyboard = input.storyboard ? structuredClone(input.storyboard) : undefined;
      if (storyboard) {
        for (const draft of [
          storyboard.grid,
          ...Object.values(storyboard.keyframes),
          storyboard.lastFrame,
        ]) {
          if (draft.role === destination) draft.role = undefined;
        }
      }
      updateInput({
        ...(destination === 'first' ? { firstFrame: undefined } : { lastFrame: undefined }),
        storyboard,
      });
    }
  }
  function restoreInput(restored: H3ToolInput) {
    setInput({
      ...restored,
      archiveId: input.archiveId,
      storyboard: restored.storyboard ?? emptyStoryboard(crypto.randomUUID()),
    });
    setInvalidField('');
    showNotice(uiText('已恢复本次输入，可调整后重新生成。'));
  }
  function focusInputError(message: string) {
    const field = message.includes('提示词')
      ? 'prompt'
      : /首帧|尾帧|素材|参考/.test(message)
        ? 'materials'
        : message.includes('镜头')
          ? 'shots'
          : 'parameters';
    setInvalidField(field);
    if (field === 'prompt')
      promptRef.current?.querySelector<HTMLElement>('[role="textbox"]')?.focus();
    else
      rootRef.current
        ?.querySelector<HTMLElement>(
          field === 'materials'
            ? '.h3-tool-materials'
            : field === 'shots'
              ? '.h3-shot-editor'
              : '.h3-tool-parameters',
        )
        ?.focus();
  }
  async function generate() {
    if (submitting.current) return;
    submitting.current = true;
    const requestId = crypto.randomUUID();
    setSubmissionId(requestId);
    setInvalidField('');
    try {
      validateH3Input(input);
      const result = await window.studio.h3Tool.create({ ...structuredClone(input), requestId });
      if (!result.ok) {
        if (result.error.code === 'H3_SUBMISSION_CANCELLED') return;
        throw new Error(result.error.message);
      }
      const job = result.value;
      setOffset(0);
      setSelectedId(job.id);
      setOutputTab('video');
      if (cancelIntent.current !== requestId) showNotice(uiText('视频任务已加入队列。'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      focusInputError(message);
      showNotice(message);
    } finally {
      submitting.current = false;
      setSubmissionId('');
    }
  }
  async function cancelSubmission() {
    if (!submissionId || cancelling) return;
    cancelIntent.current = submissionId;
    setCancelling(true);
    try {
      const result = await unwrap(
        window.studio.h3Tool.cancelSubmission({ requestId: submissionId }),
      );
      showNotice(result.message);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setCancelling(false);
    }
  }
  function useGeneratedImage(media: ToolMedia) {
    if (!imageDestination) return;
    addMedia([media], imageDestination);
    setImageDestination(undefined);
    showNotice(uiText('图片已加入素材。'));
  }

  async function rewriteShots() {
    if (controlsBusy) return;
    const source = structuredClone(input);
    setRewriting(true);
    submitting.current = true;
    try {
      const result = await unwrap(window.studio.h3Tool.rewriteShots(source));
      if (JSON.stringify(latestInput.current) !== JSON.stringify(source)) {
        showNotice(uiText('输入已变化，未覆盖当前镜头。'));
        return;
      }
      updateInput({ shots: result.shots });
      showNotice(uiText('已按简述重写镜头。'));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    } finally {
      submitting.current = false;
      setRewriting(false);
    }
  }
  function playShot(shot: ShotBeat) {
    const selected = toolGenerationInput(input).shots?.find((item) => item.id === shot.id);
    if (!selected) return;
    setOutputTab('video');
    setPlaybackRange((current) => ({
      start: selected.start,
      end: selected.end,
      sequence: (current?.sequence ?? 0) + 1,
    }));
  }

  return (
    <div className="h3-tool-page" ref={rootRef}>
      <header className="page-heading video-record-heading">
        <div>
          <h1>{uiText('H3 视频生成')}</h1>
          <span className="video-record-status" aria-label={uiText('视频制作记录状态')}>
            {record.name ?? uiText('未命名制作记录')} ·{' '}
            {record.dirty || !record.saved ? uiText('未保存') : uiText('已保存')}
          </span>
        </div>
        <div className="video-record-actions">
          <Button small disabled={recordControlsBusy} onClick={record.newRecord}>
            <FilePlus2 size={14} />
            {uiText('新建')}
          </Button>
          <Button small disabled={recordControlsBusy} onClick={() => record.openRecord()}>
            <FolderOpen size={14} />
            {uiText('打开')}
          </Button>
          <Button small disabled={recordControlsBusy} onClick={record.save}>
            <Save size={14} />
            {uiText('保存')}
          </Button>
        </div>
      </header>
      <div className="h3-tool-layout" inert={record.busy || !record.ready}>
        <section className="h3-tool-controls" aria-label={uiText('视频生成输入')}>
          <div className="h3-mode-cards" role="radiogroup" aria-label={uiText('生成模式')}>
            {H3_TOOL_MODES.map((option, index) => (
              <button
                key={option.mode}
                type="button"
                role="radio"
                aria-label={uiText(option.label)}
                title={uiText(option.description)}
                aria-checked={input.mode === option.mode}
                disabled={controlsBusy || importing}
                tabIndex={input.mode === option.mode ? 0 : -1}
                className={input.mode === option.mode ? 'selected' : ''}
                onClick={() => updateInput({ mode: option.mode })}
                onKeyDown={(event) => {
                  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key))
                    return;
                  event.preventDefault();
                  const nextIndex =
                    (index +
                      (['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1) +
                      H3_TOOL_MODES.length) %
                    H3_TOOL_MODES.length;
                  updateInput({ mode: H3_TOOL_MODES[nextIndex].mode });
                  (event.currentTarget.parentElement?.children[nextIndex] as HTMLElement)?.focus();
                }}
              >
                <strong>{uiText(option.label)}</strong>
              </button>
            ))}
          </div>
          <div className="h3-tool-editor">
            <ToolMediaInputs
              input={input}
              disabled={controlsBusy || importing}
              onPaste={pasteMedia}
              onError={showNotice}
              favoriteOpen={!!favoriteDestination}
              onPick={(kind, destination) => void pickMedia(kind, destination)}
              onRemove={removeMedia}
              onRetentionChange={(index, retention) =>
                updateInput({
                  references: input.references.map((item, position) =>
                    position === index ? { ...item, retention } : item,
                  ),
                })
              }
              onGenerate={setImageDestination}
              onFavorite={setFavoriteDestination}
            />
            <section
              className={`h3-tool-content${input.shots?.length ? '' : ' is-empty'}`}
              aria-label={uiText('视频内容编辑')}
            >
              <div
                className="h3-brief-editor"
                ref={promptRef}
                aria-invalid={invalidField === 'prompt' || undefined}
              >
                <div className="h3-brief-heading">
                  <span>
                    <span className="h3-editor-step">2</span>
                    {uiText('本段简述')}
                  </span>
                  <Button
                    small
                    className="text-button"
                    disabled={controlsBusy || !input.prompt.trim()}
                    loading={rewriting}
                    onClick={rewriteShots}
                  >
                    <WandSparkles size={14} />
                    {uiText('按简述重写镜头')}
                  </Button>
                </div>
                <ToolVideoPromptInput
                  label={uiText('视频提示词')}
                  value={input.prompt}
                  onChange={(prompt) => updateInput({ prompt })}
                  choices={mentionChoices}
                  disabled={controlsBusy}
                  placeholder={uiText('描述希望保留、替换或发生的内容，也可输入 @ 引用素材')}
                  menuLabel={uiText('选择引用素材')}
                  emptyHint={uiText('先选择参考素材，再输入 @ 引用')}
                />
              </div>
              <ToolShotEditor
                shots={input.shots ?? []}
                seconds={input.seconds}
                choices={mentionChoices}
                disabled={controlsBusy}
                canPlay={!!currentHistory?.results.length}
                onChange={(shots, seconds) => updateInput({ shots, seconds })}
                onPlay={playShot}
                onOpenStoryboard={(shot) => {
                  if (boardBusy) return;
                  setBoardTarget({ kind: 'keyframe', shotId: shot.id });
                  setOutputTab('storyboard');
                }}
              />
            </section>
          </div>
          <footer className="h3-tool-footer">
            <section
              className="h3-tool-parameters"
              tabIndex={-1}
              aria-label={uiText('生成参数')}
              aria-invalid={invalidField === 'parameters' || undefined}
            >
              <div className="h3-parameter-grid">
                <label className="h3-inline-setting">
                  <span>{uiText('分辨率')}</span>
                  <NativeSelect
                    aria-label={uiText('分辨率')}
                    size="sm"
                    value={input.resolution}
                    disabled={controlsBusy}
                    onChange={(event) =>
                      updateInput({ resolution: event.target.value as H3ToolInput['resolution'] })
                    }
                  >
                    {!resolutions.includes(input.resolution as '480p' | '720p') && (
                      <option value={input.resolution}>
                        {uiText('{0}（当前模式不支持）', input.resolution)}
                      </option>
                    )}
                    {resolutions.map((resolution) => (
                      <option key={resolution} value={resolution}>
                        {resolution}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label className="h3-inline-setting">
                  <span>{uiText('时长')}</span>
                  {durationOptions.length ? (
                    <NativeSelect
                      aria-label={uiText('时长（秒）')}
                      size="sm"
                      value={generationSeconds}
                      disabled={controlsBusy || hasShots}
                      title={
                        hasShots
                          ? uiText('按启用镜头的时长合计；请在对应镜头中修改持续时间')
                          : undefined
                      }
                      onChange={(event) => updateInput({ seconds: Number(event.target.value) })}
                    >
                      {!durationOptions.includes(generationSeconds) && (
                        <option value={generationSeconds}>
                          {uiText('{0}（当前模式不支持）', generationSeconds)}
                        </option>
                      )}
                      {durationOptions.map((seconds) => (
                        <option key={seconds} value={seconds}>
                          {uiText('{0} 秒', seconds)}
                        </option>
                      ))}
                    </NativeSelect>
                  ) : (
                    <Input
                      aria-label={uiText('时长（秒）')}
                      className="h-7 text-xs"
                      type="number"
                      min={Math.max(1, workflow?.minSeconds ?? 1)}
                      max={Math.min(15, workflow?.maxSeconds ?? 15)}
                      step="0.1"
                      value={generationSeconds}
                      disabled={controlsBusy}
                      readOnly={hasShots}
                      title={
                        hasShots
                          ? uiText('按启用镜头的时长合计；请在对应镜头中修改持续时间')
                          : undefined
                      }
                      onChange={(event) => updateInput({ seconds: Number(event.target.value) })}
                    />
                  )}
                  <span>{uiText('秒')}</span>
                </label>
                <label className="h3-inline-setting">
                  <span>{uiText('比例')}</span>
                  <NativeSelect
                    aria-label={uiText('画面比例')}
                    size="sm"
                    value={input.aspectRatio}
                    disabled={controlsBusy}
                    onChange={(event) => updateInput({ aspectRatio: event.target.value })}
                  >
                    {['16:9', '9:16', '1:1', '4:3', '3:4'].map((ratio) => (
                      <option key={ratio} value={ratio}>
                        {ratio}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <ToolSeedControl
                  seed={input.seed}
                  disabled={controlsBusy}
                  onChange={(seed) => updateInput({ seed })}
                />
              </div>
            </section>
            <div className="h3-footer-actions">
              <ExecutionTarget
                compact
                settings={settings}
                workflowId={workflow?.id}
                serviceId={input.serviceId}
                onServiceChange={(serviceId) => {
                  if (!controlsBusy) updateInput({ serviceId });
                }}
              />
              <label
                className="h3-rewrite-option"
                title={uiText('使用默认文字模型整理为 H3 格式；关闭时原样提交。')}
              >
                <input
                  type="checkbox"
                  aria-label={uiText('自动整理为 H3 格式后生成')}
                  checked={input.autoRewrite}
                  disabled={controlsBusy}
                  onChange={(event) => updateInput({ autoRewrite: event.target.checked })}
                />
                <span>{uiText('自动 H3')}</span>
              </label>
              <div className="h3-generate-button-group split-button-group">
                <Button
                  primary
                  disabled={pending ? cancelling : controlsBusy || importing}
                  loading={cancelling}
                  title={
                    pending
                      ? input.autoRewrite
                        ? uiText('正在整理提示词，点击取消本次提交')
                        : uiText('正在提交视频任务，点击取消')
                      : undefined
                  }
                  onClick={() => (pending ? void cancelSubmission() : void generate())}
                >
                  {pending ? <Square size={15} /> : <Sparkles size={17} />}
                  {cancelling
                    ? uiText('正在取消…')
                    : pending
                      ? uiText('取消提交')
                      : uiText('生成视频')}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        primary
                        className="split-button-trigger"
                        aria-label={uiText('更多视频生成操作')}
                      />
                    }
                  >
                    <ChevronDown size={14} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" side="top">
                    <DropdownMenuItem onSelect={() => void copyGeneralPrompt()}>
                      <Copy size={15} />
                      {uiText('复制通用提示词')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </footer>
        </section>
        <section className="h3-tool-production">
          <div className="h3-production-tabs" role="tablist" aria-label={uiText('生成结果视图')}>
            <button
              role="tab"
              disabled={boardBusy}
              aria-selected={outputTab === 'video'}
              onClick={() => setOutputTab('video')}
            >
              {uiText('视频')}
            </button>
            <button
              role="tab"
              disabled={boardBusy}
              aria-selected={outputTab === 'storyboard'}
              onClick={() => setOutputTab('storyboard')}
            >
              {uiText('分镜图')}
            </button>
          </div>
          <div className="h3-production-body">
            {outputTab === 'video' ? (
              <ToolHistory
                key={record.recordId}
                items={history.items}
                selectedId={selectedId}
                selectedItem={history.selected}
                offset={offset}
                total={history.total}
                onSelect={setSelectedId}
                onOffset={setOffset}
                onRestore={restoreInput}
                onNotice={showNotice}
                onBusyChange={setBoardBusy}
                playbackRange={playbackRange}
              />
            ) : (
              <ToolStoryboardPanel
                key={`${input.storyboard!.sessionId}:${boardTargetKey(boardTarget)}`}
                input={input}
                target={boardTarget}
                videoFileId={currentHistory?.results[0]?.fileId}
                onChange={(next) => {
                  setInput(next);
                  setInvalidField('');
                }}
                onTargetChange={setBoardTarget}
                onNotice={showNotice}
                onBusyChange={setBoardBusy}
              />
            )}
          </div>
        </section>
      </div>
      {favoriteDestination && (
        <FavoritePicker
          imagesOnly={favoriteDestination !== 'reference'}
          multiple={favoriteDestination === 'reference'}
          recordId={record.recordId}
          onPick={(media) => {
            addMedia(media, favoriteDestination);
            showNotice(uiText('已从收藏库加入素材。'));
          }}
          onClose={() => setFavoriteDestination(undefined)}
        />
      )}
      {imageDestination && (
        <ToolImageDialog
          recordId={record.recordId}
          onClose={() => setImageDestination(undefined)}
          onUse={useGeneratedImage}
          onNotice={showNotice}
        />
      )}
      {record.confirmation && <VideoRecordConfirmation onChoose={record.resolveChoice} />}
      {record.records && (
        <VideoRecordPicker
          records={record.records}
          currentId={record.recordId}
          onChoose={record.resolveRecord}
          onRemove={record.removeRecord}
          removingId={record.removingId}
        />
      )}
      {record.naming && (
        <VideoRecordNameDialog
          name={record.name ?? uiText('未命名视频')}
          onChoose={record.resolveName}
        />
      )}
      <NoticeToast key={notice.sequence} message={notice.message} />
    </div>
  );
}
