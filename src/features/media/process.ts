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
export function resolveToolPath(name: 'ffmpeg' | 'ffprobe'): string {
  const filename = name + (process.platform === 'win32' ? '.exe' : '');
  const packaged = (process as any).resourcesPath;
  const candidates = [
    process.env.MK_STUDIO_TOOLS_DIR,
    packaged ? join(packaged, 'media-tools') : undefined,
    join(process.cwd(), 'resources', 'media-tools'),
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
      children.delete(child);
      reject(new StudioError('MEDIA_TOOL_FAILED', '视频处理工具无法启动。'));
    });
    // 用 close 而不是 exit：exit 时 stdout 可能还没读完，并发探测时会拿到空输出。
    child.once('close', (code) => {
      children.delete(child);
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
