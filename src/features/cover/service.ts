/**
 * 封面业务：项目级系列模板、本集封面的保存，AI 文字方案与风格分析。
 *
 * - 模板存在 Project.coverTemplate，本集封面存在 Video.cover；没有保存过时按默认值返回，
 *   界面第一次保存才写库。
 * - AI 方案只返回结果、不写库：等待模型期间用户可能已改过标题，由界面决定采纳哪些。
 * - 底图生成、采用与导出见本文件后半部分。
 */
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import type { ProjectService } from '../projects/service';
import type { AssetService } from '../assets/service';
import type { SettingsService } from '../settings/service';
import type { LlmClient } from '../authoring/llm-client';
import type { GenerationService } from '../jobs/service';
import { attachVisionInputs } from '../authoring/vision-inputs';
import { resolvePrompt } from '../prompts/prompt-resolver';
import type { PromptValues } from '../prompts/template-runtime';
import { promptAssetSummary } from '../prompts/context';
import { acceptsReferenceSlot } from '../workflows/binding-rules';
import { replaceMentions } from '../assets/reference-description';
import { removeRecordsAndOrphans, unlinkFiles } from '../projects/project-removal';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { resolveApiImageSize } from '../../shared/image-generation';
import {
  activeCoverForAspect,
  COVER_ASPECT_FRAMES,
  COVER_PLATFORM_IDS,
  COVER_PLATFORMS,
  COVER_SIZE,
  COVER_LAYOUTS,
  coverImagePrompt,
  coverPosterPrompt,
  coverRefinePrompt,
  defaultCoverTemplate,
  defaultPresetIdForPlatform,
  emptyVideoCover,
  normalizeHeadline,
  patchPlatformPlan,
  platformSpecJson,
  resolveCoverDesignPresets,
  resolveHeadlineEmphasis,
  resolvePlatformPlan,
  setCoverScene,
  coverTemplateInputSchema,
  coverPublishTexts,
  MAIN_PUBLISH_LANGUAGE,
  PUBLISH_LANGUAGES,
  publishLanguageLabel,
  videoCoverInputSchema,
  type CoverAiDesign,
  type CoverAspectRatio,
  type CoverElement,
  type CoverLayoutId,
  type CoverElementPatch,
  type CoverPlatformId,
  type CoverPlatformPlan,
  type CoverTemplate,
  type PublishText,
  type VideoCover,
} from '../../shared/cover';
import {
  assert,
  type Asset,
  type AssetRef,
  type AssetVersion,
  type ImageGenerationTarget,
  type Job,
  type MediaFile,
  type Project,
  type ReferenceImage,
  type StageRevision,
  type Video,
} from '../../shared/domain';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';

const MAX_COVER_CHARACTERS = 3;
/** 渲染结果上限：1920×1200 的 PNG 远小于此值，超出说明数据不对。 */
const MAX_RENDER_BYTES = 20 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** TrueType（00 01 00 00、true）与 OpenType（OTTO）字体的文件头。 */
const FONT_SIGNATURES = [Buffer.from([0, 1, 0, 0]), Buffer.from('true'), Buffer.from('OTTO')];
const SAMPLE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];
/** 封面图片元素允许的格式。 */
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

const designHeadlineSchema = z.object({
  text: z.string().trim().min(1),
  emphasis: z.array(z.number()).optional(),
  emphasisTexts: z.array(z.string()).optional(),
});

const designReplySchema = z
  .object({
    imagePrompt: z.string().trim().min(1).optional(),
    scene: z.string().trim().optional(),
    characters: z.array(z.string().trim().min(1)).default([]),
    layout: z.enum(['bottom', 'left', 'right', 'top']).optional(),
    style: z.enum(['poster', 'impact', 'minimal']).optional(),
    visualStyle: z.string().trim().optional(),
    scrim: z
      .object({
        position: z.enum(['none', 'top', 'bottom', 'both']),
        strength: z.number().finite().min(0).max(1).optional(),
        coverage: z.number().finite().min(0.15).max(0.7).optional(),
      })
      .optional(),
    typography: z
      .object({
        brandText: z.string().optional(),
        subtitleText: z.string().optional(),
        badgeText: z.string().optional(),
        headline: designHeadlineSchema,
        headlines: z.array(designHeadlineSchema).default([]),
        palette: z
          .object({
            headlineFill: z.string().optional(),
            emphasisFill: z.string().optional(),
            subtitleFill: z.string().optional(),
            badgeFill: z.string().optional(),
            badgeText: z.string().optional(),
          })
          .optional(),
      })
      .optional(),
    publish: z.object({
      title: z.string().trim().min(1),
      description: z.string().trim().min(1),
    }),
    rationale: z.string().optional(),
  })
  .refine((value) => Boolean(value.imagePrompt?.trim() || value.scene?.trim()), {
    message: '模型没有返回封面生图提示词。',
  });

const briefReplySchema = z.object({
  scene: z.string().trim().min(1),
  characters: z.array(z.string().trim().min(1)).default([]),
  headlines: z
    .array(
      z.object({
        text: z.string().trim().min(1),
        emphasis: z.array(z.number()).default([]),
      }),
    )
    .min(1),
});

