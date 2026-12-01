/**
 * 用 LLM 提供商里标为“语音识别”的模型识别台词（OpenAI 兼容的 /audio/transcriptions）。
 * 只上传片段裁剪范围内的原声：先用 ffmpeg 转成 16 kHz 单声道 MP3，体积小、上传快。
 * 优先请求 verbose_json 拿到每句的起止时间；模型不支持时（如 gpt-4o-transcribe 只有 json）
 * 退回纯文字，整段作为一条字幕，时间再在字幕轨上手动调整。
 * 每次请求都写进与文字模型相同的控制台日志（console.llm），音频内容和凭据不进日志。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import OpenAI, { toFile } from 'openai';
import { StudioError, type ModelConfig, type Provider } from '../../shared/domain';
import { createOpenAiClient } from '../settings/openai-client';
import type { LlmLogger } from '../logs/console';
import type { LlmLogContext } from '../../shared/llm-log';
import { resolveToolPath, runMediaTool } from '../media/process';
import { hasSpeechInRange, type AudioSpeechFrame } from './speech-regions';
import { cleanSpeechText, refineCueTiming, type TranscriptCue } from './subtitles';
import { analyzeSpeechAudio } from './subtitle-transcriber';

export interface ClipAudio {
  path: string;
  inUs: number;
  outUs: number;
  /** 写进控制台日志的上下文（视频、片段标题）。 */
  logContext?: LlmLogContext;
}

// verbose_json 的段级置信度阈值，过滤重复幻觉与无 VAD 支撑的环境音误识别。
const MAX_COMPRESSION_RATIO = 2.4;
const HIGH_NO_SPEECH_PROB = 0.8;
const MODERATE_NO_SPEECH_PROB = 0.6;
const LOW_AVG_LOGPROB = -1.0;
const NO_VAD_NO_SPEECH_PROB = 0.5;
// exp(-0.5) ≈ 0.61，与本地 DTW 词级阈值 0.60 口径一致。
const NO_VAD_AVG_LOGPROB = -0.5;

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function isAmbientApiSegment(
  segment: Record<string, unknown>,
  startMs: number,
  endMs: number,
  frames?: readonly AudioSpeechFrame[],
): boolean {
  const compressionRatio = finiteNumber(segment.compression_ratio);
  if (compressionRatio !== undefined && compressionRatio > MAX_COMPRESSION_RATIO) return true;
  const noSpeechProb = finiteNumber(segment.no_speech_prob);
  const avgLogprob = finiteNumber(segment.avg_logprob);
  if (noSpeechProb !== undefined && noSpeechProb >= HIGH_NO_SPEECH_PROB) return true;
  if (
    noSpeechProb !== undefined &&
    noSpeechProb >= MODERATE_NO_SPEECH_PROB &&
    avgLogprob !== undefined &&
    avgLogprob < LOW_AVG_LOGPROB
  ) {
    return true;
  }
  if (frames && !hasSpeechInRange(frames, startMs, endMs)) {
    if (noSpeechProb !== undefined && noSpeechProb >= NO_VAD_NO_SPEECH_PROB) return true;
    if (avgLogprob !== undefined && avgLogprob < NO_VAD_AVG_LOGPROB) return true;
  }
  return false;
}

/** 把识别接口的回复换成字幕句子；没有分句时间时整段作为一条，时长为送去识别的音频长度。 */
export function transcriptionCues(
  response: unknown,
  durationMs: number,
  frames?: readonly AudioSpeechFrame[],
): TranscriptCue[] {
  const reply = response as { text?: unknown; segments?: unknown } | string;
  if (typeof reply === 'object' && reply && Array.isArray(reply.segments) && reply.segments.length)
    return reply.segments.flatMap((segment: any) => {
      const startMs = Math.round(Number(segment?.start) * 1000);
      const endMs = Math.round(Number(segment?.end) * 1000);
      const text = cleanSpeechText(String(segment?.text ?? ''));
      if (!text || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
        return [];
      }
      if (
        segment &&
        typeof segment === 'object' &&
        isAmbientApiSegment(segment, startMs, endMs, frames)
      ) {
        return [];
      }
      return [{ startMs, endMs, text }];
    });
  const text = cleanSpeechText(String(typeof reply === 'string' ? reply : (reply?.text ?? '')));
  return text ? [{ startMs: 0, endMs: Math.round(durationMs), text }] : [];
}

