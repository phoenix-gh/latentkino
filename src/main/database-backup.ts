/**
 * 升级安装前自动备份 studio.sqlite，防止新版本迁移异常导致无法回退。
 * 调用时机必须在后台 runner 优雅关闭并释放 SQLite WAL 句柄之后。
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

const BACKUP_PREFIX = 'studio-pre-v';
const BACKUP_SUFFIX = '.sqlite';
const DEFAULT_MAX_BACKUPS = 5;

function sanitizeVersionSegment(version: string): string {
  const cleaned = version.trim().replace(/[^0-9A-Za-z._-]/g, '_');
  return cleaned || 'unknown';
}

function formatBackupTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const year = date.getUTCFullYear();
  const month = pad(date.getUTCMonth() + 1);
  const day = pad(date.getUTCDate());
  const hours = pad(date.getUTCHours());
  const minutes = pad(date.getUTCMinutes());
  const seconds = pad(date.getUTCSeconds());
  return `${year}${month}${day}-${hours}${minutes}${seconds}`;
}

export async function backupDatabaseBeforeUpdate(options: {
  dbPath: string;
  backupsDir: string;
  targetVersion: string;
  maxBackups?: number;
  now?: Date;
}): Promise<{ backupPath: string; prunedPaths: string[] } | null> {
  if (!existsSync(options.dbPath)) return null;

  await mkdir(options.backupsDir, { recursive: true });
  const timestamp = formatBackupTimestamp(options.now ?? new Date());
  const safeVersion = sanitizeVersionSegment(options.targetVersion);
  const fileName = `${BACKUP_PREFIX}${safeVersion}-${timestamp}${BACKUP_SUFFIX}`;
  const backupPath = join(options.backupsDir, fileName);
  const tempPath = `${backupPath}.tmp`;

  try {
    await copyFile(options.dbPath, tempPath);
    await rename(tempPath, backupPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }

  const maxBackups = Math.max(1, options.maxBackups ?? DEFAULT_MAX_BACKUPS);
  const entries = await readdir(options.backupsDir);
  const existingBackups: { path: string; mtimeMs: number; name: string }[] = [];

  for (const name of entries) {
    if (!name.startsWith(BACKUP_PREFIX) || !name.endsWith(BACKUP_SUFFIX)) continue;
    const fullPath = join(options.backupsDir, name);
    try {
      const fileStat = await stat(fullPath);
      if (fileStat.isFile()) {
        existingBackups.push({ path: fullPath, mtimeMs: fileStat.mtimeMs, name });
      }
    } catch {
      continue;
    }
  }

  existingBackups.sort((left, right) => {
    if (right.mtimeMs !== left.mtimeMs) return right.mtimeMs - left.mtimeMs;
    return right.name.localeCompare(left.name);
  });

  const prunedPaths: string[] = [];
  for (const stale of existingBackups.slice(maxBackups)) {
    await rm(stale.path, { force: true }).catch(() => {});
    prunedPaths.push(stale.path);
  }

  return { backupPath, prunedPaths };
}
