// 整片监视器：不渲染预览文件，直接按时间轴实时播放各轨道的原始素材。
// 每条轨道两个媒体元素交替使用：一个播放当前片段，另一个提前加载下一个片段并停在入点，
// 到切换点时互换，减少衔接黑帧。画面按 V3 > V2 > V1 只显示最上层，被盖住的轨道继续出声。
// 播放时由 requestAnimationFrame 推进时钟；可见画面在缓冲时冻结时钟，避免播放头空跑。
// 各元素与时钟偏差超过 DRIFT_LIMIT_SECONDS 时重新定位。
import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useRef, useState, useMemo } from 'react';
import { unwrap } from '../../renderer/ui';
import {
  activeClipsAt,
  nextClipAfter,
  programDisplayTimeUs,
  visibleVideoTrack,
} from './program-player';
import type { EditSubtitle, TranslationTrack } from './subtitles';
import type { SubtitlePosition, SubtitleStyle } from './subtitle-style';
import { ProgramSubtitles } from './ProgramSubtitles';
import { MotionGraphicStage } from './MotionGraphicStage';
import { ProgramGraphics } from './ProgramGraphics';
import type { EditGraphic } from './graphics';
import {
  positionedClips,
  programDuration,
  VIDEO_TRACKS,
  type EditClip,
  type EditSource,
  type EditTrack,
  type TransitionSound,
  clipEndUs,
  clipSpeed,
} from './types';
import {
  SOUND_LEAD_US,
  activeBlendTransitionAt,
  activeMotionTransitionAt,
  transitionEffectAt,
  transitionWindows,
} from './transitions';
import { MaskOutline } from './MaskOutline';
import { GraphicOutline } from './GraphicOutline';
import { graphicsAt, type GraphicCenter } from './graphics';
import { maskBackground, type ClipMask } from './clip-mask';
import { frameFit } from './frame-fit';
import type { VideoSpec } from '../../shared/domain';
import { outputFrame, type OutputCanvas } from './output-canvas';
import { ProgramVideoFrame } from './ProgramVideoFrame';

interface Props {
  clips: EditClip[];
  sources: EditSource[];
  spec: VideoSpec;
  canvas?: OutputCanvas;
  hiddenTracks?: string[];
  onCanvasMove?: (canvas: OutputCanvas) => void;
  fps: number;
  timeUs: number;
  playing: boolean;
  /** 预览播放速度，叠加在片段自身变速上，不改变成片时间轴。 */
  playbackRate?: number;
  // 当前时刻的字幕文字和解析后的外观；与导出时烧进画面的样式比例一致。
  subtitle?: EditSubtitle;
  movableSubtitleId?: string;
  onSubtitleMove?: (position: SubtitlePosition) => void;
  translation?: EditSubtitle;
  subtitleStyle?: SubtitleStyle;
  translationTrack?: TranslationTrack;
  // 图文按监视器播放时钟选帧，独立于工作台时间显示的刷新频率。
  graphics?: EditGraphic[];
  // 转场音效的播放地址（嗖、叮）；还没生成时缺省，预览不发声。
  transitionSoundUrls?: Partial<Record<TransitionSound, string>>;
  // 带遮罩的片段的遮罩图地址（按片段 id）；还没生成好时缺省，先不加遮罩。
  maskUrls?: Record<string, string>;
  // 选中的片段带遮罩时显示轮廓，可以拖动改位置；松开时回报新的中心（画面比例）。
  maskEditing?: ClipMask;
  onMaskMove?: (centerX: number, centerY: number) => void;
  // 选中的图文正在显示时显示拖动框，拖到任意位置；松开时回报新的中心（画面比例）。
  graphicEditing?: EditGraphic;
  onGraphicMove?: (center: GraphicCenter) => void;
  // 播放中每帧回报当前时刻（微秒）。
  onTime: (timeUs: number) => void;
  onEnded: () => void;
  onError: (message: string) => void;
}

interface Slot {
  clipId?: string;
  fileId?: string;
}

const ALL_TRACKS: EditTrack[] = [...VIDEO_TRACKS, 'music', 'sfx'];
const DRIFT_LIMIT_SECONDS = 0.1;

