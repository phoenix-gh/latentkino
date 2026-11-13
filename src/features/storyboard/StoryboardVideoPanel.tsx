/**
 * 分镜段的视频：结果预览与采用、最终提示词、生成。
 *
 * 一个分镜段对应一次生成。生成方式与参考素材来自分镜段（中栏），这里只读；
 * 最终提示词是唯一提交给视频模型的文字。
 * 中栏镜头列表可以请求播放某个镜头的时间区间：从开始时间播到结束时间后暂停。
 */
import { promptVoicesChanged, workflowAcceptsAudio } from '../../shared/segment-voices';
import { useEffect, useRef, useState } from 'react';
import { Check, Download, Info, Languages, Play, Video, WandSparkles } from 'lucide-react';
import { toast } from 'sonner';
import { segmentExportName } from '../../shared/export-name';
import type {
  Mode,
  PromptPair,
  Segment,
  Settings,
  VideoGenerationTarget,
  Workspace,
} from '../../shared/domain';
import type { ResolvedVideoTarget } from '../../shared/video-generation';
import { Button, Status, mediaUrl, unwrap } from '../../renderer/ui';
import { Badge } from '../../components/ui/badge';
import { PromptTextEditor } from './PromptTextEditor';
import { WorkflowWarning } from '../workflows/WorkflowWarning';
import { adapterName, workflowAdapterId } from '../prompts/adapter-templates';
import {
  activeSegmentJob,
  generationIssue,
  segmentJobs,
  segmentResults,
  segmentStatus,
  visibleVideoVersions,
} from './board-production';

type Language = 'zh' | 'en';

/** 中栏请求播放的镜头区间（秒）；requestId 每次点击都不同，重复点同一个镜头也会重新播放。 */
export type BeatPlayback = { start: number; end: number; requestId: number };

const LANGUAGE_LABELS: Record<Language, string> = { zh: '中文', en: 'English' };

type StoryboardVideoPanelProps = {
  workspace: Workspace;
  settings?: Settings;
  /** 本分镜段对应的视频段落（已合并未保存的提示词）；尚未保存的新分镜段为空。 */
  segments: Segment[];
  busy: boolean;
  pending: string;
  generationFor: (mode: Mode) => ResolvedVideoTarget | undefined;
  onPromptsChange: (segment: Segment, prompts: PromptPair) => void;
  onWritePrompt: (segment: Segment) => void;
  onTranslate: (segment: Segment, from: Language) => void;
  onGenerate: (segment: Segment, target: VideoGenerationTarget) => void;
  onAdopt: (segment: Segment, resultId: string) => void;
  onPartChange: (index: number) => void;
  /** 已采用但内容已改的关键帧，提交前提示复核，不阻止提交。 */
  keyframeNotice?: string;
  playback?: BeatPlayback;
};

export function StoryboardVideoPanel(props: StoryboardVideoPanelProps) {
  const { segments } = props;
  const [partIndex, setPartIndex] = useState(0);
  if (!segments.length)
    return (
      <div className="board-video-empty">
        <Video size={28} />
        <p>保存分镜段后即可编写提示词并生成视频。</p>
      </div>
    );
  const segment = segments[Math.min(partIndex, segments.length - 1)];
  return (
    <>
      {segments.length > 1 && (
        <div className="board-video-parts" role="tablist" aria-label="旧版拆分段落">
          {segments.map((item, index) => (
            <button
              type="button"
              role="tab"
              key={item.id}
              aria-selected={item.id === segment.id}
              onClick={() => {
                setPartIndex(index);
                props.onPartChange(index);
              }}
            >
              第 {index + 1}/{segments.length} 段
            </button>
          ))}
        </div>
      )}
      <SegmentVideo key={segment.id} {...props} segment={segment} />
    </>
  );
}

