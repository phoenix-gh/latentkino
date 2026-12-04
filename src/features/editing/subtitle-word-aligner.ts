/** 本地单词对齐与空隙补识共用 whisper-cli；临时音频由调用方统一清理。 */
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveToolPath, runMediaTool } from '../media/process';
import type { AudioSpeechFrame, TimeRangeMs } from './speech-regions';
import { alignTranscriptCues, extractAlignedCues } from './subtitle-alignment';
import type { TranscribeInput } from './subtitle-transcriber';
import type { TranscriptCue } from './subtitles';
import { readWhisperModelHeader } from './whisper-model-header';

const WAV_SAMPLE_RATE = 16000;
const WAV_CHANNELS = 1;
const WAV_BITS_PER_SAMPLE = 16;

async function alignmentPreset(modelPath: string): Promise<string | undefined> {
  const header = await readWhisperModelHeader(modelPath);
  if (!header) return undefined;
  const size = new Map([
    [4, 'tiny'],
    [6, 'base'],
    [12, 'small'],
    [24, 'medium'],
  ]).get(header.layers);
  if (!size) return undefined;
  return header.multilingual ? size : size + '.en';
}

function whisperCliPath(): string {
  const binaryName = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
  const platformName =
    process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : process.platform;
  const scopedSubdir = `${platformName}-${process.arch}`;
  const packaged = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const devDirectory = join(process.cwd(), 'resources', 'speech', 'whisper');
  const candidates = [
    packaged ? join(packaged, 'speech', 'whisper') : undefined,
    join(devDirectory, scopedSubdir),
    devDirectory,
  ].filter(Boolean) as string[];
  const matchedDirectory =
    candidates.find((directory) => existsSync(join(directory, binaryName))) ?? devDirectory;
  return join(matchedDirectory, binaryName);
}

async function runWhisperCli(
  audioPath: string,
  outputPath: string,
  modelPath: string,
  preset: string,
): Promise<unknown> {
  await rm(outputPath + '.json', { force: true });
  await runMediaTool(whisperCliPath(), [
    '-m',
    modelPath,
    '-f',
    audioPath,
    '-l',
    'auto',
    '-dtw',
    preset,
    '-nfa',
    '-ng',
    '-t',
    '8',
    '-ojf',
    '-of',
    outputPath,
  ]);
  return JSON.parse(await readFile(outputPath + '.json', 'utf8'));
}

/** 从已解码的 16 kHz 单声道 s16le PCM 直接裁出 WAV 切片，避免空隙补识反复启动 ffmpeg 产生寻址偏移。 */
async function writePcmSliceWav(
  pcm: Buffer,
  slice: TimeRangeMs,
  wavPath: string,
): Promise<boolean> {
  const startByte = Math.max(0, Math.floor((slice.startMs / 1000) * WAV_SAMPLE_RATE) * 2) & ~1;
  const endByte = Math.min(pcm.length, Math.ceil((slice.endMs / 1000) * WAV_SAMPLE_RATE) * 2) & ~1;
  const dataLength = endByte - startByte;
  if (dataLength <= 0) return false;
  const header = Buffer.alloc(44);
  const byteRate = (WAV_SAMPLE_RATE * WAV_CHANNELS * WAV_BITS_PER_SAMPLE) / 8;
  const blockAlign = (WAV_CHANNELS * WAV_BITS_PER_SAMPLE) / 8;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataLength, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(WAV_CHANNELS, 22);
  header.writeUInt32LE(WAV_SAMPLE_RATE, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(WAV_BITS_PER_SAMPLE, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataLength, 40);
  await writeFile(wavPath, Buffer.concat([header, pcm.subarray(startByte, endByte)]));
  return true;
}

export async function alignLocalTranscript(
  input: TranscribeInput,
  sentences: TranscriptCue[],
  directory: string,
  speech: TranscriptCue[] = [],
  frames?: readonly AudioSpeechFrame[],
): Promise<TranscriptCue[]> {
  const preset = await alignmentPreset(input.modelPath);
  // Large 的多个版本无法仅凭文件头区分对齐头，沿用原有人声检测，避免选错模型结构。
  if (!preset) return sentences;
  const audioPath = join(directory, 'alignment.wav');
  const outputPath = join(directory, 'alignment');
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
    audioPath,
  ]);
  const response = await runWhisperCli(audioPath, outputPath, input.modelPath, preset);
  return alignTranscriptCues(
    sentences,
    response,
    (input.outUs - input.inUs) / 1000,
    speech,
    frames,
  );
}

/**
 * 用 whisper-cli 局部识别空隙里的活跃音频段，返回还原到片段起点的有效台词。
 * 不支持 DTW 对齐头的模型（如 Large）返回 undefined，由调用方退回 ffmpeg whisper。
 */
export async function transcribeLocalSlice(
  input: TranscribeInput,
  slice: TimeRangeMs,
  directory: string,
  sliceIndex: number,
  speech: readonly TranscriptCue[],
  frames: readonly AudioSpeechFrame[],
  pcm?: Buffer,
): Promise<TranscriptCue[] | undefined> {
  const preset = await alignmentPreset(input.modelPath);
  if (!preset) return undefined;
  const sliceDurationMs = slice.endMs - slice.startMs;
  if (sliceDurationMs <= 0) return [];
  const audioPath = join(directory, `gap-${sliceIndex}.wav`);
  const outputPath = join(directory, `gap-${sliceIndex}`);
  const wroteFromPcm = pcm ? await writePcmSliceWav(pcm, slice, audioPath) : false;
  if (!wroteFromPcm) {
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-hide_banner',
      '-nostdin',
      '-y',
      '-ss',
      String((input.inUs + slice.startMs * 1000) / 1e6),
      '-t',
      String(sliceDurationMs / 1000),
      '-i',
      input.path,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      audioPath,
    ]);
  }
  const response = await runWhisperCli(audioPath, outputPath, input.modelPath, preset);
  const localSpeech = speech
    .filter((region) => region.endMs > slice.startMs && region.startMs < slice.endMs)
    .map((region) => ({
      startMs: Math.max(0, region.startMs - slice.startMs),
      endMs: Math.min(sliceDurationMs, region.endMs - slice.startMs),
      text: '',
    }));
  const localFrames = frames
    .filter((frame) => frame.endMs > slice.startMs && frame.startMs < slice.endMs)
    .map((frame) => ({
      ...frame,
      startMs: frame.startMs - slice.startMs,
      endMs: frame.endMs - slice.startMs,
    }));
  return extractAlignedCues(response, sliceDurationMs, localSpeech, localFrames).map((cue) => ({
    startMs: Math.round(slice.startMs + cue.startMs),
    endMs: Math.round(Math.min(slice.endMs, slice.startMs + cue.endMs)),
    text: cue.text,
  }));
}
