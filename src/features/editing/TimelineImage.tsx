import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { mediaUrl, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import { animationFrameAt } from './animated-image';
import type { GraphicImage } from './graphics';

type Player = { frameEndsUs: number[]; draw: (index: number) => void };

function framePlayer(
  reader: ImageDecoder,
  context: CanvasRenderingContext2D,
  frameEndsUs: number[],
  signal: AbortSignal,
  onError: () => void,
): Player {
  let wanted = -1;
  let displayed = -1;
  let decoding = false;
  context.globalCompositeOperation = 'copy';
  async function draw(index: number) {
    wanted = index;
    if (decoding) return;
    decoding = true;
    try {
      // 每次只解一帧。快速拖动时跳过已经过期的中间请求。
      while (!signal.aborted && displayed !== wanted) {
        const next = wanted;
        const frame = await reader.decode({ frameIndex: next });
        try {
          if (!signal.aborted && next === wanted) {
            context.drawImage(frame.image, 0, 0);
            displayed = next;
          }
        } finally {
          frame.image.close();
        }
      }
    } catch {
      onError();
    } finally {
      decoding = false;
    }
  }
  return { frameEndsUs, draw };
}

/** 原生 img 无法按时间定位。动图按文件帧序号解码，暂停和倒拖也只画播放头所在帧。 */
export function TimelineImage({
  image,
  graphicId,
  localUs,
  style,
}: {
  image: GraphicImage;
  graphicId: string;
  localUs: number;
  style: CSSProperties;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [player, setPlayer] = useState<Player | null>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let decoder: ImageDecoder | undefined;
    const fail = () => {
      if (!controller.signal.aborted) setError('图片加载失败。');
    };
    async function load() {
      const timing = await unwrap(
        window.studio.editing.graphicImagePlayback({ fileId: image.fileId }),
      );
      if (controller.signal.aborted) return;
      if (!timing) {
        setPlayer(null);
        return;
      }
      const response = await fetch(mediaUrl(image.fileId), { signal: controller.signal });
      if (!response.ok) throw Error();
      const data = await response.arrayBuffer();
      if (controller.signal.aborted) return;
      const reader = new ImageDecoder({
        type: timing.format === 'gif' ? 'image/gif' : 'image/png',
        data,
        preferAnimation: true,
      });
      decoder = reader;
      await reader.tracks.ready;
      if (controller.signal.aborted) return;
      const context = canvas.current?.getContext('2d');
      if (!context || reader.tracks.selectedTrack?.frameCount !== timing.frameEndsUs.length)
        throw Error();
      setPlayer(framePlayer(reader, context, timing.frameEndsUs, controller.signal, fail));
    }
    void load().catch(fail);
    return () => {
      controller.abort();
      decoder?.close();
    };
  }, [image.fileId]);
  const index = player ? animationFrameAt(player.frameEndsUs, localUs) : 0;
  useEffect(() => {
    player?.draw(index);
  }, [player, index]);
  if (player === null)
    return (
      <img
        className="edit-program-image"
        data-graphic={graphicId}
        src={mediaUrl(image.fileId)}
        alt=""
        style={style}
      />
    );
  return (
    <>
      <canvas
        ref={canvas}
        width={image.width}
        height={image.height}
        className="edit-program-image"
        data-graphic={graphicId}
        style={style}
      />
      <NoticeToast message={error} />
    </>
  );
}
