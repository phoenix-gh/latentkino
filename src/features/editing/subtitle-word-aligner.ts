/** 本地单词对齐保留原识别文字，仅校正能匹配的句子；临时音频由调用方统一清理。 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveToolPath, runMediaTool } from '../media/process';
import { alignTranscriptCues } from './subtitle-alignment';
import type { TranscribeInput } from './subtitle-transcriber';
import type { TranscriptCue } from './subtitles';
import { readWhisperModelHeader } from './whisper-model-header';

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

export async function alignLocalTranscript(
  input: TranscribeInput,
  sentences: TranscriptCue[],
  directory: string,
  speech: TranscriptCue[] = [],
): Promise<TranscriptCue[]> {
  const preset = await alignmentPreset(input.modelPath);
  // Large 的多个版本无法仅凭文件头区分对齐头，沿用原有人声检测，避免选错模型结构。
  if (!preset) return sentences;
  const packaged = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const toolDirectory =
    packaged && existsSync(join(packaged, 'speech', 'whisper'))
      ? join(packaged, 'speech', 'whisper')
      : join(process.cwd(), 'resources', 'speech', 'whisper');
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
  await runMediaTool(join(toolDirectory, 'whisper-cli.exe'), [
    '-m',
    input.modelPath,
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
  const response: unknown = JSON.parse(await readFile(outputPath + '.json', 'utf8'));
  return alignTranscriptCues(sentences, response, (input.outUs - input.inUs) / 1000, speech);
}
