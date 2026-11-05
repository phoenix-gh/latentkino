import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { StudioError, type Entity } from '../shared/domain';
import { normalizeStoredAssetContent } from '../shared/asset-content';
import { resetStoryboardData } from './reset-storyboard';
export interface RecordRow<T> {
  id: string;
  revision: number;
  parentId: string | null;
  data: T;
}
export function openDatabase(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const sql = new DatabaseSync(path);
  sql.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  let savepoint = 0;
  function transaction<T>(fn: () => T): T {
    const name = `studio_${++savepoint}`;
    sql.exec(`SAVEPOINT ${name}`);
    try {
      const value = fn();
      sql.exec(`RELEASE ${name}`);
      return value;
    } catch (error) {
      sql.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
      throw error;
    }
  }
  sql.exec(`CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, kind TEXT NOT NULL, parent_id TEXT REFERENCES records(id), revision INTEGER NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS records_kind_parent ON records(kind,parent_id);
  CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY);INSERT OR IGNORE INTO migrations VALUES(1);`);
  if (!sql.prepare('SELECT version FROM migrations WHERE version=2').get()) {
    transaction(() => {
      // 只升级素材结构，不更改身份、版本号、时间及历史生成请求。
      const rows = sql
        .prepare("SELECT id,kind,data FROM records WHERE kind IN ('asset','stage')")
        .all();
      const update = sql.prepare('UPDATE records SET data=? WHERE id=?');
      for (const row of rows) {
        const migrated = JSON.stringify(
          normalizeStoredAssetContent(String(row.kind), JSON.parse(String(row.data))),
        );
        if (migrated !== row.data) update.run(migrated, row.id);
      }
      sql.prepare('INSERT INTO migrations(version) VALUES(2)').run();
    });
  }
  function get<T>(kind: string, id: string): RecordRow<T> | undefined {
    const row = sql.prepare('SELECT * FROM records WHERE kind=? AND id=?').get(kind, id) as any;
    return row
      ? { id: row.id, revision: row.revision, parentId: row.parent_id, data: JSON.parse(row.data) }
      : undefined;
  }
  function put<T>(
    kind: string,
    id: string,
    input: T,
    expectedRevision?: number,
    parentId?: string,
  ): RecordRow<T & Entity> {
    return transaction(() => {
      const old = get<any>(kind, id);
      if (expectedRevision !== undefined && (old?.revision ?? 0) !== expectedRevision)
        throw new StudioError('REVISION_CONFLICT', '内容已在其他位置更新，请重新载入后修改。');
      const now = new Date().toISOString(),
        revision = (old?.revision ?? 0) + 1;
      const data = {
        ...normalizeStoredAssetContent(kind, input),
        id,
        revision,
        createdAt: old?.data.createdAt ?? now,
        updatedAt: now,
      } as T & Entity;
      sql
        .prepare(
          'INSERT INTO records(id,kind,parent_id,revision,data,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data,updated_at=excluded.updated_at,parent_id=excluded.parent_id',
        )
        .run(
          id,
          kind,
          parentId ?? old?.parentId ?? null,
          revision,
          JSON.stringify(data),
          (data as any).createdAt,
          now,
        );
      return { id, revision, parentId: parentId ?? old?.parentId ?? null, data };
    });
  }
  /**
   * 删除一条没有子记录的记录（如提示词自定义）；记录不存在时返回 false。
   * 适用于提示词自定义、工作流等确认不需要恢复的配置；业务历史由各模块独立保留。
   */
  function remove(kind: string, id: string, expectedRevision?: number): boolean {
    return transaction(() => {
      const old = get(kind, id);
      if (!old) return false;
      if (expectedRevision !== undefined && old.revision !== expectedRevision)
        throw new StudioError('REVISION_CONFLICT', '内容已在其他位置更新，请重新载入后修改。');
      sql.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, id);
      return true;
    });
  }
  const db = {
    get,
    put,
    remove,
    require<T>(kind: string, id: string): T {
      const row = get<T>(kind, id);
      if (!row) throw new StudioError('NOT_FOUND', '记录不存在或已不可用。');
      return row.data;
    },
    list<T>(kind: string, parentId?: string): T[] {
      return (
        parentId === undefined
          ? sql.prepare('SELECT data FROM records WHERE kind=? ORDER BY created_at').all(kind)
          : sql
              .prepare('SELECT data FROM records WHERE kind=? AND parent_id=? ORDER BY created_at')
              .all(kind, parentId)
      ).map((r: any) => JSON.parse(r.data));
    },
    transaction,
    close() {
      sql.close();
    },
  };
  // v3：分镜段改为结构化镜头（ADR-0006），旧分镜数据不迁移，一次性清理后由用户重新规划。
  if (!sql.prepare('SELECT version FROM migrations WHERE version=3').get()) {
    transaction(() => {
      resetStoryboardData(db);
      sql.prepare('INSERT INTO migrations(version) VALUES(3)').run();
    });
  }
  return db;
}
export type StudioDb = ReturnType<typeof openDatabase>;
