// 导出文件的默认文件名：Windows 不允许 \ / : * ? " < > | 出现在文件名里，去掉后再拼接。

const INVALID_FILE_NAME_CHARACTERS = /[\\/:*?"<>|]/g;

function cleanPart(value: string, fallback: string): string {
  const cleaned = value.replace(INVALID_FILE_NAME_CHARACTERS, '').trim();
  return cleaned || fallback;
}

/** 单段导出的默认文件名「视频名-段标题.mp4」；扩展名由主进程按源文件替换。 */
export function segmentExportName(videoTitle: string, segmentTitle: string): string {
  return `${cleanPart(videoTitle, '视频')}-${cleanPart(segmentTitle, '片段')}.mp4`;
}
