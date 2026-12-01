/**
 * 「预发布」供外部 agent 使用的入口：准备发布包（成片文件、各平台封面、标题/简介/话题），
 * 由用户自己上传到平台。
 *
 * - 目标平台由 agent 决定，这里只按 COVER_PLATFORMS 暴露全部平台的规范和现有能力；
 * - 封面设计、生图、采用和文案都复用 CoverService，套用 AI 方案与工作台共用 platform-cover-rules；
 * - 写入类操作在后台读取最新修订号后一次完成，保存后推送 video.updated 让界面刷新。
 */
import { assert, type AssetVersion, type Video, type Workspace } from '../../shared/domain';
import {
  checkPublishLimit,
  COVER_PLATFORM_IDS,
  COVER_PLATFORMS,
  coverPublishLanguages,
  coverPublishTexts,
  MAIN_PUBLISH_LANGUAGE,
  patchPlatformPlan,
  PUBLISH_LANGUAGES,
  publishTopics,
  resolveCoverDesignPresets,
  resolvePlatformPlan,
  defaultPresetIdForPlatform,
  type CoverPlatformId,
  type CoverPlatformPlan,
  type CoverPlatformTextLimit,
  type PublishText,
  type VideoCover,
} from '../../shared/cover';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import type { StudioDb } from '../../storage/database';
import type { ProjectService } from '../projects/service';
import type { CoverService } from '../cover/service';
import { editRenderTargets } from '../editing/service';
import type { EditDocument, EditOutput } from '../editing/types';
import {
  editablePlatformPlan,
  MAX_COVER_ASSET_REFERENCES,
  planAssetVersionIds,
  planWithAiDesign,
  platformAdoptedFileId,
  platformCoverAssetId,
} from '../cover/platform-cover-rules';
import {
  linkAssetMentionsInPrompt,
  resolveCharacterVersionIds,
  resolveCoverReferences,
} from '../cover/cover-references';
import {
  adoptCoverInput,
  coverImageInput,
  designCoverInput,
  publishPackageInput,
  publishTextsInput,
} from './publish-inputs';

/** 发布包里每个平台最多列出的封面版本数（最新的若干张），避免回复过长。 */
const MAX_LISTED_VERSIONS = 6;
/** 发布包里生图提示词只给摘要，完整内容在界面上查看。 */
const IMAGE_PROMPT_PREVIEW_LENGTH = 400;

type PublishWarning = { platform?: CoverPlatformId; code: string; message: string };

/** 某个平台实际会用到的发布文案：平台专属文案优先，没有时回退到平台语言的通用文案。 */
type EffectivePublishText = PublishText & { source: string };

