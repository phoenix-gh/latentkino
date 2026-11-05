// 剪辑素材缩略图：视频取首帧缩略图，音频取波形图；读取失败时显示类型图标。
import React, { useEffect, useState } from 'react';
import { Film, Music } from 'lucide-react';
import { mediaUrl, unwrap } from '../../renderer/ui';
import type { EditSource } from './types';

export function SourceThumbnail({
  source,
  onImage,
}: {
  source: EditSource;
  onImage?: (id: string, fileId: string) => void;
}) {
  const [imageId, setImageId] = useState('');
  useEffect(() => {
    let live = true;
    void unwrap(
      source.kind === 'video'
        ? window.studio.media.thumbnail({ fileId: source.fileId })
        : window.studio.editing.waveform({ sourceId: source.id }),
    )
      .then((thumbnail) => {
        if (live) {
          setImageId(thumbnail.fileId);
          onImage?.(source.id, thumbnail.fileId);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [source.fileId]);
  if (imageId) return <img src={mediaUrl(imageId)} alt="" />;
  return source.kind === 'audio' ? <Music size={22} /> : <Film size={22} />;
}
