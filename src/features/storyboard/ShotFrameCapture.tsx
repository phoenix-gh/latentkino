/**
 * 从其他分镜段已采用的视频里截取一帧，加入当前分镜段的参考图。
 *
 * 只负责挑帧和截取；截取后的图片怎么在提示词里使用由用户自己决定，系统不额外加说明。
 * 预览用视频播放器拖动，按下“加入参考图”时才按准确帧截取并保存，拖动过程不产生素材。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import type { Workspace } from '../../shared/domain';
import { Button, mediaUrl, unwrap } from '../../renderer/ui';
import { NativeSelect } from '../../components/ui/native-select';
import { NoticeToast } from '../../renderer/NoticeToast';
import type { BoardShot } from './types';
import { frameCaptureSources } from './board-view';

/** 读不到帧时长时按 24 帧每秒步进。 */
const FALLBACK_FRAME_SECONDS = 1 / 24;

export function ShotFrameCapture({
  workspace,
  shots,
  shot,
  onCaptured,
  purpose = 'reference',
}: {
  workspace: Workspace;
  shots: BoardShot[];
  shot: BoardShot;
  /** 截取完成后加入参考图；调用方负责刷新素材列表。 */
  onCaptured: (versionId: string) => Promise<void>;
  /** 截到的画面用作参考图，还是用作某个镜头的关键帧；只影响界面文字。 */
  purpose?: 'reference' | 'keyframe';
}) {
  const sources = frameCaptureSources(workspace, shots, shot.id);
  const [sourceShotId, setSourceShotId] = useState(sources.defaultShotId);
  const [frameSeconds, setFrameSeconds] = useState(FALLBACK_FRAME_SECONDS);
  const [capturing, setCapturing] = useState(false);
  const [notice, setNotice] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const target = purpose === 'keyframe' ? uiText('关键帧') : uiText('参考图');

  const source = sources.options.find((option) => option.shot.id === sourceShotId);

  // 换来源时读取首两帧的时间差作为逐帧步长；读取失败不影响拖动和截取。
  useEffect(() => {
    if (!source) return;
    let live = true;
    void unwrap(
      window.studio.frames.page({
        videoId: workspace.video.id,
        resultId: source.resultId,
        atUs: 0,
        limit: 2,
      }),
    )
      .then((page) => {
        const [first, second] = page.points;
        if (live && first && second) setFrameSeconds((second.ptsUs - first.ptsUs) / 1e6);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [source?.resultId]);

  /** 默认停在最后一帧，最常见的用途是接住上一段的结尾。 */
  function seekToEnd() {
    const video = videoRef.current;
    if (video && Number.isFinite(video.duration)) {
      video.currentTime = Math.max(0, video.duration - frameSeconds);
    }
  }

  function stepFrame(direction: 1 | -1) {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    const target = video.currentTime + direction * frameSeconds;
    video.currentTime = Math.min(Math.max(0, target), video.duration || target);
  }

  async function captureCurrentFrame() {
    const video = videoRef.current;
    if (!video || !source || capturing) return;
    video.pause();
    setCapturing(true);
    try {
      // 播放器时间换成准确帧序号，再按序号截取，保证截到的就是画面上停住的那一帧。
      const page = await unwrap(
        window.studio.frames.page({
          videoId: workspace.video.id,
          resultId: source.resultId,
          atUs: Math.round(video.currentTime * 1e6),
          limit: 1,
        }),
      );
      const point = page.points[0];
      const captured = await unwrap(
        window.studio.frames.extract({
          videoId: workspace.video.id,
          resultId: source.resultId,
          index: point.index,
        }),
      );
      await onCaptured(captured.version.id);
      setNotice(uiText('已加入{0}：{1}', target, captured.asset.name));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : uiText('截取画面失败，请重试。'));
    } finally {
      setCapturing(false);
    }
  }

  return (
    <section className="board-frame-capture">
      <NoticeToast message={notice} />
      <div className="board-frame-capture-heading">
        <h3>{uiText('截取视频画面')}</h3>
        <small>{uiText('从其他分镜段已采用的视频里挑一帧，加入为{0}。', target)}</small>
      </div>
      {source ? (
        <>
          <NativeSelect
            aria-label={uiText('截取画面的来源分镜段')}
            value={source.shot.id}
            onChange={(event) => setSourceShotId(event.target.value)}
          >
            {sources.options.map((option) => (
              <option key={option.shot.id} value={option.shot.id}>
                {option.shot.order + 1}. {option.shot.title || uiText('未命名分镜段')}
              </option>
            ))}
          </NativeSelect>
          <video
            ref={videoRef}
            key={source.resultId}
            src={mediaUrl(source.fileId)}
            controls
            muted
            preload="auto"
            aria-label={uiText('截取画面的视频')}
            onLoadedMetadata={seekToEnd}
          />
          <div className="board-frame-capture-actions">
            <Button small onClick={() => stepFrame(-1)}>
              {uiText('上一帧')}
            </Button>
            <Button small onClick={() => stepFrame(1)}>
              {uiText('下一帧')}
            </Button>
            <Button small primary disabled={capturing} onClick={() => void captureCurrentFrame()}>
              {capturing ? uiText('正在截取…') : uiText('截取当前帧加入{0}', target)}
            </Button>
          </div>
        </>
      ) : (
        <p className="muted">{uiText('其他分镜段还没有采用的视频。')}</p>
      )}
    </section>
  );
}
