import { uiText } from '../i18n/text';
import { WorkflowWarning } from '../../features/workflows/WorkflowWarning';
import type { Settings } from '../../shared/domain';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import React, { useId } from 'react';
import {
  Play,
  Sparkles,
  TriangleAlert,
  Folder,
  Image as ImageIcon,
  Languages,
  Wand2,
} from 'lucide-react';
import type { PromptRunStep } from '../../shared/prompt-adapter';
import { adapterName, workflowAdapterId } from '../../features/prompts/adapter-templates';
import type { Workspace, Segment } from '../../shared/domain';
import { GENERATION_MODES, MODE_REQUIREMENTS, modeInputError } from '../../shared/generation-modes';
import { Button, MediaImage, CopyButton, Status, STATUS } from '../ui';
import { SegmentResultThumbnail, segmentResult } from './SegmentResultThumbnail';
import { CharacterVoiceBadge, segmentVoiceStates, withVoiceOverride } from './CharacterVoiceBadge';
import { promptVoicesChanged, workflowAcceptsAudio } from '../../shared/segment-voices';
export function SegmentCards({
  workspace: w,
  selectedId,
  busy,
  onSelect,
  onPreview,
  referenceFile,
  always = false,
}: {
  workspace: Workspace;
  selectedId?: string;
  busy: boolean;
  onSelect: (s: Segment) => void;
  onPreview: (id: string) => void;
  referenceFile?: (s: Segment) => string | undefined;
  always?: boolean;
}) {
  if (!always && w.segments.length <= 1) return null;
  return (
    <section className="segment-section" data-testid="segment-cards">
      <h2>{uiText('视频段落 · {0} 段', w.segments.length)}</h2>
      <div className="segment-cards">
        {w.segments.map((s, i) => {
          const job = w.jobs.filter((j) => j.segmentId === s.id).at(-1),
            state =
              s.continuityState === 'needs_review'
                ? uiText('来源需要更新')
                : s.adoptedResultId
                  ? uiText('已采用')
                  : s.candidateSelection
                    ? uiText('待验收接缝')
                    : s.order > 0 && s.continuousPlanned && !s.continuationSource
                      ? uiText('等待接续帧')
                      : job?.status === 'succeeded'
                        ? uiText('已生成')
                        : !job
                          ? s.continuousPlanned
                            ? uiText('待制作')
                            : uiText('待确认')
                          : undefined;
          const result = segmentResult(w, s);
          return (
            <div key={s.id} className={'segment-card ' + (selectedId === s.id ? 'active' : '')}>
              <SegmentResultThumbnail
                cover
                result={result}
                referenceFileId={referenceFile?.(s)}
                title={s.title}
                disabled={busy}
                onPreview={onPreview}
              />
              <Badge variant="media" className="segment-card-seconds">
                {uiText('{0} 秒', s.plannedSeconds)}
              </Badge>
              <Badge
                variant="media"
                className="segment-card-status"
                data-adopted={!!s.adoptedResultId}
              >
                {state ??
                  (job?.followUpStoppedAt
                    ? uiText('已停止跟进')
                    : job
                      ? (uiText(STATUS[job.status]) ?? job.status)
                      : uiText('待制作'))}
              </Badge>
              <button
                className={'segment-select ' + (result ? 'has-preview' : '')}
                disabled={busy}
                aria-label={uiText('选择段落：{0}', s.title)}
                aria-pressed={selectedId === s.id}
                title={s.title}
                onClick={() => onSelect(s)}
              >
                <strong>
                  <span className="segment-card-number">{String(i + 1).padStart(2, '0')}</span>
                  <span className="segment-card-name">{s.title}</span>
                </strong>
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
export function SegmentEditor({
  workflowId,
  settings,
  workspace: w,
  draft,
  onChange,
  busy,
  continuous = false,
  onPick,
  onPrompt,
  pendingPromptStep,
  promptDisabled = false,
  promptNotice,
  onTranslate,
  onGenerate,
  generateDisabled = false,
  onPreview,
  tools,
  onReferencePreview,
  referenceContent,
  generationLoading = false,
  previewResultId,
  resultActions,
}: {
  workflowId?: string;
  settings?: Settings;
  workspace: Workspace;
  draft: Segment;
  onChange: (s: Segment) => void;
  busy: boolean;
  continuous?: boolean;
  onPick?: () => void;
  /** 写中文描述或按工作流对应的写法适配为最终提示词。 */
  onPrompt: (step: PromptRunStep) => void;
  pendingPromptStep?: PromptRunStep;
  promptDisabled?: boolean;
  promptNotice?: React.ReactNode;
  onTranslate: (from: 'zh' | 'en') => void;
  onGenerate: () => void;
  generateDisabled?: boolean;
  onPreview: (id: string) => void;
  tools?: React.ReactNode;
  onReferencePreview?: (fileId: string) => void;
  referenceContent?: React.ReactNode;
  generationLoading?: boolean;
  previewResultId?: string;
  resultActions?: React.ReactNode;
}) {
  const id = useId(),
    warningId = id + '-warnings',
    mode = draft.generationMode ?? 'T2VA',
    result = segmentResult(w, draft),
    resultId = previewResultId ?? result?.id,
    disabled = busy && !continuous;
  const workflow = settings?.workflows.find((item) => item.id === workflowId);
  const adapter = adapterName(workflowAdapterId(workflow));
  const acceptsAudio = workflowAcceptsAudio(workflow);
  // 角色音色显示在引用素材卡片的喇叭上，按当前草稿实时推导。
  const voiceStates = segmentVoiceStates({
    workspace: w,
    mode,
    references: draft.references,
    voiceOverrides: draft.voiceOverrides,
    acceptsAudio,
  });
  const warnings = [
    (draft.prompts.zh || draft.prompts.en) && (draft.promptsForMode ?? 'T2VA') !== mode
      ? uiText('生成类型已改变，请重新编写或核对最终提示词。')
      : undefined,
    promptVoicesChanged({
      segment: draft,
      acceptsAudio,
      assets: w.assets,
      versions: w.assetVersions,
    })
      ? uiText('角色音色已变化，建议重新编写最终提示词。')
      : undefined,
    continuous
      ? mode !== 'T2VA' && !draft.references.length
        ? draft.order > 0
          ? uiText('采用上一段后，将默认使用其尾帧。')
          : uiText('请在创意开发中选择起始图。')
        : undefined
      : modeInputError(mode, draft.references),
  ].filter((v): v is string => !!v);
  return (
    <div className="editor-columns" aria-label={uiText('当前段编辑')} aria-busy={busy}>
      <section className="editor-panel left-editor">
        <div className="segment-editor-heading">
          <h2>
            {uiText('第 {0} 段 · {1}', String(draft.order + 1).padStart(2, '0'), draft.title)}
          </h2>
          {resultId && (
            <Button small onClick={() => onPreview(resultId)}>
              <Play size={15} />
              {uiText('预览结果')}
            </Button>
          )}
          <label className="segment-duration">
            <Input
              aria-label={continuous ? uiText('本次生成时长（秒）') : uiText('当前段落秒数')}
              type="number"
              min="0.1"
              step="0.1"
              disabled={disabled}
              value={draft.plannedSeconds || ''}
              onChange={(e) => onChange({ ...draft, plannedSeconds: Number(e.target.value) })}
            />
            {uiText('秒')}
          </label>
          {continuous ? (
            <span className="badge">{mode}</span>
          ) : (
            <NativeSelect
              aria-label={uiText('当前段生成类型')}
              disabled={busy}
              value={mode}
              onChange={(e) =>
                onChange({
                  ...draft,
                  generationMode: e.target.value as NonNullable<Segment['generationMode']>,
                  prompts: { ...draft.prompts, syncState: 'outdated' },
                })
              }
            >
              {GENERATION_MODES.map(([m, label]) => (
                <option key={m} value={m}>
                  {uiText(label)}
                </option>
              ))}
            </NativeSelect>
          )}
          {resultActions && <div className="segment-result-actions">{resultActions}</div>}
        </div>
        <p className="mode-guidance">
          {continuous
            ? mode === 'T2VA'
              ? uiText('从文字生成本段画面，只完成当前段落计划，保持镜头连续。')
              : uiText('使用选定的起始画面或接续帧，完成本段动作与运镜，保持同一个镜头。')
            : MODE_REQUIREMENTS[mode]}
        </p>
        {mode !== 'T2VA' &&
          (referenceContent ?? (
            <>
              <div className="reference-heading">
                <h3>{uiText('引用素材')}</h3>
                {onPick && (
                  <button disabled={busy} className="text-button" onClick={onPick}>
                    <Folder size={17} />
                    {uiText('选择素材')}
                  </button>
                )}
              </div>
              <div
                className={'reference-strip ' + (!draft.references.length ? 'no-references' : '')}
              >
                {draft.references.map((ref) => {
                  const version = w.assetVersions.find((v) => v.id === ref.assetVersionId),
                    asset = w.assets.find((a) => a.id === version?.assetId),
                    number =
                      w.assetVersions
                        .filter((v) => v.assetId === asset?.id)
                        .findIndex((v) => v.id === version?.id) + 1;
                  const voiceState = asset ? voiceStates.byCharacter.get(asset.id) : undefined;
                  return (
                    <span className="reference-item-wrap" key={ref.assetVersionId}>
                      <button
                        disabled={busy || (!onPick && !onReferencePreview)}
                        className="reference-item"
                        onClick={() => {
                          if (onPick) onPick();
                          else if (version?.fileId) onReferencePreview?.(version.fileId);
                        }}
                      >
                        <MediaImage fileId={version?.fileId} />
                        <span>
                          {asset?.type === 'character'
                            ? uiText('角色')
                            : asset?.type === 'scene'
                              ? uiText('场景')
                              : uiText('素材')}{' '}
                          · {asset?.name ?? uiText('素材不可用')} v{number}
                        </span>
                      </button>
                      {voiceState && (
                        <CharacterVoiceBadge
                          className="reference-item-voice"
                          state={voiceState}
                          voiceAssets={voiceStates.voiceAssets}
                          disabled={busy}
                          onChange={(value) =>
                            onChange({
                              ...draft,
                              voiceOverrides: withVoiceOverride(
                                draft.voiceOverrides,
                                voiceState.character.id,
                                value,
                              ),
                            })
                          }
                        />
                      )}
                    </span>
                  );
                })}
                {!draft.references.length && (
                  <button disabled={busy || !onPick} className="reference-empty" onClick={onPick}>
                    <ImageIcon size={24} />
                    <span>
                      {continuous ? uiText('等待上一段的接续帧') : uiText('选择项目中的参考素材')}
                    </span>
                    <small>
                      {continuous
                        ? uiText('完成上一段后手动选帧')
                        : uiText('角色、场景、道具或首尾帧')}
                    </small>
                  </button>
                )}
              </div>
            </>
          ))}
        <label className="description-label" htmlFor={id + '-description'}>
          {continuous ? uiText('本段画面与运动描述') : uiText('镜头描述')}
        </label>
        <div className="description-input-wrap">
          <Textarea
            disabled={disabled}
            id={id + '-description'}
            className="description-editor"
            value={draft.description}
            onChange={(e) => onChange({ ...draft, description: e.target.value })}
            placeholder={uiText('描述这一段的动作、镜头运动、人物表演和声音。')}
          />
          <div className="description-input-actions">
            {!!warnings.length && (
              <span className="prompt-warning">
                <button
                  disabled={busy}
                  type="button"
                  className="prompt-warning-trigger"
                  aria-label={uiText('查看提示词警示')}
                  aria-describedby={warningId}
                >
                  <TriangleAlert size={19} />
                </button>
                <span id={warningId} className="prompt-warning-popover" role="tooltip">
                  <strong>{uiText('提示词生成前请注意')}</strong>
                  {warnings.map((w) => (
                    <span key={w}>{w}</span>
                  ))}
                </span>
              </span>
            )}
            <Button
              disabled={pendingPromptStep !== 'describe' && (busy || promptDisabled)}
              loading={pendingPromptStep === 'describe'}
              cancelable={pendingPromptStep === 'describe'}
              aria-describedby={promptNotice ? id + '-notice' : undefined}
              title={uiText('先写与模型无关的中文描述，再用右侧“适配为最终提示词”改写')}
              onClick={() => onPrompt('describe')}
            >
              <Sparkles size={17} />
              {pendingPromptStep === 'describe' ? uiText('取消编写') : uiText('写中文描述')}
            </Button>
          </div>
        </div>
        <div
          className="prompt-run-bar"
          title={uiText('提示词写法跟随视频工作流，可在工作流设置中更改')}
        >
          <span className="prompt-run-adapter">{uiText('提示词写法：{0}', adapter)}</span>
        </div>
        {promptNotice && <div id={id + '-notice'}>{promptNotice}</div>}
        {tools}
      </section>
      <section className="editor-panel prompt-panel">
        <div className="prompt-block source-description-block">
          <div className="section-heading">
            <label htmlFor={id + '-source-description'}>{uiText('中文描述')}</label>
            <div className="row">
              <Button
                small
                disabled={pendingPromptStep !== 'adapt' && (busy || promptDisabled)}
                loading={pendingPromptStep === 'adapt'}
                cancelable={pendingPromptStep === 'adapt'}
                className="text-button"
                title={uiText('用所选适配器把中文描述改写为最终提示词；描述为空时使用镜头描述')}
                onClick={() => onPrompt('adapt')}
              >
                <Wand2 size={15} />
                {pendingPromptStep === 'adapt' ? uiText('取消编写') : uiText('适配为最终提示词')}
              </Button>
              <CopyButton text={draft.prompts.description ?? ''} />
            </div>
          </div>
          <Textarea
            disabled={disabled}
            id={id + '-source-description'}
            value={draft.prompts.description ?? ''}
            onChange={(e) =>
              onChange({ ...draft, prompts: { ...draft.prompts, description: e.target.value } })
            }
            placeholder={uiText('点击“写中文描述”生成，或直接填写；为空时适配使用镜头描述。')}
          />
        </div>
        {(['zh', 'en'] as const).map((lang) => (
          <div className="prompt-block" key={lang}>
            <div className="section-heading">
              <label htmlFor={id + '-' + lang}>
                {uiText('最终提示词 ·')} {lang === 'zh' ? uiText('中文') : 'English'}
              </label>
              <div className="row">
                <Button
                  small
                  disabled={busy}
                  className="text-button"
                  title={
                    lang === 'zh' ? uiText('以中文为源更新英文') : uiText('以英文为源更新中文')
                  }
                  onClick={() => onTranslate(lang)}
                >
                  <Languages size={15} />
                  {continuous
                    ? lang === 'zh'
                      ? uiText('翻译为英文')
                      : uiText('翻译为中文')
                    : null}
                </Button>
                <CopyButton text={draft.prompts[lang]} />
              </div>
            </div>
            <Textarea
              disabled={disabled}
              id={id + '-' + lang}
              value={draft.prompts[lang]}
              onChange={(e) =>
                onChange({
                  ...draft,
                  prompts: { ...draft.prompts, [lang]: e.target.value, syncState: 'outdated' },
                })
              }
              placeholder={
                lang === 'zh'
                  ? uiText('用于理解和调整的中文最终提示词')
                  : 'Final prompt sent to the video workflow'
              }
            />
          </div>
        ))}
        <div className="submit-language">
          <span>
            {uiText(
              '本次提交：{0}',
              draft.prompts.submitLanguage === 'zh' ? uiText('中文') : uiText('英文'),
            )}
          </span>
          {draft.prompts.syncState === 'outdated' && <small>{uiText('双语内容需核对')}</small>}
          <div className="segmented">
            {(['zh', 'en'] as const).map((lang) => (
              <button
                key={lang}
                disabled={disabled}
                className={draft.prompts.submitLanguage === lang ? 'active' : ''}
                onClick={() =>
                  onChange({ ...draft, prompts: { ...draft.prompts, submitLanguage: lang } })
                }
              >
                {lang === 'zh' ? uiText('中文') : uiText('英文')}
              </button>
            ))}
          </div>
          <WorkflowWarning workflowId={workflowId} settings={settings} />
          <Button
            loading={generationLoading}
            disabled={busy || generateDisabled}
            onClick={() => onGenerate()}
          >
            <Play size={17} />
            {uiText('生成当前段落')}
          </Button>
        </div>
      </section>
    </div>
  );
}
