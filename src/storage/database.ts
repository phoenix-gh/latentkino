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
  /**
   * 一条记录及其全部子孙记录（沿 parent_id 递归），供整体删除项目或视频时一次收集。
   * owner 给出时，data 里 owner.field 指向根的记录（可限定类型 owner.kind）连同其子孙也算在内：
   * 项目用 projectId 收集未挂父记录的项目数据；视频用 videoId 收集挂在项目下的视频专属素材。
   * data 为原始 JSON 文本，调用方据此找出引用的文件。
   */
  function subtree(
    rootId: string,
    owner?: { field: string; kind?: string },
  ): { kind: string; id: string; data: string }[] {
    if (owner && !/^[A-Za-z]+$/.test(owner.field))
      throw new StudioError('INVALID_FIELD', '字段名无效。');
    // 未限定类型时 kind=kind 恒成立。
    const roots = owner
      ? `SELECT id FROM records WHERE id=? OR (json_extract(data,'$.${owner.field}')=?
          AND kind=coalesce(?,kind))`
      : 'SELECT id FROM records WHERE id=? OR (id=? AND ? IS NULL)';
    return sql
      .prepare(
        `WITH RECURSIVE tree(id) AS (
          ${roots}
          UNION SELECT r.id FROM records r JOIN tree t ON r.parent_id=t.id
        )
        SELECT kind,id,data FROM records WHERE id IN (SELECT id FROM tree)`,
      )
      .all(rootId, rootId, owner?.kind ?? null)
      .map((row: any) => ({ kind: row.kind, id: row.id, data: row.data }));
  }
  /** 一次删除多条记录；同一条语句内删除父子记录，外键在语句结束时检查。 */
  function removeAll(ids: string[]): void {
    sql
      .prepare('DELETE FROM records WHERE id IN (SELECT value FROM json_each(?))')
      .run(JSON.stringify(ids));
  }
  /**
   * 除 exceptId 这条记录和 ignoredKinds 类型的记录外，是否还有记录在 id 或内容中提到这段文字。
   * 用于判断文件是否仍被引用：文件记录本身的内容里也有自己的 id，需要排除；
   * 缩略图等派生缓存只是附属于文件，不算作使用者。
   */
  function mentioned(text: string, exceptId: string, ignoredKinds: string[] = []): boolean {
    return !!sql
      .prepare(
        `SELECT 1 FROM records WHERE id<>? AND kind NOT IN (SELECT value FROM json_each(?))
          AND (instr(id,?)>0 OR instr(data,?)>0) LIMIT 1`,
      )
      .get(exceptId, JSON.stringify(ignoredKinds), text, text);
  }
  const db = {
    get,
    put,
    remove,
    subtree,
    removeAll,
    mentioned,
    require<T>(kind: string, id: string): T {
      const row = get<T>(kind, id);
      if (!row) throw new StudioError('NOT_FOUND', '记录不存在或已不可用。');
      return row.data;
    },
    list<T>(kind: string, parentId?: string): T[] {
      // 同一毫秒写入的记录按入库顺序返回，避免队列被父记录索引重新排序。
      return (
        parentId === undefined
          ? sql
              .prepare('SELECT data FROM records WHERE kind=? ORDER BY created_at, rowid')
              .all(kind)
          : sql
              .prepare(
                'SELECT data FROM records WHERE kind=? AND parent_id=? ORDER BY created_at, rowid',
              )
              .all(kind, parentId)
      ).map((r: any) => JSON.parse(r.data));
    },
    /** 列表摘要只提取需要的 JSON 标量，避免搬运和解析生成请求等大字段。 */
    listProjection<T>(kind: string, fields: Readonly<Record<string, string>>): T[] {
      const entries = Object.entries(fields);
      const validAlias = /^[A-Za-z_][A-Za-z0-9_]*$/;
      const validPath = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
      if (
        entries.length === 0 ||
        entries.some(([alias, path]) => !validAlias.test(alias) || !validPath.test(path))
      )
        throw new StudioError('INVALID_FIELD', '摘要字段名称无效。');
      const columns = entries.map(([alias]) => `json_extract(data, ?) AS "${alias}"`);
      const paths = entries.map(([, path]) => `$.${path}`);
      return sql
        .prepare(
          `SELECT ${columns.join(', ')} FROM records WHERE kind=? ORDER BY created_at, rowid`,
        )
        .all(...paths, kind) as T[];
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
