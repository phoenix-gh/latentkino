/** H3 独立工具单页：本地草稿负责输入，任务服务负责持久化执行与历史，不读取当前项目。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Copy, Sparkles, WandSparkles } from 'lucide-react';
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
import { ReferenceDescriptionEditor } from '../assets/ReferenceDescriptionEditor';
import { toolMentionChoices, toolPrompt } from './references';
import { toolGenerationInput, toolGenerationSeconds } from './shot-selection';
import { ToolShotEditor } from './ToolShotEditor';
import { ToolSeedControl } from './ToolSeedControl';
import type { ShotBeat } from '../storyboard/types';
import { NativeSelect } from '../../components/ui/native-select';
import { registerUnsavedChanges } from '../../renderer/dialogs';
import { ExecutionTarget } from '../cloud/ExecutionTarget';
import {
  DEFAULT_H3_INPUT,
  H3_TOOL_MODES,
  type H3ToolInput,
  type ToolMedia,
  type ToolMediaKind,
} from './types';
import { resolveH3Workflow, toolResolutions, validateH3Input } from './rules';
import { ToolMediaInputs, type ImageDestination } from './ToolMediaInputs';
import { ToolHistory } from './ToolHistory';
import { ToolStoryboardPanel } from './ToolStoryboardPanel';
import { boardTargetKey, emptyStoryboard } from './storyboard-state';
import type { ToolBoardTarget } from './types';
import { ToolImageDialog } from './ToolImageDialog';
import { useToolHistory } from './useToolHistory';

const DRAFT_KEY = 'h3-tool-draft-v1';
const MEDIA_EXTENSIONS: Record<ToolMediaKind, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'webp'],
  video: ['mp4', 'webm', 'mov', 'mkv'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'],
};

function readDraft(): H3ToolInput {
  try {
    const stored = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null');
    if (
      stored &&
      H3_TOOL_MODES.some((option) => option.mode === stored.mode) &&
      typeof stored.prompt === 'string' &&
      Array.isArray(stored.references)
    )
      return {
        ...DEFAULT_H3_INPUT,
        ...stored,
        storyboard: stored.storyboard ?? emptyStoryboard(crypto.randomUUID()),
      };
  } catch {
    /* 损坏的草稿不影响打开工具；历史仍由后台独立保存。 */
  }
  return { ...structuredClone(DEFAULT_H3_INPUT), storyboard: emptyStoryboard(crypto.randomUUID()) };
}

