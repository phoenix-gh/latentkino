/**
 * Silero VAD 区分人声与环境声，按 32 毫秒窗口定位讲话范围。
 * 模型随应用分发，CPU 离线运行；每段音频独立保存模型状态，避免并发识别相互影响。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { StudioError } from '../../shared/domain';
import type { TranscriptCue } from './subtitles';

const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 512;
const CONTEXT_SAMPLES = 64;
const FRAME_MS = 32;
const MAX_PAUSE_MS = 160;
const MIN_SPEECH_MS = 160;
const SPEECH_PROBABILITY_THRESHOLD = 0.5;
// 空隙漏检重跑时区分活跃声音与纯静音（约 -36.5 dBFS），避免在无声段落空跑识别。
const ACTIVE_RMS_THRESHOLD = 0.015;
const ACTIVE_MERGE_SILENCE_MS = 600;
const MIN_ACTIVE_ISLAND_MS = 450;
const ACTIVE_ISLAND_PAD_MS = 150;
// 连续底噪让整个活跃岛过长时再按重叠短窗切开，避免再次出现长段跳过短句。
const MAX_ISLAND_WINDOW_MS = 8000;
const SPLIT_ISLAND_WINDOW_MS = 6000;
const SPLIT_ISLAND_OVERLAP_MS = 1000;
let pendingSession: Promise<InferenceSession> | undefined;

/** 单个 32ms 音频帧的人声概率与音量，供过滤环境声误识别和定位漏检空隙。 */
export interface AudioSpeechFrame {
  startMs: number;
  endMs: number;
  probability: number;
  rms: number;
}

export interface AudioSpeechAnalysis {
  /** 连续 ≥ 160ms 的人声时段，供对齐收紧句首/句尾边界。 */
  regions: TranscriptCue[];
  /** 全段逐帧人声概率与音量（时间相对 PCM 开头）。 */
  frames: AudioSpeechFrame[];
  durationMs: number;
}

export interface TimeRangeMs {
  startMs: number;
  endMs: number;
}

function speechSession() {
  if (!pendingSession) {
    const packaged = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    const modelPath =
      packaged && existsSync(join(packaged, 'speech', 'silero-vad.onnx'))
        ? join(packaged, 'speech', 'silero-vad.onnx')
        : join(process.cwd(), 'resources', 'speech', 'silero-vad.onnx');
    pendingSession = InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    });
    void pendingSession.catch(() => {
      pendingSession = undefined;
    });
  }
  return pendingSession;
}

/**
 * 检查区间内是否存在人声帧。严格限定在区间内（仅对 0 宽度单词取 64ms 最小窗口），
 * 避免向后扩窗误把下一句的人声算到前一条环境音误识别上。
 */
export function hasSpeechInRange(
  frames: readonly AudioSpeechFrame[],
  startMs: number,
  endMs: number,
  threshold = SPEECH_PROBABILITY_THRESHOLD,
): boolean {
  const rangeEnd = Math.max(endMs, startMs + FRAME_MS * 2);
  return frames.some(
    (frame) => frame.endMs > startMs && frame.startMs < rangeEnd && frame.probability >= threshold,
  );
}

/**
 * 在未覆盖的空隙 [startMs, endMs] 内找出含声音或人声的活跃段落。
 * 按静音把吹气/环境声与后续笑声/台词拆开，超过 8 秒的连续底噪段再按重叠短窗切分。
 */