export class AgentPublishService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private covers: CoverService,
    private notify: (event: unknown) => void,
  ) {}

  getPackage(raw: unknown) {
    const { videoId } = publishPackageInput.parse(raw);
    const workspace = this.projects.workspace(videoId);
    const template = this.covers.getTemplate({ projectId: workspace.project.id });
    const cover = this.covers.get({ videoId });
    const publishTexts = coverPublishTexts(cover);
    const finalVideo = this.finalVideo(videoId);
    const warnings: PublishWarning[] = [];
    if (finalVideo.status !== 'ready') {
      warnings.push({
        code: 'FINAL_VIDEO_' + finalVideo.status.toUpperCase(),
        message: finalVideo.message,
      });
    }
    const main = publishTexts[MAIN_PUBLISH_LANGUAGE];
    if (!main?.title.trim() || !main.description.trim()) {
      warnings.push({
        code: 'MAIN_TEXT_MISSING',
        message: '还没有简体中文通用标题和简介；翻译其他语言前需要先写好。',
      });
    }
    const platforms = COVER_PLATFORM_IDS.map((platform) => {
      const summary = this.platformSummary(workspace, cover, platform);
      warnings.push(...summary.warnings);
      return summary.platform;
    });
    return {
      videoId,
      videoTitle: workspace.video.title,
      videoRevision: workspace.video.revision,
      finalVideo,
      mainLanguage: MAIN_PUBLISH_LANGUAGE,
      selectedLanguages: coverPublishLanguages(cover),
      publishTexts: Object.fromEntries(
        Object.entries(publishTexts).map(([language, text]) => [
          language,
          { ...text, topics: publishTopics(text.description) },
        ]),
      ),
      designPresets: resolveCoverDesignPresets(template).map(({ id, name, description }) => ({
        id,
        name,
        description,
      })),
      platforms,
      warnings,
    };
  }

  async designCover(raw: unknown) {
    const input = designCoverInput.parse(raw);
    const { videoId, platform } = input;
    const spec = COVER_PLATFORMS[platform];
    assert(
      !input.aspectRatio || spec.aspectRatios.includes(input.aspectRatio),
      'INVALID_ASPECT_RATIO',
      `${spec.label}只支持 ${spec.aspectRatios.join('、')} 画幅。`,
    );
    if (input.mode === 'set') {
      assert(
        input.imagePrompt?.trim(),
        'MISSING_INPUT',
        'mode 为 set 时需要传入 imagePrompt（封面生图提示词）。',
      );
      const workspace = this.projects.workspace(videoId);
      const template = this.covers.getTemplate({ projectId: workspace.project.id });
      const cover = this.covers.get({ videoId });
      const updatedPlan = this.planWithManualPrompt(workspace, template, cover, platform, input);
      const saved = this.saveCover(
        workspace.video,
        patchPlatformPlan(cover, platform, updatedPlan),
      );
      const savedCover = saved.cover ?? cover;
      return {
        videoId,
        platform,
        videoRevision: saved.revision,
        plan: planSummary(resolvePlatformPlan(savedCover, platform).plan, true),
        warnings: publishTextWarnings(platform, effectivePublishText(savedCover, platform)),
      };
    }
    const projectId = this.projects.workspace(videoId).project.id;
    const presets = resolveCoverDesignPresets(this.covers.getTemplate({ projectId }));
    const currentPlan = editablePlatformPlan(this.covers.get({ videoId }), platform);
    const requestedPresetId =
      input.presetId ?? currentPlan.presetId ?? defaultPresetIdForPlatform(platform);
    const preset = presets.find((item) => item.id === requestedPresetId);
    assert(
      !input.presetId || preset,
      'INVALID_PRESET',
      '封面设计预设不存在，请从 designPresets 中选择。',
    );
    const chosenPreset = preset ?? presets[0];
    const aspectRatio = input.aspectRatio ?? currentPlan.aspectRatio;
    const design = await this.covers.designPlatform({
      videoId,
      platform,
      aspectRatio,
      presetId: chosenPreset.id,
      presetPrompt: chosenPreset.prompt,
      instruction: input.instruction,
    });
    // 等待模型期间用户可能改过封面，套用前重新读取最新数据，只覆盖本平台的设计字段。
    const workspace = this.projects.workspace(videoId);
    const template = this.covers.getTemplate({ projectId: workspace.project.id });
    const cover = this.covers.get({ videoId });
    const basePlan = { ...editablePlatformPlan(cover, platform), aspectRatio };
    const designedPlan = planWithAiDesign({
      workspace,
      template,
      plan: basePlan,
      design,
      scope: 'all',
      presetId: chosenPreset.id,
    });
    const saved = this.saveCover(workspace.video, patchPlatformPlan(cover, platform, designedPlan));
    const savedCover = saved.cover ?? cover;
    return {
      videoId,
      platform,
      videoRevision: saved.revision,
      rationale: design.rationale,
      plan: planSummary(resolvePlatformPlan(savedCover, platform).plan, true),
      warnings: publishTextWarnings(platform, effectivePublishText(savedCover, platform)),
    };
  }

  generateCoverImage(raw: unknown) {
    const input = coverImageInput.parse(raw);
    const { videoId, platform } = input;
    const spec = COVER_PLATFORMS[platform];
    assert(
      !input.aspectRatio || spec.aspectRatios.includes(input.aspectRatio),
      'INVALID_ASPECT_RATIO',
      `${spec.label}只支持 ${spec.aspectRatios.join('、')} 画幅。`,
    );
    let workspace = this.projects.workspace(videoId);
    const template = this.covers.getTemplate({ projectId: workspace.project.id });
    let cover = this.covers.get({ videoId });
    // 允许 agent 在提交生图时直接附带提示词或参考图，先落盘再触发生成。
    if (
      input.imagePrompt !== undefined ||
      input.characterNames !== undefined ||
      input.referenceAssetVersionIds !== undefined ||
      input.useSampleReference !== undefined
    ) {
      const updatedPlan = this.planWithManualPrompt(workspace, template, cover, platform, input);
      const saved = this.saveCover(
        workspace.video,
        patchPlatformPlan(cover, platform, updatedPlan),
      );
      workspace = this.projects.workspace(videoId);
      cover = saved.cover ?? this.covers.get({ videoId });
    }
    const plan = editablePlatformPlan(cover, platform);
    // 与工作台一致：微调默认以当前选中的版本为底图，示例封面开关沿用方案设置。
    const refineBaseVersionId = input.refineInstruction
      ? (input.baseVersionId ?? this.selectedVersion(workspace, cover, plan, platform)?.id)
      : undefined;
    const job = this.covers.generateImage({
      videoId,
      expectedRevision: workspace.video.revision,
      platform,
      aspectRatio: input.aspectRatio ?? plan.aspectRatio,
      useSampleReference: plan.useSampleReference ?? template.sampleFileIds.length > 0,
      ...(input.refineInstruction
        ? { refineInstruction: input.refineInstruction, baseVersionId: refineBaseVersionId }
        : {}),
    });
    this.updated(videoId);
    return { videoId, platform, jobId: job.id, assetId: job.assetId, status: job.status };
  }

  /** 把 agent 直接传入的封面提示词、参考图和可选文案合并进平台方案，并自动链接 @素材名 引用。 */
  private planWithManualPrompt(
    workspace: Workspace,
    template: ReturnType<CoverService['getTemplate']>,
    cover: VideoCover,
    platform: CoverPlatformId,
    input: {
      aspectRatio?: CoverPlatformPlan['aspectRatio'];
      imagePrompt?: string;
      characterNames?: string[];
      referenceAssetVersionIds?: string[];
      useSampleReference?: boolean;
      publishTitle?: string;
      publishDescription?: string;
    },
  ): CoverPlatformPlan {
    const basePlan = editablePlatformPlan(cover, platform);
    const aspectRatio = input.aspectRatio ?? basePlan.aspectRatio;
    const characterNames = input.characterNames ?? basePlan.characterNames;
    let referenceAssetVersionIds: string[] | undefined;
    if (input.referenceAssetVersionIds !== undefined) {
      referenceAssetVersionIds = [...new Set(input.referenceAssetVersionIds)].slice(
        0,
        MAX_COVER_ASSET_REFERENCES,
      );
    } else if (input.characterNames !== undefined) {
      const characterVersionIds = resolveCharacterVersionIds(workspace, input.characterNames);
      const nonCharacterVersionIds = planAssetVersionIds(workspace, basePlan).filter(
        (versionId) => {
          const version = workspace.assetVersions.find((item) => item.id === versionId);
          const asset = version
            ? workspace.assets.find((item) => item.id === version.assetId)
            : undefined;
          return asset && asset.type !== 'character';
        },
      );
      referenceAssetVersionIds = [
        ...new Set([...characterVersionIds, ...nonCharacterVersionIds]),
      ].slice(0, MAX_COVER_ASSET_REFERENCES);
    } else {
      referenceAssetVersionIds = basePlan.referenceAssetVersionIds;
    }
    const draftPlan: CoverPlatformPlan = {
      ...basePlan,
      aspectRatio,
      characterNames,
      referenceAssetVersionIds,
      ...(input.useSampleReference !== undefined
        ? { useSampleReference: input.useSampleReference }
        : {}),
      ...(input.publishTitle !== undefined ? { publishTitle: input.publishTitle } : {}),
      ...(input.publishDescription !== undefined
        ? { publishDescription: input.publishDescription }
        : {}),
    };
    if (input.imagePrompt === undefined) return draftPlan;
    const assetReferences = resolveCoverReferences(workspace, template, draftPlan).filter(
      (item) => item.kind === 'asset',
    );
    const imagePrompt = linkAssetMentionsInPrompt(input.imagePrompt, assetReferences);
    return { ...draftPlan, imagePrompt };
  }

  adoptCover(raw: unknown) {
    const { videoId, platform, versionId } = adoptCoverInput.parse(raw);
    const version = this.db.get<AssetVersion>('asset_version', versionId)?.data;
    assert(version, 'INVALID_IMAGE_VERSION', '封面版本不存在，请重新读取发布包。');
    // 与工作台的顺序一致：先把该版本设为本平台当前封面，再采用它的文件。
    const saved = this.db.transaction(() => {
      const plan = editablePlatformPlan(this.covers.get({ videoId }), platform);
      const picked = this.covers.pickBackground({
        videoId,
        expectedRevision: this.db.require<Video>('video', videoId).revision,
        versionId,
        platform,
        aspectRatio: plan.aspectRatio,
      });
      return this.covers.adopt({
        videoId,
        expectedRevision: picked.revision,
        fileId: version.fileId,
        platform,
      });
    });
    this.updated(videoId);
    return {
      videoId,
      platform,
      versionId,
      adoptedFileId: version.fileId,
      videoRevision: saved.revision,
    };
  }

  async writeTexts(raw: unknown) {
    const input = publishTextsInput.parse(raw);
    const { videoId } = input;
    let languageTexts: Record<string, PublishText> = {};
    const platformTexts = input.mode === 'set' ? (input.platforms ?? []) : [];
    if (input.mode === 'generate') {
      languageTexts = await this.covers.writeDescription({
        videoId,
        languages: input.languages?.length ? input.languages : [MAIN_PUBLISH_LANGUAGE],
      });
    } else if (input.mode === 'translate') {
      assert(input.languages?.length, 'INVALID_LANGUAGE', 'translate 需要传入目标语言 languages。');
      languageTexts = await this.covers.translateDescription({
        videoId,
        languages: input.languages,
      });
    } else {
      assert(
        input.texts?.length || platformTexts.length,
        'MISSING_INPUT',
        'set 需要传入 texts 或 platforms。',
      );
      languageTexts = Object.fromEntries(
        (input.texts ?? []).map(({ language, title, description }) => {
          assert(
            isPublishLanguage(language),
            'INVALID_LANGUAGE',
            `不支持的语言代码：${language}。`,
          );
          return [language, { title, description }];
        }),
      );
    }
    // 生成或翻译期间用户可能改过文案，合并前重新读取，与工作台一样只替换本次写入的语言。
    const video = this.db.require<Video>('video', videoId);
    let cover = this.covers.get({ videoId });
    cover = { ...cover, publishTexts: { ...coverPublishTexts(cover), ...languageTexts } };
    for (const item of platformTexts) {
      const plan = editablePlatformPlan(cover, item.platform);
      cover = patchPlatformPlan(cover, item.platform, {
        ...plan,
        publishTitle: item.title,
        publishDescription: item.description,
      });
    }
    const saved = this.saveCover(video, cover);
    const savedCover = saved.cover ?? cover;
    const touchedPlatforms = COVER_PLATFORM_IDS.filter(
      (platform) =>
        platformTexts.some((item) => item.platform === platform) ||
        resolvePlatformPlan(savedCover, platform).initialized,
    );
    return {
      videoId,
      videoRevision: saved.revision,
      writtenLanguages: Object.keys(languageTexts),
      writtenPlatforms: platformTexts.map((item) => item.platform),
      publishTexts: Object.fromEntries(
        Object.entries(languageTexts).map(([language, text]) => [
          language,
          { ...text, topics: publishTopics(text.description) },
        ]),
      ),
      warnings: touchedPlatforms.flatMap((platform) =>
        publishTextWarnings(platform, effectivePublishText(savedCover, platform)),
      ),
    };
  }

  /** 单个平台的规范、封面方案、图片任务与发布文案摘要，以及该平台的发布前检查。 */
  private platformSummary(workspace: Workspace, cover: VideoCover, platform: CoverPlatformId) {
    const spec = COVER_PLATFORMS[platform];
    const { initialized } = resolvePlatformPlan(cover, platform);
    const plan = editablePlatformPlan(cover, platform);
    const assetId = platformCoverAssetId(cover, plan, platform);
    const versions = assetId
      ? workspace.assetVersions.filter((version) => version.assetId === assetId)
      : [];
    const selected = this.selectedVersion(workspace, cover, plan, platform);
    const adoptedFileId = platformAdoptedFileId(cover, platform);
    const jobs = assetId ? workspace.jobs.filter((job) => job.assetId === assetId) : [];
    const latestJob = jobs.at(-1);
    const activeJob = jobs.find((job) => isJobFollowUpActive(job));
    const text = effectivePublishText(cover, platform);
    const warnings: PublishWarning[] = [];
    // 只检查 agent 或用户已经开始准备的平台；没有动过的平台不算缺项。
    const planned = initialized || !!assetId || !!adoptedFileId;
    if (planned) {
      if (!plan.imagePrompt?.trim() && !plan.scene.trim()) {
        warnings.push({ platform, code: 'COVER_NOT_DESIGNED', message: '还没有封面生图提示词。' });
      }
      if (!versions.length && !activeJob) {
        warnings.push({ platform, code: 'COVER_NOT_GENERATED', message: '还没有生成封面图片。' });
      }
      if (versions.length && !adoptedFileId) {
        warnings.push({ platform, code: 'COVER_NOT_ADOPTED', message: '还没有采用封面。' });
      }
      if (adoptedFileId && selected && selected.fileId !== adoptedFileId) {
        warnings.push({
          platform,
          code: 'COVER_SELECTION_CHANGED',
          message: '当前选中的封面版本与已采用的不同。',
        });
      }
      warnings.push(...publishTextWarnings(platform, text));
    }
    return {
      warnings,
      platform: {
        platform,
        label: spec.label,
        planned,
        spec: {
          aspectRatios: spec.aspectRatios,
          defaultAspectRatio: spec.defaultAspectRatio,
          language: spec.defaultLanguage,
          titleLabel: spec.titleLabel,
          titleLimit: spec.titleLimit,
          descriptionLabel: spec.descriptionLabel,
          descriptionLimit: spec.descriptionLimit,
          includeHashtags: spec.includeHashtags,
          guide: spec.promptGuide,
        },
        plan: planSummary(plan, initialized),
        image: {
          assetId,
          versionCount: versions.length,
          versions: versions.slice(-MAX_LISTED_VERSIONS).map((version) => ({
            versionId: version.id,
            fileId: version.fileId,
            createdAt: version.createdAt,
            selected: version.id === selected?.id,
            adopted: version.fileId === adoptedFileId,
          })),
          selectedVersionId: selected?.id,
          adoptedFileId,
          latestJob: latestJob && {
            jobId: latestJob.id,
            status: latestJob.status,
            active: isJobFollowUpActive(latestJob),
            progress: latestJob.progress,
            error: latestJob.error,
          },
        },
        publishText: { ...text, topics: publishTopics(text.description) },
      },
    };
  }

  /** 与工作台一致：方案里记录的版本优先，没有时用最新一版。 */
  private selectedVersion(
    workspace: Workspace,
    cover: VideoCover,
    plan: CoverPlatformPlan,
    platform: CoverPlatformId,
  ) {
    const assetId = platformCoverAssetId(cover, plan, platform);
    if (!assetId) return undefined;
    const versions = workspace.assetVersions.filter((version) => version.assetId === assetId);
    return versions.find((version) => version.id === plan.backgroundVersionId) ?? versions.at(-1);
  }

  /**
   * 成片：只认与已保存剪辑一致（签名相同）的成功导出，规则与视频号发布信息相同；
   * 优先带字幕的版本。只有旧导出时提示需要重新导出。
   */
  private finalVideo(videoId: string) {
    const savedEdit = this.db.list<EditDocument>('edit', videoId)[0];
    if (!savedEdit) {
      return {
        status: 'not_edited' as const,
        message: '还没有成片剪辑，请先在「成片剪辑」完成剪辑并导出。',
      };
    }
    const targets = editRenderTargets(savedEdit);
    const orderedTargets = [
      ...targets.filter((target) => target.isActive),
      ...targets.filter((target) => !target.isActive),
    ];
    const targetSignatures = new Set(targets.map((target) => target.signature));
    const exports = this.db
      .list<EditOutput>('edit_output', videoId)
      .filter((output) => output.purpose === 'export' && output.editId === savedEdit.id);
    let chosen: EditOutput | undefined;
    for (const target of orderedTargets) {
      const matched = exports.filter(
        (output) =>
          output.signature === target.signature && output.status === 'succeeded' && output.fileId,
      );
      chosen =
        matched.filter((output) => output.includeSubtitles !== false).at(-1) ?? matched.at(-1);
      if (chosen) break;
    }
    if (chosen) {
      return {
        status: 'ready' as const,
        message: '成片已导出且与当前剪辑一致。',
        fileId: chosen.fileId,
        includeSubtitles: chosen.includeSubtitles !== false,
        durationSeconds: chosen.durationUs ? chosen.durationUs / 1_000_000 : undefined,
        exportedAt: chosen.updatedAt,
      };
    }
    const rendering = exports.find(
      (output) => targetSignatures.has(output.signature) && output.status === 'running',
    );
    if (rendering) {
      return { status: 'rendering' as const, message: '成片正在导出，稍后再读取发布包。' };
    }
    const stale = exports.filter((output) => output.status === 'succeeded' && output.fileId).at(-1);
    if (stale) {
      return {
        status: 'outdated' as const,
        message: '剪辑在上次导出后有修改，请在「成片剪辑」重新导出。',
        staleFileId: stale.fileId,
      };
    }
    return { status: 'not_exported' as const, message: '成片还没有导出，请在「成片剪辑」导出。' };
  }

  private saveCover(video: Video, cover: VideoCover) {
    const saved = this.covers.save({ videoId: video.id, expectedRevision: video.revision, cover });
    this.updated(video.id);
    return saved;
  }

  private updated(videoId: string) {
    this.notify({ type: 'video.updated', entityId: videoId });
  }
}

