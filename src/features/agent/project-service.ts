/**
 * 外部 agent（通过 MCP）管理项目与视频的业务规则。
 *
 * 复用 ProjectService 的创建、校验与删除逻辑，不重复写业务规则：
 * - 项目：查看详情、创建、修改（含画风、默认创作方案、默认画幅/分辨率、制作方式、画幅锁定）、删除；
 * - 视频：创建、修改（含标题、创意、创作方案、画幅/分辨率、视觉风格）、删除。
 * 修改与删除都要求传入当前 revision（乐观锁），避免覆盖用户在桌面端刚做的修改。
 */
import { z } from 'zod';
import {
  DEFAULT_SPEC,
  assert,
  type Project,
  type Video,
  type VideoSpec,
} from '../../shared/domain';
import { videoSpecWithAspectRatio } from '../../shared/video-aspect-ratio';
import { VIDEO_RESOLUTION_VALUES } from '../../shared/video-resolution';
import { PROJECT_PRODUCTION_MODES } from '../../shared/production-flows';
import { validateVideoVisualStyle } from '../../shared/visual-style';
import type { StudioDb } from '../../storage/database';
import type { ProjectService } from '../projects/service';
import { assertScheme, videoSchemeId } from '../prompts/scheme-templates';

const ASPECT_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const;

const aspectRatioSchema = z.enum(ASPECT_RATIOS);
const resolutionSchema = z.enum(VIDEO_RESOLUTION_VALUES);
const targetSecondsSchema = z.union([z.number().min(1).max(3600), z.literal('auto')]);
const productionModeSchema = z.enum(['storyboard', 'free']);

const visualStyleSchema = z.union([
  z.object({ mode: z.literal('inherit') }),
  z.object({ mode: z.literal('none') }),
  z.object({
    mode: z.literal('custom'),
    name: z.string().trim().min(1).max(100),
    prompt: z.string().trim().min(1).max(12000),
    presetId: z.string().min(1).max(100).optional(),
    presetRevision: z.number().int().positive().optional(),
  }),
]);

export const getProjectInputSchema = z.object({
  projectId: z.string().uuid(),
});

export const createProjectInputSchema = z.object({
  name: z.string().trim().min(1, '请输入项目名称。').max(200),
  description: z.string().max(4000).optional(),
  style: z.string().max(4000).optional(),
  productionMode: productionModeSchema.optional(),
  creativeSchemeId: z.string().trim().min(1).max(200).optional(),
  aspectRatio: aspectRatioSchema.optional(),
  resolution: resolutionSchema.optional(),
  fps: z.number().min(1).max(120).optional(),
  targetSeconds: targetSecondsSchema.optional(),
  ratioLocked: z.boolean().optional(),
});

export const updateProjectInputSchema = z.object({
  projectId: z.string().uuid(),
  expectedRevision: z.number().int().min(1),
  name: z.string().trim().min(1, '请输入项目名称。').max(200).optional(),
  description: z.string().max(4000).optional(),
  style: z.string().max(4000).optional(),
  productionMode: productionModeSchema.optional(),
  creativeSchemeId: z.union([z.string().trim().min(1).max(200), z.literal('')]).optional(),
  aspectRatio: aspectRatioSchema.optional(),
  resolution: resolutionSchema.optional(),
  fps: z.number().min(1).max(120).optional(),
  targetSeconds: targetSecondsSchema.optional(),
  ratioLocked: z.boolean().optional(),
});

export const deleteProjectInputSchema = z.object({
  projectId: z.string().uuid(),
  expectedRevision: z.number().int().min(1),
});

export const createVideoInputSchema = z.object({
  projectId: z.string().uuid(),
  title: z.string().trim().min(1, '请输入视频名称。').max(200),
  brief: z.string().max(100_000).optional(),
  creativeSchemeId: z.string().trim().min(1).max(200).optional(),
  aspectRatio: aspectRatioSchema.optional(),
  resolution: resolutionSchema.optional(),
  fps: z.number().min(1).max(120).optional(),
  targetSeconds: targetSecondsSchema.optional(),
});

