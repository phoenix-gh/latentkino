/**
 * 分镜图（可选）：为分镜段生成或导入一张起始帧或宫格故事板。
 *
 * 起始帧采用后作为视频首帧；宫格故事板采用后随参考素材一起提交，只参考镜头设计。
 * 两种类型的提示词与版本分开保存，不需要分镜图的分镜段可以直接跳过。
 */
import { useState } from 'react';
import { Check, Film, ImagePlus, Sparkles, Upload, WandSparkles, ZoomIn } from 'lucide-react';
import type { Job, Workspace } from '../../shared/domain';
import { Button, MediaImage } from '../../renderer/ui';
import { PromptTextEditor } from './PromptTextEditor';
import type { BoardImageKind, BoardShot } from './types';
import { shotImageVersions } from './board-view';
import { parseStoryboardPanels } from './panels';

type PromptLanguage = 'zh' | 'en';

const KIND_LABELS: Record<BoardImageKind, string> = { frame: '起始帧', grid: '宫格故事板' };

const KIND_PURPOSES: Record<BoardImageKind, string> = {
  frame: '采用后作为视频首帧，生成方式自动改为首帧生视频。不需要可直接跳过。',
  grid: '按时间线每格画一张黑白素描，采用后与参考素材一起参考生视频，只参考镜头设计。',
};

type StoryboardImagePanelProps = {
  workspace: Workspace;
  shot: BoardShot;
  busy: boolean;
  pending: string;
  activeJob?: Job;
  latestJob?: Job;
  recoverableJob?: Job;
  generationHint: React.ReactNode;
  generationAvailable: boolean;
  onChange: (patch: Partial<BoardShot>) => void;
  onGeneratePrompt: () => void;
  onGenerateImage: () => void;
  onAdopt: (versionId: string) => void;
  onClearAdoption: () => void;
  onImport: () => void;
  /** 上一分镜段已采用视频时，可直接用其尾帧作为本段分镜图。 */
  onUseTailFrame?: () => void;
  onZoom: (fileId: string) => void;
};

