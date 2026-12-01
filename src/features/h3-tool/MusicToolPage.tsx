import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { Music, Pencil, SlidersHorizontal, Sparkles, Trash2 } from 'lucide-react';
import { Button, Modal, Status, mediaUrl, unwrap } from '../../renderer/ui';
import { confirmAction } from '../../renderer/dialogs';
import type { Settings } from '../../shared/domain';
import { NativeSelect } from '../../components/ui/native-select';
import { NoticeToast } from '../../renderer/NoticeToast';
import { useToolHistory } from './useToolHistory';
import { Textarea } from '../../components/ui/textarea';
import { FavoriteButton } from '../favorites/FavoriteButton';
import {
  DEFAULT_INSTRUMENTAL_LYRICS,
  isMusicWorkflow,
  resolveAudioCapabilities,
} from '../workflows/audio-capabilities';

type MusicMode = 'instrumental' | 'vocal';

interface MusicDraft {
  mode: MusicMode;
  prompt: string;
  lyrics: string;
  negativePrompt: string;
  durationSeconds: number;
  seed: number;
  workflowId: string;
  extraParams: Record<string, string | number | boolean>;
}

const DRAFT_KEY = 'music-tool-draft-v1';
const MUSIC_DURATION_OPTIONS = [15, 30, 45, 60, 90, 120];
const LYRIC_SECTION_TAGS = ['[intro]', '[verse]', '[chorus]', '[bridge]', '[outro]'];
const INSTRUMENTAL_NEGATIVE_DEFAULT = 'vocals, singing, speech, harsh distortion';

const MUSIC_STYLE_PRESETS = [
  {
    label: '轻快科技',
    prompt:
      '115 BPM, upbeat modern tech background music, clean plucky synth, soft marimba, light electronic beat, instrumental only, no vocals',
  },
  {
    label: '温暖治愈',
    prompt:
      '88 BPM, warm acoustic guitar and soft felt piano, gentle strings pad, cozy uplifting vlog background music, instrumental only, no vocals',
  },
  {
    label: 'Lo-fi 轻松',
    prompt:
      '78 BPM, chill lo-fi hip hop beat, mellow electric piano chords, warm vinyl texture, relaxed study background music, instrumental only, no vocals',
  },
  {
    label: '电影史诗',
    prompt:
      '96 BPM, cinematic orchestral soundtrack, deep strings, subtle brass swell, heroic emotional build-up, instrumental only, no vocals',
  },
  {
    label: '悬疑紧张',
    prompt:
      '105 BPM, tense suspense underscore, low pulsing synth bass, minimal ticking percussion, atmospheric mystery background music, instrumental only, no vocals',
  },
  {
    label: '国风古韵',
    prompt:
      '84 BPM, Chinese traditional guzheng and bamboo flute, soft cinematic strings, elegant serene background music, instrumental only, no vocals',
  },
];

const DEFAULT_DRAFT: MusicDraft = {
  mode: 'instrumental',
  prompt: '',
  lyrics: '',
  negativePrompt: INSTRUMENTAL_NEGATIVE_DEFAULT,
  durationSeconds: 30,
  seed: -1,
  workflowId: '',
  extraParams: {},
};

function readDraft(): MusicDraft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return DEFAULT_DRAFT;
    const parsed = JSON.parse(raw) as Partial<MusicDraft>;
    return {
      mode: parsed.mode === 'vocal' ? 'vocal' : 'instrumental',
      prompt: typeof parsed.prompt === 'string' ? parsed.prompt : DEFAULT_DRAFT.prompt,
      lyrics: typeof parsed.lyrics === 'string' ? parsed.lyrics : DEFAULT_DRAFT.lyrics,
      negativePrompt:
        typeof parsed.negativePrompt === 'string'
          ? parsed.negativePrompt
          : DEFAULT_DRAFT.negativePrompt,
      durationSeconds:
        typeof parsed.durationSeconds === 'number' &&
        MUSIC_DURATION_OPTIONS.includes(parsed.durationSeconds)
          ? parsed.durationSeconds
          : DEFAULT_DRAFT.durationSeconds,
      seed: typeof parsed.seed === 'number' && Number.isInteger(parsed.seed) ? parsed.seed : -1,
      workflowId: typeof parsed.workflowId === 'string' ? parsed.workflowId : '',
      extraParams:
        parsed.extraParams && typeof parsed.extraParams === 'object' ? parsed.extraParams : {},
    };
  } catch {
    return DEFAULT_DRAFT;
  }
}

