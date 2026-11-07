/**
 * 用 ffmpeg 自带的 whisper 滤镜识别一个片段的台词。
 * 只截取片段裁剪范围内的原声，转成 whisper 需要的 16 kHz 后送去识别：
 * queue=30 让模型一次听完最多 30 秒再分句，句子文字最完整，但开始时间常被提前到片头。
 * 再按响度找出真正在说话的时段，修正每句的起止（见 parseSpeechRegions、refineCueTiming）。
 * 识别结果写到临时 JSON 文件，读完即删除。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpegFilterPath, resolveToolPath, runMediaTool } from '../media/process';
import {
  LOUDNESS_WINDOW_MS,
  parseSpeechRegions,
  parseWhisperJson,
  refineCueTiming,
  type TranscriptCue,
} from './subtitles';

export interface TranscribeInput {
  /** 素材文件的本地路径。 */
  path: string;
  /** 片段在素材里的入点、出点（微秒）。 */
  inUs: number;
  outUs: number;
  modelPath: string;
}

export type TranscribeAudio = (input: TranscribeInput) => Promise<TranscriptCue[]>;

// 转成 16 kHz 后每 50 毫秒一个窗口，逐窗口打印 RMS 响度到 ffmpeg 日志。
const LOUDNESS_FILTER = [
  'aresample=16000',
  `asetnsamples=${(16000 * LOUDNESS_WINDOW_MS) / 1000}`,
  'astats=metadata=1:reset=1',
  'ametadata=print:key=lavfi.astats.Overall.RMS_level',
].join(',');

/**
 * 片段裁剪范围内在说话的时段（相对入点，毫秒）。响度写在 ffmpeg 的日志里。
 * 检测失败时返回 undefined，只按时长规则修正。
 */
export async function detectSpeechRegions(input: { path: string; inUs: number; outUs: number }) {
  let log = '';
  try {
    await runMediaTool(
      resolveToolPath('ffmpeg'),
      [
        '-hide_banner',
        '-nostdin',
        '-nostats',
        '-ss',
        String(input.inUs / 1e6),
        '-t',
        String((input.outUs - input.inUs) / 1e6),
        '-i',
        input.path,
        '-vn',
        '-af',
        LOUDNESS_FILTER,
        '-f',
        'null',
        '-',
      ],
      { onProgress: (chunk) => (log += chunk) },
    );
  } catch {
    return undefined;
  }
  return parseSpeechRegions(log);
}

async function runWhisper(input: TranscribeInput, output: string, useGpu: boolean) {
  const filter = [
    'aresample=16000',
    [
      `whisper=model=${ffmpegFilterPath(input.modelPath)}`,
      'language=en',
      'format=json',
      `destination=${ffmpegFilterPath(output)}`,
      'queue=30',
      `use_gpu=${useGpu}`,
    ].join(':'),
  ].join(',');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-ss',
    String(input.inUs / 1e6),
    '-t',
    String((input.outUs - input.inUs) / 1e6),
    '-i',
    input.path,
    '-vn',
    '-af',
    filter,
    '-f',
    'null',
    '-',
  ]);
}

async function recognize(input: TranscribeInput, directory: string) {
  const output = join(directory, 'transcript.json');
  try {
    await runWhisper(input, output, true);
  } catch {
    // 显卡加速在部分机器上无法初始化，改用 CPU 再识别一次。
    await rm(output, { force: true });
    await runWhisper(input, output, false);
  }
  // 整段没有人声时 whisper 不写文件，按没有台词处理。
  const text = await readFile(output, 'utf8').catch(() => '');
  return parseWhisperJson(text);
}

export const whisperTranscribe: TranscribeAudio = async (input) => {
  const directory = await mkdtemp(join(tmpdir(), 'mk-subtitle-'));
  try {
    const sentences = await recognize(input, directory);
    if (!sentences.length) return [];
    return refineCueTiming(sentences, await detectSpeechRegions(input));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};
