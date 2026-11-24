/**
 * 用 ffmpeg 自带的 whisper 滤镜识别一个片段的台词。
 * 只截取片段裁剪范围内的原声，转成 whisper 需要的 16 kHz 后送去识别：
 * queue=30 让模型一次听完最多 30 秒再分句，句子文字最完整，但开始时间常被提前到片头。
 * 用单词对齐确认句首句尾，再结合对应人声边界，避免漏检或部分命中导致字幕提前/延后。
 * 识别结果写到临时 JSON 文件，读完即删除。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpegFilterPath, resolveToolPath, runMediaTool } from '../media/process';
import { parseWhisperJson, refineCueTiming, type TranscriptCue } from './subtitles';
import { pcmSpeechRegions } from './speech-regions';
import { transcribeWithRecovery } from './subtitle-recovery';
import { alignLocalTranscript } from './subtitle-word-aligner';

export interface TranscribeInput {
  /** 素材文件的本地路径。 */
  path: string;
  /** 片段在素材里的入点、出点（微秒）。 */
  inUs: number;
  outUs: number;
  modelPath: string;
}

export type TranscribeAudio = (input: TranscribeInput) => Promise<TranscriptCue[]>;

/**
 * 片段裁剪范围内的人声时段（相对入点，毫秒）。
 * 检测失败时让本次生成报错，避免静默退回响度判断而产生错误时间。
 */
export async function detectSpeechRegions(input: { path: string; inUs: number; outUs: number }) {
  const directory = await mkdtemp(join(tmpdir(), 'mk-speech-regions-'));
  const output = join(directory, 'audio.pcm');
  try {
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
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      '-f',
      's16le',
      output,
    ]);
    return await pcmSpeechRegions(await readFile(output));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function runWhisper(input: TranscribeInput, output: string, useGpu: boolean) {
  const filter = [
    'aresample=16000',
    [
      `whisper=model=${ffmpegFilterPath(input.modelPath)}`,
      'language=auto',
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
  // 静音窗口可能不写文件；每次先清理上个窗口，不能把旧台词当作这次的结果。
  await rm(output, { force: true });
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
    const sentences = await transcribeWithRecovery(
      (input.outUs - input.inUs) / 1000,
      (startMs, endMs) =>
        recognize(
          { ...input, inUs: input.inUs + startMs * 1000, outUs: input.inUs + endMs * 1000 },
          directory,
        ),
    );
    if (!sentences.length) return [];
    const speech = await detectSpeechRegions(input);
    const aligned = await alignLocalTranscript(input, sentences, directory, speech);
    // 完全漏检和仅检测到部分台词都需要核对单词；只有无法匹配的句子沿用原检测路径。
    return aligned.flatMap((cue, index) =>
      cue === sentences[index] ? refineCueTiming([cue], speech) : [cue],
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};