function SegmentVideo({
  workspace,
  settings,
  segment,
  busy,
  pending,
  generationFor,
  onPromptsChange,
  onWritePrompt,
  onTranslate,
  onGenerate,
  onAdopt,
  keyframeNotice,
  playback,
}: StoryboardVideoPanelProps & { segment: Segment }) {
  const [selectedResultId, setSelectedResultId] = useState('');
  const [videoDimensions, setVideoDimensions] = useState<{
    resultId: string;
    width: number;
    height: number;
  }>();
  const videoRef = useRef<HTMLVideoElement>(null);
  const language: Language = segment.prompts.submitLanguage;
  const mode = segment.generationMode ?? 'T2VA';
  const results = segmentResults(workspace, segment);
  const result =
    results.find((item) => item.id === selectedResultId) ??
    results.find((item) => item.id === segment.adoptedResultId) ??
    results.at(-1);
  const activeJob = activeSegmentJob(workspace, segment);
  const latestJob = segmentJobs(workspace, segment).at(-1);
  const status = segmentStatus(workspace, segment);
  const generation = generationFor(mode);
  const workflow = generation?.workflow;
  const issue = generationIssue(segment, generation);
  const prompts = segment.prompts;
  const modeChanged = !!(prompts.zh || prompts.en) && (segment.promptsForMode ?? mode) !== mode;
  const voicesChanged = promptVoicesChanged({
    segment,
    acceptsAudio: workflowAcceptsAudio(workflow),
    assets: workspace.assets,
    versions: workspace.assetVersions,
  });
  const promptHint = modeChanged
    ? '生成方式已改变，请重新编写或核对最终提示词。'
    : voicesChanged
      ? '角色音色已变化，建议重新编写最终提示词。'
      : status === '内容已改'
        ? '分镜段内容已修改，请核对提示词后重新生成。'
        : keyframeNotice
          ? `${keyframeNotice}，可在分镜图栏重新生成或重新采用。`
          : prompts.syncState === 'outdated'
            ? '中英文内容可能不一致，可用翻译同步。'
            : undefined;
  const resultAdopted = !!result && result.id === segment.adoptedResultId;
  const adoptedResult = results.find((item) => item.id === segment.adoptedResultId);

  /** 不经过成片剪辑，把这一段的采用版本原样另存出去；取消对话框时不提示。 */
  async function exportAdopted() {
    if (!adoptedResult?.fileId) return;
    try {
      const saved = await unwrap(
        window.studio.media.saveAs({
          fileId: adoptedResult.fileId,
          defaultName: segmentExportName(workspace.video.title, segment.title),
        }),
      );
      if (saved) toast('已导出这一段', { duration: 3500 });
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    }
  }
  // 只显示最近 3 个和已采用的版本；更早的版本从“历史”里查看。
  const versions = visibleVideoVersions(
    results.map((item) => item.id),
    segment.adoptedResultId,
  );

  useBeatPlayback(videoRef, playback, result?.id);

  function changePrompts(patch: Partial<PromptPair>) {
    onPromptsChange(segment, { ...prompts, ...patch });
  }

  return (
    <div className="board-video">
      <div
        className="board-video-stage"
        style={{ aspectRatio: workspace.video.spec.aspectRatio.replace(':', '/') }}
      >
        {result ? (
          <>
            <video
              key={result.id}
              ref={videoRef}
              controls
              src={mediaUrl(result.fileId)}
              aria-label="分镜段视频预览"
              onLoadedMetadata={(event) => {
                const video = event.currentTarget;
                setVideoDimensions({
                  resultId: result.id,
                  width: video.videoWidth,
                  height: video.videoHeight,
                });
              }}
            />
            {videoDimensions?.resultId === result.id &&
              videoDimensions.width > 0 &&
              videoDimensions.height > 0 && (
                <span className="board-video-resolution" aria-label="视频实际分辨率">
                  {videoDimensions.width} × {videoDimensions.height}
                </span>
              )}
          </>
        ) : (
          <div className="board-video-placeholder">
            <Play size={28} />
            <strong>{activeJob ? '正在生成视频…' : '还没有视频'}</strong>
            {latestJob && !activeJob && latestJob.status !== 'succeeded' && (
              <Status value={latestJob.followUpStoppedAt ? '已停止跟进' : latestJob.status} />
            )}
            <p>{latestJob?.error || '写好最终提示词后点击“生成本段”。'}</p>
          </div>
        )}
      </div>

      <div className="board-video-versions">
        {versions.map((item) => (
          <button
            type="button"
            key={item.id}
            className={item.id === result?.id ? 'selected' : ''}
            aria-label={`预览视频版本 ${item.number}`}
            onClick={() => setSelectedResultId(item.id)}
          >
            v{item.number}
            {item.id === segment.adoptedResultId && <Check size={12} aria-label="已采用" />}
          </button>
        ))}
        {activeJob && <span className="muted">生成中…</span>}
        <div className="board-video-version-actions">
          {result && !resultAdopted && (
            <Button
              small
              primary
              disabled={busy}
              loading={pending === 'adopt-video'}
              onClick={() => onAdopt(segment, result.id)}
            >
              <Check size={15} />
              采用此版本
            </Button>
          )}
          {resultAdopted && (
            <Badge variant={status === '内容已改' ? 'warning' : 'success'}>
              {status === '内容已改' ? '已采用 · 内容已改' : '已采用'}
            </Badge>
          )}
          {adoptedResult?.fileId && (
            <Button
              small
              disabled={busy}
              title="把这一段的采用版本另存为视频文件"
              onClick={() => void exportAdopted()}
            >
              <Download size={15} />
              导出这一段
            </Button>
          )}
        </div>
      </div>

      <div className="board-video-prompt">
        <div className="board-image-prompt-tabs" role="tablist" aria-label="最终提示词语言">
          <span>最终提示词</span>
          {(['zh', 'en'] as const).map((item) => (
            <button
              type="button"
              role="tab"
              key={item}
              aria-selected={language === item}
              disabled={busy}
              onClick={() => changePrompts({ submitLanguage: item })}
            >
              {LANGUAGE_LABELS[item]}
            </button>
          ))}
        </div>
        <PromptTextEditor
          key={language}
          aria-label={`最终提示词 · ${LANGUAGE_LABELS[language]}`}
          placeholder={
            language === 'zh'
              ? '点击“编写”生成，或直接填写。'
              : 'Final prompt sent to the video model or workflow.'
          }
          disabled={busy}
          value={prompts[language]}
          onChange={(value) => changePrompts({ [language]: value })}
        />
        <div className="board-image-prompt-toolbar">
          <Button
            small
            aria-label="编写最终提示词"
            title={`根据分镜内容生成最终提示词 · 写法：${adapterName(workflowAdapterId(workflow))}`}
            disabled={busy && pending !== 'write-prompt'}
            loading={pending === 'write-prompt'}
            cancelable={pending === 'write-prompt'}
            onClick={() => onWritePrompt(segment)}
          >
            <WandSparkles size={15} />
            {pending === 'write-prompt' ? '取消编写' : '编写'}
          </Button>
          <Button
            small
            title={language === 'zh' ? '以中文为源更新英文' : '以英文为源更新中文'}
            disabled={busy || !prompts[language].trim()}
            loading={pending === 'translate'}
            onClick={() => onTranslate(segment, language)}
          >
            <Languages size={15} />
            翻译
          </Button>
          <div className="board-video-prompt-actions">
            {promptHint && (
              <span
                className="board-video-prompt-info"
                role="img"
                tabIndex={0}
                aria-label={promptHint}
                title={promptHint}
              >
                <Info size={16} />
              </span>
            )}
            <WorkflowWarning workflowId={workflow?.id} settings={settings} />
            <span
              className="board-video-generate-control"
              title={issue ?? (!generation ? '请在视频设置中选择兼容的生成方案。' : undefined)}
              tabIndex={issue || !generation ? 0 : undefined}
              aria-label={issue ?? (!generation ? '请在视频设置中选择兼容的生成方案。' : undefined)}
            >
              <Button
                small
                primary
                disabled={busy || !!issue || !!activeJob || !generation}
                loading={pending === 'generate-video' || !!activeJob}
                onClick={() => generation && onGenerate(segment, generation.target)}
              >
                <Play size={15} />
                {segment.adoptedResultId || results.length ? '重新生成本段' : '生成本段'}
              </Button>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 按中栏的请求播放一个镜头区间：跳到开始时间播放，播到结束时间暂停。
 * 视频还没加载出时长时等 loadedmetadata 再跳。结束时间按剩余时长设定时器，
 * 播放中每次 timeupdate 和恢复播放时重新校准，窗口在后台时也能停住。
 * 用户自己暂停或拖动进度条后不再干预；切换版本时按新视频重新播放同一区间。
 */
function useBeatPlayback(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  playback: BeatPlayback | undefined,
  resultId: string | undefined,
) {
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !playback) return;
    const player = video;
    const range = playback;
    let seeked = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function stopWatching() {
      clearTimeout(timer);
      player.removeEventListener('loadedmetadata', start);
      player.removeEventListener('seeked', markSeeked);
      player.removeEventListener('seeking', stopWatching);
      player.removeEventListener('pause', userPaused);
      player.removeEventListener('timeupdate', checkEnd);
      player.removeEventListener('playing', checkEnd);
    }

    /** 到了结束时间就暂停；没到就按剩余时长重新设定时器。 */
    function checkEnd() {
      clearTimeout(timer);
      const remaining = range.end - player.currentTime;
      if (remaining <= 0.01) {
        stopWatching();
        player.pause();
        return;
      }
      if (!player.paused)
        timer = setTimeout(checkEnd, (remaining / (player.playbackRate || 1)) * 1000);
    }

    /** 跳到开始时间完成后，再出现的跳转都是用户拖动进度条。 */
    function markSeeked() {
      player.removeEventListener('seeked', markSeeked);
      seeked = true;
      player.addEventListener('seeking', stopWatching);
    }

    function userPaused() {
      if (seeked) stopWatching();
    }

    function start() {
      player.removeEventListener('loadedmetadata', start);
      player.addEventListener('seeked', markSeeked);
      player.addEventListener('pause', userPaused);
      player.addEventListener('timeupdate', checkEnd);
      player.addEventListener('playing', checkEnd);
      player.currentTime = range.start;
      void player.play().catch(stopWatching);
    }

    if (player.readyState >= HTMLMediaElement.HAVE_METADATA) start();
    else player.addEventListener('loadedmetadata', start);
    return stopWatching;
  }, [videoRef, playback, resultId]);
}