// 播放地址按 fileId 缓存在模块内：media.preview 遇到浏览器不支持的编码会生成代理文件，较慢。
const playableUrls = new Map<string, Promise<string>>();

export function playableUrl(fileId: string): Promise<string> {
  let pending = playableUrls.get(fileId);
  if (!pending) {
    pending = unwrap(window.studio.media.preview({ fileId })).then((preview) => preview.url);
    pending.catch(() => playableUrls.delete(fileId));
    playableUrls.set(fileId, pending);
  }
  return pending;
}

/** 返回素材的可播放地址，未就绪时为空字符串。 */
export function usePlayableUrl(fileId: string) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let cancelled = false;
    setUrl('');
    void playableUrl(fileId)
      .then((next) => {
        if (!cancelled) setUrl(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [fileId]);
  return url;
}

function isVideoElement(track: EditTrack) {
  return track !== 'music' && track !== 'sfx';
}

export function ProgramMonitor(props: Props) {
  const { clips, sources, spec, timeUs, playing, playbackRate = 1 } = props;
  const frame = outputFrame(props);
  const { width, height } = frame;
  const durationUs = programDuration(clips);
  // 播放头停在成片结尾时夹到最后一帧，确保图文、转场、遮罩底色与视频画面保持同一帧。
  const displayTimeUs = programDisplayTimeUs(timeUs, durationUs, props.fps);
  // 转场：按与导出相同的窗口算出这一刻的颜色层透明度和画面缩放。
  const windows = useMemo(() => transitionWindows(clips), [clips]);
  const effect = transitionEffectAt(windows, displayTimeUs);
  // 拖动选中图文时的中心：监视器上的图文跟着画到新位置，松开后由工作台写回。
  const [graphicDrag, setGraphicDrag] = useState<GraphicCenter>();
  const editingGraphic = props.graphicEditing;
  const [playingGraphicFrame, setPlayingGraphicFrame] = useState<number>();
  const hasAnimatedGraphics = useMemo(
    () =>
      Boolean(
        props.graphics?.some(
          (graphic) =>
            Boolean(graphic.motion) ||
            (graphic.image && !graphic.canvas && graphic.image.format !== 'still'),
        ) || windows.some((window) => window.type === 'motion' && Boolean(window.motion)),
      ),
    [props.graphics, windows],
  );
  const graphicFrame =
    playing && hasAnimatedGraphics && playingGraphicFrame !== undefined
      ? playingGraphicFrame
      : Math.floor(((displayTimeUs + 0.5) * props.fps) / 1e6);
  const graphicTimeUs = Math.round((graphicFrame * 1e6) / props.fps);
  const shownGraphics = graphicsAt(props.graphics ?? [], graphicTimeUs).map((graphic) =>
    graphicDrag && graphic.id === editingGraphic?.id
      ? { ...graphic, center: graphicDrag }
      : graphic,
  );
  // 只有选中的图文此刻正在显示时才能在监视器上拖动。
  const draggableGraphic = shownGraphics.find((graphic) => graphic.id === editingGraphic?.id);
  // 正在显示的是带遮罩的 V1 片段时，形状外露出它的底色（与导出一致）；其余情况保持黑底。
  const activeClips = activeClipsAt(clips, displayTimeUs);
  const visibleClip = activeClips.video?.clip;
  const stageBackground =
    visibleVideoTrack(activeClips, props.hiddenTracks) === 'video' && visibleClip?.mask
      ? maskBackground(visibleClip.mask)
      : undefined;
  // 播放中跨过“接缝前一点”时播放转场音效；暂停、拖动播放头不发声。
  const lastSoundTime = useRef(timeUs);
  const transitionSounds = useRef(new Set<HTMLAudioElement>());
  useEffect(() => {
    for (const sound of transitionSounds.current) sound.playbackRate = playbackRate;
  }, [playbackRate]);
  useEffect(() => {
    return () => {
      for (const sound of transitionSounds.current) sound.pause();
      transitionSounds.current.clear();
    };
  }, [playing]);
  useEffect(() => {
    const previous = lastSoundTime.current;
    lastSoundTime.current = timeUs;
    if (!playing || timeUs < previous || timeUs - previous > 500_000) return;
    for (const window of windows) {
      const startUs = window.atUs - SOUND_LEAD_US;
      const url = window.sound ? props.transitionSoundUrls?.[window.sound] : undefined;
      if (!url || startUs <= previous || startUs > timeUs) continue;
      const sound = new Audio(url);
      sound.volume = window.soundVolume;
      sound.playbackRate = playbackRate;
      transitionSounds.current.add(sound);
      sound.onended = () => transitionSounds.current.delete(sound);
      void sound.play().catch(() => transitionSounds.current.delete(sound));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeUs, playing, windows]);
  // 播放头所在的剪辑占位块：画面是黑场，叠一层提示说明这里设计了什么环节。
  const currentNote = positionedClips(clips).find(
    (clip) =>
      clip.note &&
      clip.track === 'video' &&
      displayTimeUs >= clip.startUs &&
      displayTimeUs < clipEndUs(clip),
  );
  // 已解析好的播放地址；变化时触发一次同步。
  const [urls, setUrls] = useState<Record<string, string>>({});
  const elements = useRef<Partial<Record<EditTrack, (HTMLMediaElement | null)[]>>>({});
  const slots = useRef<Record<string, Slot[]>>({});
  // 回调和最新数据放在 ref 里，rAF 循环里读取，避免闭包拿到旧值。
  const latest = useRef({ ...props, hasAnimatedGraphics, windows });
  latest.current = { ...props, hasAnimatedGraphics, windows };
  const urlsRef = useRef(urls);
  urlsRef.current = urls;
  const clock = useRef({ timeUs, wallMs: 0 });
  const reportedErrors = useRef(new Set<string>());

  // 时间轴用到的素材预先取播放地址。
  const fileIds = Array.from(
    new Set(
      clips
        .map((clip) => sources.find((source) => source.id === clip.sourceId)?.fileId)
        .filter((fileId): fileId is string => !!fileId),
    ),
  );
  const fileKey = fileIds.join('|');
  useEffect(() => {
    let cancelled = false;
    for (const fileId of fileIds) {
      if (urlsRef.current[fileId]) continue;
      void playableUrl(fileId)
        .then((url) => {
          if (!cancelled) setUrls((current) => ({ ...current, [fileId]: url }));
        })
        .catch(() => reportError(fileId));
    }
    return () => {
      cancelled = true;
    };
  }, [fileKey]);

  function reportError(fileId: string) {
    if (reportedErrors.current.has(fileId)) return;
    reportedErrors.current.add(fileId);
    const source = latest.current.sources.find((item) => item.fileId === fileId);
    latest.current.onError(uiText('素材无法播放：{0}', source?.title ?? '未知素材'));
  }

  function slotsFor(track: EditTrack) {
    if (!slots.current[track]) slots.current[track] = [{}, {}];
    return slots.current[track];
  }

  // 让某个元素装载指定片段；地址未就绪时返回 false。
  function assign(track: EditTrack, index: number, clip: EditClip, sourceUs: number) {
    const element = elements.current[track]?.[index];
    const slot = slotsFor(track)[index];
    const source = latest.current.sources.find((item) => item.id === clip.sourceId);
    const url = source ? urlsRef.current[source.fileId] : undefined;
    if (!element || !source || !url) return false;
    if (slot.fileId !== source.fileId) {
      element.src = url;
      slot.fileId = source.fileId;
    }
    if (slot.clipId !== clip.id) {
      slot.clipId = clip.id;
      element.currentTime = sourceUs / 1e6;
    }
    applyMask(element, clip.id);
    return true;
  }

  // 片段遮罩：用与导出相同的遮罩图作为这个视频元素的 CSS 遮罩，形状外透明。
  // 遮罩图是不透明的灰度图（白色保留），必须按亮度取遮罩；默认按透明通道取会整片可见。
  // 遮罩图加载失败时浏览器会把整个元素遮掉，所以媒体协议要允许跨源加载（见 main.ts）。
  function applyMask(element: HTMLMediaElement, clipId: string) {
    const url = latest.current.maskUrls?.[clipId];
    const value = url ? `url("${url}")` : '';
    if (element.style.maskImage === value) return;
    element.style.maskImage = value;
    element.style.maskMode = 'luminance';
    element.style.maskSize = '100% 100%';
    element.style.maskRepeat = 'no-repeat';
  }

  // 遮罩图更新后（参数改了、刚生成好），给正在显示这些片段的视频元素换上新遮罩。
  useEffect(() => {
    for (const track of ALL_TRACKS) {
      const trackElements = elements.current[track] ?? [];
      slotsFor(track).forEach((slot, index) => {
        const element = trackElements[index];
        if (element && slot.clipId) applyMask(element, slot.clipId);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.maskUrls]);

  // 按时刻对齐所有轨道：当前片段、预加载片段、音量、可见画面、播放状态。
  function sync(currentUs: number, shouldPlay: boolean) {
    const currentClips = latest.current.clips;
    const active = activeClipsAt(currentClips, currentUs);
    const visible = visibleVideoTrack(active, latest.current.hiddenTracks);
    const frameSeconds = 1 / latest.current.fps;
    for (const track of ALL_TRACKS) {
      const trackSlots = slotsFor(track);
      const trackElements = elements.current[track] ?? [];
      const current = active[track];
      const upcoming = nextClipAfter(currentClips, track, currentUs);
      let currentIndex = -1;
      if (current) {
        currentIndex = trackSlots.findIndex((slot) => slot.clipId === current.clip.id);
        if (currentIndex < 0) {
          // 优先用没有装着下一段的那个元素，保留已预加载的内容。
          currentIndex = trackSlots[0].clipId === upcoming?.id ? 1 : 0;
          if (!assign(track, currentIndex, current.clip, current.sourceUs)) currentIndex = -1;
        }
      }
      const spareIndex = currentIndex === 0 ? 1 : 0;
      const blend =
        track === 'video' && visible === 'video'
          ? activeBlendTransitionAt(latest.current.windows, currentUs)
          : undefined;
      if (blend) {
        const mainClips = positionedClips(currentClips).filter((item) => item.track === 'video');
        const leftIdx = mainClips.findIndex((item) => item.id === blend.window.clipId);
        const leftClip = leftIdx >= 0 ? mainClips[leftIdx] : undefined;
        const rightClip = leftIdx >= 0 ? mainClips[leftIdx + 1] : undefined;
        if (leftClip && rightClip) {
          const companion =
            current?.clip.id === leftClip.id
              ? { clip: rightClip, sourceUs: rightClip.inUs }
              : {
                  clip: leftClip,
                  sourceUs: Math.max(
                    leftClip.inUs,
                    leftClip.outUs - Math.round(frameSeconds * 1e6),
                  ),
                };
          if (trackSlots[spareIndex].clipId !== companion.clip.id) {
            assign(track, spareIndex, companion.clip, companion.sourceUs);
          } else {
            const spareEl = trackElements[spareIndex];
            if (
              spareEl &&
              Math.abs(spareEl.currentTime - companion.sourceUs / 1e6) > frameSeconds
            ) {
              spareEl.currentTime = companion.sourceUs / 1e6;
            }
          }
        }
      } else if (upcoming && trackSlots[spareIndex].clipId !== upcoming.id) {
        assign(track, spareIndex, upcoming, upcoming.inUs);
      }
      trackElements.forEach((element, index) => {
        if (!element) return;
        const isCurrent = index === currentIndex && !!current;
        if (isVideoElement(track)) {
          const isBlendPartner = Boolean(blend && index === spareIndex && trackSlots[index].clipId);
          const shown = (isCurrent || isBlendPartner) && track === visible;
          element.dataset.visible = String(shown);
          element.style.visibility = shown ? 'visible' : 'hidden';
          if (track === 'video') {
            if (blend && shown) {
              const isLeft = trackSlots[index].clipId === blend.window.clipId;
              const p = blend.progress;
              element.style.zIndex = isLeft ? '2' : '3';
              element.style.opacity = blend.type === 'dissolve' ? (isLeft ? '1' : String(p)) : '1';
              element.style.clipPath =
                blend.type === 'wipe' && !isLeft ? `inset(0 0 0 ${(1 - p) * 100}%)` : '';
              element.style.transform =
                blend.type === 'slide' ? `translateX(${isLeft ? -p * 100 : (1 - p) * 100}%)` : '';
            } else {
              element.style.zIndex = String((VIDEO_TRACKS.indexOf(track as never) + 1) * 2);
              element.style.opacity = '';
              element.style.clipPath = '';
              if (blend === undefined && effect.scale === 1) {
                element.style.transform = '';
              }
            }
          }
        }
        if (!isCurrent || !current) {
          if (!element.paused) element.pause();
          return;
        }
        // HTML 媒体音量上限为 1。
        element.volume = Math.max(0, Math.min(1, current.clip.volume));
        // 预览倍速与片段变速相乘，所有视频和音轨使用同一时钟；浏览器默认保持音调。
        const speed = clipSpeed(current.clip) * (latest.current.playbackRate ?? 1);
        if (element.playbackRate !== speed) element.playbackRate = speed;
        const targetSeconds = current.sourceUs / 1e6;
        const drift = Math.abs(element.currentTime - targetSeconds);
        if (shouldPlay) {
          if (drift > DRIFT_LIMIT_SECONDS) element.currentTime = targetSeconds;
          if (element.paused) void element.play().catch(() => {});
        } else {
          if (!element.paused) element.pause();
          if (drift > frameSeconds / 2) element.currentTime = targetSeconds;
        }
      });
    }
    return visible;
  }

  // 可见画面正在缓冲时冻结时钟。
  function visibleBuffering(visible: EditTrack | undefined) {
    if (!visible) return false;
    const element = elements.current[visible]?.find((item) => item?.dataset.visible === 'true');
    // 解码失败的元素永远不会就绪：已经弹过提示，时钟照常走，其他轨道继续播放。
    if (!element || element.error) return false;
    return element.seeking || element.readyState < 3;
  }

  // 播放头停在成片结尾时显示最后一帧，而不是黑屏（结尾时刻本身不属于任何片段）。
  function lastFrameUs(currentUs: number) {
    return programDisplayTimeUs(
      currentUs,
      programDuration(latest.current.clips),
      latest.current.fps,
    );
  }

  // 暂停时：时刻、片段或地址变化后对齐画面。
  useEffect(() => {
    if (!playing) sync(lastFrameUs(timeUs), false);
  }, [timeUs, playing, clips, urls, playbackRate, props.hiddenTracks]);

  // 播放循环。
  useEffect(() => {
    if (!playing) {
      setPlayingGraphicFrame(undefined);
      return;
    }
    clock.current = { timeUs: latest.current.timeUs, wallMs: performance.now() };
    let frame = 0;
    function tick(nowMs: number) {
      const durationUs = programDuration(latest.current.clips);
      // 每帧累加时间，切换倍速不会重算过去的时间或让播放头跳跃。
      const elapsedUs = (nowMs - clock.current.wallMs) * 1000 * (latest.current.playbackRate ?? 1);
      let currentUs = clock.current.timeUs + Math.max(0, elapsedUs);
      if (currentUs >= durationUs) {
        sync(lastFrameUs(durationUs), false);
        latest.current.onTime(durationUs);
        latest.current.onEnded();
        return;
      }
      const visible = sync(currentUs, true);
      if (visibleBuffering(visible)) {
        // 画面还没准备好：时钟停在原地，等加载完成再走。
        currentUs = clock.current.timeUs;
      }
      clock.current = { timeUs: currentUs, wallMs: nowMs };
      if (latest.current.hasAnimatedGraphics)
        setPlayingGraphicFrame(Math.floor(((currentUs + 0.5) * latest.current.fps) / 1e6));
      latest.current.onTime(currentUs);
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      sync(clock.current.timeUs, false);
    };
  }, [playing]);

  // 播放中由外部跳转（点击时间轴等）时，以新时刻为准。
  useEffect(() => {
    if (playing && Math.abs(timeUs - clock.current.timeUs) > DRIFT_LIMIT_SECONDS * 1e6)
      clock.current = { timeUs, wallMs: performance.now() };
  }, [timeUs]);

  function bind(track: EditTrack, index: number) {
    return (element: HTMLMediaElement | null) => {
      const trackElements = elements.current[track] ?? [null, null];
      trackElements[index] = element;
      elements.current[track] = trackElements;
    };
  }

  // 换片段后按新素材的尺寸决定铺满裁边还是整幅显示，规则与导出相同（见 frame-fit.ts）。
  function fitVideo(element: HTMLVideoElement) {
    const source = { width: element.videoWidth, height: element.videoHeight };
    element.style.objectFit = frameFit(source, spec);
  }
  function handleError(track: EditTrack, index: number) {
    const fileId = slotsFor(track)[index].fileId;
    if (fileId) reportError(fileId);
  }

  return (
    <div className="edit-monitor">
      <div
        className="edit-program-stage"
        style={
          {
            '--stage-aspect': width / height,
          } as React.CSSProperties
        }
      >
        <ProgramVideoFrame
          source={spec}
          frame={frame}
          canvas={props.canvas}
          onMove={props.onCanvasMove}
          background={stageBackground}
        >
          {currentNote?.note && (
            <div className="edit-program-note">
              <strong>
                {currentNote.note.kind} · {currentNote.note.title}
              </strong>
              {currentNote.note.hint && <span>{currentNote.note.hint}</span>}
              <small>{uiText('剪辑占位：把素材拖到时间轴上的占位块里')}</small>
            </div>
          )}
          {effect.color && effect.opacity > 0 && (
            <div
              className="edit-program-transition"
              data-color={effect.color}
              style={{ background: effect.color, opacity: effect.opacity }}
            />
          )}
          {props.maskEditing && props.onMaskMove && (
            <MaskOutline
              mask={props.maskEditing}
              width={spec.width}
              height={spec.height}
              onMove={props.onMaskMove}
            />
          )}
          {ALL_TRACKS.map((track) =>
            [0, 1].map((index) =>
              isVideoElement(track) ? (
                <video
                  key={`${track}-${index}`}
                  ref={bind(track, index)}
                  data-track={track}
                  data-visible="false"
                  preload="auto"
                  playsInline
                  style={{
                    visibility: 'hidden',
                    // V1、V2、V3 依次为 2、4、6，转场颜色层（3）只盖住 V1，与导出一致。
                    zIndex: (VIDEO_TRACKS.indexOf(track as never) + 1) * 2,
                    // 推近转场只作用在 V1 画面上，与导出一致。
                    transform:
                      track === 'video' && effect.scale !== 1
                        ? `scale(${effect.scale})`
                        : undefined,
                  }}
                  onLoadedMetadata={(event) => fitVideo(event.currentTarget)}
                  onError={() => handleError(track, index)}
                />
              ) : (
                <audio
                  key={`${track}-${index}`}
                  ref={bind(track, index)}
                  data-track={track}
                  preload="auto"
                  onError={() => handleError(track, index)}
                />
              ),
            ),
          )}
        </ProgramVideoFrame>
        {(props.subtitle || props.translation) && (
          <ProgramSubtitles
            source={props.subtitle}
            translation={props.translation}
            sourceStyle={props.subtitleStyle}
            translationTrack={props.translationTrack}
            movableId={props.movableSubtitleId}
            onMove={props.onSubtitleMove}
            width={width}
            height={height}
          />
        )}
        {!!shownGraphics.length && (
          <ProgramGraphics
            graphics={shownGraphics}
            timeUs={graphicTimeUs}
            durationUs={durationUs}
            width={width}
            height={height}
            playing={props.playing}
            playbackRate={props.playbackRate}
          />
        )}
        {(() => {
          const activeMotion = activeMotionTransitionAt(windows, graphicTimeUs);
          if (!activeMotion?.window.motion) return null;
          return (
            <MotionGraphicStage
              key={`transition-${activeMotion.window.clipId}`}
              motion={activeMotion.window.motion}
              graphicId={`transition-${activeMotion.window.clipId}`}
              localUs={activeMotion.localUs}
              durationUs={Math.max(1, activeMotion.endUs - activeMotion.startUs)}
              style={{
                left: 0,
                top: 0,
                width: '100%',
                height: '100%',
              }}
            />
          );
        })()}
        {draggableGraphic && props.onGraphicMove && (
          <GraphicOutline
            graphic={draggableGraphic}
            width={width}
            height={height}
            onPreview={setGraphicDrag}
            onMove={props.onGraphicMove}
          />
        )}
      </div>
    </div>
  );
}
