/**
 * 纯 AI 成品封面预览台：
 * - 有图时按图片真实宽高比完整展示，绝不裁切上下或左右边缘（兼容 2:3、3:4、16:9、9:16 等不同生图模型输出尺寸）；
 * - 空态时按当前平台画幅比例展示占位框；
 * - 支持切换平台安全区参考线（时长角标区、B 站 4:3 列表裁切区、抖音 9:16 底部 22% 字幕与右侧按钮区），仅预览不进导出；
 * - 下方列出本平台历次生成的历史封面缩略图，支持点选切换预览、查看采用标记与删除单条历史。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import { MediaImage, mediaUrl } from '../../renderer/ui';
import { COVER_PLATFORMS, type CoverAspectRatio, type CoverPlatformId } from '../../shared/cover';
import { formatImageAspectRatio } from './platform-cover-rules';

export interface CoverVersionItem {
  id: string;
  fileId: string;
}

function aspectRatioCss(aspectRatio: CoverAspectRatio): string {
  return aspectRatio.replace(':', ' / ');
}

function thumbnailRatioClass(aspectRatio: CoverAspectRatio): string {
  if (aspectRatio === '3:4') return 'portrait';
  if (aspectRatio === '9:16') return 'tall';
  if (aspectRatio === '4:3') return 'classic';
  return '';
}

export function CoverPreviewStage(props: {
  platform: CoverPlatformId;
  aspectRatio: CoverAspectRatio;
  fileId?: string;
  adoptedFileId?: string;
  generating: boolean;
  showSafeZones: boolean;
  versions: CoverVersionItem[];
  activeVersionId?: string;
  busy: boolean;
  onPickVersion: (versionId: string) => void;
  onDeleteVersion: (version: CoverVersionItem) => void;
}) {
  const { platform, aspectRatio, fileId, showSafeZones } = props;
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number }>();
  const imageRef = useRef<HTMLImageElement>(null);
  const spec = COVER_PLATFORMS[platform];
  const thumbClass = thumbnailRatioClass(aspectRatio);

  useEffect(() => {
    const element = imageRef.current;
    if (
      fileId &&
      element &&
      element.complete &&
      element.naturalWidth > 0 &&
      element.naturalHeight > 0
    ) {
      setNaturalSize({ width: element.naturalWidth, height: element.naturalHeight });
      return;
    }
    setNaturalSize(undefined);
  }, [fileId]);

  const frameAspect =
    fileId && naturalSize
      ? `${naturalSize.width} / ${naturalSize.height}`
      : aspectRatioCss(aspectRatio);
  const imageRatioLabel = naturalSize
    ? formatImageAspectRatio(naturalSize.width, naturalSize.height)
    : undefined;
  const imageMetaText =
    naturalSize && imageRatioLabel
      ? `${imageRatioLabel} · ${naturalSize.width} × ${naturalSize.height}`
      : undefined;

  return (
    <div className="cover-preview-block">
      {props.versions.length > 0 && (
        <div
          className={`cover-version-strip ${thumbClass}`.trim()}
          role="group"
          aria-label={uiText('生成的封面')}
        >
          {props.versions.map((version, index) => {
            const isSelected = version.id === props.activeVersionId;
            const isAdopted = !!props.adoptedFileId && version.fileId === props.adoptedFileId;
            return (
              <div className="cover-version-item" key={version.id}>
                <button
                  type="button"
                  className="cover-version-pick"
                  aria-label={uiText('使用封面 {0}', index + 1)}
                  aria-pressed={isSelected}
                  disabled={props.busy}
                  onClick={() => props.onPickVersion(version.id)}
                >
                  <MediaImage fileId={version.fileId} alt={uiText('封面 {0}', index + 1)} />
                  {isAdopted && <span className="cover-version-adopted">{uiText('已采用')}</span>}
                </button>
                <button
                  type="button"
                  className="cover-version-delete"
                  aria-label={uiText('删除历史封面 {0}', index + 1)}
                  title={
                    props.generating
                      ? uiText('封面正在生成中，请等待完成后再删除')
                      : uiText('删除这张历史封面')
                  }
                  disabled={props.busy || props.generating}
                  onClick={() => props.onDeleteVersion(version)}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="cover-preview-stage" role="img" aria-label={uiText('封面预览')}>
        {fileId && imageMetaText && (
          <div
            className="cover-preview-meta"
            title={uiText('封面实际比例与分辨率：{0}', imageMetaText)}
          >
            {imageMetaText}
          </div>
        )}
        <div className="cover-preview-inner">
          <div
            className={`cover-preview-frame${fileId ? ' has-image' : ' is-empty'}`}
            style={{ aspectRatio: frameAspect }}
          >
            {fileId ? (
              <img
                ref={imageRef}
                className="media-image cover-preview-image"
                src={mediaUrl(fileId)}
                alt={uiText('{0} 成品封面', uiText(spec.label))}
                onLoad={(event) => {
                  const { naturalWidth, naturalHeight } = event.currentTarget;
                  if (naturalWidth > 0 && naturalHeight > 0) {
                    setNaturalSize({ width: naturalWidth, height: naturalHeight });
                  }
                }}
              />
            ) : (
              <div className="cover-preview-empty">
                <Sparkles size={28} />
                <strong>
                  {uiText(spec.label)} · {aspectRatio}
                </strong>
                <p className="cover-muted">
                  {uiText('点左侧「AI 设计」生成封面提示词，再点「AI 生成封面」。')}
                </p>
              </div>
            )}

            {showSafeZones && spec.hasDurationReservedZone && (
              <div
                className="cover-safe-duration"
                title={uiText('右下角平台时长角标参考区（导出不含此线）')}
              />
            )}
            {showSafeZones && platform === 'bilibili' && aspectRatio === '16:9' && (
              <div
                className="cover-safe-43"
                title={uiText('B 站列表页 4:3 中央裁切参考区（导出不含此线）')}
              />
            )}
            {showSafeZones && platform === 'douyin' && aspectRatio === '9:16' && (
              <>
                <div
                  className="cover-safe-douyin-bottom"
                  title={uiText('抖音底部 22% 字幕与文案区（导出不含此线）')}
                >
                  <span>{uiText('底部字幕与文案遮挡区')}</span>
                </div>
                <div
                  className="cover-safe-douyin-right"
                  title={uiText('抖音右侧互动按钮参考区（导出不含此线）')}
                />
              </>
            )}

            {props.generating && (
              <div className="cover-generating-badge" role="status">
                <Loader2 size={15} className="spin" />
                <span>{uiText('AI 正在绘制 {0} 封面…', aspectRatio)}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
