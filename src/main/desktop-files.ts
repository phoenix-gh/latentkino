import { constants } from 'node:fs';
import { copyFile, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, normalize } from 'node:path';

/** 文件选择由系统对话框负责，此处只保留实际读取和导出的业务约束。 */
export class DesktopFiles {
  private absolutePath(value: unknown): string {
    if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) {
      throw new Error('请输入有效的完整路径。');
    }
    return normalize(value);
  }

  async exportFile(source: string, target: string, overwrite: boolean): Promise<void> {
    const targetPath = this.absolutePath(target);
    const sourcePath = await realpath(this.absolutePath(source));
    if (!(await stat(dirname(targetPath))).isDirectory()) throw new Error('保存目录不存在。');
    const targetInfo = await stat(targetPath, { bigint: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      },
    );
    if (targetInfo && !targetInfo.isFile()) throw new Error('保存路径必须是文件。');
    const sourceInfo = await stat(sourcePath, { bigint: true });
    const resolvedTargetPath = targetInfo ? await realpath(targetPath) : targetPath;
    const comparable = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path);
    // 不同路径也可能是同一媒体文件的链接，不能因系统确认了覆盖就改写源文件。
    if (
      comparable(sourcePath) === comparable(resolvedTargetPath) ||
      (targetInfo && sourceInfo.dev === targetInfo.dev && sourceInfo.ino === targetInfo.ino)
    )
      throw new Error('不能覆盖媒体源文件。');
    await copyFile(sourcePath, targetPath, overwrite ? 0 : constants.COPYFILE_EXCL);
  }

  async readJson(input: { path: string }): Promise<string> {
    const path = this.absolutePath(input.path);
    if (extname(path).toLowerCase() !== '.json') throw new Error('请选择 JSON 文件。');
    const info = await stat(path);
    if (!info.isFile() || info.size > 10 * 1024 * 1024)
      throw new Error('JSON 文件不能超过 10 MB。');
    return readFile(path, 'utf8');
  }
}