function isPublishLanguage(code: string) {
  return PUBLISH_LANGUAGES.some((language) => language.code === code);
}

/** 发布包里的平台方案摘要：设计结果与发布文案，不含排版元素等大字段。 */
function planSummary(plan: CoverPlatformPlan, designed: boolean) {
  const imagePrompt = plan.imagePrompt?.trim() ?? '';
  return {
    designed,
    aspectRatio: plan.aspectRatio,
    presetId: plan.presetId,
    style: plan.style,
    characterNames: plan.characterNames,
    referenceAssetVersionIds: plan.referenceAssetVersionIds,
    posterTexts: plan.posterTexts,
    visualStyle: plan.visualStyle,
    imagePromptLength: imagePrompt.length,
    imagePromptPreview:
      imagePrompt.length > IMAGE_PROMPT_PREVIEW_LENGTH
        ? imagePrompt.slice(0, IMAGE_PROMPT_PREVIEW_LENGTH) + '…'
        : imagePrompt,
    publishTitle: plan.publishTitle,
    publishDescription: plan.publishDescription,
  };
}

/** 平台专属文案优先；为空时与视频号发布信息一样回退到平台语言、再回退到简体中文的通用文案。 */
function effectivePublishText(cover: VideoCover, platform: CoverPlatformId): EffectivePublishText {
  const spec = COVER_PLATFORMS[platform];
  const plan = resolvePlatformPlan(cover, platform).plan;
  const texts = coverPublishTexts(cover);
  const languageCode = texts[spec.defaultLanguage] ? spec.defaultLanguage : MAIN_PUBLISH_LANGUAGE;
  const fallback = texts[languageCode];
  const title = plan.publishTitle.trim() ? plan.publishTitle : (fallback?.title ?? '');
  const description = plan.publishDescription.trim()
    ? plan.publishDescription
    : (fallback?.description ?? '');
  const source =
    plan.publishTitle.trim() || plan.publishDescription.trim()
      ? 'platform'
      : fallback
        ? `language:${languageCode}`
        : 'none';
  return { title, description, source };
}

