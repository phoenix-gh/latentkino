/**
 * 分镜段的视频：结果预览与采用、最终提示词、生成。
 *
 * 一个分镜段对应一次生成。生成方式与参考素材来自分镜段（中栏），这里只读；
 * 最终提示词是唯一提交给视频模型的文字。
 */
import { useState } from 'react';
import { Check, Info, Languages, Play, Video, WandSparkles } from 'lucide-react';
import type {
  Mode,
  PromptPair,
  Segment,
  Settings,
  VideoGenerationTarget,
  Workspace,
} from '../../shared/domain';
import type { ResolvedVideoTarget } from '../../shared/video-generation';
import { Button, Status, mediaUrl } from '../../renderer/ui';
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
} from './board-production';

type Language = 'zh' | 'en';

const LANGUAGE_LABELS: Record<Language, string> = { zh: '中文', en: 'English' };

type StoryboardVideoPanelProps = {
  workspace: Workspace;
  settings?: Settings;
  /** 本分镜段对应的视频段落（已合并未保存的提示词）；尚未保存的新分镜段为空。 */
  segments: Segment[];
  busy: boolean;
  pending: string;
  generationFor: (mode: Mode) => ResolvedVideoTarget | undefined;
  serviceId?: string;
  onPromptsChange: (segment: Segment, prompts: PromptPair) => void;
  onWritePrompt: (segment: Segment) => void;
  onTranslate: (segment: Segment, from: Language) => void;
  onGenerate: (segment: Segment, target: VideoGenerationTarget) => void;
  onAdopt: (segment: Segment, resultId: string) => void;
  onPartChange: (index: number) => void;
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
  serviceId,
  onPromptsChange,
  onWritePrompt,
  onTranslate,
  onGenerate,
  onAdopt,
}: StoryboardVideoPanelProps & { segment: Segment }) {
  const [selectedResultId, setSelectedResultId] = useState('');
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
  const promptHint = modeChanged
    ? '生成方式已改变，请重新编写或核对最终提示词。'
    : status === '内容已改'
      ? '分镜段内容已修改，请核对提示词后重新生成。'
      : prompts.syncState === 'outdated'
        ? '中英文内容可能不一致，可用翻译同步。'
        : undefined;
  const resultAdopted = !!result && result.id === segment.adoptedResultId;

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
          <video
            key={result.id}
            controls
            src={mediaUrl(result.fileId)}
            aria-label="分镜段视频预览"
          />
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
        {results.map((item, index) => (
          <button
            type="button"
            key={item.id}
            className={item.id === result?.id ? 'selected' : ''}
            aria-label={`预览视频版本 ${index + 1}`}
            onClick={() => setSelectedResultId(item.id)}
          >
            v{index + 1}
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
            <WorkflowWarning workflowId={workflow?.id} settings={settings} serviceId={serviceId} />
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
