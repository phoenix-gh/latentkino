/** 统一归属与目录规则：身份决定目录，展示名称只在首次创建目录时使用。 */
import { join } from 'node:path';
import type { StudioDb } from './database';
import { VIDEO_RECORD_KIND, type MediaOwner } from '../shared/domain';
export type { MediaOwner } from '../shared/domain';

const FOLDER_KIND = 'media_folder';
const toolNames: Record<string, string> = {
  'h3-video': 'H3视频',
  'h3-board': 'H3视频',
  'h3-image': '图片生成',
  speech: '语音生成',
};
const assetNames: Record<string, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  other: '其他',
  voice: '音色',
  bgm: 'BGM',
  sfx: '音效',
  frame: '图片',
};
function component(value: string): string {
  const clean = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 36);
  return clean && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)
    ? clean
    : `_${clean || '未命名'}`;
}
/** 目录名首次创建后固定，界面改名不会让同一身份分散到多个目录。 */
function stableName(db: StudioDb, kind: string, id: string, name: string): string {
  const key = `${kind}:${id}`;
  const saved =
    db.get<{ value: string }>(FOLDER_KIND, key) ??
    // 早期开发版本把目录名写在 preference 中，读取后迁到独立 kind。
    db.get<{ value: string }>('preference', `media-folder:${key}`);
  const value = saved?.data.value ?? `${component(name)}_${component(id)}`;
  if (!db.get(FOLDER_KIND, key)) db.put(FOLDER_KIND, key, { value });
  return value;
}

/**
 * 工具媒体归属：属于制作记录时统一归入该 H3 视频制作目录；
 * 独立图片、语音工具没有制作记录，按调用方给出的生成身份归档。
 */
export function toolMediaOwner(tool: string, productionId: string, recordId?: string): MediaOwner {
  return recordId ? { tool: 'h3-video', productionId: recordId } : { tool, productionId };
}

/** 从任务、素材、视频等已保存记录推导原始归属，只读取冻结的快照与关联身份。 */
export function mediaOwner(db: StudioDb, input: unknown, depth = 0): MediaOwner | undefined {
  if (!input || typeof input !== 'object' || depth > 6) return undefined;
  const record = input as Record<string, any>;
  const tool = record.snapshot?.tool;
  if (tool) return toolMediaOwner(tool.kind, record.id, tool.input?.archiveId);
  if (record.tool && typeof record.tool === 'string') return record as MediaOwner;
  for (const [field, kind] of Object.entries({
    assetId: 'asset',
    jobId: 'job',
    segmentId: 'segment',
    creationId: 'image_creation',
    resultId: 'result',
    compositionId: 'composition',
  })) {
    if (!record[field]) continue;
    const owner = mediaOwner(db, db.get(kind, record[field])?.data, depth + 1);
    if (owner) return owner;
  }
  if (record.videoId) {
    const video = db.get<{ projectId: string }>('video', record.videoId)?.data;
    if (video) return { projectId: video.projectId, videoId: record.videoId };
  }
  if (record.projectId && db.get('project', record.projectId))
    return {
      projectId: record.projectId,
      assetType: record.type ?? record.assetType,
    };
  if (record.fileId) return db.get<{ owner?: MediaOwner }>('file', record.fileId)?.data.owner;
  return undefined;
}

export function mediaDirectory(db: StudioDb, owner: MediaOwner | undefined, mime: string): string {
  const category = owner?.category
    ? component(owner.category)
    : mime.startsWith('video/')
      ? '视频片段'
      : mime.startsWith('audio/')
        ? '音频'
        : '图片';
  if (owner?.projectId) {
    const project = db.require<{ name: string }>('project', owner.projectId);
    const projectDirectory = join('项目', stableName(db, 'project', owner.projectId, project.name));
    if (owner.videoId) {
      const video = db.require<{ title: string }>('video', owner.videoId);
      return join(
        projectDirectory,
        '视频',
        stableName(db, 'video', owner.videoId, video.title),
        category,
      );
    }
    return join(projectDirectory, '公共素材', assetNames[owner.assetType ?? ''] ?? category);
  }
  if (owner?.tool) {
    const productionId = owner.productionId ?? '未归属';
    const archive = db.get<{ name?: string }>(VIDEO_RECORD_KIND, productionId)?.data;
    return join(
      '工具',
      toolNames[owner.tool] ?? component(owner.tool),
      stableName(db, owner.tool, productionId, archive?.name ?? '制作'),
      category,
    );
  }
  return join('公共素材', owner?.category ? component(owner.category) : '待归类');
}
