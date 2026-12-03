/**
 * 在 Electron 主进程中用沙箱离屏 Chromium 按帧渲染动态图文（GraphicMotion），
 * 通过 FFmpeg 管道编码为带 Alpha 透明通道的 VP9 WebM 视频，并截取关键时刻预览帧。
 *
 * - 严格沙箱：禁用网络请求（CSP default-src 'none'），仅允许内联样式/脚本与 data: 图片。
 * - 确定性渲染：脚本通过 window.renderFrame(state) 按 frame / time / progress / props 绘制每一帧。
 * - 同时支持 HTML / CSS / SVG / Canvas 2D，capturePage 保留完整 Alpha 透明通道。
 */
import { BrowserWindow, session } from 'electron';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_MOTION_DURATION_SECONDS,
  MAX_MOTION_FRAMES,
  MOTION_RUNTIME_SCRIPT,
  resolvedMotionProps,
  type GraphicMotion,
} from '../features/editing/graphic-motion';
import { resolveToolPath } from '../features/media/process';
import type { Result } from '../shared/domain';

type StudioRequest = (method: string, input?: unknown) => Promise<Result<any>>;

export interface MotionPreviewFrame {
  label: string;
  timeSeconds: number;
  dataUrl: string;
}

export interface RenderedMotionResult {
  videoPath: string;
  posterDataUrl: string;
  previewFrames: MotionPreviewFrame[];
  cleanup: () => Promise<void>;
}

const FRAME_TIMEOUT_MS = 2500;
/** 离屏渲染专用的内存隔离分区，避免污染主窗口的 defaultSession。 */
const MOTION_SANDBOX_PARTITION = 'mk-motion-sandbox';
let sandboxNetworkBlocked = false;

function ensureSandboxPartition() {
  const sandboxSession = session.fromPartition(MOTION_SANDBOX_PARTITION);
  if (!sandboxNetworkBlocked) {
    sandboxSession.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.url.startsWith('data:');
      callback({ cancel: !allowed });
    });
    sandboxNetworkBlocked = true;
  }
  return MOTION_SANDBOX_PARTITION;
}

/** 构造沙箱离屏页面 HTML（严格 CSP，禁用外网请求，预注入 window.motion 辅助工具）。 */
function buildMotionDocumentHtml(motion: GraphicMotion) {
  const escapedCss = (motion.css ?? '').replace(/<\/style>/gi, '<\\/style>');
  const escapedScript = motion.script.replace(/<\/script>/gi, '<\\/script>');
  const html = motion.html ?? '';
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:;" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: ${motion.width}px;
    height: ${motion.height}px;
    overflow: hidden;
    background: transparent;
  }
  ${escapedCss}