export const updateVideoInputSchema = z.object({
  videoId: z.string().uuid(),
  expectedRevision: z.number().int().min(1),
  title: z.string().trim().min(1, '请输入视频名称。').max(200).optional(),
  brief: z.string().max(100_000).optional(),
  creativeSchemeId: z.union([z.string().trim().min(1).max(200), z.literal('')]).optional(),
  aspectRatio: aspectRatioSchema.optional(),
  resolution: resolutionSchema.optional(),
  visualStyle: visualStyleSchema.optional(),
});

export const deleteVideoInputSchema = z.object({
  videoId: z.string().uuid(),
  expectedRevision: z.number().int().min(1),
});

function buildSpec(
  base: VideoSpec,
  patch: {
    aspectRatio?: string;
    resolution?: VideoSpec['resolution'];
    fps?: number;
    targetSeconds?: VideoSpec['targetSeconds'];
  },
): VideoSpec {
  const withRatio = patch.aspectRatio
    ? videoSpecWithAspectRatio(base, patch.aspectRatio)
    : { ...base };
  return {
    ...withRatio,
    ...(patch.resolution !== undefined ? { resolution: patch.resolution } : {}),
    ...(patch.fps !== undefined ? { fps: patch.fps } : {}),
    ...(patch.targetSeconds !== undefined ? { targetSeconds: patch.targetSeconds } : {}),
  };
}

