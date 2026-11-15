import { useEffect, useState } from 'react';
import { AudioLines, Film } from 'lucide-react';
import { mediaUrl, unwrap } from '../../renderer/ui';
import type { Favorite } from './types';

export function FavoriteCover({ item }: { item: Favorite }) {
  const [thumbnail, setThumbnail] = useState('');
  useEffect(() => {
    let live = true;
    if (item.kind === 'video') {
      void unwrap(window.studio.media.thumbnail({ fileId: item.fileId }))
        .then((result) => {
          if (live) setThumbnail(result.fileId);
        })
        .catch(() => {});
    }
    return () => {
      live = false;
    };
  }, [item.fileId, item.kind]);
  if (item.kind === 'audio') return <AudioLines size={36} />;
  if (item.kind === 'video' && !thumbnail) return <Film size={36} />;
  return (
    <img
      src={mediaUrl(item.kind === 'image' ? item.fileId : thumbnail)}
      alt={item.name}
      loading="lazy"
    />
  );
}