export function H3ToolPage({ settings }: { settings: Settings }) {
  const [input, setInput] = useState<H3ToolInput>(readDraft);
  const [pending, setPending] = useState(false);
  const [outputTab, setOutputTab] = useState<'video' | 'storyboard'>('video');
  const [boardTarget, setBoardTarget] = useState<ToolBoardTarget>({ kind: 'grid' });
  const [rewriting, setRewriting] = useState(false);
  const [playbackRange, setPlaybackRange] = useState<{
    start: number;
    end: number;
    sequence: number;
  }>();
  const [importing, setImporting] = useState(false);
  const [imageDestination, setImageDestination] = useState<ImageDestination>();
  const [selectedId, setSelectedId] = useState('');
  const [offset, setOffset] = useState(0);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const [invalidField, setInvalidField] = useState('');
  const submitting = useRef(false);
  const promptRef = useRef<HTMLDivElement>(null);
  const latestInput = useRef(input);
  latestInput.current = input;
  const rootRef = useRef<HTMLDivElement>(null);
  const history = useToolHistory('h3-video', offset, { successfulOnly: true, selectedId });
  const workflow = resolveH3Workflow(settings, input.mode);
  const mentionChoices = toolMentionChoices(input);
  const controlsBusy = pending || rewriting;
  const generationSeconds = toolGenerationSeconds(input.shots, input.seconds);
  const hasShots = !!input.shots?.length;
  const currentHistory =
    history.items.find((item) => item.id === selectedId) ??
    (history.selected?.id === selectedId ? history.selected : undefined) ??
    history.items[0];
  const resolutions = toolResolutions(workflow);
  const durationOptions =
    workflow?.durationOptions.filter((seconds) => seconds >= 1 && seconds <= 15) ?? [];
  const showNotice = useCallback(
    (message: string) => setNotice((current) => ({ message, sequence: current.sequence + 1 })),
    [],
  );

  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(input));
    } catch {
      /* 本地存储不可用时保留本次内存输入。 */
    }
  }, [input]);
  useEffect(() => registerUnsavedChanges(() => submitting.current), []);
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
        showNotice('请先填写提示词或镜头内容。');
        return;
      }
      await copyText(prompt);
      showNotice('已复制通用提示词');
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
  async function pickMedia(kind: ToolMediaKind, destination: ImageDestination) {
    if (importing) return;
    setImporting(true);
    try {
      const selection = await unwrap(
        window.studio.desktop.chooseFiles({
          title: '选择生成素材',
          kind: 'open',
          extensions: MEDIA_EXTENSIONS[kind],
          multiple: destination === 'reference',
        }),
      );
      if (!selection?.paths.length) return;
      const media = await unwrap(
        window.studio.h3Tool.importMedia({ paths: selection.paths, kind }),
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
      storyboard: restored.storyboard ?? emptyStoryboard(crypto.randomUUID()),
    });
    setInvalidField('');
    showNotice('已恢复本次输入，可调整后重新生成。');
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
    setPending(true);
    setInvalidField('');
    try {
      validateH3Input(input);
      const job = await unwrap(window.studio.h3Tool.create(structuredClone(input)));
      setOffset(0);
      setSelectedId(job.id);
      showNotice('视频任务已加入队列。');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      focusInputError(message);
      showNotice(message);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  function useGeneratedImage(media: ToolMedia) {
    if (!imageDestination) return;
    addMedia([media], imageDestination);
    setImageDestination(undefined);
    showNotice('图片已加入素材。');
  }

  async function rewriteShots() {
    if (controlsBusy) return;
    const source = structuredClone(input);
    setRewriting(true);
    submitting.current = true;
    try {
      const result = await unwrap(window.studio.h3Tool.rewriteShots(source));
      if (JSON.stringify(latestInput.current) !== JSON.stringify(source)) {
        showNotice('输入已变化，未覆盖当前镜头。');
        return;
      }
      updateInput({ shots: result.shots });
      showNotice('已按简述重写镜头。');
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
      <header className="page-heading">
        <div>
          <h1>H3 视频生成</h1>
        </div>
      </header>
      <div className="h3-tool-layout">
        <section className="h3-tool-controls" aria-label="视频生成输入">
          <div className="h3-mode-cards" role="radiogroup" aria-label="生成模式">
            {H3_TOOL_MODES.map((option, index) => (
              <button
                key={option.mode}
                type="button"
                role="radio"
                aria-label={option.label}
                title={option.description}
                aria-checked={input.mode === option.mode}
                disabled={controlsBusy}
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
                <strong>{option.label}</strong>
              </button>
            ))}
          </div>
          <div className="h3-tool-editor">
            <ToolMediaInputs
              input={input}
              disabled={controlsBusy || importing}
              onPick={(kind, destination) => void pickMedia(kind, destination)}
              onRemove={removeMedia}
              onGenerate={setImageDestination}
            />
            <section
              className={`h3-tool-content${input.shots?.length ? '' : ' is-empty'}`}
              aria-label="视频内容编辑"
            >
              <div
                className="h3-brief-editor"
                ref={promptRef}
                aria-invalid={invalidField === 'prompt' || undefined}
              >
                <div className="h3-brief-heading">
                  <span>
                    <span className="h3-editor-step">2</span>本段简述
                  </span>
                  <Button
                    small
                    className="text-button"
                    disabled={controlsBusy || !input.prompt.trim()}
                    loading={rewriting}
                    onClick={rewriteShots}
                  >
                    <WandSparkles size={14} />
                    按简述重写镜头
                  </Button>
                </div>
                <ReferenceDescriptionEditor
                  label="视频提示词"
                  value={input.prompt}
                  onChange={(prompt) => updateInput({ prompt })}
                  choices={mentionChoices}
                  disabled={controlsBusy}
                  placeholder="描述希望保留、替换或发生的内容，也可输入 @ 引用素材"
                  menuLabel="选择引用素材"
                  emptyHint="先选择参考素材，再输入 @ 引用"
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
              aria-label="生成参数"
              aria-invalid={invalidField === 'parameters' || undefined}
            >
              <div className="h3-parameter-grid">
                <label className="h3-inline-setting">
                  <span>分辨率</span>
                  <NativeSelect
                    aria-label="分辨率"
                    size="sm"
                    value={input.resolution}
                    disabled={controlsBusy}
                    onChange={(event) =>
                      updateInput({ resolution: event.target.value as H3ToolInput['resolution'] })
                    }
                  >
                    {!resolutions.includes(input.resolution as '480p' | '720p') && (
                      <option value={input.resolution}>{input.resolution}（当前模式不支持）</option>
                    )}
                    {resolutions.map((resolution) => (
                      <option key={resolution} value={resolution}>
                        {resolution}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label className="h3-inline-setting">
                  <span>时长</span>
                  {durationOptions.length ? (
                    <NativeSelect
                      aria-label="时长（秒）"
                      size="sm"
                      value={generationSeconds}
                      disabled={controlsBusy || hasShots}
                      title={
                        hasShots ? '按启用镜头的时长合计；请在对应镜头中修改持续时间' : undefined
                      }
                      onChange={(event) => updateInput({ seconds: Number(event.target.value) })}
                    >
                      {!durationOptions.includes(generationSeconds) && (
                        <option value={generationSeconds}>
                          {generationSeconds}（当前模式不支持）
                        </option>
                      )}
                      {durationOptions.map((seconds) => (
                        <option key={seconds} value={seconds}>
                          {seconds} 秒
                        </option>
                      ))}
                    </NativeSelect>
                  ) : (
                    <Input
                      aria-label="时长（秒）"
                      className="h-7 text-xs"
                      type="number"
                      min={Math.max(1, workflow?.minSeconds ?? 1)}
                      max={Math.min(15, workflow?.maxSeconds ?? 15)}
                      step="0.1"
                      value={generationSeconds}
                      disabled={controlsBusy}
                      readOnly={hasShots}
                      title={
                        hasShots ? '按启用镜头的时长合计；请在对应镜头中修改持续时间' : undefined
                      }
                      onChange={(event) => updateInput({ seconds: Number(event.target.value) })}
                    />
                  )}
                  <span>秒</span>
                </label>
                <label className="h3-inline-setting">
                  <span>比例</span>
                  <NativeSelect
                    aria-label="画面比例"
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
                title="使用默认文字模型整理为 H3 格式；关闭时原样提交。"
              >
                <input
                  type="checkbox"
                  aria-label="自动整理为 H3 格式后生成"
                  checked={input.autoRewrite}
                  disabled={controlsBusy}
                  onChange={(event) => updateInput({ autoRewrite: event.target.checked })}
                />
                <span>自动 H3</span>
              </label>
              <div className="h3-generate-button-group">
                <Button
                  primary
                  disabled={controlsBusy || importing}
                  loading={pending}
                  onClick={generate}
                >
                  <Sparkles size={17} />
                  {pending ? (input.autoRewrite ? '整理提示词并提交…' : '正在提交…') : '生成视频'}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button primary className="h3-generate-menu" aria-label="更多视频生成操作" />
                    }
                  >
                    <ChevronDown size={14} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" side="top">
                    <DropdownMenuItem onSelect={() => void copyGeneralPrompt()}>
                      <Copy size={15} />
                      复制通用提示词
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </footer>
        </section>
        <section className="h3-tool-production">
          <div className="h3-production-tabs" role="tablist" aria-label="生成结果视图">
            <button
              role="tab"
              aria-selected={outputTab === 'video'}
              onClick={() => setOutputTab('video')}
            >
              视频
            </button>
            <button
              role="tab"
              aria-selected={outputTab === 'storyboard'}
              onClick={() => setOutputTab('storyboard')}
            >
              分镜图
            </button>
          </div>
          <div className="h3-production-body">
            {outputTab === 'video' ? (
              <ToolHistory
                items={history.items}
                selectedId={selectedId}
                selectedItem={history.selected}
                offset={offset}
                total={history.total}
                onSelect={setSelectedId}
                onOffset={setOffset}
                onRestore={restoreInput}
                onNotice={showNotice}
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
              />
            )}
          </div>
        </section>
      </div>
      {imageDestination && (
        <ToolImageDialog
          onClose={() => setImageDestination(undefined)}
          onUse={useGeneratedImage}
          onNotice={showNotice}
        />
      )}
      <NoticeToast key={notice.sequence} message={notice.message} />
    </div>
  );
}