function summarizeProject(project: Project, videoCount: number) {
  return {
    id: project.id,
    revision: project.revision,
    name: project.name,
    description: project.description,
    style: project.style,
    creativeSchemeId: project.creativeSchemeId,
    productionMode: project.productionMode ?? 'storyboard',
    ratioLocked: project.ratioLocked,
    defaultSpec: project.defaultSpec,
    videoCount,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function summarizeVideo(db: StudioDb, video: Video) {
  return {
    id: video.id,
    revision: video.revision,
    projectId: video.projectId,
    title: video.title,
    brief: video.brief,
    creativeSchemeId: video.creativeSchemeId,
    effectiveCreativeSchemeId: videoSchemeId(db, video.id),
    productionMode: video.productionMode ?? 'storyboard',
    spec: video.spec,
    visualStyle: video.visualStyle ?? { mode: 'inherit' as const },
    stageStates: video.stageStates,
    createdAt: video.createdAt,
    updatedAt: video.updatedAt,
  };
}

export class AgentProjectService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private notify: (event: unknown) => void,
  ) {}

  getProject(rawInput: unknown) {
    const { projectId } = getProjectInputSchema.parse(rawInput);
    const project = this.db.require<Project>('project', projectId);
    const videoCount = this.projects.listVideos(project.id).length;
    return summarizeProject(project, videoCount);
  }

  createProject(rawInput: unknown) {
    const input = createProjectInputSchema.parse(rawInput);
    if (input.creativeSchemeId) {
      assertScheme(input.creativeSchemeId, this.db);
    }
    const defaultSpec = buildSpec(DEFAULT_SPEC, input);
    const created = this.projects.create({
      name: input.name,
      style: input.style,
      defaultSpec,
      productionMode: input.productionMode,
    });
    const needsExtraSave =
      input.description !== undefined ||
      input.creativeSchemeId !== undefined ||
      input.ratioLocked !== undefined;
    const saved = needsExtraSave
      ? this.projects.save({
          ...created,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.creativeSchemeId !== undefined
            ? { creativeSchemeId: input.creativeSchemeId }
            : {}),
          ...(input.ratioLocked !== undefined ? { ratioLocked: input.ratioLocked } : {}),
        })
      : created;
    this.notify({ type: 'project.updated', entityId: saved.id });
    return summarizeProject(saved, 0);
  }

  updateProject(rawInput: unknown) {
    const input = updateProjectInputSchema.parse(rawInput);
    const current = this.db.require<Project>('project', input.projectId);
    assert(
      current.revision === input.expectedRevision,
      'REVISION_CONFLICT',
      '项目已更新，请重新读取 get_project 后再修改。',
    );
    if (input.productionMode !== undefined) {
      assert(
        PROJECT_PRODUCTION_MODES.includes(input.productionMode),
        'INVALID_PRODUCTION_MODE',
        '制作方式只能是自由创作或故事创作。',
      );
    }
    const nextSpec = buildSpec(current.defaultSpec, input);
    const nextCreativeSchemeId =
      input.creativeSchemeId === ''
        ? undefined
        : (input.creativeSchemeId ?? current.creativeSchemeId);

    const saved = this.projects.save({
      ...current,
      name: input.name ?? current.name,
      description: input.description ?? current.description,
      style: input.style ?? current.style,
      creativeSchemeId: nextCreativeSchemeId,
      productionMode: input.productionMode ?? current.productionMode,
      ratioLocked: input.ratioLocked ?? current.ratioLocked,
      defaultSpec: nextSpec,
    });
    this.notify({ type: 'project.updated', entityId: saved.id });
    const videoCount = this.projects.listVideos(saved.id).length;
    return summarizeProject(saved, videoCount);
  }

  async deleteProject(rawInput: unknown) {
    const input = deleteProjectInputSchema.parse(rawInput);
    const removal = await this.projects.removeProject(input);
    this.notify({ type: 'project.updated', entityId: input.projectId });
    return {
      projectId: input.projectId,
      deleted: true,
      removedFiles: removal.removedFiles,
      failedFiles: removal.failedFiles,
    };
  }

  createVideo(rawInput: unknown) {
    const input = createVideoInputSchema.parse(rawInput);
    const project = this.db.require<Project>('project', input.projectId);
    const spec = buildSpec(project.defaultSpec, input);
    const created = this.projects.createVideo({
      projectId: input.projectId,
      title: input.title,
      brief: input.brief,
      spec,
      creativeSchemeId: input.creativeSchemeId,
    });
    this.notify({ type: 'video.updated', entityId: created.id });
    return summarizeVideo(this.db, created);
  }

  updateVideo(rawInput: unknown) {
    const input = updateVideoInputSchema.parse(rawInput);
    const current = this.db.require<Video>('video', input.videoId);
    assert(!current.deletedAt, 'NOT_FOUND', '视频已删除。');
    assert(
      current.revision === input.expectedRevision,
      'REVISION_CONFLICT',
      '视频已更新，请重新读取后修改。',
    );
    if (input.creativeSchemeId && input.creativeSchemeId !== current.creativeSchemeId) {
      assertScheme(input.creativeSchemeId, this.db);
    }

    const nextSpec = buildSpec(current.spec, {
      aspectRatio: input.aspectRatio,
      resolution: input.resolution,
    });
    const nextCreativeSchemeId =
      input.creativeSchemeId === ''
        ? undefined
        : (input.creativeSchemeId ?? current.creativeSchemeId);
    const nextVisualStyle =
      input.visualStyle === undefined
        ? current.visualStyle
        : validateVideoVisualStyle(input.visualStyle);

    const saved = this.projects.saveVideo({
      ...current,
      title: input.title ?? current.title,
      brief: input.brief ?? current.brief,
      creativeSchemeId: nextCreativeSchemeId,
      spec: nextSpec,
      visualStyle: nextVisualStyle,
    });
    this.notify({ type: 'video.updated', entityId: saved.id });
    return summarizeVideo(this.db, saved);
  }

  async deleteVideo(rawInput: unknown) {
    const input = deleteVideoInputSchema.parse(rawInput);
    const removal = await this.projects.removeVideo(input);
    this.notify({ type: 'video.updated', entityId: input.videoId });
    return {
      videoId: input.videoId,
      deleted: true,
      removedFiles: removal.removedFiles,
      failedFiles: removal.failedFiles,
    };
  }
}
