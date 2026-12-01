/**
 * 用 ffmpeg 自带的 whisper 滤镜识别一个片段的台词。
 * 只截取片段裁剪范围内的原声，转成 whisper 需要的 16 kHz 后送去识别：
 * queue=30 让模型一次听完最多 30 秒再分句，句子文字最完整，但开始时间常被提前到片头，
 * 且长段吹气/笑声后偶尔跳过中间短句。
 * 识别后用 Silero VAD 与 whisper-cli DTW 对齐确认句首句尾并过滤无 VAD 支撑的低置信环境音误识别，
 * 再对较长未覆盖空隙中的活跃音频段做局部补识。
 * 识别结果写到临时 JSON 文件，读完即删除。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpegFilterPath, resolveToolPath, runMediaTool } from '../media/process';
import { parseWhisperJson, refineCueTiming, type TranscriptCue } from './subtitles';
import {
  analyzePcmSpeech,
  findActiveAudioIslands,
  type AudioSpeechAnalysis,
} from './speech-regions';
import { findUncoveredGaps, mergeRecoveredCues, transcribeWithRecovery } from './subtitle-recovery';
import { alignLocalTranscript, transcribeLocalSlice } from './subtitle-word-aligner';

export interface TranscribeInput {
  /** 素材文件的本地路径。 */
  path: string;
  /** 片段在素材里的入点、出点（微秒）。 */
  inUs: number;
  outUs: number;
  modelPath: string;
}

export type TranscribeAudio = (input: TranscribeInput) => Promise<TranscriptCue[]>;

// 整段识别为空时，只有活跃音频比全段明显更窄才值得局部补识，避免对铺满全段的纯噪声重复识别。
const MIN_NARROWING_FOR_EMPTY_CLIP_MS = 1000;

async function extractClipPcm(
  input: { path: string; inUs: number; outUs: number },
  directory: string,
): Promise<Buffer> {
  const output = join(directory, 'audio.pcm');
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
  return readFile(output);
}

/**
 * 片段裁剪范围的 Silero VAD 人声时段和逐帧音量/概率（相对入点，毫秒）。
 * 检测失败时让本次生成报错，避免静默退回响度判断而产生错误时间。
 */
export async function analyzeSpeechAudio(input: {
  path: string;
  inUs: number;
  outUs: number;
}): Promise<AudioSpeechAnalysis> {
  const directory = await mkdtemp(join(tmpdir(), 'mk-speech-regions-'));
  try {
    return await analyzePcmSpeech(await extractClipPcm(input, directory));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** 片段裁剪范围内的人声时段（相对入点，毫秒）。 */
export async function detectSpeechRegions(input: { path: string; inUs: number; outUs: number }) {
  return (await analyzeSpeechAudio(input)).regions;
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
  const durationMs = (input.outUs - input.inUs) / 1000;
  try {
    const sentences = await transcribeWithRecovery(durationMs, (startMs, endMs) =>
      recognize(
        { ...input, inUs: input.inUs + startMs * 1000, outUs: input.inUs + endMs * 1000 },
        directory,
      ),
    );
    const pcm = await extractClipPcm(input, directory);
    const analysis = await analyzePcmSpeech(pcm);
    const speech = analysis.regions;
    const frames = analysis.frames;
    let baseCues: TranscriptCue[] = [];
    if (sentences.length) {
      const originalSet = new Set(sentences);
      const aligned = await alignLocalTranscript(input, sentences, directory, speech, frames);
      // 过滤掉环境音误识别后数组长度可能缩短，按对象引用区分未对齐原句，再走人声边界收紧。
      baseCues = aligned.flatMap((cue) =>
        originalSet.has(cue) ? refineCueTiming([cue], speech) : [cue],
      );
    }
    const gaps = findUncoveredGaps(baseCues, durationMs);
    const islands = gaps.flatMap((gap) => findActiveAudioIslands(frames, gap.startMs, gap.endMs));
    const candidateIslands = baseCues.length
      ? islands
      : islands.filter(
          (island) => island.endMs - island.startMs < durationMs - MIN_NARROWING_FOR_EMPTY_CLIP_MS,
        );
    if (!candidateIslands.length) return baseCues;
    const recovered: TranscriptCue[] = [];
    for (const [sliceIndex, island] of candidateIslands.entries()) {
      const sliceCues = await transcribeLocalSlice(
        input,
        island,
        directory,
        sliceIndex,
        speech,
        frames,
        pcm,
      );
      if (sliceCues !== undefined) {
        recovered.push(...sliceCues);
        continue;
      }
      // 不支持 DTW 对齐头的模型退回 ffmpeg whisper，并把局部结果还原到片段时间。
      const fallbackCues = await recognize(
        {
          ...input,
          inUs: input.inUs + island.startMs * 1000,
          outUs: input.inUs + island.endMs * 1000,
        },
        directory,
      );
      const placed = fallbackCues.map((cue) => ({
        startMs: Math.round(island.startMs + Math.max(0, cue.startMs)),
        endMs: Math.round(Math.min(island.endMs, island.startMs + cue.endMs)),
        text: cue.text,
      }));
      recovered.push(...refineCueTiming(placed, speech));
    }
    return mergeRecoveredCues(baseCues, recovered);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};
