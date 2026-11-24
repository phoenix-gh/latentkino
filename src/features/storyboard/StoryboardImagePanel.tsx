/**
 * 分镜图栏：编辑本段的宫格故事板，或时间线中选中的某个镜头的关键帧（ADR-0006）。
 *
 * 宫格故事板采用后随参考素材一起提交，只参考镜头设计；关键帧采用后作为对应镜头的锚点提交，
 * Shot 1 的关键帧可设为首帧。两者的提示词与版本各自保存，不需要图片的分镜段可以直接跳过。
 * 顶部两项切换：未选中关键帧时“关键帧”不可点，提示在时间线中右键添加。
 */
import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import {
  Check,
  Film,
  ImagePlus,
  Images,
  Sparkles,
  Upload,
  WandSparkles,
  ZoomIn,
} from 'lucide-react';
import type { Job, Workspace } from '../../shared/domain';
import { Button, MediaImage } from '../../renderer/ui';
import { PromptTextEditor } from './PromptTextEditor';
import { LAST_FRAME_ID, type BoardImageTarget, type BoardShot } from './types';
import { keyframeAt, shotImageVersions, targetAdoptedVersionId } from './board-view';
import { panelsFromBeats } from './panels';

type PromptLanguage = 'zh' | 'en';

const EMPTY_PROMPT = { zh: '', en: '' };

type StoryboardImagePanelProps = {
  workspace: Workspace;
  shot: BoardShot;
  target: BoardImageTarget;
  busy: boolean;
  pending: string;
  activeJob?: Job;
  latestJob?: Job;
  recoverableJob?: Job;
  generationHint: React.ReactNode;
  generationAvailable: boolean;
  onTargetChange: (target: BoardImageTarget) => void;
  onChange: (patch: Partial<BoardShot>) => void;
  onGeneratePrompt: () => void;
  onGenerateImage: () => void;
  onAdopt: (versionId: string) => void;
  onClearAdoption: () => void;
  /** 宫格故事板：用系统文件对话框导入图片。 */
  onImport: () => void;
  /** 关键帧：从素材选择或截取视频画面。 */
  onPickSource: (source: 'assets' | 'capture') => void;
  onZoom: (fileId: string) => void;
};