export function StoryboardImagePanel({
  workspace,
  shot,
  busy,
  pending,
  activeJob,
  latestJob,
  recoverableJob,
  generationHint,
  generationAvailable,
  onChange,
  onGeneratePrompt,
  onGenerateImage,
  onAdopt,
  onClearAdoption,
  onImport,
  onUseTailFrame,
  onZoom,
}: StoryboardImagePanelProps) {
  const [previewVersionId, setPreviewVersionId] = useState('');
  const [language, setLanguage] = useState<PromptLanguage>('zh');
  const kind = shot.imageKind ?? 'frame';
  const adoptedKind = shot.adoptedImageKind ?? 'frame';
  const prompt = kind === 'grid' ? (shot.gridPrompt ?? { zh: '', en: '' }) : shot.imagePrompt;
  const promptName = kind === 'grid' ? '宫格提示词' : '图片提示词';
  const versions = shotImageVersions(workspace, shot);
  const version =
    versions.find((item) => item.id === previewVersionId) ??
    versions.find((item) => item.id === shot.adoptedVersionId) ??
    versions.at(-1);
  const hasPrompt = !!(prompt.zh.trim() || prompt.en.trim());
  const versionAdopted = shot.adoptedVersionId === version?.id && !shot.imageNeedsReview;
  const panels =
    kind === 'grid' ? parseStoryboardPanels(shot.motionIntent, shot.seconds) : undefined;
  const panelIssue = panels && !panels.ok ? panels.reason : undefined;
  const generateDisabled =
    busy ||
    (!recoverableJob &&
      (!generationAvailable ||
        !!activeJob ||
        !shot.description.trim() ||
        !hasPrompt ||
        !!panelIssue));

  function changePrompt(value: string) {
    const next = { ...prompt, [language]: value };
    onChange(kind === 'grid' ? { gridPrompt: next } : { imagePrompt: next });
  }

  function changeKind(next: BoardImageKind) {
    setPreviewVersionId('');
    onChange({ imageKind: next });
  }

  return (
    <div className="board-image-content">
      <div className="board-image-kind" role="tablist" aria-label="分镜图类型">
        {(['frame', 'grid'] as const).map((item) => (
          <button
            type="button"
            role="tab"
            key={item}
            aria-selected={kind === item}
            disabled={busy}
            onClick={() => changeKind(item)}
          >
            {KIND_LABELS[item]}
          </button>
        ))}
        {shot.adoptedVersionId && adoptedKind !== kind && (
          <span className="board-image-kind-adopted">当前采用：{KIND_LABELS[adoptedKind]}</span>
        )}
      </div>
      <p className="board-block-purpose">{KIND_PURPOSES[kind]}</p>

      <button
        type="button"
        className="board-large-image"
        style={{ aspectRatio: workspace.video.spec.aspectRatio.replace(':', '/') }}
        disabled={!version}
        aria-label="放大分镜图片"
        onClick={() => version && onZoom(version.fileId)}
      >
        {version ? (
          <>
            <MediaImage fileId={version.fileId} alt={shot.title} />
            <span>
              <ZoomIn size={14} />
              放大查看
            </span>
          </>
        ) : (
          <div>
            <ImagePlus size={30} />
            <strong>
              {activeJob
                ? '正在生成分镜图…'
                : kind === 'grid'
                  ? '本段的宫格故事板'
                  : '本镜头的起始画面'}
            </strong>
            <p>{latestJob?.error || `编写${promptName}后生成，或导入已有图片。`}</p>
          </div>
        )}
      </button>

      {versions.length > 0 && (
        <div className="board-versions" aria-label="分镜图片版本">
          {versions.map((item, index) => (
            <button
              type="button"
              key={item.id}
              className={version?.id === item.id ? 'selected' : ''}
              onClick={() => setPreviewVersionId(item.id)}
              aria-label={`预览分镜版本 ${index + 1}`}
            >
              <MediaImage fileId={item.fileId} alt={`版本 ${index + 1}`} />
              <span>
                v{index + 1}
                {item.id === shot.adoptedVersionId ? ' · 已采用' : ''}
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
          采用此版本
        </Button>
        {shot.adoptedVersionId && (
          <Button small disabled={busy} onClick={onClearAdoption}>
            取消采用
          </Button>
        )}
        <Button small disabled={busy} loading={pending === 'import'} onClick={onImport}>
          <Upload size={15} />
          导入图片
        </Button>
        {onUseTailFrame && kind === 'frame' && (
          <Button
            small
            disabled={busy}
            loading={pending === 'tail-frame'}
            title="提取上一段已采用视频的最后一帧，作为本段首帧，使两段画面衔接"
            onClick={onUseTailFrame}
          >
            <Film size={15} />
            使用上一段尾帧
          </Button>
        )}
      </div>

      <div className="board-image-prompt">
        <div className="board-image-prompt-tabs" role="tablist" aria-label={`${promptName}语言`}>
          <span>{promptName}</span>
          {(['zh', 'en'] as const).map((item) => (
            <button
              type="button"
              role="tab"
              key={item}
              aria-selected={language === item}
              onClick={() => setLanguage(item)}
            >
              {item === 'zh' ? '中文' : 'English'}
            </button>
          ))}
        </div>
        <PromptTextEditor
          key={`${kind}-${language}`}
          aria-label={language === 'zh' ? `中文${promptName}` : `English ${promptName}`}
          placeholder="可根据镜头内容和参考素材自动编写，也可直接填写。"
          disabled={busy}
          value={prompt[language]}
          onChange={changePrompt}
        />
        <div className="board-image-prompt-toolbar">
          <Button
            small
            aria-label={`编写${promptName}`}
            title={panelIssue ?? `根据镜头内容和参考素材编写${promptName}`}
            disabled={pending !== 'prompt' && (busy || !shot.description.trim() || !!panelIssue)}
            loading={pending === 'prompt'}
            cancelable={pending === 'prompt'}
            onClick={onGeneratePrompt}
          >
            <WandSparkles size={15} />
            {pending === 'prompt' ? '取消编写' : '编写'}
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
              {recoverableJob ? '重新下载图片' : kind === 'grid' ? '生成宫格故事板' : '生成分镜图'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
