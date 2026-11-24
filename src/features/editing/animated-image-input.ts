import { copyFile, open } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { assert } from '../../shared/domain';
import { resolveToolPath, runMediaTool } from '../media/process';
import type { ImagePlayback } from './animated-image';

/** 使用与导出相同的解复用器读取一轮的帧时长，无需将所有帧解码到内存。 */
export async function probeImagePlayback(path: string): Promise<ImagePlayback | null> {
  const output = await runMediaTool(resolveToolPath('ffprobe'), [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=codec_name:packet=pts_time,duration_time',
    '-of',
    'json',
    path,
  ]);
  const info: {
    streams: { codec_name: string }[];
    packets?: { pts_time: string; duration_time: string }[];
  } = JSON.parse(output);
  const format = info.streams[0]?.codec_name;
  if (format !== 'gif' && format !== 'apng') return null;
  const frameEndsUs = (info.packets ?? []).map((packet) =>
    Math.round((Number(packet.pts_time) + Number(packet.duration_time)) * 1e6),
  );
  assert(
    frameEndsUs.length &&
      frameEndsUs.every(
        (end, index) => Number.isFinite(end) && end > (frameEndsUs[index - 1] ?? 0),
      ),
    'INVALID_MEDIA',
    '无法读取动画帧时长。',
  );
  return { format, frameEndsUs };
}

/** FFmpeg 的 APNG 解复用器不能用 -stream_loop 回卷。只在临时副本的 acTL 中设置无限循环，
 * 保留原始帧时长、透明度和像素，也避免把整轮解码画面缓存在内存中。
 */
export async function loopingApngInput(source: string, temporary: string): Promise<string> {
  const input = await open(source, 'r');
  try {
    const header = Buffer.alloc(8);
    const size = (await input.stat()).size;
    let offset = 8;
    while (offset + 12 <= size) {
      if ((await input.read(header, 0, 8, offset)).bytesRead !== 8) break;
      const length = header.readUInt32BE(0);
      const kind = header.toString('ascii', 4, 8);
      if (kind === 'IDAT' || offset + length + 12 > size) break;
      if (kind === 'acTL' && length === 8) {
        const chunk = Buffer.alloc(16);
        if ((await input.read(chunk, 0, 16, offset + 4)).bytesRead !== 16) break;
        if (chunk.readUInt32BE(8) === 0) return source;
        chunk.writeUInt32BE(0, 8);
        chunk.writeUInt32BE(crc32(chunk.subarray(0, 12)), 12);
        await copyFile(source, temporary);
        const copy = await open(temporary, 'r+');
        try {
          await copy.write(chunk, 0, chunk.length, offset + 4);
        } finally {
          await copy.close();
        }
        return temporary;
      }
      offset += length + 12;
    }
    throw new Error('无法读取动画控制信息。');
  } finally {
    await input.close();
  }
}