export function findActiveAudioIslands(
  frames: readonly AudioSpeechFrame[],
  startMs: number,
  endMs: number,
): TimeRangeMs[] {
  if (endMs <= startMs) return [];
  const raw: TimeRangeMs[] = [];
  for (const frame of frames) {
    if (frame.endMs <= startMs || frame.startMs >= endMs) continue;
    const isActive =
      frame.rms >= ACTIVE_RMS_THRESHOLD || frame.probability >= SPEECH_PROBABILITY_THRESHOLD;
    if (!isActive) continue;
    const previous = raw.at(-1);
    if (previous && frame.startMs - previous.endMs <= ACTIVE_MERGE_SILENCE_MS) {
      previous.endMs = frame.endMs;
    } else {
      raw.push({ startMs: frame.startMs, endMs: frame.endMs });
    }
  }
  const padded = raw
    .filter((island) => island.endMs - island.startMs >= MIN_ACTIVE_ISLAND_MS)
    .map((island) => ({
      startMs: Math.max(startMs, island.startMs - ACTIVE_ISLAND_PAD_MS),
      endMs: Math.min(endMs, island.endMs + ACTIVE_ISLAND_PAD_MS),
    }));
  const merged: TimeRangeMs[] = [];
  for (const island of padded) {
    const previous = merged.at(-1);
    if (previous && island.startMs <= previous.endMs) {
      previous.endMs = Math.max(previous.endMs, island.endMs);
    } else {
      merged.push(island);
    }
  }
  const windows: TimeRangeMs[] = [];
  for (const island of merged) {
    if (island.endMs - island.startMs <= MAX_ISLAND_WINDOW_MS) {
      windows.push(island);
      continue;
    }
    const stepMs = SPLIT_ISLAND_WINDOW_MS - SPLIT_ISLAND_OVERLAP_MS;
    for (let cursor = island.startMs; cursor < island.endMs; cursor += stepMs) {
      const windowEnd = Math.min(cursor + SPLIT_ISLAND_WINDOW_MS, island.endMs);
      windows.push({ startMs: cursor, endMs: windowEnd });
      if (windowEnd === island.endMs) break;
    }
  }
  return windows;
}

/** 一次遍历完成 Silero VAD 人声检测和逐帧音量统计，时间相对 PCM 开头。 */
export async function analyzePcmSpeech(pcm: Buffer): Promise<AudioSpeechAnalysis> {
  const session = await speechSession();
  let state: Tensor = new Tensor('float32', new Float32Array(256), [2, 1, 128]);
  const context = new Float32Array(CONTEXT_SAMPLES);
  const regions: TranscriptCue[] = [];
  const frames: AudioSpeechFrame[] = [];
  const durationMs = (pcm.length / 2 / SAMPLE_RATE) * 1000;
  for (let offset = 0; offset < pcm.length; offset += FRAME_SAMPLES * 2) {
    const samples = new Float32Array(CONTEXT_SAMPLES + FRAME_SAMPLES);
    samples.set(context);
    const sampleCount = Math.min(FRAME_SAMPLES, Math.floor((pcm.length - offset) / 2));
    let sumSquares = 0;
    for (let index = 0; index < sampleCount; index++) {
      const sample = pcm.readInt16LE(offset + index * 2) / 32768;
      samples[CONTEXT_SAMPLES + index] = sample;
      sumSquares += sample * sample;
    }
    const rms = sampleCount > 0 ? Math.sqrt(sumSquares / sampleCount) : 0;
    const result = await session.run({
      input: new Tensor('float32', samples, [1, samples.length]),
      state,
      sr: new Tensor('int64', BigInt64Array.of(16000n), []),
    });
    state = result.stateN;
    context.set(samples.subarray(FRAME_SAMPLES));
    const probability = Number(result.output.data[0]);
    if (!Number.isFinite(probability))
      throw new StudioError('SPEECH_DETECTION_FAILED', '人声检测失败，请重试字幕生成。');
    const startMs = (offset / 2 / SAMPLE_RATE) * 1000;
    const endMs = Math.min(durationMs, startMs + FRAME_MS);
    frames.push({ startMs, endMs, probability, rms });
    if (probability < SPEECH_PROBABILITY_THRESHOLD) continue;
    const previous = regions.at(-1);
    if (previous && startMs - previous.endMs <= MAX_PAUSE_MS) previous.endMs = endMs;
    else regions.push({ startMs, endMs, text: '' });
  }
  return {
    regions: regions.filter((region) => region.endMs - region.startMs >= MIN_SPEECH_MS),
    frames,
    durationMs,
  };
}

/** 输入为 16 kHz 单声道、小端有符号 16 位 PCM；输出时间相对 PCM 开头。 */
export async function pcmSpeechRegions(pcm: Buffer): Promise<TranscriptCue[]> {
  return (await analyzePcmSpeech(pcm)).regions;
}