/** 独立音乐制作入口：支持纯音乐（BGM）与带歌词歌曲，复用 ComfyUI 音频工作流。 */
export function MusicToolPage({ settings }: { settings: Settings }) {
  const initialDraft = readDraft();
  const [mode, setMode] = useState<MusicMode>(initialDraft.mode);
  const [prompt, setPrompt] = useState(initialDraft.prompt);
  const [lyrics, setLyrics] = useState(initialDraft.lyrics);
  const [negativePrompt, setNegativePrompt] = useState(initialDraft.negativePrompt);
  const [durationSeconds, setDurationSeconds] = useState(initialDraft.durationSeconds);
  const [seed, setSeed] = useState(initialDraft.seed);
  const [workflowId, setWorkflowId] = useState(initialDraft.workflowId);
  const [extraParams, setExtraParams] = useState<Record<string, string | number | boolean>>(
    initialDraft.extraParams,
  );
  const [pending, setPending] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [playRequest, setPlayRequest] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [renamingId, setRenamingId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [offset, setOffset] = useState(0);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });

  const workflows = settings.workflows.filter(isMusicWorkflow);
  // 优先保留用户上次选择的音乐工作流；否则优先选标记为音乐或非默认语音的工作流。
  const defaultMusicWorkflow =
    workflows.find((workflow) => workflow.audioCapabilities?.role === 'music') ??
    workflows.find((workflow) => workflow.id !== settings.speechWorkflowId) ??
    workflows[0];
  const effectiveWorkflowId = workflows.some((workflow) => workflow.id === workflowId)
    ? workflowId
    : (defaultMusicWorkflow?.id ?? '');
  const selectedWorkflow = workflows.find((workflow) => workflow.id === effectiveWorkflowId);
  const capabilities = selectedWorkflow
    ? resolveAudioCapabilities(selectedWorkflow)
    : {
        role: 'music' as const,
        supportsInstrumental: true,
        supportsLyrics: true,
        supportsDuration: true,
        supportsNegativePrompt: true,
        supportsSeed: true,
        instrumentalLyrics: DEFAULT_INSTRUMENTAL_LYRICS,
      };
  const supportsBothModes = capabilities.supportsInstrumental && capabilities.supportsLyrics;
  const effectiveMode: MusicMode = supportsBothModes
    ? mode
    : capabilities.supportsLyrics && !capabilities.supportsInstrumental
      ? 'vocal'
      : 'instrumental';
  const maxDuration =
    selectedWorkflow && selectedWorkflow.maxSeconds >= 5 ? selectedWorkflow.maxSeconds : 300;
  const durationOptions = MUSIC_DURATION_OPTIONS.filter((seconds) => seconds <= maxDuration);
  const availableDurations = durationOptions.length ? durationOptions : [maxDuration];
  const effectiveDuration = availableDurations.includes(durationSeconds)
    ? durationSeconds
    : availableDurations[0];
  const exposedParams = selectedWorkflow?.exposedParams ?? [];
  const showAdvanced =
    capabilities.supportsNegativePrompt || capabilities.supportsSeed || exposedParams.length > 0;
  const history = useToolHistory('music', offset, { successfulOnly: true, selectedId });
  const current =
    history.items.find((item) => item.id === selectedId) ??
    (history.selected?.id === selectedId ? history.selected : undefined) ??
    history.items[0];
  const fileId = current?.results[0]?.fileId;

  useEffect(() => {
    if (history.error) showNotice(history.error);
  }, [history.error]);

  useEffect(() => {
    if (!playRequest || !fileId) return;
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = 0;
    void audio.play().catch(() => {});
  }, [playRequest, fileId]);

  useEffect(() => {
    try {
      const draft: MusicDraft = {
        mode,
        prompt,
        lyrics,
        negativePrompt,
        durationSeconds,
        seed,
        workflowId,
        extraParams,
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {}
  }, [mode, prompt, lyrics, negativePrompt, durationSeconds, seed, workflowId, extraParams]);

  function showNotice(message: string) {
    setNotice((currentNotice) => ({ message, sequence: currentNotice.sequence + 1 }));
  }

  function switchMode(nextMode: MusicMode) {
    setMode(nextMode);
    if (nextMode === 'vocal' && negativePrompt.trim() === INSTRUMENTAL_NEGATIVE_DEFAULT) {
      setNegativePrompt('');
    } else if (nextMode === 'instrumental' && !negativePrompt.trim()) {
      setNegativePrompt(INSTRUMENTAL_NEGATIVE_DEFAULT);
    }
  }

  function appendLyricTag(tag: string) {
    setLyrics((currentLyrics) => {
      const trimmed = currentLyrics.trimEnd();
      return trimmed ? `${trimmed}\n\n${tag}\n` : `${tag}\n`;
    });
  }

  async function generate() {
    if (pending) return;
    setPending(true);
    try {
      // 纯音乐模式按当前工作流配置的占位标记写入 lyrics（如 ACE-Step 的 [instrumental]）。
      const effectiveLyrics =
        effectiveMode === 'instrumental'
          ? capabilities.supportsLyrics
            ? capabilities.instrumentalLyrics || undefined
            : undefined
          : lyrics.trim() || undefined;
      const activeExtraParams: Record<string, string | number | boolean> = {};
      for (const param of exposedParams) {
        const value = extraParams[param.id] ?? param.defaultValue;
        if (value !== undefined && value !== '') activeExtraParams[param.id] = value;
      }
      const job = await unwrap(
        window.studio.h3Tool.generateMusic({
          prompt,
          lyrics: effectiveLyrics,
          negativePrompt: capabilities.supportsNegativePrompt
            ? negativePrompt.trim() || undefined
            : undefined,
          durationSeconds: capabilities.supportsDuration ? effectiveDuration : undefined,
          seed: capabilities.supportsSeed ? seed : -1,
          workflowId: effectiveWorkflowId || undefined,
          extraParams: Object.keys(activeExtraParams).length ? activeExtraParams : undefined,
        }),
      );
      setSelectedId(job.id);
      setOffset(0);
      showNotice(uiText('音乐任务已加入队列。'));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }

  async function save() {
    if (!fileId) return;
    const baseName = current?.snapshot.tool?.title?.trim() || '背景音乐';
    try {
      await unwrap(window.studio.media.saveAs({ fileId, defaultName: `${baseName}.mp3` }));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    }
  }

  function startRename(jobId: string, currentTitle: string) {
    setRenamingId(jobId);
    setRenameDraft(currentTitle);
  }

  async function commitRename(jobId: string) {
    const nextTitle = renameDraft.trim();
    setRenamingId('');
    try {
      await unwrap(window.studio.h3Tool.rename({ jobId, title: nextTitle }));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    }
  }

  async function removeItem(jobId: string, title: string) {
    if (
      !(await confirmAction(uiText('确定删除音乐“{0}”吗？删除后无法恢复。', title), {
        confirmLabel: uiText('删除'),
      }))
    ) {
      return;
    }
    try {
      await unwrap(window.studio.h3Tool.remove({ jobId }));
      if (selectedId === jobId) setSelectedId('');
      showNotice(uiText('音乐已删除。'));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    }
  }

  function restoreFromHistory() {
    if (!current) return;
    const savedLyrics = current.snapshot.tool?.musicOptions?.lyrics ?? '';
    const isVocal = Boolean(savedLyrics && savedLyrics.trim().toLowerCase() !== '[instrumental]');
    setMode(isVocal ? 'vocal' : 'instrumental');
    setPrompt(current.snapshot.prompt);
    setLyrics(isVocal ? savedLyrics : '');
    setNegativePrompt(current.snapshot.tool?.musicOptions?.negativePrompt ?? '');
    if (current.snapshot.plannedSeconds > 0) {
      setDurationSeconds(current.snapshot.plannedSeconds);
    }
    setSeed(current.snapshot.tool?.input.seed ?? -1);
    setWorkflowId(current.snapshot.workflow?.id ?? '');
    setExtraParams(current.snapshot.tool?.extraParams ?? {});
  }

  return (
    <section className="h3-tool-page music-tool-page">
      <div className="page-heading">
        <h1>{uiText('音乐制作')}</h1>
      </div>
      <div className="h3-tool-layout">
        <section className="h3-tool-controls" aria-label={uiText('音乐制作输入')}>
          {supportsBothModes ? (
            <div
              className="h3-mode-cards music-mode-bar"
              role="group"
              aria-label={uiText('音乐模式')}
            >
              <button
                type="button"
                className={`music-mode-tab${effectiveMode === 'instrumental' ? ' active' : ''}`}
                aria-pressed={effectiveMode === 'instrumental'}
                onClick={() => switchMode('instrumental')}
              >
                {uiText('纯音乐（BGM）')}
              </button>
              <button
                type="button"
                className={`music-mode-tab${effectiveMode === 'vocal' ? ' active' : ''}`}
                aria-pressed={effectiveMode === 'vocal'}
                onClick={() => switchMode('vocal')}
              >
                {uiText('歌曲（带歌词）')}
              </button>
            </div>
          ) : (
            <div className="h3-mode-cards">
              <strong>
                {effectiveMode === 'vocal' ? uiText('歌曲（带歌词）') : uiText('纯音乐（BGM）')}
              </strong>
            </div>
          )}
          {effectiveMode === 'instrumental' && (
            <div className="music-style-presets" aria-label={uiText('常用背景音乐风格')}>
              {MUSIC_STYLE_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="music-preset-chip"
                  onClick={() => setPrompt(preset.prompt)}
                >
                  {uiText(preset.label)}
                </button>
              ))}
            </div>
          )}
          <div className="image-tool-editor">
            <div className="image-tool-prompt">
              <div className="image-tool-composer">
                <label className="image-tool-composer-label" htmlFor="music-tool-prompt">
                  {effectiveMode === 'instrumental'
                    ? uiText('乐曲风格与氛围描述（prompt）')
                    : uiText('乐曲编曲、风格与人声音色（prompt）')}
                </label>
                <Textarea
                  id="music-tool-prompt"
                  className="rounded-none border-0 bg-transparent px-4 shadow-none focus-visible:ring-0 dark:bg-transparent"
                  aria-label={uiText('乐曲风格与氛围描述')}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder={
                    effectiveMode === 'instrumental'
                      ? uiText(
                          '描述风格、乐器、情绪与节奏（例如：110 BPM, warm acoustic guitar, upbeat vlog BGM, instrumental only, no vocals）',
                        )
                      : uiText(
                          '描述曲风、配器、情绪与人声（例如：105 BPM, warm pop ballad, acoustic guitar, soft female vocal）',
                        )
                  }
                />
                {effectiveMode === 'vocal' && (
                  <div className="music-lyrics-box">
                    <div className="music-lyrics-header">
                      <label htmlFor="music-tool-lyrics">{uiText('歌词与段落（lyrics）')}</label>
                      <div className="music-lyric-tags">
                        {LYRIC_SECTION_TAGS.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            className="music-preset-chip"
                            onClick={() => appendLyricTag(tag)}
                          >
                            {tag}
                          </button>
                        ))}
                      </div>
                    </div>
                    <Textarea
                      id="music-tool-lyrics"
                      className="rounded-none border-0 bg-transparent px-4 shadow-none focus-visible:ring-0 dark:bg-transparent"
                      aria-label={uiText('歌词')}
                      rows={5}
                      value={lyrics}
                      onChange={(event) => setLyrics(event.target.value)}
                      placeholder={uiText('输入歌词，可用 [verse] / [chorus] 划分主歌与副歌')}
                    />
                  </div>
                )}
                <div className="image-tool-composer-toolbar">
                  <div className="image-tool-options">
                    <div className="music-workflow-picker">
                      <NativeSelect
                        className="border-0 bg-transparent shadow-none dark:bg-transparent"
                        aria-label={uiText('音乐工作流')}
                        value={effectiveWorkflowId}
                        onChange={(event) => setWorkflowId(event.target.value)}
                      >
                        <option value="">{uiText('请选择 ComfyUI 音频工作流')}</option>
                        {workflows.map((workflow) => (
                          <option key={workflow.id} value={workflow.id}>
                            {workflow.name}
                          </option>
                        ))}
                      </NativeSelect>
                      {showAdvanced && (
                        <button
                          type="button"
                          className="music-workflow-settings"
                          aria-label={uiText('工作流高级设置')}
                          title={uiText('高级设置')}
                          disabled={pending}
                          onClick={() => setAdvancedOpen(true)}
                        >
                          <SlidersHorizontal size={14} />
                        </button>
                      )}
                    </div>
                    {capabilities.supportsDuration && (
                      <NativeSelect
                        className="border-0 bg-transparent shadow-none dark:bg-transparent"
                        aria-label={uiText('音乐时长')}
                        value={String(effectiveDuration)}
                        onChange={(event) => setDurationSeconds(Number(event.target.value))}
                      >
                        {availableDurations.map((seconds) => (
                          <option key={seconds} value={seconds}>
                            {seconds}s
                          </option>
                        ))}
                      </NativeSelect>
                    )}
                  </div>
                  <Button
                    primary
                    disabled={
                      pending ||
                      !prompt.trim() ||
                      !workflows.some((workflow) => workflow.id === effectiveWorkflowId)
                    }
                    loading={pending}
                    onClick={generate}
                    title={
                      !effectiveWorkflowId
                        ? uiText('请先在 ComfyUI 工作流中添加音频工作流')
                        : undefined
                    }
                  >
                    <Sparkles size={16} />
                    {uiText('生成音乐')}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </section>
        <aside className="h3-tool-output" aria-label={uiText('音乐试听与生成历史')}>
          <section className="h3-preview-panel">
            <div className="h3-section-heading">
              <h2>{uiText('音乐试听')}</h2>
            </div>
            <div className="h3-video-preview">
              <div className="h3-preview-empty">
                <Music size={36} />
                {fileId ? (
                  <audio
                    ref={audioRef}
                    key={fileId}
                    src={mediaUrl(fileId)}
                    controls
                    preload="metadata"
                    aria-label={uiText('生成音乐试听')}
                  />
                ) : (
                  <strong>
                    {current ? uiText('等待音乐生成完成') : uiText('在这里试听生成的音乐')}
                  </strong>
                )}
                {!workflows.length && (
                  <span>
                    {uiText(
                      '请在「ComfyUI 工作流」中导入音频工作流（如 ACE-Step / Stable Audio），并将乐曲风格绑定到 prompt、歌词绑定到 lyrics、时长绑定到 durationSeconds',
                    )}
                  </span>
                )}
              </div>
            </div>
            {current && (
              <div className="h3-preview-toolbar">
                <Status value={current.status} />
                <div className="h3-preview-actions">
                  {current.status === 'succeeded' && current.results[0] && (
                    <FavoriteButton
                      key={current.results[0].id}
                      resultId={current.results[0].id}
                      onNotice={showNotice}
                    />
                  )}
                  <Button small onClick={restoreFromHistory}>
                    {uiText('恢复输入')}
                  </Button>
                  {fileId && (
                    <Button small onClick={save}>
                      {uiText('保存音乐')}
                    </Button>
                  )}
                </div>
              </div>
            )}
            {current?.error && (
              <details>
                <summary>{uiText('查看任务详情')}</summary>
                {current.error}
              </details>
            )}
          </section>
          <section className="h3-history-panel" aria-label={uiText('音乐生成历史')}>
            <div className="h3-section-heading">
              <h2>{uiText('生成历史')}</h2>
              <small className="muted">{uiText('{0} 次生成', history.total)}</small>
            </div>
            <div className="music-history-list">
              {history.items.map((item) => {
                const displayTitle =
                  item.snapshot.tool?.title?.trim() ||
                  item.snapshot.workflow?.name ||
                  uiText('未命名音乐');
                const isRenaming = renamingId === item.id;
                const durationLabel = item.results[0]?.info?.durationSeconds
                  ? `${item.results[0].info.durationSeconds.toFixed(1)}s`
                  : '';
                return (
                  <div
                    key={item.id}
                    className={`music-history-row${current?.id === item.id ? ' selected' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-pressed={current?.id === item.id}
                    onClick={() => setSelectedId(item.id)}
                    onDoubleClick={() => {
                      if (renamingId === item.id) return;
                      setSelectedId(item.id);
                      setPlayRequest((count) => count + 1);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelectedId(item.id);
                      }
                    }}
                  >
                    <div className="music-history-row-top">
                      <Music size={14} className="music-history-icon" />
                      {isRenaming ? (
                        <input
                          type="text"
                          className="music-rename-input"
                          aria-label={uiText('重命名音乐')}
                          maxLength={100}
                          autoFocus
                          value={renameDraft}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) => setRenameDraft(event.target.value)}
                          onBlur={() => void commitRename(item.id)}
                          onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.key === 'Enter') void commitRename(item.id);
                            if (event.key === 'Escape') setRenamingId('');
                          }}
                        />
                      ) : (
                        <strong className="music-history-title" title={displayTitle}>
                          {displayTitle}
                        </strong>
                      )}
                      {!isRenaming && (
                        <>
                          <button
                            type="button"
                            className="music-rename-trigger"
                            aria-label={uiText('重命名 {0}', displayTitle)}
                            title={uiText('重命名')}
                            onClick={(event) => {
                              event.stopPropagation();
                              startRename(item.id, item.snapshot.tool?.title ?? displayTitle);
                            }}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="music-rename-trigger music-delete-trigger"
                            aria-label={uiText('删除 {0}', displayTitle)}
                            title={uiText('删除')}
                            onClick={(event) => {
                              event.stopPropagation();
                              void removeItem(item.id, displayTitle);
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </>
                      )}
                      {durationLabel && (
                        <span className="music-history-duration">{durationLabel}</span>
                      )}
                    </div>
                    <div className="music-history-row-bottom">
                      <span className="music-history-prompt" title={item.snapshot.prompt}>
                        {item.snapshot.prompt}
                      </span>
                      <span className="music-history-time">
                        {new Date(item.createdAt).toLocaleTimeString(getInterfaceLanguage(), {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
            {!history.total && <p className="muted">{uiText('生成的音乐会保存在这里。')}</p>}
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
      {advancedOpen && showAdvanced && (
        <Modal title={uiText('高级设置')} onClose={() => setAdvancedOpen(false)}>
          <div className="music-advanced-fields">
            {capabilities.supportsNegativePrompt && (
              <label className="music-field">
                <span>{uiText('负面提示词（可选，绑定 negativePrompt 参数）')}</span>
                <input
                  type="text"
                  aria-label={uiText('负面提示词')}
                  value={negativePrompt}
                  onChange={(event) => setNegativePrompt(event.target.value)}
                  placeholder="vocals, singing, speech, harsh distortion"
                />
              </label>
            )}
            {capabilities.supportsSeed && (
              <label className="music-field music-seed-field">
                <span>{uiText('随机种子（-1 为每次随机）')}</span>
                <input
                  type="number"
                  aria-label={uiText('随机种子')}
                  min={-1}
                  max={2147483647}
                  value={seed}
                  onChange={(event) => {
                    const next = Number.parseInt(event.target.value, 10);
                    setSeed(Number.isNaN(next) ? -1 : Math.max(-1, Math.min(2147483647, next)));
                  }}
                />
              </label>
            )}
            {exposedParams.map((param) => {
              const currentValue = extraParams[param.id] ?? param.defaultValue;
              const setParamValue = (value: string | number | boolean) =>
                setExtraParams((prev) => ({ ...prev, [param.id]: value }));
              if (param.type === 'boolean') {
                return (
                  <label key={param.id} className="check-row">
                    <input
                      type="checkbox"
                      checked={Boolean(currentValue)}
                      onChange={(event) => setParamValue(event.target.checked)}
                    />
                    {param.label}
                  </label>
                );
              }
              if (param.type === 'select' && param.options?.length) {
                return (
                  <label key={param.id} className="music-field">
                    <span>{param.label}</span>
                    <NativeSelect
                      aria-label={param.label}
                      value={String(currentValue ?? param.options[0])}
                      onChange={(event) => setParamValue(event.target.value)}
                    >
                      {param.options.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                );
              }
              if (param.type === 'number') {
                return (
                  <label key={param.id} className="music-field music-seed-field">
                    <span>{param.label}</span>
                    <input
                      type="number"
                      aria-label={param.label}
                      min={param.min}
                      max={param.max}
                      step={param.step ?? 'any'}
                      value={currentValue === undefined ? '' : Number(currentValue)}
                      onChange={(event) => {
                        const parsed = Number(event.target.value);
                        if (!Number.isNaN(parsed)) setParamValue(parsed);
                      }}
                    />
                  </label>
                );
              }
              return (
                <label key={param.id} className="music-field">
                  <span>{param.label}</span>
                  <input
                    type="text"
                    aria-label={param.label}
                    value={String(currentValue ?? '')}
                    onChange={(event) => setParamValue(event.target.value)}
                  />
                </label>
              );
            })}
          </div>
          <div className="modal-actions">
            <Button
              small
              onClick={() => {
                setSeed(-1);
                setNegativePrompt(
                  effectiveMode === 'instrumental' ? INSTRUMENTAL_NEGATIVE_DEFAULT : '',
                );
                setExtraParams({});
              }}
            >
              {uiText('恢复默认')}
            </Button>
            <Button primary small onClick={() => setAdvancedOpen(false)}>
              {uiText('完成')}
            </Button>
          </div>
        </Modal>
      )}
      <NoticeToast key={notice.sequence} message={notice.message} />
    </section>
  );
}