export function StoryboardImagePanel({
  workspace,
  shot,
  target,
  busy,
  pending,
  activeJob,
  latestJob,
  recoverableJob,
  generationHint,
  generationAvailable,
  onTargetChange,
  onChange,
  onGeneratePrompt,
  onGenerateImage,
  onAdopt,
  onClearAdoption,
  onImport,
  onPickSource,
  onZoom,
}: StoryboardImagePanelProps) {
  const [previewVersionId, setPreviewVersionId] = useState('');
  const [language, setLanguage] = useState<PromptLanguage>('zh');
  const editingLastFrame = target.kind === 'keyframe' && target.beatId === LAST_FRAME_ID;
  const beatIndex =
    target.kind === 'keyframe' && !editingLastFrame
      ? shot.shots.findIndex((beat) => beat.id === target.beatId)
      : -1;
  const beat = beatIndex >= 0 ? shot.shots[beatIndex] : undefined;
  const keyframe = target.kind === 'keyframe' ? keyframeAt(shot, target.beatId) : undefined;
  const isGrid = target.kind === 'grid';
  const shotNumber = beatIndex + 1;
  const prompt = isGrid ? (shot.gridPrompt ?? EMPTY_PROMPT) : (keyframe?.prompt ?? EMPTY_PROMPT);
  const promptName = isGrid ? uiText('宫格提示词') : uiText('关键帧提示词');
  const adoptedVersionId = targetAdoptedVersionId(shot, target);
  const needsReview = isGrid ? shot.imageNeedsReview : keyframe?.needsReview;
  const versions = shotImageVersions(workspace, shot, target);
  const version =
    versions.find((item) => item.id === previewVersionId) ??
    versions.find((item) => item.id === adoptedVersionId) ??
    versions.at(-1);
  const hasPrompt = !!(prompt.zh.trim() || prompt.en.trim());
  const versionAdopted = adoptedVersionId === version?.id && !needsReview;
  const panels = isGrid ? panelsFromBeats(shot.shots, shot.seconds) : undefined;
  const panelIssue = panels && !panels.ok ? panels.reason : undefined;
  const generateDisabled =
    busy ||
    (!recoverableJob &&
      (!generationAvailable ||
        !!activeJob ||
        !hasPrompt ||
        !!panelIssue ||
        (!isGrid && !keyframe)));

  function changePrompt(value: string) {
    const next = { ...prompt, [language]: value };
    if (isGrid) {
      onChange({ gridPrompt: next });
      return;
    }
    if (editingLastFrame) {
      if (shot.lastFrame) onChange({ lastFrame: { ...shot.lastFrame, prompt: next } });
      return;
    }
    if (!beat?.keyframe) return;
    onChange({
      shots: shot.shots.map((item) =>
        item.id === beat.id ? { ...item, keyframe: { ...item.keyframe!, prompt: next } } : item,
      ),
    });
  }

  function changeTarget(next: BoardImageTarget) {
    setPreviewVersionId('');
    onTargetChange(next);
  }

  const purpose = isGrid
    ? uiText('按镜头每个一格画一张黑白素描，采用后与参考素材一起参考生视频，只参考镜头设计。')
    : editingLastFrame
      ? uiText('段尾帧：采用后作为视频结尾的画面。')
      : keyframe?.isFirstFrame
        ? uiText('Shot 1 的首帧：采用后作为视频开头的画面。')
        : uiText('Shot {0} 的关键帧：采用后作为这个镜头的画面锚点提交。', shotNumber);

  return (
    <div className="board-image-content">
      <div className="board-image-kind" role="tablist" aria-label={uiText('分镜图类型')}>
        <button
          type="button"
          role="tab"
          aria-selected={isGrid}
          disabled={busy}
          onClick={() => changeTarget({ kind: 'grid' })}
        >
          {uiText('宫格故事板')}
        </button>
        {editingLastFrame ? (
          <button type="button" role="tab" aria-selected disabled={busy}>
            {uiText('尾帧')}
          </button>
        ) : (
          <button
            type="button"
            role="tab"
            aria-selected={!isGrid}
            disabled={busy || !beat}
            title={beat ? undefined : uiText('在时间线中右键添加')}
            onClick={() => beat && changeTarget({ kind: 'keyframe', beatId: beat.id })}
          >
            {beat ? uiText('关键帧 · Shot {0}', shotNumber) : uiText('关键帧')}
          </button>
        )}
      </div>
      <p className="board-block-purpose">
        {!isGrid && !keyframe ? uiText('在时间线中右键添加关键帧。') : purpose}
      </p>

      <button
        type="button"
        className="board-large-image"
        style={{ aspectRatio: workspace.video.spec.aspectRatio.replace(':', '/') }}
        disabled={!version}
        aria-label={uiText('放大分镜图片')}
        onClick={() => version && onZoom(version.fileId)}
      >
        {version ? (
          <>
            <MediaImage fileId={version.fileId} alt={shot.title} />
            <span>
              <ZoomIn size={14} />
              {uiText('放大查看')}
            </span>
          </>
        ) : (
          <div>
            <ImagePlus size={30} />
            <strong>
              {activeJob
                ? uiText('正在生成图片…')
                : isGrid
                  ? uiText('本段的宫格故事板')
                  : uiText('Shot {0} 的关键帧', shotNumber)}
            </strong>
            <p>
              {latestJob?.error ||
                (isGrid
                  ? uiText('编写{0}后生成，或导入已有图片。', promptName)
                  : uiText('编写{0}后生成，或从素材选择、截取视频画面。', promptName))}
            </p>
          </div>
        )}
      </button>

      {versions.length > 0 && (
        <div className="board-versions" aria-label={uiText('分镜图片版本')}>
          {versions.map((item, index) => (
            <button
              type="button"
              key={item.id}
              className={version?.id === item.id ? 'selected' : ''}
              onClick={() => setPreviewVersionId(item.id)}
              aria-label={uiText('预览分镜版本 {0}', index + 1)}
            >
              <MediaImage fileId={item.fileId} alt={uiText('版本 {0}', index + 1)} />
              <span>
                v{index + 1}
                {item.id === adoptedVersionId ? uiText(' · 已采用') : ''}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="board-tools">
        <Button
          small
          primary={!!version && !versionAdopted}
          disabled={busy || !version || versionAdopted}
          loading={pending === 'adopt'}
          onClick={() => version && onAdopt(version.id)}
        >
          <Check size={15} />
          {uiText('采用此版本')}
        </Button>
        {adoptedVersionId && (
          <Button small disabled={busy} onClick={onClearAdoption}>
            {uiText('取消采用')}
          </Button>
        )}
        {isGrid ? (
          <Button small disabled={busy} loading={pending === 'import'} onClick={onImport}>
            <Upload size={15} />
            {uiText('导入图片')}
          </Button>
        ) : (
          <>
            <Button
              small
              disabled={busy || !keyframe}
              loading={pending === 'pick-keyframe'}
              onClick={() => onPickSource('assets')}
            >
              <Images size={15} />
              {uiText('从素材选择')}
            </Button>
            <Button
              small
              disabled={busy || !keyframe}
              title={uiText('从其他分镜段已采用的视频里截一帧作为关键帧，默认停在上一段的最后一帧')}
              onClick={() => onPickSource('capture')}
            >
              <Film size={15} />
              {uiText('截取视频画面')}
            </Button>
          </>
        )}
      </div>

      <div className="board-image-prompt">
        <div
          className="board-image-prompt-tabs"
          role="tablist"
          aria-label={uiText('{0}语言', promptName)}
        >
          <span>{promptName}</span>
          {(['zh', 'en'] as const).map((item) => (
            <button
              type="button"
              role="tab"
              key={item}
              aria-selected={language === item}
              onClick={() => setLanguage(item)}
            >
              {item === 'zh' ? uiText('中文') : 'English'}
            </button>
          ))}
        </div>
        <PromptTextEditor
          key={`${isGrid ? 'grid' : (beat?.id ?? 'none')}-${language}`}
          aria-label={language === 'zh' ? uiText('中文{0}', promptName) : `English ${promptName}`}
          placeholder={uiText('可根据镜头内容和参考素材自动编写，也可直接填写。')}
          disabled={busy || (!isGrid && !keyframe)}
          value={prompt[language]}
          onChange={changePrompt}
        />
        <div className="board-image-prompt-toolbar">
          <Button
            small
            aria-label={uiText('编写{0}', promptName)}
            title={panelIssue ?? uiText('根据镜头内容和参考素材编写{0}', promptName)}
            disabled={pending !== 'prompt' && (busy || !!panelIssue || (!isGrid && !keyframe))}
            loading={pending === 'prompt'}
            cancelable={pending === 'prompt'}
            onClick={onGeneratePrompt}
          >
            <WandSparkles size={15} />
            {pending === 'prompt' ? uiText('取消编写') : uiText('编写')}
          </Button>
          <div className="board-image-prompt-actions">
            {generationHint}
            <Button
              primary
              small
              disabled={generateDisabled}
              title={panelIssue}
              loading={
                pending === 'image' || pending === 'retry-image' || (!!activeJob && !recoverableJob)
              }
              onClick={onGenerateImage}
            >
              <Sparkles size={15} />
              {recoverableJob
                ? uiText('重新下载图片')
                : isGrid
                  ? uiText('生成宫格故事板')
                  : uiText('生成关键帧')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