</style>
</head>
<body>
${html}
<script>${MOTION_RUNTIME_SCRIPT}</script>
<script>
${escapedScript}
</script>
<script>
window.__mkRenderFrame = async function (state) {
  if (typeof window.renderFrame !== 'function') {
    throw new Error('动态图文脚本必须定义 window.renderFrame(state) 函数。');
  }
  await window.renderFrame(state);
  // 强制触发一次同步布局回流 + 单次 rAF，既确保样式绘制完成，又省去多余等待。
  void document.body.offsetHeight;
  await new Promise(function (resolve) {
    requestAnimationFrame(resolve);
  });
};
</script>
</body>
</html>`;
}

/** 带超时的 Promise 包装，避免脚本死循环阻塞离屏窗口。 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** 将 PNG 帧写入 FFmpeg stdin，遵守流背压避免内存积压。 */
async function writeStreamChunk(stream: NodeJS.WritableStream, chunk: Buffer) {
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      stream.off('drain', onDrain);
      stream.off('error', onError);
    };
    stream.on('drain', onDrain);
    stream.on('error', onError);
  });
}

/** 创建动态图文离屏渲染器。 */
export function createGraphicMotionRenderer(callStudio: StudioRequest) {
  return async function renderGraphicMotion(input: {
    motion: GraphicMotion;
    durationSeconds: number;
  }): Promise<RenderedMotionResult> {
    const { motion, durationSeconds } = input;
    if (durationSeconds <= 0 || durationSeconds > MAX_MOTION_DURATION_SECONDS) {
      throw new Error(
        `动态图文渲染时长需在 0–${MAX_MOTION_DURATION_SECONDS} 秒之间，当前为 ${durationSeconds.toFixed(2)} 秒。`,
      );
    }
    const fps = motion.fps;
    const totalFrames = Math.max(1, Math.round(durationSeconds * fps));
    if (totalFrames > MAX_MOTION_FRAMES) {
      throw new Error(
        `动态图文总帧数（${totalFrames}）超过上限 ${MAX_MOTION_FRAMES}，请缩短时长或降低帧率。`,
      );
    }

    // 读取脚本引用的项目图片为 dataUrl，使沙箱页面在无网络权限下也能绘制。
    const assetDataUrls: Record<string, string> = {};
    for (const [key, fileId] of Object.entries(motion.assets ?? {})) {
      const resolved = await callStudio('_files.resolve', { id: fileId });
      if (!resolved.ok || typeof resolved.value?.path !== 'string') {
        throw new Error(`找不到动态图文引用的图片文件：${fileId}`);
      }
      const bytes = await readFile(resolved.value.path);
      const mime = typeof resolved.value.mime === 'string' ? resolved.value.mime : 'image/png';
      assetDataUrls[key] = `data:${mime};base64,${bytes.toString('base64')}`;
    }

    const tempDir = await mkdtemp(join(tmpdir(), 'mk-motion-'));
    const videoPath = join(tempDir, `${randomUUID()}.webm`);
    const cleanup = async () => {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };

    const partition = ensureSandboxPartition();
    const window = new BrowserWindow({
      show: false,
      transparent: true,
      backgroundColor: '#00000000',
      useContentSize: true,
      width: motion.width,
      height: motion.height,
      webPreferences: {
        partition,
        offscreen: true,
        contextIsolation: true,
        sandbox: true,
      },
    });

    const ffmpegPath = resolveToolPath('ffmpeg');
    // 直接接收 Electron NativeImage.toBitmap() 输出的原始 BGRA 像素流，省去每帧 PNG 压缩/解压。
    const ffmpeg = spawn(
      ffmpegPath,
      [
        '-y',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'bgra',
        '-s',
        `${motion.width}x${motion.height}`,
        '-r',
        String(fps),
        '-i',
        'pipe:0',
        '-c:v',
        'libvpx-vp9',
        '-pix_fmt',
        'yuva420p',
        '-auto-alt-ref',
        '0',
        '-crf',
        '28',
        '-b:v',
        '0',
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-row-mt',
        '1',
        '-threads',
        '4',
        videoPath,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true },
    );

    const ffmpegStderr: string[] = [];
    ffmpeg.stderr.on('data', (chunk: Buffer) => {
      if (ffmpegStderr.length < 40) ffmpegStderr.push(chunk.toString('utf8'));
    });
    const ffmpegDone = new Promise<void>((resolve, reject) => {
      ffmpeg.on('error', reject);
      ffmpeg.on('close', (code) => {
        if (code === 0) resolve();
        else
          reject(new Error(`动态图文编码失败（FFmpeg 退出码 ${code}）：${ffmpegStderr.join('')}`));
      });
    });

    const props = resolvedMotionProps(motion);
    const sampleIndices = new Map<number, string>([
      [Math.min(totalFrames - 1, Math.round((totalFrames - 1) * 0.15)), '15%'],
      [Math.min(totalFrames - 1, Math.round((totalFrames - 1) * 0.5)), '50%'],
      [Math.min(totalFrames - 1, Math.round((totalFrames - 1) * 0.85)), '85%'],
    ]);
    const posterIndex = Math.min(totalFrames - 1, Math.round((totalFrames - 1) * 0.5));
    const previewFrames: MotionPreviewFrame[] = [];
    let posterDataUrl = '';

    try {
      const pageUrl =
        'data:text/html;charset=utf-8,' + encodeURIComponent(buildMotionDocumentHtml(motion));
      await withTimeout(window.loadURL(pageUrl), 8000, '动态图文沙箱页面加载超时。');
      window.setContentSize(motion.width, motion.height);

      for (let frame = 0; frame < totalFrames; frame++) {
        const time = frame / fps;
        const progress = totalFrames > 1 ? frame / (totalFrames - 1) : 1;
        const statePayload = JSON.stringify({
          frame,
          totalFrames,
          fps,
          time,
          duration: durationSeconds,
          progress,
          width: motion.width,
          height: motion.height,
          props,
          assets: assetDataUrls,
        });
        await withTimeout(
          window.webContents.executeJavaScript(`window.__mkRenderFrame(${statePayload})`),
          FRAME_TIMEOUT_MS,
          `动态图文第 ${frame} 帧渲染超时（超过 ${FRAME_TIMEOUT_MS}ms）。`,
        );
        const captured = await window.webContents.capturePage({
          x: 0,
          y: 0,
          width: motion.width,
          height: motion.height,
        });
        const capturedSize = captured.getSize();
        const normalized =
          capturedSize.width === motion.width && capturedSize.height === motion.height
            ? captured
            : captured.resize({ width: motion.width, height: motion.height, quality: 'good' });
        const bitmap = normalized.toBitmap();
        await writeStreamChunk(ffmpeg.stdin, bitmap);

        const label = sampleIndices.get(frame);
        if (label || frame === posterIndex) {
          // 仅在 3 个关键预览帧才编码 PNG，大幅减少 CPU 压缩开销。
          const png = normalized.toPNG();
          const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
          if (frame === posterIndex) posterDataUrl = dataUrl;
          if (label) {
            previewFrames.push({
              label,
              timeSeconds: Math.round(time * 100) / 100,
              dataUrl,
            });
          }
        }
      }

      ffmpeg.stdin.end();
      await ffmpegDone;
      if (!posterDataUrl && previewFrames.length) {
        posterDataUrl = previewFrames[0].dataUrl;
      }
      return { videoPath, posterDataUrl, previewFrames, cleanup };
    } catch (error) {
      ffmpeg.kill();
      await cleanup();
      throw error;
    } finally {
      if (!window.isDestroyed()) window.destroy();
    }
  };
}
