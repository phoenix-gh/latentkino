/**
 * 分镜段的视频：结果预览与采用、最终提示词、生成。
 *
 * 一个分镜段对应一次生成。生成方式与参考素材来自分镜段（中栏），这里只读；
 * 最终提示词是唯一提交给视频模型的文字，中间的中文描述折叠在“中间描述”中供细调。
 */
import { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  History,
  Languages,
  Play,
  Video,
  WandSparkles,
} from 'lucide-react';
import type { Mode, PromptPair, Segment, Settings, Workflow, Workspace } from '../../shared/domain';
import { Button, Status, mediaUrl } from '../../renderer/ui';
import { Badge } from '../../components/ui/badge';
import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import { ExecutionTarget } from '../cloud/ExecutionTarget';
import { WorkflowWarning } from '../workflows/WorkflowWarning';
import { adapterName, workflowAdapterId } from '../prompts/adapter-templates';
import {
  activeSegmentJob,
  generationIssue,
  segmentJobs,
  segmentResults,
  segmentStatus,
} from './board-production';
import { SHOT_MODE_LABELS, type ShotMode } from './shot-mode';

type Language = 'zh' | 'en';

const LANGUAGE_LABELS: Record<Language, string> = { zh: '中文', en: 'English' };

type StoryboardVideoPanelProps = {
  workspace: Workspace;
  settings?: Settings;
  /** 本分镜段对应的视频段落（已合并未保存的提示词）；尚未保存的新分镜段为空。 */
  segments: Segment[];
  busy: boolean;
  pending: string;
  workflows: (mode: Mode) => Workflow[];
  workflowFor: (mode: Mode) => Workflow | undefined;
  serviceId?: string;
  onWorkflowChange: (mode: Mode, workflowId: string) => void;
  onServiceChange: (serviceId: string | undefined) => void;
  onPromptsChange: (segment: Segment, prompts: PromptPair) => void;
  onWritePrompt: (segment: Segment) => void;
  onTranslate: (segment: Segment, from: Language) => void;
  onGenerate: (segment: Segment, workflow: Workflow) => void;
  onAdopt: (segment: Segment, resultId: string) => void;
  onHistory: (segment: Segment) => void;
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
              onClick={() => setPartIndex(index)}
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
  workflows,
  workflowFor,
  serviceId,
  onWorkflowChange,
  onServiceChange,
  onPromptsChange,
  onWritePrompt,
  onTranslate,
  onGenerate,
  onAdopt,
  onHistory,
}: StoryboardVideoPanelProps & { segment: Segment }) {
  const [selectedResultId, setSelectedResultId] = useState('');
  const [language, setLanguage] = useState<Language>(segment.prompts.submitLanguage);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const mode = segment.generationMode ?? 'T2VA';
  const results = segmentResults(workspace, segment);
  const result =
    results.find((item) => item.id === selectedResultId) ??
    results.find((item) => item.id === segment.adoptedResultId) ??
    results.at(-1);
  const activeJob = activeSegmentJob(workspace, segment);
  const latestJob = segmentJobs(workspace, segment).at(-1);
  const status = segmentStatus(workspace, segment);
  const workflow = workflowFor(mode);
  const issue = generationIssue(segment, workflow);
  const prompts = segment.prompts;
  const modeChanged = !!(prompts.zh || prompts.en) && (segment.promptsForMode ?? mode) !== mode;
  const promptHint = modeChanged
    ? '生成方式已改变，请重新编写或核对最终提示词。'
    : status === '内容已改'
      ? '分镜段内容已修改，请核对提示词后重新生成。'
      : prompts.syncState === 'outdated'
        ? '中英文内容可能不一致，可用翻译同步。'
        : '编写会先写中文描述，再按所选模型适配改写为最终提示词。';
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
          <Button small disabled={busy} onClick={() => onHistory(segment)}>
            <History size={15} />
            历史
          </Button>
        </div>
      </div>

      <div className="board-video-source">
        生成方式：{SHOT_MODE_LABELS[mode as ShotMode] ?? mode} · 图片 {segment.references.length} 张
        · {segment.plannedSeconds} 秒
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
              onClick={() => setLanguage(item)}
            >
              {LANGUAGE_LABELS[item]}
              {prompts.submitLanguage === item && <small>提交</small>}
            </button>
          ))}
        </div>
        <Textarea
          key={language}
          aria-label={`最终提示词 · ${LANGUAGE_LABELS[language]}`}
          placeholder={
            language === 'zh'
              ? '点击“编写”生成，或直接填写。'
              : 'Final prompt sent to the video workflow.'
          }
          disabled={busy}
          value={prompts[language]}
          onChange={(event) => changePrompts({ [language]: event.target.value })}
        />
        <div className="board-image-prompt-toolbar">
          <Button
            small
            aria-label="编写最终提示词"
            title="先写中文描述，再按工作流对应的提示词写法改写为最终提示词"
            disabled={busy}
            loading={pending === 'write-prompt'}
            onClick={() => onWritePrompt(segment)}
          >
            <WandSparkles size={15} />
            编写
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
          <span
            className="board-video-adapter"
            title="提示词写法跟随视频工作流，可在工作流设置中更改"
          >
            写法：{adapterName(workflowAdapterId(workflow))}
          </span>
          {prompts.submitLanguage !== language && (
            <Button
              small
              disabled={busy}
              onClick={() => changePrompts({ submitLanguage: language })}
            >
              设为提交
            </Button>
          )}
        </div>
        <button
          type="button"
          className="board-video-description-toggle"
          aria-expanded={descriptionOpen}
          onClick={() => setDescriptionOpen(!descriptionOpen)}
        >
          {descriptionOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          中间描述（与模型无关的中文描述）
        </button>
        {descriptionOpen && (
          <Textarea
            aria-label="中文描述"
            className="board-video-description"
            disabled={busy}
            placeholder="编写时自动生成；为空时按分镜段内容适配。"
            value={prompts.description ?? ''}
            onChange={(event) => changePrompts({ description: event.target.value })}
          />
        )}
      </div>
      <p className={`board-video-hint${modeChanged || status === '内容已改' ? ' is-warning' : ''}`}>
        {promptHint}
      </p>

      <div className="board-video-generate">
        <label className="board-video-field">
          <span>视频工作流</span>
          <NativeSelect
            aria-label="视频工作流"
            disabled={busy}
            value={workflow?.id ?? ''}
            onChange={(event) => onWorkflowChange(mode, event.target.value)}
          >
            {!workflows(mode).length && <option value="">没有兼容的工作流</option>}
            {workflows(mode).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </NativeSelect>
        </label>
        <ExecutionTarget
          settings={settings}
          workflowId={workflow?.id}
          serviceId={serviceId}
          onServiceChange={onServiceChange}
        />
        <p className={`board-video-hint${issue ? ' is-warning' : ''}`}>
          {issue ?? '生成前会保存当前修改，并确认本段的提示词。'}
        </p>
        <div className="board-video-generate-actions">
          <WorkflowWarning workflowId={workflow?.id} settings={settings} serviceId={serviceId} />
          <Button
            primary
            disabled={busy || !!issue || !!activeJob || !workflow}
            loading={pending === 'generate-video' || !!activeJob}
            onClick={() => workflow && onGenerate(segment, workflow)}
          >
            <Play size={15} />
            {segment.adoptedResultId || results.length ? '重新生成本段' : '生成本段'}
          </Button>
        </div>
      </div>
    </div>
  );
}
