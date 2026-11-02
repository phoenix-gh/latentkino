import type { StudioDb } from '../../storage/database';
import type { Asset, Project, Video } from '../../shared/domain';
import type { LlmLogContext } from '../../shared/llm-log';

/**
 * 生图请求写控制台日志用的业务上下文：环节标题写成“图片生成 · 素材名”，便于和文字请求区分。
 * 只读取名称，记录已被删除时省略对应字段，日志不能影响生图本身。
 */
export function imageLogContext(
  db: StudioDb,
  input: { projectId: string; videoId?: string; assetId?: string; name?: string },
): LlmLogContext {
  const project = db.get<Project>('project', input.projectId)?.data;
  const video = input.videoId ? db.get<Video>('video', input.videoId)?.data : undefined;
  const asset = input.assetId ? db.get<Asset>('asset', input.assetId)?.data : undefined;
  const name = input.name?.trim() || asset?.name;
  return {
    stage: name ? `图片生成 · ${name}` : '图片生成',
    projectId: input.projectId,
    ...(project ? { projectName: project.name } : {}),
    ...(video ? { videoId: input.videoId, videoTitle: video.title } : {}),
  };
}
