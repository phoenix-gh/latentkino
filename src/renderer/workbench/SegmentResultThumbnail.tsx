import { uiText } from '../i18n/text';
import React, { useEffect, useState } from 'react';
import { Play, Image as ImageIcon } from 'lucide-react';
import type { GenerationResult, Segment, Workspace } from '../../shared/domain';
import { MediaImage, mediaUrl, unwrap } from '../ui';
export function segmentResult(
  workspace: Workspace,
  segment: Segment,
): GenerationResult | undefined {
  const adopted = workspace.results.find((r) => r.id === segment.adoptedResultId);
  if (adopted) return adopted;
  return workspace.results
    .filter((r) => r.segmentId === segment.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .at(0);
}
export function SegmentResultThumbnail({
  result,
  referenceFileId,
  title,
  disabled,
  onPreview,
  cover = false,
}: {
  cover?: boolean;
  result?: GenerationResult;
  referenceFileId?: string;
  title: string;
  disabled: boolean;
  onPreview: (resultId: string) => void;
}) {
  const [thumbnail, setThumbnail] = useState<{ sourceId: string; fileId: string }>(),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setFailed(false);
    if (result)
      void unwrap(window.studio.media.thumbnail({ fileId: result.fileId }))
        .then((value) => {
          if (active) setThumbnail({ sourceId: result.fileId, fileId: value.fileId });
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    return () => {
      active = false;
    };
  }, [result?.fileId]);
  if (!result) return <MediaImage fileId={referenceFileId} />;
  const fileId = thumbnail?.sourceId === result.fileId ? thumbnail.fileId : undefined;
  return (
    <button
      type="button"
      className={cover ? 'segment-result-thumbnail segment-cover' : 'segment-result-thumbnail'}
      disabled={disabled}
      aria-label={uiText('预览段落：{0}', title)}
      title={failed ? uiText('缩略图暂不可用，点击预览视频') : uiText('点击预览生成结果')}
      onClick={() => onPreview(result.id)}
    >
      {fileId && !failed ? (
        <img
          className="media-image"
          src={mediaUrl(fileId)}
          alt={uiText('{0}生成结果', title)}
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="media-placeholder">
          <ImageIcon size={25} />
        </span>
      )}
      <span className="segment-play">
        <Play size={18} />
      </span>
    </button>
  );
}
