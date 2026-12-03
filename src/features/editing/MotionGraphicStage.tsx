/**
 * 整片监视器与模板卡片上的实时动态图文渲染器（类 Remotion Player）。
 *
 * 通过独立的静态沙箱页面 `motion-sandbox.html`（而非 srcDoc / data: URL）承载动态图文：
 * - Chromium / CSP3 会让 srcDoc、data:、blob: 继承主窗口的 `script-src 'self'`，从而拦截沙箱内脚本；
 * - 独立页面加载在 `sandbox="allow-scripts"` 不透明源内，使用自身严格 CSP（`default-src 'none'`），
 *   既不放宽主窗口策略，又能执行确定性渲染脚本；
 * - 首次握手通过 postMessage 注入 HTML/CSS/脚本与初始帧，后续播放头推进或 props 变更以 0ms 增量推送。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { mediaUrl } from '../../renderer/ui';
import {
  MOTION_RUNTIME_SCRIPT,
  resolvedMotionProps,
  type GraphicMotion,
  type MotionPropValue,
} from './graphic-motion';

interface MotionFrameState {
  frame: number;
  totalFrames: number;
  fps: number;
  time: number;
  duration: number;
  progress: number;
  width: number;
  height: number;
  props: Record<string, MotionPropValue>;
  assets: Record<string, string>;
}

let nextSandboxInstanceId = 0;

function resolveMotionSandboxUrl() {
  return new URL('./motion-sandbox.html', window.location.href).href;
}

export function MotionGraphicStage({
  motion,
  graphicId,
  localUs,
  durationUs,
  style,
  fit = 'stretch',
}: {
  motion: GraphicMotion;
  graphicId: string;
  localUs: number;
  durationUs: number;
  style: CSSProperties;
  /** stretch 按容器铺满（监视器与全屏过场）；contain 等比居中放入（左侧模板缩略图）。 */
  fit?: 'stretch' | 'contain';
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const initializedWindowRef = useRef<Window | null>(null);
  const [boxSize, setBoxSize] = useState({ width: motion.width, height: motion.height });

  const sandboxUrl = useMemo(() => resolveMotionSandboxUrl(), []);
  // 仅当逻辑尺寸或 HTML/CSS/脚本本身变更时重建沙箱 iframe，避免残留旧脚本状态；改 props 或拖动时间轴不重建。
  const sandboxKey = useMemo(
    () => ++nextSandboxInstanceId,
    [motion.width, motion.height, motion.html, motion.css, motion.script],
  );
  const resolvedProps = useMemo(() => resolvedMotionProps(motion), [motion]);
  const assetUrls = useMemo(() => {
    const urls: Record<string, string> = {};
    for (const [key, fileId] of Object.entries(motion.assets ?? {})) {
      urls[key] = mediaUrl(fileId);
    }
    return urls;
  }, [motion.assets]);

  const safeDurationSeconds = Math.max(0.05, durationUs / 1e6);
  const fps = motion.fps;
  const totalFrames = Math.max(1, Math.round(safeDurationSeconds * fps));
  const time = Math.min(safeDurationSeconds, Math.max(0, localUs / 1e6));
  const frame = Math.min(totalFrames - 1, Math.floor(time * fps));
  const progress = totalFrames > 1 ? Math.min(1, Math.max(0, time / safeDurationSeconds)) : 1;

  const currentState: MotionFrameState = {
    frame,
    totalFrames,
    fps,
    time,
    duration: safeDurationSeconds,
    progress,
    width: motion.width,
    height: motion.height,
    props: resolvedProps,
    assets: assetUrls,
  };
  const latestStateRef = useRef(currentState);
  latestStateRef.current = currentState;
  const latestMotionRef = useRef(motion);
  latestMotionRef.current = motion;

  const sendInitOrFrame = useCallback(() => {
    const target = iframeRef.current?.contentWindow;
    if (!target) return;
    if (initializedWindowRef.current === target) {
      target.postMessage({ type: 'mk-motion-frame', state: latestStateRef.current }, '*');
      return;
    }
    initializedWindowRef.current = target;
    const activeMotion = latestMotionRef.current;
    target.postMessage(
      {
        type: 'mk-motion-init',
        width: activeMotion.width,
        height: activeMotion.height,
        html: activeMotion.html ?? '',
        css: activeMotion.css ?? '',
        runtimeScript: MOTION_RUNTIME_SCRIPT,
        script: activeMotion.script,
        state: latestStateRef.current,
      },
      '*',
    );
  }, []);

  useEffect(() => {
    initializedWindowRef.current = null;
  }, [sandboxKey]);

  useEffect(() => {
    function handleSandboxMessage(event: MessageEvent) {
      const target = iframeRef.current?.contentWindow;
      if (!target || event.source !== target) return;
      if (event.data?.type === 'mk-motion-ready') {
        sendInitOrFrame();
      }
    }
    window.addEventListener('message', handleSandboxMessage);
    return () => window.removeEventListener('message', handleSandboxMessage);
  }, [sendInitOrFrame]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBoxSize({ width: rect.width, height: rect.height });
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const target = iframeRef.current?.contentWindow;
    if (!target || initializedWindowRef.current !== target) return;
    target.postMessage({ type: 'mk-motion-frame', state: latestStateRef.current }, '*');
  }, [frame, totalFrames, fps, time, safeDurationSeconds, progress, resolvedProps, assetUrls]);

  const rawScaleX = boxSize.width / motion.width;
  const rawScaleY = boxSize.height / motion.height;
  const uniformScale = Math.min(rawScaleX, rawScaleY);
  const scaleX = fit === 'contain' ? uniformScale : rawScaleX;
  const scaleY = fit === 'contain' ? uniformScale : rawScaleY;
  const offsetX = fit === 'contain' ? (boxSize.width - motion.width * uniformScale) / 2 : 0;
  const offsetY = fit === 'contain' ? (boxSize.height - motion.height * uniformScale) / 2 : 0;

  return (
    <div
      ref={containerRef}
      className="edit-program-image"
      data-graphic={graphicId}
      style={{ ...style, overflow: 'hidden', background: 'transparent' }}
    >
      <iframe
        key={sandboxKey}
        ref={iframeRef}
        title={motion.name}
        sandbox="allow-scripts"
        src={sandboxUrl}
        onLoad={sendInitOrFrame}
        style={{
          position: 'absolute',
          left: `${offsetX}px`,
          top: `${offsetY}px`,
          width: `${motion.width}px`,
          height: `${motion.height}px`,
          border: 0,
          display: 'block',
          colorScheme: 'dark',
          background: 'transparent',
          pointerEvents: 'none',
          transformOrigin: '0 0',
          transform: `scale(${scaleX}, ${scaleY})`,
        }}
      />
    </div>
  );
}
