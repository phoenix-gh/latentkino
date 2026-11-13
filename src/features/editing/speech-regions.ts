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
let pendingSession: Promise<InferenceSession> | undefined;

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

/** 输入为 16 kHz 单声道、小端有符号 16 位 PCM；输出时间相对 PCM 开头。 */
export async function pcmSpeechRegions(pcm: Buffer): Promise<TranscriptCue[]> {
  const session = await speechSession();
  let state: Tensor = new Tensor('float32', new Float32Array(256), [2, 1, 128]);
  const context = new Float32Array(CONTEXT_SAMPLES);
  const regions: TranscriptCue[] = [];
  const durationMs = (pcm.length / 2 / SAMPLE_RATE) * 1000;
  for (let offset = 0; offset < pcm.length; offset += FRAME_SAMPLES * 2) {
    const samples = new Float32Array(CONTEXT_SAMPLES + FRAME_SAMPLES);
    samples.set(context);
    const sampleCount = Math.min(FRAME_SAMPLES, Math.floor((pcm.length - offset) / 2));
    for (let index = 0; index < sampleCount; index++) {
      samples[CONTEXT_SAMPLES + index] = pcm.readInt16LE(offset + index * 2) / 32768;
    }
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
    if (probability < 0.5) continue;
    const startMs = (offset / 2 / SAMPLE_RATE) * 1000;
    const endMs = Math.min(durationMs, startMs + FRAME_MS);
    const previous = regions.at(-1);
    if (previous && startMs - previous.endMs <= MAX_PAUSE_MS) previous.endMs = endMs;
    else regions.push({ startMs, endMs, text: '' });
  }
  return regions.filter((region) => region.endMs - region.startMs >= MIN_SPEECH_MS);
}