/** 模型返回的 JSON 可能包在 ``` 代码块里。 */
function parseJsonReply(text: string): unknown {
  try {
    return JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*/, '')
        .replace(/\s*```$/, ''),
    );
  } catch {
    return undefined;
  }
}

export class CoverService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private assets: AssetService,
    private settings: SettingsService,
    private llm: LlmClient,
    private jobs: GenerationService,
  ) {}

  getTemplate(input: { projectId: string }): CoverTemplate {
    const project = this.db.require<Project>('project', input.projectId);
    return project.coverTemplate ?? defaultCoverTemplate(project.name);
  }

  saveTemplate(input: {
    projectId: string;
    expectedRevision: number;
    template: CoverTemplate;
  }): Project {
    const project = this.db.require<Project>('project', input.projectId);
    const parsed = coverTemplateInputSchema.safeParse(input.template);
    assert(parsed.success, 'INVALID_COVER', '封面模板数据不正确。');
    this.assertImageFiles(input.template.elements ?? []);
    return this.db.put(
      'project',
      project.id,
      { ...project, coverTemplate: input.template },
      input.expectedRevision,
    ).data;
  }

  get(input: { videoId: string }): VideoCover {
    const video = this.video(input.videoId);
    if (video.cover) return video.cover;
    const template = this.getTemplate({ projectId: video.projectId });
    return emptyVideoCover(template, video.title);
  }

  /**
   * 保存界面编辑的内容。封面素材、底图和采用结果只由专门的接口写入，
   * 这里沿用后台已有的值，界面拿着旧数据保存也不会把它们改掉或清空。
   */
  save(input: { videoId: string; expectedRevision: number; cover: VideoCover }): Video {
    const video = this.video(input.videoId);
    const parsed = videoCoverInputSchema.safeParse(input.cover);
    assert(parsed.success, 'INVALID_COVER', '封面数据不正确。');
    const platformPlans = Object.values(input.cover.platforms ?? {}).filter(
      (plan): plan is CoverPlatformPlan => !!plan,
    );
    this.assertImageFiles(
      [
        ...(input.cover.elements ?? []),
        ...(input.cover.portrait?.elements ?? []),
        ...platformPlans.flatMap((plan) => plan.elements ?? []),
      ],
      [
        ...Object.values(input.cover.overrides ?? {}),
        ...Object.values(input.cover.portrait?.overrides ?? {}),
        ...platformPlans.flatMap((plan) => Object.values(plan.overrides ?? {})),
      ],
    );
    const current = video.cover;
    const mergedPlatforms: Partial<Record<CoverPlatformId, CoverPlatformPlan>> = {};
    for (const platformId of COVER_PLATFORM_IDS) {
      const clientPlan = input.cover.platforms?.[platformId];
      const serverPlan = current?.platforms?.[platformId];
      if (clientPlan) {
        mergedPlatforms[platformId] = {
          ...clientPlan,
          assetId: serverPlan?.assetId,
          backgroundVersionId: serverPlan?.backgroundVersionId,
          adoptedFileId: serverPlan?.adoptedFileId,
          adoptedFileIdsByRatio: serverPlan?.adoptedFileIdsByRatio,
        };
      } else if (
        serverPlan &&
        (serverPlan.assetId ||
          serverPlan.backgroundVersionId ||
          serverPlan.adoptedFileId ||
          serverPlan.adoptedFileIdsByRatio)
      ) {
        // 避免旧版或并发请求缺少其他平台键时抹掉服务端已生成的图片与采用状态。
        mergedPlatforms[platformId] = serverPlan;
      }
    }
    const nextPlatforms = Object.keys(mergedPlatforms).length ? mergedPlatforms : undefined;
    return this.writeCover(video, input.expectedRevision, {
      ...input.cover,
      platforms: nextPlatforms,
      assetId: current?.assetId,
      backgroundVersionId: current?.backgroundVersionId,
      portraitAssetId: current?.portraitAssetId,
      portraitBackgroundVersionId: current?.portraitBackgroundVersionId,
      adoptedFileId: current?.adoptedFileId,
    });
  }

  /**
   * 图片元素和覆盖里引用的文件必须存在且可作为封面图层。
   * 本代码库的媒体文件没有项目归属，项目素材另由 assetImage 检查归属。
   */
  private assertImageFiles(elements: CoverElement[], patches: CoverElementPatch[] = []) {
    const fileIds = [
      ...elements.flatMap((element) => (element.kind === 'image' ? [element.fileId] : [])),
      ...patches.flatMap((patch) => (patch.fileId ? [patch.fileId] : [])),
    ];
    for (const fileId of fileIds) {
      const file = this.db.get<MediaFile>('file', fileId)?.data;
      assert(
        file && IMAGE_MIMES.includes(file.mime),
        'INVALID_MEDIA',
        '封面图片文件不存在或格式不支持。',
      );
    }
  }

  private writeCover(video: Video, expectedRevision: number, input: VideoCover): Video {
    const normalizedPortrait = input.portrait
      ? {
          ...input.portrait,
          ...setCoverScene(input.portrait as unknown as VideoCover, input.portrait.scene),
          headline: normalizeHeadline(input.portrait.headline),
          headlines: input.portrait.headlines.map(normalizeHeadline),
        }
      : undefined;
    const normalizedPlatforms = input.platforms
      ? (Object.fromEntries(
          Object.entries(input.platforms)
            .filter(([, plan]) => !!plan)
            .map(([key, plan]) => {
              const target = plan!;
              const withScene = setCoverScene(target as unknown as VideoCover, target.scene);
              return [
                key,
                {
                  ...target,
                  scene: withScene.scene,
                  scenesByLayout: withScene.scenesByLayout,
                  headline: normalizeHeadline(target.headline),
                  headlines: target.headlines.map(normalizeHeadline),
                },
              ];
            }),
        ) as Partial<Record<CoverPlatformId, CoverPlatformPlan>>)
      : undefined;
    const cover: VideoCover = {
      ...setCoverScene(input, input.scene),
      headline: normalizeHeadline(input.headline),
      headlines: input.headlines.map(normalizeHeadline),
      ...(normalizedPlatforms ? { platforms: normalizedPlatforms } : {}),
      ...(normalizedPortrait
        ? {
            portrait: {
              scene: normalizedPortrait.scene,
              scenesByLayout: normalizedPortrait.scenesByLayout,
              characterNames: normalizedPortrait.characterNames,
              headlines: normalizedPortrait.headlines,
              headline: normalizedPortrait.headline,
              layout: normalizedPortrait.layout,
              elements: normalizedPortrait.elements,
              overrides: normalizedPortrait.overrides,
              groups: normalizedPortrait.groups,
              scrim: normalizedPortrait.scrim,
            },
          }
        : {}),
    };
    return this.db.put('video', video.id, { ...video, cover }, expectedRevision).data;
  }

  /** 按目标发布平台与所选封面设计预设，由 LLM 直接生成完整封面生图提示词与合规发布标题/简介。 */
  async designPlatform(input: {
    videoId: string;
    platform: CoverPlatformId;
    aspectRatio?: CoverAspectRatio;
    presetId?: string;
    presetPrompt?: string;
    instruction?: string;
  }): Promise<CoverAiDesign> {
    const spec = COVER_PLATFORMS[input.platform];
    assert(!!spec, 'INVALID_COVER', '不支持的发布平台。');
    const workspace = this.projects.workspace(input.videoId);
    const template = this.getTemplate({ projectId: workspace.project.id });
    const characters = this.episodeCharacters(workspace.video.id);
    const script = String(this.latestStage(workspace.video.id, 'script')?.content ?? '');
    assert(
      script.trim() || workspace.video.brief.trim(),
      'SCRIPT_MISSING',
      '这个视频还没有剧本或创意简介，无法设计平台封面。',
    );
    const ratio =
      input.aspectRatio && spec.aspectRatios.includes(input.aspectRatio)
        ? input.aspectRatio
        : spec.defaultAspectRatio;
    const presets = resolveCoverDesignPresets(template);
    const presetId = input.presetId ?? defaultPresetIdForPlatform(input.platform);
    const chosenPreset = presets.find((item) => item.id === presetId) ?? presets[0];
    const presetPrompt = input.presetPrompt?.trim() || chosenPreset?.prompt || '';
    const values: PromptValues = {
      project_name: workspace.project.name,
      video_title: workspace.video.title,
      platform_spec: platformSpecJson(input.platform, ratio),
      design_preset_prompt: presetPrompt,
      user_instruction: input.instruction?.trim() || '无',
      brief: workspace.video.brief,
      script,
      cover_template: coverTemplateJson(template),
      description_guide: template.descriptionGuide?.trim() || '（无，按目标平台默认规范写）',
      episode_characters: JSON.stringify(characters.map(promptAssetSummary)),
    };
    const request = resolvePrompt(this.db, {
      operation: 'coverDesign',
      videoId: workspace.video.id,
      values,
    });
    const text = await this.generate(
      workspace.project,
      request.template,
      request.messages,
      workspace.video.id,
    );
    const parsed = designReplySchema.safeParse(parseJsonReply(text));
    assert(parsed.success, 'INVALID_COVER_BRIEF', '模型返回的内容不是完整的平台封面方案，请重试。');
    const raw = parsed.data;
    const resolveHeadlineItem = (item: z.infer<typeof designHeadlineSchema>) =>
      resolveHeadlineEmphasis(
        input.platform === 'youtube' ? item.text.toUpperCase() : item.text,
        item.emphasis,
        item.emphasisTexts,
      );
    const headline = raw.typography
      ? resolveHeadlineItem(raw.typography.headline)
      : { text: raw.publish.title, emphasis: [] };
    const headlines = raw.typography
      ? (raw.typography.headlines.length
          ? raw.typography.headlines
          : [raw.typography.headline]
        ).map(resolveHeadlineItem)
      : [headline];
    const layout = raw.layout ?? spec.defaultLayout;
    const style = raw.style ?? spec.defaultStyle;
    const scene = raw.scene?.trim() ?? '';
    const directImagePrompt =
      raw.imagePrompt?.trim() ||
      coverPosterPrompt({
        template,
        plan: {
          scene,
          layout,
          style,
          aspectRatio: ratio,
          visualStyle: raw.visualStyle,
          headline,
          posterTexts: raw.typography
            ? {
                brand: raw.typography.brandText,
                subtitle: raw.typography.subtitleText,
                badge: raw.typography.badgeText,
                headline: headline.text,
              }
            : undefined,
        },
        aspectRatio: ratio,
      });
    return {
      imagePrompt: directImagePrompt,
      scene: scene || directImagePrompt,
      characters: raw.characters.slice(0, MAX_COVER_CHARACTERS),
      layout,
      style,
      visualStyle: raw.visualStyle,
      scrim: raw.scrim
        ? {
            position: raw.scrim.position,
            strength: raw.scrim.strength ?? (raw.scrim.position === 'none' ? 0 : 0.55),
            coverage: raw.scrim.coverage ?? 0.42,
          }
        : {
            position: style === 'impact' ? 'none' : 'top',
            strength: style === 'impact' ? 0 : 0.55,
            coverage: 0.42,
          },
      typography: {
        brandText: raw.typography?.brandText,
        subtitleText: raw.typography?.subtitleText,
        badgeText: raw.typography?.badgeText,
        headline,
        headlines,
        palette: raw.typography?.palette,
      },
      publish: {
        title: raw.publish.title,
        description: raw.publish.description,
      },
      rationale: raw.rationale,
    };
  }

  /** 按剧本写封面画面、出场角色与标题备选；没有剧本时用创意简介。 */
  async writeBrief(input: {
    videoId: string;
    layout?: CoverLayoutId;
  }): Promise<Pick<VideoCover, 'scene' | 'characterNames' | 'headlines'>> {
    const workspace = this.projects.workspace(input.videoId);
    const template = this.getTemplate({ projectId: workspace.project.id });
    const layout = videoCoverInputSchema.shape.layout.parse(
      input.layout ?? this.get({ videoId: input.videoId }).layout,
    );
    const characters = this.episodeCharacters(workspace.video.id);
    const script = String(this.latestStage(workspace.video.id, 'script')?.content ?? '');
    assert(
      script.trim() || workspace.video.brief.trim(),
      'SCRIPT_MISSING',
      '这个视频还没有剧本或创意简介，无法编写封面方案。',
    );
    const values: PromptValues = {
      project_name: workspace.project.name,
      video_title: workspace.video.title,
      brief: workspace.video.brief,
      script,
      cover_template: coverTemplateJson(template, layout),
      episode_characters: JSON.stringify(characters.map(promptAssetSummary)),
    };
    const request = resolvePrompt(this.db, {
      operation: 'coverBrief',
      videoId: workspace.video.id,
      values,
    });
    const text = await this.generate(
      workspace.project,
      request.template,
      request.messages,
      workspace.video.id,
    );
    const parsed = briefReplySchema.safeParse(parseJsonReply(text));
    assert(parsed.success, 'INVALID_COVER_BRIEF', '模型返回的内容不是封面方案，请重试。');
    return {
      scene: parsed.data.scene,
      characterNames: parsed.data.characters.slice(0, MAX_COVER_CHARACTERS),
      headlines: parsed.data.headlines.map((headline) =>
        normalizeHeadline({ text: headline.text.toUpperCase(), emphasis: headline.emphasis }),
      ),
    };
  }

  /**
   * 为选中的每种语言写发布用的视频标题和简介：按剧本（没有时用创意简介）、封面标题和系列简介要求。
   * 一次请求写全部语言，各语言内容一致。结果由界面填进本集封面，用户可再改。
   */
  async writeDescription(input: {
    videoId: string;
    languages: string[];
  }): Promise<Record<string, PublishText>> {
    const languages = [...new Set(input.languages)];
    assert(
      languages.length > 0 &&
        languages.every((code) => PUBLISH_LANGUAGES.some((language) => language.code === code)),
      'INVALID_LANGUAGE',
      '请选择要写简介的语言。',
    );
    const workspace = this.projects.workspace(input.videoId);
    const template = this.getTemplate({ projectId: workspace.project.id });
    const cover = this.get({ videoId: workspace.video.id });
    const script = String(this.latestStage(workspace.video.id, 'script')?.content ?? '');
    assert(
      script.trim() || workspace.video.brief.trim(),
      'SCRIPT_MISSING',
      '这个视频还没有剧本或创意简介，无法写简介。',
    );
    const values: PromptValues = {
      project_name: workspace.project.name,
      video_title: workspace.video.title,
      cover_headline: cover.headline.text,
      brief: workspace.video.brief,
      script,
      cover_template: coverTemplateJson(template),
      description_guide: template.descriptionGuide?.trim() || '（无，按默认结构写）',
      description_languages: languages
        .map((code) => `${code}（${publishLanguageLabel(code)}）`)
        .join('、'),
      episode_characters: JSON.stringify(
        this.episodeCharacters(workspace.video.id).map(promptAssetSummary),
      ),
    };
    const request = resolvePrompt(this.db, {
      operation: 'coverDescription',
      videoId: workspace.video.id,
      values,
    });
    const text = await this.generate(
      workspace.project,
      request.template,
      request.messages,
      workspace.video.id,
    );
    const parsed = parseDescriptionReply(text, languages);
    const missing = languages.filter((code) => !parsed[code]);
    assert(
      !missing.length,
      'INVALID_VIDEO_DESCRIPTION',
      `模型返回的内容缺少${missing.map(publishLanguageLabel).join('、')}的标题或简介，请重试。`,
    );
    return parsed;
  }

  /**
   * 把已保存的主语言（简体中文）标题和简介翻译成其他语言。
   * 主语言本身不翻译，要用 writeDescription 按剧本写。
   */
  async translateDescription(input: {
    videoId: string;
    languages: string[];
  }): Promise<Record<string, PublishText>> {
    const languages = [...new Set(input.languages)];
    assert(
      languages.length > 0 &&
        languages.every(
          (code) =>
            code !== MAIN_PUBLISH_LANGUAGE &&
            PUBLISH_LANGUAGES.some((language) => language.code === code),
        ),
      'INVALID_LANGUAGE',
      '请选择要翻译成的语言。',
    );
    const workspace = this.projects.workspace(input.videoId);
    const template = this.getTemplate({ projectId: workspace.project.id });
    const source = coverPublishTexts(this.get({ videoId: workspace.video.id }))[
      MAIN_PUBLISH_LANGUAGE
    ];
    const mainLabel = publishLanguageLabel(MAIN_PUBLISH_LANGUAGE);
    assert(
      source?.title.trim() && source.description.trim(),
      'SOURCE_MISSING',
      `请先写好${mainLabel}的标题和简介，再翻译成其他语言。`,
    );
    const values: PromptValues = {
      description_languages: languages
        .map((code) => `${code}（${publishLanguageLabel(code)}）`)
        .join('、'),
      main_language: `${MAIN_PUBLISH_LANGUAGE}（${mainLabel}）`,
      main_title: source.title,
      main_description: source.description,
      description_guide: template.descriptionGuide?.trim() || '（无）',
    };
    const request = resolvePrompt(this.db, {
      operation: 'coverTranslation',
      videoId: workspace.video.id,
      values,
    });
    const text = await this.generate(
      workspace.project,
      request.template,
      request.messages,
      workspace.video.id,
    );
    const parsed = parseDescriptionReply(text, languages);
    const missing = languages.filter((code) => !parsed[code]);
    assert(
      !missing.length,
      'INVALID_VIDEO_DESCRIPTION',
      `模型返回的内容缺少${missing.map(publishLanguageLabel).join('、')}的标题或简介，请重试。`,
    );
    return parsed;
  }

  /** 看参考封面总结画面风格；结果由界面填进模板，用户可再改。 */
  async analyzeStyle(input: { projectId: string }): Promise<{ imageStyle: string }> {
    const project = this.db.require<Project>('project', input.projectId);
    const template = this.getTemplate({ projectId: project.id });
    assert(template.sampleFileIds.length, 'MISSING_INPUT', '请先添加参考封面。');
    const request = resolvePrompt(this.db, {
      operation: 'coverStyle',
      values: { project_name: project.name, cover_template: coverTemplateJson(template) },
    });
    const messages = await attachVisionInputs(
      request.messages,
      template.sampleFileIds,
      this.db,
      this.assets.media,
    );
    const text = await this.generate(project, request.template, messages);
    const imageStyle = text.trim();
    assert(imageStyle, 'INVALID_COVER_STYLE', '模型没有返回风格描述，请重试。');
    return { imageStyle };
  }

  private async generate(
    project: Project,
    template: ReturnType<typeof resolvePrompt>['template'],
    messages: Parameters<LlmClient['generate']>[2],
    videoId?: string,
  ) {
    const { provider, model } = this.settings.resolveModel(project.defaultModelRef);
    return this.llm.generate(provider, model, messages, {
      stage: template.label,
      projectId: project.id,
      videoId,
      template,
    });
  }

  /**
   * 生成封面图片：
   * - 传入 platform 时走纯 AI 全绘制成品封面流程：合并画面描述、引号精确文字、字体视觉指导与平台安全区，
   *   支持按次切换生图模型（GPT-Image / Nano Banana / Seedream / ComfyUI）、附带系列示例封面参考，
   *   以及基于当前封面图的局部微调重绘（refineInstruction）。
   * - 未传 platform 时保留旧版无字底图接口，兼容历史调用与集成测试。
   */
  generateImage(input: {
    videoId: string;
    expectedRevision: number;
    platform?: CoverPlatformId;
    aspectRatio?: CoverAspectRatio;
    imageGeneration?: ImageGenerationTarget;
    refineInstruction?: string;
    baseVersionId?: string;
    useSampleReference?: boolean;
  }): Job {
    return this.db.transaction(() => {
      const video = this.video(input.videoId);
      assert(
        video.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '内容已在其他位置更新，请重新载入后修改。',
      );
      const project = this.db.require<Project>('project', video.projectId);
      const template = this.getTemplate({ projectId: project.id });
      const cover = this.get({ videoId: video.id });
      const platform = input.platform;
      const plan = platform ? resolvePlatformPlan(cover, platform).plan : undefined;
      const aspectRatio: CoverAspectRatio = input.aspectRatio ?? plan?.aspectRatio ?? '16:9';
      const isLegacyPortrait = !platform && aspectRatio === '3:4';
      const refineInstruction = input.refineInstruction?.trim() || '';
      const effectiveCover = plan
        ? { scene: plan.scene, layout: plan.layout, characterNames: plan.characterNames }
        : activeCoverForAspect(cover, aspectRatio).cover;
      const directPlanPrompt = plan?.imagePrompt?.trim() || '';
      if (!refineInstruction) {
        assert(
          directPlanPrompt || effectiveCover.scene.trim(),
          'EMPTY_PROMPT',
          '请先填写封面生图提示词。',
        );
      }
      const existingAssetId = platform
        ? (cover.platforms?.[platform]?.assetId ??
          (platform === 'youtube'
            ? cover.assetId
            : platform === 'wechat'
              ? cover.portraitAssetId
              : undefined))
        : isLegacyPortrait
          ? cover.portraitAssetId
          : cover.assetId;
      const old = existingAssetId ? this.db.get<Asset>('asset', existingAssetId)?.data : undefined;
      const target = this.settings.resolveImageGeneration(project, input.imageGeneration);
      const limit = referenceLimit(target);

      const sampleRef =
        platform &&
        !refineInstruction &&
        (input.useSampleReference ?? plan?.useSampleReference ?? template.sampleFileIds.length > 0)
          ? this.ensureSampleReferenceImage(project.id, template.sampleFileIds)
          : undefined;
      const sampleReferenceId = sampleRef?.referenceImageId;

      const references: AssetRef[] = [];
      const referenceImageIds: string[] = [];
      const orderedRefMeta: { id: string; label: string }[] = [];

      const appendAssetReferences = (maxCount: number) => {
        const seenVersionIds = new Set(references.map((item) => item.assetVersionId));
        const seenAssetIds = new Set<string>();
        const pushVersion = (version: AssetVersion, asset: Asset) => {
          if (references.length >= maxCount || seenVersionIds.has(version.id)) return;
          seenVersionIds.add(version.id);
          seenAssetIds.add(asset.id);
          references.push({
            assetVersionId: version.id,
            role: asset.type,
            slot: references.length,
          });
          orderedRefMeta.push({ id: version.id, label: asset.name.trim() || '素材' });
        };

        // 1) 优先使用用户通过「+ 素材」明确挑选的项目素材版本（支持角色、道具、场景等）。
        for (const versionId of plan?.referenceAssetVersionIds ?? []) {
          if (references.length >= maxCount) break;
          const version = this.imageVersion(versionId);
          if (!version || version.projectId !== project.id) continue;
          const refAsset = this.db.get<Asset>('asset', version.assetId)?.data;
          if (
            !refAsset ||
            refAsset.deletedAt ||
            (refAsset.videoId && refAsset.videoId !== video.id)
          )
            continue;
          pushVersion(version, refAsset);
        }

        // 2) 仅当尚未显式维护 referenceAssetVersionIds 时，才按角色名回退兼容旧数据。
        if (plan?.referenceAssetVersionIds === undefined) {
          for (const ref of this.characterReferences(video.id, effectiveCover.characterNames)) {
            if (references.length >= maxCount) break;
            const version = this.imageVersion(ref.assetVersionId);
            if (!version) continue;
            const refAsset = this.db.get<Asset>('asset', version.assetId)?.data;
            if (!refAsset || seenAssetIds.has(refAsset.id)) continue;
            pushVersion(version, refAsset);
          }
        }
      };

      const appendUploadedReferences = (maxTotal: number) => {
        for (const item of plan?.referenceImages ?? []) {
          if (references.length + referenceImageIds.length >= maxTotal) break;
          const record = this.db.get<ReferenceImage>('reference_image', item.id)?.data;
          if (!record || record.projectId !== project.id) continue;
          if (referenceImageIds.includes(record.id)) continue;
          referenceImageIds.push(record.id);
          orderedRefMeta.push({
            id: record.id,
            label: item.name.trim() || `图${orderedRefMeta.length + 1}`,
          });
        }
      };

      if (refineInstruction) {
        const baseVersion = this.resolveRefineBaseVersion(
          old?.id,
          input.baseVersionId ?? plan?.backgroundVersionId,
        );
        assert(baseVersion, 'MISSING_INPUT', '请先生成或导入一张封面图，再进行微调重绘。');
        if (limit > 0) {
          references.push({ assetVersionId: baseVersion.id, role: 'frame', slot: 0 });
          orderedRefMeta.push({ id: baseVersion.id, label: '当前封面' });
        }
        appendAssetReferences(limit);
        appendUploadedReferences(limit);
      } else {
        const reserveForSample = sampleReferenceId && limit > 0 ? 1 : 0;
        appendAssetReferences(Math.max(0, limit - reserveForSample));
        appendUploadedReferences(Math.max(0, limit - reserveForSample));
        if (sampleRef && references.length + referenceImageIds.length < limit) {
          referenceImageIds.push(sampleRef.referenceImageId);
          orderedRefMeta.push({ id: `sample-${sampleRef.fileId}`, label: '示例封面' });
        }
      }

      // 将提示词里的 @[名称](id) 引用解析为与实际提交顺序一致的“第 N 张参考图：@名称”，对齐图片生成工具。
      const resolvePromptMentions = (rawPrompt: string) => {
        let hadMention = false;
        const replaced = replaceMentions(rawPrompt, (label, id) => {
          hadMention = true;
          const index = orderedRefMeta.findIndex((item) => item.id === id);
          if (index >= 0) return `@图${index + 1}（${orderedRefMeta[index].label}）`;
          return `@${label}`;
        });
        if (!hadMention || !orderedRefMeta.length) return replaced;
        const mapping = orderedRefMeta
          .map((item, index) => `第 ${index + 1} 张参考图：@图${index + 1}（${item.label}）`)
          .join('；');
        return `${mapping}\n\n${replaced}`;
      };

      let prompt: string;
      if (plan) {
        if (refineInstruction) {
          prompt = directPlanPrompt
            ? coverRefinePrompt(resolvePromptMentions(directPlanPrompt), refineInstruction)
            : coverPosterPrompt({
                template,
                plan,
                aspectRatio,
                refineInstruction,
              });
        } else if (directPlanPrompt) {
          const resolvedDirect = resolvePromptMentions(directPlanPrompt);
          prompt =
            sampleReferenceId &&
            referenceImageIds.includes(sampleReferenceId) &&
            !directPlanPrompt.includes('示例封面')
              ? `${resolvedDirect}\n\n系列视觉参考：参考附带的系列示例封面的整体排版质感、字体气质与色调氛围，但画面内容与文字必须完全按上述提示词绘制。`
              : resolvedDirect;
        } else {
          prompt = coverPosterPrompt({
            template,
            plan,
            aspectRatio,
            useSampleReference:
              !!sampleReferenceId && referenceImageIds.includes(sampleReferenceId),
          });
        }
      } else {
        prompt = coverImagePrompt(template, effectiveCover, aspectRatio);
      }

      const assetLabel = platform
        ? `${video.title} · ${COVER_PLATFORMS[platform].label}封面`
        : isLegacyPortrait
          ? `${video.title} · 3:4 封面`
          : `${video.title} · 封面`;
      const asset = this.db.put(
        'asset',
        old?.id ?? randomUUID(),
        {
          ...old,
          projectId: project.id,
          videoId: video.id,
          type: 'frame' as const,
          name: assetLabel,
          description: effectiveCover.scene,
          prompt,
        },
        old?.revision ?? 0,
        project.id,
      ).data as Asset;
      if (!old) {
        let updatedCover: VideoCover = cover;
        if (platform) {
          updatedCover = patchPlatformPlan(cover, platform, { assetId: asset.id });
          if (platform === 'youtube') updatedCover.assetId = asset.id;
          if (platform === 'wechat') updatedCover.portraitAssetId = asset.id;
        } else {
          updatedCover = {
            ...cover,
            ...(isLegacyPortrait ? { portraitAssetId: asset.id } : { assetId: asset.id }),
          };
        }
        this.db.put('video', video.id, { ...video, cover: updatedCover }, video.revision);
      }
      const targetSize = COVER_ASPECT_FRAMES[aspectRatio] ?? COVER_SIZE;
      return this.jobs.generateAsset({
        assetId: asset.id,
        videoId: video.id,
        references,
        ...(referenceImageIds.length ? { referenceImageIds } : {}),
        ...(input.imageGeneration ? { imageGeneration: input.imageGeneration } : {}),
        parameters: {
          width: targetSize.width,
          height: targetSize.height,
          aspectRatio,
          coverVideoId: video.id,
          ...(target.source === 'workflow'
            ? {}
            : { size: resolveApiImageSize(target.model, targetSize) }),
        },
      });
    });
  }

  /** 将模板中的第一张有效参考封面映射为项目 reference_image，供生图接口作为风格参考传入。 */
  private ensureSampleReferenceImage(
    projectId: string,
    sampleFileIds: string[],
  ): { referenceImageId: string; fileId: string } | undefined {
    for (const fileId of sampleFileIds) {
      const file = this.db.get<MediaFile>('file', fileId)?.data;
      if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.mime)) continue;
      const existing = this.db
        .list<ReferenceImage>('reference_image', projectId)
        .find((item) => item.fileId === fileId);
      if (existing) return { referenceImageId: existing.id, fileId };
      const created = this.db.put(
        'reference_image',
        randomUUID(),
        { projectId, fileId, name: '系列参考封面' },
        0,
        projectId,
      ).data as ReferenceImage;
      return { referenceImageId: created.id, fileId };
    }
    return undefined;
  }

  private resolveRefineBaseVersion(
    assetId: string | undefined,
    preferredVersionId: string | undefined,
  ): AssetVersion | undefined {
    const preferred = this.imageVersion(preferredVersionId);
    if (preferred && (!assetId || preferred.assetId === assetId)) return preferred;
    if (!assetId) return undefined;
    const versions = this.db
      .list<AssetVersion>('asset_version', assetId)
      .filter((version) => !!this.imageVersion(version.id));
    return versions.at(-1);
  }

  /** 导入本地图片作为当前平台或画幅的封面底图版本并立即选用。 */
  async importBackground(input: {
    videoId: string;
    expectedRevision: number;
    platform?: CoverPlatformId;
    aspectRatio?: CoverAspectRatio;
    /** 由主进程系统打开对话框填入。 */
    path?: string;
  }): Promise<Video> {
    assert(input.path, 'INVALID_PATH');
    const extension = extname(input.path).toLowerCase();
    assert(
      SAMPLE_EXTENSIONS.includes(extension),
      'INVALID_MEDIA',
      '请选择 PNG、JPEG 或 WebP 图片。',
    );
    const data = await readFile(input.path);
    const format = imageFormat(data);
    assert(
      format && EXTENSION_FORMATS[extension] === format,
      'INVALID_MEDIA',
      '这个文件不是有效的 PNG、JPEG 或 WebP 图片。',
    );
    const video = this.video(input.videoId);
    assert(
      video.revision === input.expectedRevision,
      'REVISION_CONFLICT',
      '内容已在其他位置更新，请重新载入后修改。',
    );
    const cover = this.get({ videoId: video.id });
    const platform = input.platform;
    const isLegacyPortrait = !platform && input.aspectRatio === '3:4';
    const existingAssetId = platform
      ? (cover.platforms?.[platform]?.assetId ??
        (platform === 'youtube'
          ? cover.assetId
          : platform === 'wechat'
            ? cover.portraitAssetId
            : undefined))
      : isLegacyPortrait
        ? cover.portraitAssetId
        : cover.assetId;
    const old = existingAssetId ? this.db.get<Asset>('asset', existingAssetId)?.data : undefined;
    const assetLabel = platform
      ? `${video.title} · ${COVER_PLATFORMS[platform].label}封面`
      : isLegacyPortrait
        ? `${video.title} · 3:4 封面`
        : `${video.title} · 封面`;
    const asset =
      old ??
      (this.db.put(
        'asset',
        randomUUID(),
        {
          projectId: video.projectId,
          videoId: video.id,
          type: 'frame' as const,
          name: assetLabel,
          description: '',
          prompt: '',
        },
        0,
        video.projectId,
      ).data as Asset);
    const version = await this.assets.addVersion(asset.id, input.path);
    if (platform) {
      const updated = patchPlatformPlan(cover, platform, {
        assetId: asset.id,
        backgroundVersionId: version.id,
      });
      if (platform === 'youtube') {
        updated.assetId = asset.id;
        updated.backgroundVersionId = version.id;
      }
      if (platform === 'wechat') {
        updated.portraitAssetId = asset.id;
        updated.portraitBackgroundVersionId = version.id;
      }
      return this.writeCover(video, input.expectedRevision, updated);
    }
    return this.writeCover(video, input.expectedRevision, {
      ...cover,
      ...(isLegacyPortrait
        ? { portraitAssetId: asset.id, portraitBackgroundVersionId: version.id }
        : { assetId: asset.id, backgroundVersionId: version.id }),
    });
  }

  /** 选一个生成/导入的底图版本；传空 versionId 时清除当前平台独立底图，回退通用底图。 */
  pickBackground(input: {
    videoId: string;
    expectedRevision: number;
    versionId: string;
    platform?: CoverPlatformId;
    aspectRatio?: CoverAspectRatio;
  }): Video {
    const cover = this.get({ videoId: input.videoId });
    const platform = input.platform;
    if (platform) {
      if (!input.versionId) {
        const cleared = patchPlatformPlan(cover, platform, { backgroundVersionId: undefined });
        if (platform === 'wechat') cleared.portraitBackgroundVersionId = undefined;
        return this.writeCover(this.video(input.videoId), input.expectedRevision, cleared);
      }
      const allowedAssetIds = new Set(
        [
          cover.platforms?.[platform]?.assetId,
          platform === 'youtube' ? cover.assetId : undefined,
          platform === 'wechat' ? cover.portraitAssetId : undefined,
        ].filter(Boolean),
      );
      const version = this.db.get<AssetVersion>('asset_version', input.versionId)?.data;
      assert(
        !!version && allowedAssetIds.has(version.assetId),
        'INVALID_IMAGE_VERSION',
        '只能选择本集封面生成的图片。',
      );
      const updated = patchPlatformPlan(cover, platform, {
        assetId: version.assetId,
        backgroundVersionId: version.id,
      });
      if (platform === 'youtube') updated.backgroundVersionId = version.id;
      if (platform === 'wechat') updated.portraitBackgroundVersionId = version.id;
      return this.writeCover(this.video(input.videoId), input.expectedRevision, updated);
    }
    const isPortrait = input.aspectRatio === '3:4';
    if (isPortrait && !input.versionId) {
      return this.writeCover(this.video(input.videoId), input.expectedRevision, {
        ...cover,
        portraitBackgroundVersionId: undefined,
      });
    }
    const targetAssetId = isPortrait ? cover.portraitAssetId : cover.assetId;
    const version = this.db.get<AssetVersion>('asset_version', input.versionId)?.data;
    assert(
      !!version && !!targetAssetId && version.assetId === targetAssetId,
      'INVALID_IMAGE_VERSION',
      '只能选择本集封面生成的图片。',
    );
    return this.writeCover(this.video(input.videoId), input.expectedRevision, {
      ...cover,
      ...(isPortrait
        ? { portraitBackgroundVersionId: version.id }
        : { backgroundVersionId: version.id }),
    });
  }

  /**
   * 删除一条历史生成的封面版本：
   * - 同步清理所有指向该版本/文件的平台或顶层采用与预览引用，必要时回退到剩余最新一版；
   * - 移除版本记录及不再被其他记录引用的本地图片文件。
   */
  async removeVersion(input: {
    videoId: string;
    expectedRevision: number;
    versionId: string;
    platform?: CoverPlatformId;
  }): Promise<Video> {
    const { saved, paths } = this.db.transaction(() => {
      const video = this.video(input.videoId);
      assert(
        video.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '内容已在其他位置更新，请重新载入后修改。',
      );
      const cover = this.get({ videoId: video.id });
      const version = this.db.get<AssetVersion>('asset_version', input.versionId)?.data;
      assert(version, 'NOT_FOUND', '这张历史封面不存在或已删除。');
      const allowedAssetIds = new Set(
        [
          cover.assetId,
          cover.portraitAssetId,
          ...Object.values(cover.platforms ?? {}).map((plan) => plan?.assetId),
        ].filter(Boolean),
      );
      assert(
        allowedAssetIds.has(version.assetId),
        'INVALID_IMAGE_VERSION',
        '只能删除本集封面生成的图片。',
      );
      if (version.sourceJobId) {
        const job = this.db.get<Job>('job', version.sourceJobId)?.data;
        assert(
          !job || !isJobFollowUpActive(job),
          'BUSY',
          '这个版本的生成任务还在进行，等任务结束后再删除。',
        );
      }
      const hasActiveCoverJob = this.db
        .list<Job>('job')
        .some(
          (job) =>
            isJobFollowUpActive(job) &&
            (job.assetId === version.assetId ||
              job.snapshot.references.some((ref) => ref.assetVersionId === version.id)),
        );
      assert(!hasActiveCoverJob, 'BUSY', '封面生成或微调任务还在进行，等任务结束后再删除。');
      const remaining = this.db
        .list<AssetVersion>('asset_version', version.assetId)
        .filter((item) => item.id !== version.id);
      const nextVersionId = remaining.at(-1)?.id;
      const fileStillUsedBySibling = remaining.some((item) => item.fileId === version.fileId);

      const nextPlatforms: Partial<Record<CoverPlatformId, CoverPlatformPlan>> | undefined =
        cover.platforms
          ? (Object.fromEntries(
              Object.entries(cover.platforms).map(([key, plan]) => {
                if (!plan) return [key, plan];
                const nextBackgroundVersionId =
                  plan.backgroundVersionId === version.id
                    ? nextVersionId
                    : plan.backgroundVersionId;
                const nextAdoptedFileIdsByRatio =
                  !fileStillUsedBySibling && plan.adoptedFileIdsByRatio
                    ? Object.fromEntries(
                        Object.entries(plan.adoptedFileIdsByRatio).filter(
                          ([, fileId]) => fileId !== version.fileId,
                        ),
                      )
                    : plan.adoptedFileIdsByRatio;
                const normalizedByRatio =
                  nextAdoptedFileIdsByRatio && Object.keys(nextAdoptedFileIdsByRatio).length
                    ? nextAdoptedFileIdsByRatio
                    : undefined;
                const nextAdoptedFileId =
                  !fileStillUsedBySibling && plan.adoptedFileId === version.fileId
                    ? Object.values(normalizedByRatio ?? {})[0]
                    : plan.adoptedFileId;
                return [
                  key,
                  {
                    ...plan,
                    backgroundVersionId: nextBackgroundVersionId,
                    adoptedFileId: nextAdoptedFileId,
                    adoptedFileIdsByRatio: normalizedByRatio,
                  },
                ];
              }),
            ) as Partial<Record<CoverPlatformId, CoverPlatformPlan>>)
          : undefined;

      const fallbackAdoptedFileId =
        nextPlatforms?.youtube?.adoptedFileId ??
        Object.values(nextPlatforms ?? {}).find((item) => item?.adoptedFileId)?.adoptedFileId;

      const updatedCover: VideoCover = {
        ...cover,
        ...(nextPlatforms ? { platforms: nextPlatforms } : {}),
        backgroundVersionId:
          cover.backgroundVersionId === version.id ? nextVersionId : cover.backgroundVersionId,
        portraitBackgroundVersionId:
          cover.portraitBackgroundVersionId === version.id
            ? nextVersionId
            : cover.portraitBackgroundVersionId,
        adoptedFileId:
          !fileStillUsedBySibling && cover.adoptedFileId === version.fileId
            ? fallbackAdoptedFileId
            : cover.adoptedFileId,
      };
      const updatedVideo = this.writeCover(video, input.expectedRevision, updatedCover);
      const removedPaths = removeRecordsAndOrphans(
        this.db,
        this.db.subtree(version.id),
        '这个版本的生成任务还在进行，等任务结束后再删除。',
      );
      return { saved: updatedVideo, paths: removedPaths };
    });
    await unlinkFiles(paths);
    return saved;
  }

  /**
   * 出场角色的参考图：按名称找本集可用的角色，本集素材优先于共享素材；
   * 用采用的版本，没有采用时用最新版本；找不到的名字跳过，不报错。
   */
  private characterReferences(videoId: string, names: string[]): AssetRef[] {
    const workspace = this.projects.workspace(videoId);
    const characters = this.episodeCharacters(videoId);
    const references: AssetRef[] = [];
    for (const name of names) {
      const matches = characters.filter((asset) => asset.name.trim() === name.trim());
      const chosen =
        matches.find((asset) => asset.videoId === videoId) ??
        matches.find((asset) => !asset.videoId);
      if (!chosen) continue;
      // 本集角色常引用共享素材：自己名下没有版本，采用的是共享素材的版本，按 id 直接取。
      const versions = workspace.assetVersions.filter((version) => version.assetId === chosen.id);
      const version =
        this.imageVersion(chosen.adoptedVersionId) ??
        versions.at(-1) ??
        this.imageVersion(chosen.sourceAssetVersionId);
      if (!version || references.some((reference) => reference.assetVersionId === version.id))
        continue;
      references.push({ assetVersionId: version.id, role: 'character', slot: references.length });
    }
    return references;
  }

  /** 按 id 取图片版本；版本不存在或不是图片时返回 undefined。 */
  private imageVersion(versionId: string | undefined) {
    if (!versionId) return undefined;
    const version = this.db.get<AssetVersion>('asset_version', versionId)?.data;
    if (!version) return undefined;
    const file = this.db.get<MediaFile>('file', version.fileId)?.data;
    return file?.mime.startsWith('image/') ? version : undefined;
  }

  /** 保存界面渲染好的封面 PNG（base64 data URL），返回媒体文件 id，供采用或导出。 */
  async saveRender(input: { videoId: string; dataUrl: string }): Promise<{ fileId: string }> {
    this.video(input.videoId);
    const prefix = 'data:image/png;base64,';
    assert(input.dataUrl.startsWith(prefix), 'INVALID_MEDIA', '封面图片格式不正确。');
    const data = Buffer.from(input.dataUrl.slice(prefix.length), 'base64');
    assert(
      data.length <= MAX_RENDER_BYTES && data.subarray(0, 8).equals(PNG_SIGNATURE),
      'INVALID_MEDIA',
      '封面图片格式不正确。',
    );
    const file = await this.assets.media.writeBuffer(data, '.png');
    return { fileId: file.id };
  }

  /** 采用封面：同时记录为视频主封面与对应平台（及画幅）的采用封面（供视频号、B 站发布 JSON 等读取）。 */
  adopt(input: {
    videoId: string;
    expectedRevision: number;
    fileId: string;
    platform?: CoverPlatformId;
    aspectRatio?: CoverAspectRatio;
  }): Video {
    this.db.require('file', input.fileId);
    const cover = this.get({ videoId: input.videoId });
    let nextCover = cover;
    if (input.platform) {
      const existingPlan = resolvePlatformPlan(cover, input.platform).plan;
      const targetRatio = input.aspectRatio ?? existingPlan.aspectRatio;
      const nextByRatio: Partial<Record<CoverAspectRatio, string>> = {
        ...existingPlan.adoptedFileIdsByRatio,
        [targetRatio]: input.fileId,
      };
      nextCover = patchPlatformPlan(cover, input.platform, {
        adoptedFileId: input.fileId,
        adoptedFileIdsByRatio: nextByRatio,
      });
    }
    return this.writeCover(this.video(input.videoId), input.expectedRevision, {
      ...nextCover,
      adoptedFileId: input.fileId,
    });
  }

  /** 导入字体文件；族名用文件名，渲染进程按这个名字注册 FontFace。 */
  async importFont(input: {
    projectId: string;
    /** 由主进程的系统打开对话框填入。 */
    path?: string;
  }): Promise<{ fileId: string; family: string }> {
    this.db.require('project', input.projectId);
    assert(input.path, 'INVALID_PATH');
    const extension = extname(input.path).toLowerCase();
    assert(['.ttf', '.otf'].includes(extension), 'INVALID_MEDIA', '请选择 TTF 或 OTF 字体文件。');
    const header = (await readFile(input.path)).subarray(0, 4);
    assert(
      FONT_SIGNATURES.some((signature) => header.equals(signature)),
      'INVALID_MEDIA',
      '这个文件不是有效的字体文件。',
    );
    const file = await this.assets.media.importFile(input.path);
    return { fileId: file.id, family: basename(input.path, extname(input.path)) };
  }

  /** 导入封面图片元素（Logo、贴纸等）：检查扩展名与文件头，返回媒体文件、名称和宽高比。 */
  async importImage(input: {
    projectId: string;
    /** 由主进程的系统打开对话框填入。 */
    path?: string;
  }): Promise<{ fileId: string; name: string; aspect: number }> {
    this.db.require('project', input.projectId);
    assert(input.path, 'INVALID_PATH');
    const extension = extname(input.path).toLowerCase();
    assert(
      SAMPLE_EXTENSIONS.includes(extension),
      'INVALID_MEDIA',
      '请选择 PNG、JPEG 或 WebP 图片。',
    );
    const data = await readFile(input.path);
    const format = imageFormat(data);
    assert(
      format && EXTENSION_FORMATS[extension] === format,
      'INVALID_MEDIA',
      '这个文件不是有效的 PNG、JPEG 或 WebP 图片。',
    );
    const file = await this.assets.media.importFile(input.path);
    return {
      fileId: file.id,
      name: basename(input.path, extname(input.path)),
      aspect: imageAspect(data, format) ?? 1,
    };
  }

  /** 从项目素材取图：版本必须属于本项目且是图片，返回其文件和素材名。 */
  assetImage(input: { projectId: string; versionId: string }): { fileId: string; name: string } {
    const version = this.db.get<AssetVersion>('asset_version', input.versionId)?.data;
    const file = version ? this.db.get<MediaFile>('file', version.fileId)?.data : undefined;
    assert(
      version && version.projectId === input.projectId && file && IMAGE_MIMES.includes(file.mime),
      'INVALID_IMAGE_VERSION',
      '只能选择本项目素材的图片。',
    );
    const asset = this.db.get<Asset>('asset', version.assetId)?.data;
    return { fileId: version.fileId, name: asset?.name ?? '素材图片' };
  }

  /** 导入参考封面图片，由界面加进模板的 sampleFileIds。 */
  async importSample(input: {
    projectId: string;
    /** 由主进程的系统打开对话框填入。 */
    path?: string;
  }): Promise<{ fileId: string }> {
    this.db.require('project', input.projectId);
    assert(input.path, 'INVALID_PATH');
    assert(
      SAMPLE_EXTENSIONS.includes(extname(input.path).toLowerCase()),
      'INVALID_MEDIA',
      '请选择 PNG、JPEG 或 WebP 图片。',
    );
    const file = await this.assets.media.importFile(input.path);
    return { fileId: file.id };
  }

  /** 本集可用的角色：工作区里未删除的角色素材。 */
  episodeCharacters(videoId: string) {
    const workspace = this.projects.workspace(videoId);
    return workspace.assets.filter((asset) => asset.type === 'character' && !asset.deletedAt);
  }

  private latestStage(videoId: string, stage: StageRevision['stage']) {
    return this.db
      .list<StageRevision>('stage', videoId)
      .filter((revision) => revision.stage === stage)
      .at(-1);
  }

  private video(videoId: string) {
    const video = this.db.require<Video>('video', videoId);
    assert(!video.deletedAt, 'NOT_FOUND', '视频已删除。');
    return video;
  }
}

/** 图片目标能接收的参考图张数：工作流按连续绑定的参考图槽位，API 模型按能力设置。 */
function referenceLimit(target: ReturnType<SettingsService['resolveImageGeneration']>) {
  if (target.source !== 'workflow') {
    const options = target.model.imageOptions;
    return options?.supportsReferences ? (options.maxReferences ?? 1) : 0;
  }
  let slots = 0;
  while (
    slots < target.workflow.maxReferences &&
    acceptsReferenceSlot(target.workflow, slots, slots + 1)
  )
    slots += 1;
  return slots;
}

/** 一种语言的回复：首个非空行是标题，其余是简介；两者都要有。 */
function parsePublishText(text: string): PublishText | undefined {
  const lines = text.split(/\r?\n/);
  const titleIndex = lines.findIndex((line) => line.trim());
  if (titleIndex < 0) return undefined;
  const title = lines[titleIndex].trim();
  const description = lines
    .slice(titleIndex + 1)
    .join('\n')
    .trim();
  return description ? { title, description } : undefined;
}

/**
 * 简介回复：按 “=== 语言代码 ===” 行分段；只请求一种语言且没有分段标记时整段算这种语言。
 * 先去掉模型可能加的代码块。返回解析成功的语言，缺哪种由调用方判断。
 */
function parseDescriptionReply(text: string, languages: string[]) {
  const body = text
    .trim()
    .replace(/^```[\w-]*\s*\n/, '')
    .replace(/\n?```$/, '');
  const result: Record<string, PublishText> = {};
  const marker = /^\s*===\s*([\w-]+)\s*===\s*$/gm;
  const markers = [...body.matchAll(marker)];
  if (!markers.length) {
    const single = parsePublishText(body);
    if (single && languages.length === 1) result[languages[0]] = single;
    return result;
  }
  markers.forEach((match, index) => {
    const code = match[1];
    if (!languages.includes(code)) return;
    const start = match.index! + match[0].length;
    const end = markers[index + 1]?.index ?? body.length;
    const parsed = parsePublishText(body.slice(start, end));
    if (parsed) result[code] = parsed;
  });
  return result;
}

/** 交给模型的模板摘要：只要固定文字和画面风格，样式细节与模型无关。 */
/** 每集都有的固定文字：模板有元素时取系列文字元素，否则取旧版字段。 */
export function seriesFixedTexts(template: CoverTemplate): string[] {
  const texts = template.elements
    ? template.elements.flatMap((element) => (element.kind === 'text' ? [element.text] : []))
    : [template.brandText, template.subtitleText, template.badgeText];
  return texts.map((text) => (text ?? '').replace(/\n/g, ' ').trim()).filter(Boolean);
}

function coverTemplateJson(template: CoverTemplate, layout?: CoverLayoutId) {
  return JSON.stringify({
    fixedTexts: seriesFixedTexts(template),
    imageStyle: template.imageStyle,
    ...(layout ? { currentLayout: { id: layout, ...COVER_LAYOUTS[layout] } } : {}),
  });
}

const EXTENSION_FORMATS: Record<string, 'png' | 'jpeg' | 'webp'> = {
  '.png': 'png',
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.webp': 'webp',
};

/** 按文件头判断格式：PNG 89 50 4E 47、JPEG FF D8 FF、WebP RIFF....WEBP。 */
function imageFormat(data: Buffer): 'png' | 'jpeg' | 'webp' | undefined {
  if (data.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP')
    return 'webp';
  return undefined;
}

/** 从文件头读宽高比；读不出时返回 undefined。 */
function imageAspect(data: Buffer, format: 'png' | 'jpeg' | 'webp'): number | undefined {
  const ratio = (width: number, height: number) =>
    width > 0 && height > 0 ? width / height : undefined;
  if (format === 'png' && data.length >= 24)
    return ratio(data.readUInt32BE(16), data.readUInt32BE(20));
  if (format === 'webp' && data.length >= 30) {
    const chunk = data.toString('ascii', 12, 16);
    if (chunk === 'VP8 ')
      return ratio(data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff);
    if (chunk === 'VP8L') {
      const bits = data.readUInt32LE(21);
      return ratio((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    if (chunk === 'VP8X') return ratio(data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1);
    return undefined;
  }
  if (format === 'jpeg') {
    // 逐个跳过 JPEG 段，找到 SOF（C0–CF，除 C4、C8、CC）读取高宽。
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) return undefined;
      const marker = data[offset + 1];
      const length = data.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return ratio(data.readUInt16BE(offset + 7), data.readUInt16BE(offset + 5));
      offset += 2 + length;
    }
  }
  return undefined;
}
