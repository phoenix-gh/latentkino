import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, openSync, closeSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { assert, StudioError, type MediaInfo } from '../../shared/domain';
const children = new Set<ChildProcess>();
export function runMediaToolToFile(binary: string, args: string[], output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const fd = openSync(output, 'w'),
      child = spawn(binary, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', fd, 'ignore'],
      });
    children.add(child);
    let closed = false;
    const close = () => {
      if (!closed) {
        closed = true;
        closeSync(fd);
      }
      children.delete(child);
    };
    child.once('error', () => {
      close();
      reject(new StudioError('MEDIA_TOOL_FAILED'));
    });
    child.once('exit', (code) => {
      close();
      code === 0 ? resolve() : reject(new StudioError('MEDIA_PROCESS_FAILED'));
    });
  });
}
export function stopMediaTools() {
  for (const child of children) child.kill();
}
/** 返回当前运行中的本地媒体处理子进程数量（FFmpeg/FFprobe/Whisper），用于退出前提醒。 */
export function activeMediaToolCount(): number {
  return children.size;
}
function platformToolsSubdirectory(): string {
  const platformName =
    process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : process.platform;
  return `${platformName}-${process.arch}`;
}
export function resolveToolPath(name: 'ffmpeg' | 'ffprobe'): string {
  const filename = name + (process.platform === 'win32' ? '.exe' : '');
  const packaged = (process as any).resourcesPath;
  const scopedSubdir = platformToolsSubdirectory();
  const envToolsDir = process.env.MK_STUDIO_TOOLS_DIR;
  const devToolsDir = join(process.cwd(), 'resources', 'media-tools');
  const candidates = [
    envToolsDir ? join(envToolsDir, scopedSubdir) : undefined,
    envToolsDir,
    packaged ? join(packaged, 'media-tools') : undefined,
    join(devToolsDir, scopedSubdir),
    devToolsDir,
    ...(!packaged ? (process.env.PATH ?? '').split(delimiter) : []),
  ].filter(Boolean) as string[];
  const found = candidates.map((dir) => join(dir.replace(/^"|"$/g, ''), filename)).find(existsSync);
  assert(found, 'MEDIA_TOOL_MISSING', '视频处理工具未找到，请重新安装应用。');
  return found;
}
export function runMediaTool(
  binary: string,
  args: string[],
  options: { signal?: AbortSignal; onProgress?: (line: string) => void } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: options.signal,
    });
    children.add(child);
    let stdout = '',
      stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 4_000_000) {
        child.kill();
        reject(new StudioError('MEDIA_OUTPUT_TOO_LARGE'));
      }
    });
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-12000);
      options.onProgress?.(String(chunk));
    });
    child.once('error', () => {
      // 取消时先触发 error，进程这时还没退出、仍占着输出文件（Windows 上删不掉）；
      // 等随后的 close 再结束，调用方清理临时文件时进程已经退出。
      if (options.signal?.aborted) return;
      children.delete(child);
      reject(new StudioError('MEDIA_TOOL_FAILED', '视频处理工具无法启动。'));
    });
    // 用 close 而不是 exit：exit 时 stdout 可能还没读完，并发探测时会拿到空输出。
    child.once('close', (code) => {
      children.delete(child);
      if (options.signal?.aborted) {
        reject(new StudioError('MEDIA_PROCESS_CANCELLED', '处理已取消。'));
        return;
      }
      code === 0
        ? resolve(stdout)
        : reject(
            new StudioError(
              'MEDIA_PROCESS_FAILED',
              '视频处理失败，请检查输入文件、磁盘空间和编码格式。',
            ),
          );
    });
  });
}
/** JPEG 的 EXIF 方向存放在解码后的首帧上；图文排版需要和浏览器一致的显示宽高。 */
export async function probeGraphicImage(path: string) {
  const text = await runMediaTool(resolveToolPath('ffprobe'), [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-read_intervals',
    '%+#1',
    '-show_entries',
    'stream=codec_name:frame=width,height:frame_side_data=rotation',
    '-of',
    'json',
    path,
  ]);
  const result: {
    streams?: { codec_name: string }[];
    frames?: { width: number; height: number; side_data_list?: { rotation?: number }[] }[];
  } = JSON.parse(text);
  const frame = result.frames?.[0];
  assert(frame && frame.width > 0 && frame.height > 0, 'INVALID_MEDIA', '无法读取图片尺寸。');
  const rotation = frame.side_data_list?.find((item) => item.rotation !== undefined)?.rotation ?? 0;
  const dimensions =
    Math.abs(rotation) % 180 === 90
      ? { width: frame.height, height: frame.width }
      : { width: frame.width, height: frame.height };
  const codec = result.streams?.[0]?.codec_name;
  const format: 'gif' | 'apng' | 'still' = codec === 'gif' || codec === 'apng' ? codec : 'still';
  return { ...dimensions, format };
}

export async function probeMedia(path: string): Promise<MediaInfo> {
  const text = await runMediaTool(resolveToolPath('ffprobe'), [
    '-v',
    'error',
    '-show_streams',
    '-show_format',
    '-of',
    'json',
    path,
  ]);
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new StudioError('INVALID_MEDIA', '无法读取媒体信息。');
  }
  const v = data.streams?.find((s: any) => s.codec_type === 'video'),
    audio = data.streams?.find((s: any) => s.codec_type === 'audio');
  assert(v?.width && v?.height, 'INVALID_MEDIA', '输出中没有可读取的画面。');
  const [n, d] = String(v.avg_frame_rate ?? '0/1')
    .split('/')
    .map(Number);
  return {
    width: v.width,
    height: v.height,
    durationSeconds: Number(data.format?.duration ?? v.duration ?? 0),
    fps: d ? n / d : 0,
    videoCodec: v.codec_name ?? '',
    hasAudio: !!audio,
    audioCodec: audio?.codec_name,
    startSeconds: Number(v.start_time ?? 0),
    audioStartSeconds: Number(audio?.start_time ?? 0),
  };
}

/**
 * 读取音频或视频文件的总时长与是否含音轨。纯音频文件没有画面，不能用 probeMedia。
 */
export async function probeAudioSource(
  path: string,
): Promise<{ durationSeconds: number; hasAudio: boolean; hasVideo: boolean }> {
  const text = await runMediaTool(resolveToolPath('ffprobe'), [
    '-v',
    'error',
    '-show_streams',
    '-show_format',
    '-of',
    'json',
    path,
  ]);
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new StudioError('INVALID_MEDIA', '无法读取媒体信息。');
  }
  const audio = data.streams?.find((stream: any) => stream.codec_type === 'audio');
  // 忽略内嵌封面图（attached_pic），避免把带封面的 mp3 误判成视频文件。
  const hasVideo = Boolean(
    data.streams?.some(
      (stream: any) => stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1,
    ),
  );
  return {
    durationSeconds: Number(data.format?.duration ?? audio?.duration ?? 0),
    hasAudio: !!audio,
    hasVideo,
  };
}

/**
 * 把文件路径写进 ffmpeg 滤镜参数（如 subtitles、whisper 的文件名）：
 * 先按选项值转义冒号、引号和反斜杠，再按滤镜图转义方括号、逗号和分号。
 * Windows 路径统一换成正斜杠，盘符后的冒号也会被转义。
 */
export function ffmpegFilterPath(path: string) {
  return path
    .replace(/\\/g, '/')
    .replace(/[\\':]/g, (character) => '\\' + character)
    .replace(/[\\'[\],;]/g, (character) => '\\' + character);
}
