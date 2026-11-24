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
import { resolveApiImageSize } from '../../shared/image-generation';
import {
  COVER_SIZE,
  COVER_LAYOUTS,
  coverImagePrompt,
  defaultCoverTemplate,
  emptyVideoCover,
  normalizeHeadline,
  setCoverScene,
  coverTemplateInputSchema,
  coverPublishTexts,
  MAIN_PUBLISH_LANGUAGE,
  PUBLISH_LANGUAGES,
  publishLanguageLabel,
  videoCoverInputSchema,
  type CoverElement,
  type CoverLayoutId,
  type CoverElementPatch,
  type CoverTemplate,
  type PublishText,
  type VideoCover,
} from '../../shared/cover';
import {
  assert,
  type Asset,
  type AssetRef,
  type AssetVersion,
  type Job,
  type MediaFile,
  type Project,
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
    this.assertImageFiles(input.cover.elements ?? [], Object.values(input.cover.overrides ?? {}));
    const current = video.cover;
    return this.writeCover(video, input.expectedRevision, {
      ...input.cover,
      assetId: current?.assetId,
      backgroundVersionId: current?.backgroundVersionId,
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
    const cover: VideoCover = {
      ...setCoverScene(input, input.scene),
      headline: normalizeHeadline(input.headline),
      headlines: input.headlines.map(normalizeHeadline),
    };
    return this.db.put('video', video.id, { ...video, cover }, expectedRevision).data;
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
   * 生成封面底图：确保有承载版本的 frame 素材，按模板风格、画面描述和布局写好提示词，
   * 带上出场角色的图片作参考，固定 1920×1080 出图，与视频画幅无关。
   */
  generateImage(input: { videoId: string; expectedRevision: number }): Job {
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
      assert(cover.scene.trim(), 'EMPTY_PROMPT', '请先填写封面画面描述。');
      const old = cover.assetId ? this.db.get<Asset>('asset', cover.assetId)?.data : undefined;
      const asset = this.db.put(
        'asset',
        old?.id ?? randomUUID(),
        {
          ...old,
          projectId: project.id,
          videoId: video.id,
          type: 'frame' as const,
          name: `${video.title} · 封面`,
          description: cover.scene,
          prompt: coverImagePrompt(template, cover),
        },
        old?.revision ?? 0,
        project.id,
      ).data as Asset;
      if (!old)
        this.db.put(
          'video',
          video.id,
          { ...video, cover: { ...cover, assetId: asset.id } },
          video.revision,
        );
      const target = this.settings.resolveImageGeneration(project);
      const references = this.characterReferences(video.id, cover.characterNames).slice(
        0,
        referenceLimit(target),
      );
      return this.jobs.generateAsset({
        assetId: asset.id,
        videoId: video.id,
        references,
        parameters: {
          width: COVER_SIZE.width,
          height: COVER_SIZE.height,
          aspectRatio: '16:9',
          coverVideoId: video.id,
          // API 模型可能在生图设置里固定了竖版尺寸；封面始终取模型支持的最接近 16:9 的尺寸。
          ...(target.source === 'workflow'
            ? {}
            : { size: resolveApiImageSize(target.model, COVER_SIZE) }),
        },
      });
    });
  }

  /** 选一个生成结果作为底图；只能选本封面素材的版本。 */
  pickBackground(input: { videoId: string; expectedRevision: number; versionId: string }): Video {
    const cover = this.get({ videoId: input.videoId });
    const version = this.db.get<AssetVersion>('asset_version', input.versionId)?.data;
    assert(
      !!version && !!cover.assetId && version.assetId === cover.assetId,
      'INVALID_IMAGE_VERSION',
      '只能选择本集封面生成的图片。',
    );
    return this.writeCover(this.video(input.videoId), input.expectedRevision, {
      ...cover,
      backgroundVersionId: version.id,
    });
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

  /** 采用封面：项目列表里这一集改用这张图。之后改模板不会改动这个文件。 */
  adopt(input: { videoId: string; expectedRevision: number; fileId: string }): Video {
    this.db.require('file', input.fileId);
    const cover = this.get({ videoId: input.videoId });
    return this.writeCover(this.video(input.videoId), input.expectedRevision, {
      ...cover,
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
