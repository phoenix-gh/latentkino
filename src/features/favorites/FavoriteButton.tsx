import { useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import { Button, unwrap } from '../../renderer/ui';

export function FavoriteButton({
  resultId,
  onNotice,
}: {
  resultId: string;
  onNotice: (message: string) => void;
}) {
  const [savedId, setSavedId] = useState('');
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let live = true;
    void unwrap(window.studio.favorites.find({ resultId }))
      .then((favorite) => {
        if (live) setSavedId(favorite ? resultId : '');
      })
      .catch((error) => {
        if (live) onNotice(error.message);
      });
    return () => {
      live = false;
    };
  }, [resultId]);
  const saved = savedId === resultId;
  async function collect() {
    if (pending || saved) return;
    setPending(true);
    try {
      await unwrap(window.studio.favorites.add({ resultId }));
      setSavedId(resultId);
      onNotice('已加入收藏库。');
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <Button
      small
      disabled={pending || saved}
      loading={pending}
      onClick={collect}
      title={saved ? '已加入收藏库' : '收藏到收藏库'}
      aria-label={saved ? '已收藏' : '收藏'}
    >
      <Star size={14} fill={saved ? 'currentColor' : 'none'} />
      {saved ? '已收藏' : '收藏'}
    </Button>
  );
}