function httpStatus(error: unknown) {
  return error instanceof OpenAI.APIError ? error.status : undefined;
}

function requestError(error: unknown) {
  if (error instanceof OpenAI.APIError && error.status)
    return new StudioError(
      'SPEECH_REQUEST_FAILED',
      `语音识别请求失败（HTTP ${error.status}）：${error.message}`,
    );
  return new StudioError(
    'SPEECH_REQUEST_FAILED',
    error instanceof OpenAI.APIConnectionTimeoutError
      ? '语音识别请求超时，可在模型的调用参数里调大超时。'
      : '无法连接语音识别服务，请检查提供商地址和网络。',
  );
}

export async function apiTranscribe(
  provider: Provider,
  model: Pick<ModelConfig, 'model' | 'timeoutMs'>,
  input: ClipAudio,
  logs?: LlmLogger,
): Promise<TranscriptCue[]> {
  const directory = await mkdtemp(join(tmpdir(), 'mk-speech-'));
  const audioPath = join(directory, 'audio.mp3');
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
      'libmp3lame',
      '-b:a',
      '64k',
      audioPath,
    ]);
    const audio = await readFile(audioPath);
    const client = createOpenAiClient({
      ...provider,
      // multipart 的 boundary 由 SDK 生成，不能沿用供应商为 JSON 请求配置的 Content-Type。
      headers: provider.headers.filter((header) => header.name.toLowerCase() !== 'content-type'),
    });
    const endpoint = provider.baseUrl.replace(/\/+$/, '') + '/audio/transcriptions';
    const durationSeconds = (input.outUs - input.inUs) / 1e6;
    const request = async (format: 'verbose_json' | 'json') => {
      const parameters = {
        model: model.model,
        response_format: format,
        ...(format === 'verbose_json' ? { timestamp_granularities: ['segment' as const] } : {}),
      };
      const logId = logs?.start({
        provider: provider.name,
        model: model.model,
        endpoint,
        context: { stage: 'subtitles', ...input.logContext },
        request: {
          ...parameters,
          file: `audio.mp3（${durationSeconds.toFixed(2)} 秒，${Math.round(audio.length / 1024)} KB）`,
        },
      });
      try {
        const reply = await client.audio.transcriptions.create(
          { ...parameters, file: await toFile(audio, 'audio.mp3', { type: 'audio/mpeg' }) },
          { timeout: model.timeoutMs },
        );
        if (logId) logs?.finish(logId, { status: 'succeeded', response: reply });
        return reply as unknown;
      } catch (error) {
        if (logId)
          logs?.finish(logId, {
            status: 'failed',
            httpStatus: httpStatus(error),
            error: error instanceof Error ? error.message : String(error),
          });
        throw error;
      }
    };
    let response: unknown;
    try {
      response = await request('verbose_json');
    } catch (error) {
      // 400 多半是模型不支持 verbose_json 或分句时间，改要纯文字再试一次。
      if (!(error instanceof OpenAI.BadRequestError)) throw requestError(error);
      try {
        response = await request('json');
      } catch (retryError) {
        throw requestError(retryError);
      }
    }
    // 识别服务给的句子时间同样可能从片头算起，先结合逐帧 VAD 过滤环境音误识别，再按实际人声范围收紧。
    const durationMs = (input.outUs - input.inUs) / 1000;
    const rawCues = transcriptionCues(response, durationMs);
    if (!rawCues.length) return [];
    const analysis = await analyzeSpeechAudio(input);
    const cues = transcriptionCues(response, durationMs, analysis.frames);
    return cues.length ? refineCueTiming(cues, analysis.regions) : [];
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
