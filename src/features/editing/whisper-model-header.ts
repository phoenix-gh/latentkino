import { open } from 'node:fs/promises';

/** ggml 词表大小区分英文和多语言模型；层数用于选择 DTW 对齐头，均不依赖文件名。 */
export async function readWhisperModelHeader(path: string) {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(44);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (bytesRead !== header.length || header.toString('latin1', 0, 4) !== 'lmgg') return undefined;
    return {
      multilingual: header.readInt32LE(4) >= 51865,
      layers: header.readInt32LE(20),
    };
  } finally {
    await file.close();
  }
}
