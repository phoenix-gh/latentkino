/**
 * 封面图片加载：底图和图片元素都按 crossOrigin 方式加载，画进 canvas 后仍可导出 PNG。
 */
import { useEffect, useState } from 'react';
import { mediaUrl } from '../../renderer/ui';

export function loadCoverImage(fileId: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片加载失败。'));
    image.src = mediaUrl(fileId);
  });
}

/** 预览用：按需加载一组图片，已加载的复用；失败的记下来，画占位框。 */
export function useCoverImages(fileIds: string[]): {
  images: Map<string, HTMLImageElement>;
  failed: Set<string>;
} {
  const [images, setImages] = useState(() => new Map<string, HTMLImageElement>());
  const [failed, setFailed] = useState(() => new Set<string>());
  const key = [...new Set(fileIds)].sort().join('|');

  useEffect(() => {
    let cancelled = false;
    for (const fileId of new Set(fileIds)) {
      if (images.has(fileId) || failed.has(fileId)) continue;
      loadCoverImage(fileId)
        .then((image) => {
          if (!cancelled) setImages((current) => new Map(current).set(fileId, image));
        })
        .catch(() => {
          if (!cancelled) setFailed((current) => new Set(current).add(fileId));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [key]);

  return { images, failed };
}