/** 按平台字数规范检查标题和简介，需要话题的平台检查简介里是否带 #话题。 */
function publishTextWarnings(platform: CoverPlatformId, text: PublishText): PublishWarning[] {
  const spec = COVER_PLATFORMS[platform];
  const warnings: PublishWarning[] = [];
  const checkField = (
    field: 'TITLE' | 'DESCRIPTION',
    label: string,
    value: string,
    limit: CoverPlatformTextLimit,
  ) => {
    if (!value.trim()) {
      warnings.push({ platform, code: `${field}_MISSING`, message: `还没有${label}。` });
      return;
    }
    const status = checkPublishLimit(value, limit);
    if (status.state === 'ok') return;
    warnings.push({
      platform,
      code: `${field}_${status.state.toUpperCase()}`,
      message: `${label}${status.length}${status.unit}：${status.message}`,
    });
  };
  checkField('TITLE', spec.titleLabel, text.title, spec.titleLimit);
  checkField('DESCRIPTION', spec.descriptionLabel, text.description, spec.descriptionLimit);
  if (spec.includeHashtags && text.description.trim() && !publishTopics(text.description).length) {
    warnings.push({
      platform,
      code: 'TOPICS_MISSING',
      message: `${spec.label}建议在简介末尾带 #话题。`,
    });
  }
  return warnings;
}

export type AgentPublishPackage = ReturnType<AgentPublishService['getPackage']>;
