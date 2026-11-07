import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveToolPath, runMediaTool } from '../../src/features/media/process';
import { whisperTranscribe } from '../../src/features/editing/subtitle-transcriber';

// 真实模型有一百多 MB，不放进仓库；设置 MK_STUDIO_TEST_WHISPER_MODEL 指向本地模型时才运行。
const modelPath = process.env.MK_STUDIO_TEST_WHISPER_MODEL;

test.skipIf(!modelPath)(
  'ffmpeg whisper 识别片段裁剪范围内的英文语音，时间相对入点',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "mk-whisper [it's], test-"));
    try {
      const video = join(directory, 'speech.mp4');
      // 前 2 秒静音，之后是合成语音；入点设在 1.5 秒，识别出的时间应相对入点。
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=160x90:r=24:d=6',
        '-f',
        'lavfi',
        '-i',
        "flite=text='Could you go to the store please':voice=slt",
        '-filter_complex',
        '[1:a]adelay=2000:all=1,apad[a]',
        '-map',
        '0:v',
        '-map',
        '[a]',
        '-t',
        '6',
        '-c:v',
        'libx264',
        '-c:a',
        'aac',
        video,
      ]);
      const cues = await whisperTranscribe({
        path: video,
        inUs: 1_500_000,
        outUs: 6_000_000,
        modelPath: modelPath!,
      });
      expect(cues.length).toBeGreaterThan(0);
      expect(cues.map((cue) => cue.text).join(' ')).toMatch(/could you go to the/i);
      expect(cues[0].startMs).toBeLessThan(1500);
      // 入点之后 0.5 秒才开口：按有声时段修正后，字幕不早于开口前 0.2 秒。
      expect(cues[0].startMs).toBeGreaterThanOrEqual(300);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  60000,
);
