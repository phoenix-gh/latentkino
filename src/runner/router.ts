import { compactDefinitions, type NodeDefinitions } from '../features/workflows/canvas-conversion';
import { supportsModelCapability } from '../shared/model-capabilities';
import { resolveComfyServiceId } from '../shared/comfy-service-selection';
import { colabScriptActions, type ColabScriptAction } from '../shared/colab-scripts';
import { StylePresetService } from '../features/styles/service';
import { ImageCreationService } from '../features/assets/image-service';
import { VoiceAssetService } from '../features/assets/voice-service';
import { CloudService } from '../features/cloud/service';
import { ColabService } from '../features/cloud/colab-service';
import {
  applyWorkflowExternalDependencies,
  fetchWebSources,
  fetchWebWorkflowBySlug,
  fetchWebWorkflows,
  importWebSources,
} from '../features/comfy/web-hub';
import type { ColabSpec } from '../shared/colab-runtime';
import { RunningHubService } from '../features/cloud/runninghub-service';
import { inspectWorkflow, type WorkflowInspection } from '../features/workflows/inspection';
import { StudioError } from '../shared/domain';
import { StoryboardService } from '../features/storyboard/service';
import { CoverService } from '../features/cover/service';
import { KeyframeService } from '../features/storyboard/keyframe-service';
import { StoryboardContinuation } from '../features/storyboard/continuation';
import { ConsoleLlmLogger } from '../features/logs/console';
import { EditingService } from '../features/editing/service';
import { SubtitleModelService } from '../features/editing/subtitle-model';
import { PromptTemplateService } from '../features/prompts/service';
import { AssetTemplateService } from '../features/prompts/asset-template-service';
import { AssetCompositionService } from '../features/assets/compositions';
import { PromptFragmentService } from '../features/prompts/fragment-service';
import { CreativeSchemeService } from '../features/prompts/creative-scheme-service';
import { PromptOverrideService } from '../features/prompts/overrides';
import {
  schemeName,
  schemeOptions,
  templateCatalog,
  videoSchemeId,
  videoTemplatePath,
} from '../features/prompts/scheme-templates';
import type { ProductionMode, ProjectProductionMode } from '../shared/production-flows';
import { FrameService } from '../features/media/frame-service';
import { ContinuousService } from '../features/continuous/service';
import { ContinuousAuthoringService } from '../features/continuous/authoring';
import { assertContinuationSource } from '../features/continuous/dependencies';
import { WorkflowAutoBinder } from '../features/workflows/auto-bind';
import { join } from 'node:path';
import { z } from 'zod';
import type { StudioDb } from '../storage/database';
import { ProjectService } from '../features/projects/service';
import { AssetService } from '../features/assets/service';
import { AssetDraftService } from '../features/assets/draft-service';
import { removeAssetVersion } from '../features/assets/version-removal';
import { SettingsService } from '../features/settings/service';
import { EncryptedSecretStore } from '../storage/secret-store';
import type { Project, Video, Segment, Asset, Provider, ComfyService } from '../shared/domain';
import { assert, type Workflow, type Stage, type Job } from '../shared/domain';
import { LlmClient } from '../features/authoring/llm-client';
import { promptAssetSummary } from '../features/prompts/context';
import { resolvePrompt } from '../features/prompts/prompt-resolver';
import { publishLanguageLabel } from '../shared/cover/publish';
import { AuthoringService } from '../features/authoring/service';
import { createTextProgress } from '../features/authoring/text-progress';
import { WorkflowService } from '../features/workflows/service';
import { deleteWorkflowConfiguration } from '../features/workflows/deletion';
import { ComfyClient } from '../features/jobs/comfy-client';
import { GenerationService } from '../features/jobs/service';
import { ImageApiConcurrencyTracker } from '../features/jobs/image-api-concurrency';
import { HistoryService } from '../features/history/service';
import { MediaService } from '../features/media/service';
import { CompositionService } from '../features/media/composition-service';
import { activeMediaToolCount, stopMediaTools } from '../features/media/process';
import { H3ToolService } from '../features/h3-tool/service';
import { ToolStoryboardService } from '../features/h3-tool/storyboard-service';
import { VideoRecordService } from '../features/video-records/service';
import { FavoritesService } from '../features/favorites/service';
import { StudioAccountService, type AccountWebPage } from '../features/account/service';
import { AgentToolboxService } from '../features/agent/toolbox-service';
import { AgentDraftService } from '../features/agent/draft-service';
import { AgentTemplateService } from '../features/agent/template-service';
import { AgentAssetService } from '../features/agent/asset-service';
import { AgentProjectService } from '../features/agent/project-service';
import { AgentScriptService } from '../features/agent/script-service';
import { AgentVideoCreationService } from '../features/agent/video-creation-service';
import { AgentEditingService } from '../features/agent/editing-service';
import { AgentPublishService } from '../features/agent/publish-service';
const id = (x: unknown) => z.string().uuid().parse(x);
export function createRouter(
  db: StudioDb,
  mediaRoot: string,
  key: Buffer,
  notify: (event: unknown) => void,
  // 应用数据目录（数据库所在目录），字幕识别模型下载到其中的 models 文件夹。
  dataDir = join(mediaRoot, '..'),
) {
  const projects = new ProjectService(db);
  const assets = new AssetService(db, mediaRoot);
  const secrets = new EncryptedSecretStore(db, key);
  const colab = new ColabService(db, secrets);
  const settings = new SettingsService(db, mediaRoot, secrets, () => colab.endpoint());
  const cloud = new CloudService(db, settings, secrets, notify);
  const runningHub = new RunningHubService(db, secrets, notify);
  const account = new StudioAccountService(db, secrets, notify);
  // 旧版的已移除配置不再作为回收站保留，已有任务仍使用各自的生成快照。
  db.transaction(() => {
    for (const workflow of db.list<Workflow>('workflow')) {
      if (workflow.enabled === false) {
        deleteWorkflowConfiguration(db, workflow.id, workflow.revision);
      }
    }
  });
  if (!db.get('preference', 'initial-services')) {
    if (!settings.list().services.length)
      settings.saveComfyService({
        name: '本机 ComfyUI',
        baseUrl: 'http://127.0.0.1:8188',
        headers: [],
        enabled: true,
      });
    db.put('preference', 'initial-services', { configured: true });
  }
  assets.media.root = settings.list().mediaRoot;
  const promptOverrides = new PromptOverrideService(db);
  const creativeSchemes = new CreativeSchemeService(db);
  const assetDrafts = new AssetDraftService(db);
  const voiceAssets = new VoiceAssetService(db, assets);
  const assetTemplates = new AssetTemplateService(db);
  const assetCompositions = new AssetCompositionService(db);
  const promptFragments = new PromptFragmentService(db);
  const frames = new FrameService(db, assets),
    continuous = new ContinuousService(db, projects, frames);
  const logs = new ConsoleLlmLogger((entry) => notify({ type: 'console.llm', entry }));
  const llm = new LlmClient(logs);
  const promptTemplates = new PromptTemplateService(db);
  const authoring = new AuthoringService(db, projects, settings, llm, promptTemplates);
  const workflows = new WorkflowService(db);
  // 图片 API 并发槽位由任务队列和独立图片创作共享，按「提供商 + 模型」各自限流。
  const imageApiConcurrency = new ImageApiConcurrencyTracker();
  const jobs = new GenerationService(
    db,
    projects,
    assets,
    settings,
    notify,
    cloud,
    logs,
    runningHub,
    colab,
    imageApiConcurrency,
  );
  const history = new HistoryService(db, projects, continuous);
  const media = new MediaService(db, assets.media);
  const compositions = new CompositionService(db, projects, assets.media, notify);
  cloud.setTaskPauser((ids) => jobs.pauseForShutdown(ids));
  const continuousAuthoring = new ContinuousAuthoringService(
    db,
    projects,
    settings,
    llm,
    assets,
    (s) => assertContinuationSource(db, s),
  );
  const storyboard = new StoryboardService(db, projects, assets, settings, llm, jobs),
    keyframes = new KeyframeService(db, storyboard, assets, frames),
    storyboardContinuation = new StoryboardContinuation(db, projects, assets);
  const covers = new CoverService(db, projects, assets, settings, llm, jobs);
  const subtitleModel = new SubtitleModelService(db, join(dataDir, 'models'), notify, {
    // API 识别用 LLM 提供商里标为“语音识别”的模型，凭据按提供商解析。
    resolveSpeechModel: (ref) => {
      const provider = settings.resolveProvider(ref.providerId);
      const model = provider.models.find(
        (item) =>
          item.id === ref.modelId && supportsModelCapability(item, 'speech') && item.model.trim(),
      );
      assert(model, 'SPEECH_MODEL_UNAVAILABLE', '所选语音识别模型不可用，请在设置中重新选择。');
      return { provider, model };
    },
    logs,
  });
  const editing = new EditingService(db, projects, assets.media, notify, {
    recognizer: (onPrepare) => subtitleModel.recognizer(onPrepare),
    paddingMs: () => subtitleModel.status().paddingMs,
    translator: (project, videoId, language) => {
      const { provider, model } = settings.resolveModel(project.defaultModelRef);
      const characters = projects
        .workspace(videoId)
        .assets.filter((asset) => asset.type === 'character' && !asset.deletedAt)
        .map(promptAssetSummary);
      return (lines) => {
        const request = resolvePrompt(db, {
          operation: 'subtitleTranslation',
          videoId,
          values: {
            target_language: `${publishLanguageLabel(language)}（${language}）`,
            episode_characters: JSON.stringify(characters),
            subtitle_lines: JSON.stringify(lines),
          },
        });
        return llm.generate(provider, model, request.messages, {
          projectId: project.id,
          videoId,
          stage: request.template.label,
          template: request.template,
        });
      };
    },
  });
  const images = new ImageCreationService(
    db,
    assets,
    settings,
    jobs,
    notify,
    logs,
    imageApiConcurrency,
  );
  const h3Tool = new H3ToolService(db, assets.media, settings, jobs, llm, notify);
  const favorites = new FavoritesService(db, assets.media);
  const toolStoryboard = new ToolStoryboardService(db, assets.media, settings, llm, h3Tool);
  const styles = new StylePresetService(db);
  const videoRecords = new VideoRecordService(db);
  const agentToolbox = new AgentToolboxService(db, settings, h3Tool);
  const agentDrafts = new AgentDraftService(db, notify);
  const agentTemplates = new AgentTemplateService(db, promptOverrides, creativeSchemes);
  const agentAssets = new AgentAssetService(db, projects, assets, assetDrafts, notify, voiceAssets);
  const agentProjects = new AgentProjectService(db, projects, notify);
  const agentScripts = new AgentScriptService(db, projects, authoring, notify);
  const agentVideoCreation = new AgentVideoCreationService(
    db,
    projects,
    storyboard,
    settings,
    authoring,
    storyboardContinuation,
    jobs,
    notify,
    history,
  );
  const agentEditing = new AgentEditingService(db, projects, editing);
  const agentPublish = new AgentPublishService(db, projects, covers, notify);
  const routes = {
    /** 外部 agent（MCP）使用的接口；主进程的 MCP 服务转发到这里，界面只取用推送的草稿。 */
    agent: {
      toolboxCapabilities: () => agentToolbox.capabilities(),
      toolboxPromptGuide: (input: Parameters<AgentToolboxService['promptGuide']>[0]) =>
        agentToolbox.promptGuide(input),
      toolboxHistory: (input: Parameters<AgentToolboxService['history']>[0]) =>
        agentToolbox.history(input),
      toolboxGenerateMusic: (input: unknown) => agentToolbox.generateMusic(input),
      toolboxManageMusicHistory: (input: unknown) =>
        media.withExclusiveAccess(() => agentToolbox.manageMusicHistory(input)),
      applyToolboxDraft: (input: unknown) => agentDrafts.apply(input),
      takeToolboxDraft: (input: Parameters<AgentDraftService['take']>[0]) =>
        agentDrafts.take(input),
      listSchemes: () => agentTemplates.listSchemes(),
      getScheme: (input: Parameters<AgentTemplateService['getScheme']>[0]) =>
        agentTemplates.getScheme(input),
      getTemplate: (input: Parameters<AgentTemplateService['getTemplate']>[0]) =>
        agentTemplates.getTemplate(input),
      saveTemplate: (input: Parameters<AgentTemplateService['saveTemplate']>[0]) =>
        agentTemplates.saveTemplate(input),
      previewTemplate: (input: Parameters<AgentTemplateService['previewTemplate']>[0]) =>
        agentTemplates.previewTemplate(input),
      createScheme: (input: Parameters<AgentTemplateService['createScheme']>[0]) =>
        agentTemplates.createScheme(input),
      updateSchemeInfo: (input: Parameters<AgentTemplateService['updateSchemeInfo']>[0]) =>
        agentTemplates.updateSchemeInfo(input),
      listProjects: () => agentAssets.listProjects(),
      getProject: (input: unknown) => agentProjects.getProject(input),
      createProject: (input: unknown) => agentProjects.createProject(input),
      updateProject: (input: unknown) => agentProjects.updateProject(input),
      deleteProject: (input: unknown) => agentProjects.deleteProject(input),
      listVideos: (input: Parameters<AgentAssetService['listVideos']>[0]) =>
        agentAssets.listVideos(input),
      createVideo: (input: unknown) => agentProjects.createVideo(input),
      updateVideo: (input: unknown) => agentProjects.updateVideo(input),
      deleteVideo: (input: unknown) => agentProjects.deleteVideo(input),
      getVideoContext: (input: Parameters<AgentAssetService['getVideoContext']>[0]) =>
        agentAssets.getVideoContext(input),
      listAssets: (input: Parameters<AgentAssetService['listAssets']>[0]) =>
        agentAssets.listAssets(input),
      getAsset: (input: Parameters<AgentAssetService['getAsset']>[0]) =>
        agentAssets.getAsset(input),
      listAssetCompositions: (input: Parameters<AgentAssetService['listCompositions']>[0]) =>
        agentAssets.listCompositions(input),
      createAsset: (input: unknown) => agentAssets.createAsset(input),
      saveAssetDraft: (input: unknown) => agentAssets.saveAssetDraft(input),
      updateCharacterProfile: (input: unknown) => agentAssets.updateCharacterProfile(input),
      shareAsset: (input: unknown) => agentAssets.shareAsset(input),
      importAssetImage: (input: unknown) => agentAssets.importAssetImage(input),
      importAssetAudio: (input: unknown) => agentAssets.importAssetAudio(input),
      adoptAssetVersion: (input: unknown) => agentAssets.adoptAssetVersion(input),
      generateVideoScript: (input: unknown) => agentScripts.generateVideoScript(input),
      getScriptGenerationStatus: (input: unknown) => agentScripts.getScriptGenerationStatus(input),
      saveVideoScript: (input: unknown) => agentScripts.saveVideoScript(input),
      getVideoStoryboard: (input: unknown) => agentVideoCreation.getBoard(input),
      saveStoryboardShot: (input: unknown) => agentVideoCreation.saveShot(input),
      saveSegmentVideoPrompt: (input: unknown) => agentVideoCreation.savePrompt(input),
      submitSegmentVideo: (input: unknown) => agentVideoCreation.submit(input),
      getSegmentVideoJob: (input: unknown) => agentVideoCreation.getJob(input),
      adoptSegmentVideo: (input: unknown) => agentVideoCreation.adoptResult(input),
      getEditTimeline: (input: unknown) => agentEditing.getTimeline(input),
      importEditMedia: (input: unknown) => agentEditing.importMedia(input),
      manageEditAudio: (input: unknown) =>
        media.withExclusiveAccess(() => agentEditing.manageAudio(input)),
      generateSubtitles: (input: unknown) => agentEditing.generateSubtitles(input),
      renderVideo: (input: unknown) => agentEditing.renderVideo(input),
      cancelRender: (input: unknown) => agentEditing.cancelRender(input),
      exportSubtitles: (input: unknown) => agentEditing.exportSubtitles(input),
      updateEditSettings: (input: unknown) => agentEditing.updateSettings(input),
      manageEditVariants: (input: unknown) => agentEditing.manageVariants(input),
      prepareEditGraphic: (input: unknown) => agentEditing.prepareGraphic(input),
      saveEditGraphic: (input: unknown) => agentEditing.saveGraphic(input),
      removeEditGraphic: (input: unknown) => agentEditing.removeGraphic(input),
      prepareEditTransition: (input: unknown) => agentEditing.prepareTransition(input),
      setEditTransition: (input: unknown) => agentEditing.setTransition(input),
      getPublishPackage: (input: unknown) => agentPublish.getPackage(input),
      designPlatformCover: (input: unknown) => agentPublish.designCover(input),
      generateCoverImage: (input: unknown) => agentPublish.generateCoverImage(input),
      adoptCover: (input: unknown) => agentPublish.adoptCover(input),
      writePublishTexts: (input: unknown) => agentPublish.writeTexts(input),
    },
    favorites: {
      list: () => favorites.list(),
      find: (input: Parameters<FavoritesService['find']>[0]) => favorites.find(input),
      add: (input: Parameters<FavoritesService['add']>[0]) => favorites.add(input),
      remove: (input: Parameters<FavoritesService['remove']>[0]) => favorites.remove(input),
    },
    videoRecords: {
      remove: (input: Parameters<VideoRecordService['remove']>[0]) =>
        media.withExclusiveAccess(async () => {
          const result = await videoRecords.remove(input);
          notify({ type: 'job.updated', payload: { recordId: result.recordId } });
          return result;
        }),
      list: () => videoRecords.list(),
      open: (input: Parameters<VideoRecordService['open']>[0]) => videoRecords.open(input),
      save: (input: Parameters<VideoRecordService['save']>[0]) => videoRecords.save(input),
      checkpoint: (input: Parameters<VideoRecordService['checkpoint']>[0]) =>
        videoRecords.checkpoint(input),
      leave: (input: Parameters<VideoRecordService['leave']>[0]) => videoRecords.leave(input),
      prepare: (input: Parameters<VideoRecordService['prepare']>[0]) => videoRecords.prepare(input),
      status: (input: Parameters<VideoRecordService['status']>[0]) => videoRecords.status(input),
    },
    h3Tool: {
      writeBoardPrompt: (input: Parameters<ToolStoryboardService['writePrompt']>[0]) =>
        toolStoryboard.writePrompt(input),
      generateBoardImage: (input: Parameters<ToolStoryboardService['generateImage']>[0]) =>
        toolStoryboard.generateImage(input),
      captureBoardFrame: (input: Parameters<ToolStoryboardService['captureFrame']>[0]) =>
        toolStoryboard.captureFrame(input),
      rewriteShots: (input: Parameters<H3ToolService['rewriteShots']>[0]) =>
        h3Tool.rewriteShots(input),
      list: (input: Parameters<H3ToolService['list']>[0]) => h3Tool.list(input),
      generateSpeech: (input: Parameters<H3ToolService['generateSpeech']>[0]) =>
        h3Tool.generateSpeech(input),
      generateMusic: (input: Parameters<H3ToolService['generateMusic']>[0]) =>
        h3Tool.generateMusic(input),
      rename: (input: Parameters<H3ToolService['rename']>[0]) => h3Tool.rename(input),
      remove: (input: Parameters<H3ToolService['remove']>[0]) =>
        media.withExclusiveAccess(() => h3Tool.remove(input)),
      create: (input: Parameters<H3ToolService['create']>[0]) => h3Tool.create(input),
      cancelSubmission: (input: Parameters<H3ToolService['cancelSubmission']>[0]) =>
        h3Tool.cancelSubmission(input),
      importMedia: (input: Parameters<H3ToolService['importMedia']>[0]) =>
        h3Tool.importMedia(input),
      importHistoryImage: (input: Parameters<H3ToolService['importHistoryImage']>[0]) =>
        media.withExclusiveAccess(() => h3Tool.importHistoryImage(input)),
      importFavorites: (input: Parameters<H3ToolService['importFavorites']>[0]) =>
        media.withExclusiveAccess(() => h3Tool.importFavorites(input)),
      generateImage: (input: Parameters<H3ToolService['generateImage']>[0]) =>
        h3Tool.generateImage(input),
    },
    assetTemplates: {
      options: (input: Parameters<AssetTemplateService['options']>[0]) =>
        assetTemplates.options(input),
      history: (input: Parameters<AssetTemplateService['history']>[0]) =>
        assetTemplates.history(input),
      compositionChoices: (input: Parameters<AssetTemplateService['compositionChoices']>[0]) =>
        assetTemplates.compositionChoices({
          projectId: input.projectId,
          assetId: input.assetId,
          videoId: input.videoId,
          assetType: input.assetType,
        }),
    },
    assetCompositions: {
      list: (input: Parameters<AssetCompositionService['list']>[0]) =>
        assetCompositions.list({ assetType: input.assetType }),
      save: (input: Parameters<AssetCompositionService['save']>[0]) =>
        assetCompositions.save({
          id: input.id,
          assetType: input.assetType,
          name: input.name,
          text: input.text,
          expectedRevision: input.expectedRevision,
        }),
      usage: (input: Parameters<AssetCompositionService['usage']>[0]) =>
        assetCompositions.usage({ id: input.id }),
      remove: (input: Parameters<AssetCompositionService['remove']>[0]) =>
        assetCompositions.remove({ id: input.id, expectedRevision: input.expectedRevision }),
    },
    promptFragments: {
      list: (input?: Parameters<PromptFragmentService['list']>[0]) => promptFragments.list(input),
      save: (input: Parameters<PromptFragmentService['save']>[0]) => promptFragments.save(input),
      remove: (input: Parameters<PromptFragmentService['remove']>[0]) =>
        promptFragments.remove(input),
    },
    styles: {
      list: () => styles.list(),
      save: (input: Parameters<StylePresetService['save']>[0]) => styles.save(input),
      remove: (input: Parameters<StylePresetService['remove']>[0]) => styles.remove(input),
    },
    images: {
      retryDownload: (input: { creationId: string }) => images.retryDownload(id(input.creationId)),
      list: (input: { projectId: string }) => images.list(id(input.projectId)),
      create: (input: Parameters<ImageCreationService['create']>[0]) => images.create(input),
      save: (input: Parameters<ImageCreationService['save']>[0]) => images.save(input),
      upload: async (input: Parameters<ImageCreationService['upload']>[0]) => {
        const versions = await images.upload(input);
        if (versions.length) notify({ type: 'asset.updated', entityId: versions[0].assetId });
        return versions;
      },
      uploadReferences: (input: Parameters<ImageCreationService['uploadReferences']>[0]) =>
        images.uploadReferences(input),
    },
    cloud: {
      colabState: () => colab.state(),
      colabConnect: (input?: unknown) => colab.connectAndPrepareWorkspace(input),
      colabPickDrive: (input?: unknown) => colab.pick(input),
      colabCancelPlugin: (input: { id: string }) =>
        colab.cancelPlugin(z.string().uuid().parse(input.id)),
      colabLibrary: (input: Parameters<ColabService['changeLibrary']>[0]) =>
        colab.changeLibrary(input),
      colabWorkflow: (
        input:
          | { action: ColabScriptAction | 'tunnel' }
          | { action: 'setTunnelPort'; port: number | null }
          | { action: 'setPricing'; hourlyCredits: number | null },
      ) =>
        input.action === 'setTunnelPort'
          ? colab.setTunnelPort(input.port)
          : input.action === 'setPricing'
            ? colab.setHourlyCredits(input.hourlyCredits)
            : colab.workflow(z.enum([...colabScriptActions, 'tunnel']).parse(input.action)),
      colabOpenLocal: () => ({ url: colab.state().localUrl }),
      colabSelect: (input: ColabSpec) => colab.select(input),
      colabSpecs: () => colab.specs(),
      colabStart: () => colab.update('start'),
      colabStartRetry: () => colab.startBootRetry(),
      colabCancelRetry: () => colab.cancelBootRetry(),
      colabStop: () => colab.update('stop'),
      colabRefresh: () => colab.update('refresh'),
      updateConnection: (input: Parameters<CloudService['updateConnection']>[0]) =>
        cloud.updateConnection(input),
      list: () => cloud.list(),
      lookupAccountName: (input: Parameters<CloudService['lookupAccountName']>[0]) =>
        cloud.lookupAccountName(input),
      savePlatformSettings: (input: Parameters<CloudService['savePlatformSettings']>[0]) =>
        cloud.savePlatformSettings(input),
      instances: (input: { accountId: string }) => cloud.instances(input.accountId),
      connect: (input: Parameters<CloudService['connect']>[0]) => cloud.connect(input),
      refresh: (input: { serviceId: string }) => cloud.refresh(input.serviceId),
      advancedBoot: (input: { serviceId: string }) => cloud.advancedBoot(input.serviceId),
      cancelBoot: (input: { serviceId: string }) => cloud.cancelBoot(input.serviceId),
      boot: (input: { serviceId: string }) => cloud.boot(input.serviceId),
      shutdown: (input: { serviceId: string; release: boolean; cancelTasks?: boolean }) =>
        cloud.shutdown(input.serviceId, input.release, input.cancelTasks),
      scheduleShutdown: (input: { serviceId: string; enabled: boolean }) =>
        cloud.scheduleShutdown(input.serviceId, input.enabled),
      setAutoShutdown: (input: { serviceId: string; enabled: boolean }) =>
        cloud.setAutoShutdown(input.serviceId, input.enabled),
      acknowledge: (input: { serviceId: string }) => cloud.acknowledge(input.serviceId),
      exitNotice: () => cloud.exitNotice(),
      xiangongState: (input: { serviceId: string }) => cloud.comfyState(input.serviceId),
      xiangongInspect: (input: { serviceId: string }) => cloud.inspectComfy(input.serviceId),
      xiangongLibrary: (input: {
        serviceId: string;
        change: Parameters<CloudService['changeComfyLibrary']>[1];
      }) => cloud.changeComfyLibrary(input.serviceId, input.change),
      xiangongCancelPlugin: (input: { serviceId: string; id: string }) =>
        cloud.cancelComfyPlugin(input.serviceId, z.string().uuid().parse(input.id)),
      xiangongRestartComfy: (input: { serviceId: string }) => cloud.restartComfy(input.serviceId),
      runningHubSettings: () => runningHub.get() ?? null,
      saveRunningHub: (input: Parameters<RunningHubService['save']>[0]) => runningHub.save(input),
      runningHubStatus: () => runningHub.status(),
      runningHubWorkflow: (input: { workflowId: string }) =>
        runningHub.fetchWorkflow(input.workflowId),
      openComfy: (input: { serviceId: string }) => ({
        url: settings.resolveComfy(input.serviceId).baseUrl,
      }),
    },
    covers: {
      getTemplate: (input: Parameters<CoverService['getTemplate']>[0]) => covers.getTemplate(input),
      saveTemplate: (input: Parameters<CoverService['saveTemplate']>[0]) =>
        covers.saveTemplate(input),
      get: (input: Parameters<CoverService['get']>[0]) => covers.get(input),
      save: (input: Parameters<CoverService['save']>[0]) => covers.save(input),
      writeBrief: (input: Parameters<CoverService['writeBrief']>[0]) => covers.writeBrief(input),
      designPlatform: (input: Parameters<CoverService['designPlatform']>[0]) =>
        covers.designPlatform(input),
      importImage: (input: Parameters<CoverService['importImage']>[0]) => covers.importImage(input),
      assetImage: (input: Parameters<CoverService['assetImage']>[0]) => covers.assetImage(input),
      writeDescription: (input: Parameters<CoverService['writeDescription']>[0]) =>
        covers.writeDescription(input),
      translateDescription: (input: Parameters<CoverService['translateDescription']>[0]) =>
        covers.translateDescription(input),
      analyzeStyle: (input: Parameters<CoverService['analyzeStyle']>[0]) =>
        covers.analyzeStyle(input),
      generateImage: (input: Parameters<CoverService['generateImage']>[0]) =>
        covers.generateImage(input),
      importBackground: (input: Parameters<CoverService['importBackground']>[0]) =>
        covers.importBackground(input),
      pickBackground: (input: Parameters<CoverService['pickBackground']>[0]) =>
        covers.pickBackground(input),
      removeVersion: (input: Parameters<CoverService['removeVersion']>[0]) =>
        media.withExclusiveAccess(() => covers.removeVersion(input)),
      saveRender: (input: Parameters<CoverService['saveRender']>[0]) => covers.saveRender(input),
      adopt: (input: Parameters<CoverService['adopt']>[0]) => covers.adopt(input),
      importFont: (input: Parameters<CoverService['importFont']>[0]) => covers.importFont(input),
      importSample: (input: Parameters<CoverService['importSample']>[0]) =>
        covers.importSample(input),
    },
    storyboard: {
      clearAdoption: (input: Parameters<StoryboardService['clearAdoption']>[0]) =>
        storyboard.clearAdoption(input),
      get: (input: Parameters<StoryboardService['get']>[0]) => storyboard.get(input),
      save: (input: Parameters<StoryboardService['save']>[0]) => storyboard.save(input),
      copyTargets: (input: Parameters<StoryboardService['copyTargets']>[0]) =>
        storyboard.copyTargets(input),
      copyShot: (input: Parameters<StoryboardService['copyShot']>[0]) => storyboard.copyShot(input),
      imageAsset: (input: Parameters<StoryboardService['imageAsset']>[0]) =>
        storyboard.imageAsset(input),
      generatePrompt: (
        input: Parameters<StoryboardService['generatePrompt']>[0] & { requestId?: string },
      ) =>
        llm.withCancellation(input.requestId, () =>
          storyboard.generatePrompt({
            videoId: input.videoId,
            shotId: input.shotId,
            expectedRevision: input.expectedRevision,
          }),
        ),
      generateImage: (input: Parameters<StoryboardService['generateImage']>[0]) =>
        storyboard.generateImage(input),
      adopt: (input: Parameters<StoryboardService['adopt']>[0]) => storyboard.adopt(input),
      addKeyframe: (input: Parameters<KeyframeService['addKeyframe']>[0]) =>
        keyframes.addKeyframe(input),
      removeKeyframe: (input: Parameters<KeyframeService['removeKeyframe']>[0]) =>
        keyframes.removeKeyframe(input),
      setFirstFrame: (input: Parameters<KeyframeService['setFirstFrame']>[0]) =>
        keyframes.setFirstFrame(input),
      generateKeyframePrompt: (
        input: Parameters<KeyframeService['generateKeyframePrompt']>[0] & { requestId?: string },
      ) =>
        llm.withCancellation(input.requestId, () =>
          keyframes.generateKeyframePrompt({
            videoId: input.videoId,
            shotId: input.shotId,
            beatId: input.beatId,
            expectedRevision: input.expectedRevision,
          }),
        ),
      generateKeyframeImage: (input: Parameters<KeyframeService['generateKeyframeImage']>[0]) =>
        keyframes.generateKeyframeImage(input),
      pickKeyframeVersion: (input: Parameters<KeyframeService['pickKeyframeVersion']>[0]) =>
        keyframes.pickKeyframeVersion(input),
      captureKeyframe: (input: Parameters<KeyframeService['captureKeyframe']>[0]) =>
        keyframes.captureKeyframe(input),
      adoptKeyframe: (input: Parameters<KeyframeService['adoptKeyframe']>[0]) =>
        keyframes.adoptKeyframe(input),
      clearKeyframeAdoption: (input: Parameters<KeyframeService['clearKeyframeAdoption']>[0]) =>
        keyframes.clearKeyframeAdoption(input),
      ensureTail: (input: { videoId: string; segmentId: string }) =>
        storyboardContinuation.ensure(input),
    },
    editing: {
      waveform: (input: { sourceId: string }) => editing.waveform(input),
      transitionSounds: () => editing.transitionSounds(),
      maskImage: (input: Parameters<EditingService['maskImage']>[0]) => editing.maskImage(input),
      get: (input: { videoId: string }) => editing.get(id(input.videoId)),
      wechatPublishInfo: (input: { videoId: string }) =>
        editing.wechatPublishInfo(id(input.videoId)),
      bilibiliPublishInfo: (input: { videoId: string }) =>
        editing.bilibiliPublishInfo(id(input.videoId)),
      youtubePublishInfo: (input: { videoId: string }) =>
        editing.youtubePublishInfo(id(input.videoId)),
      douyinPublishInfo: (input: { videoId: string }) =>
        editing.douyinPublishInfo(id(input.videoId)),
      save: (input: Parameters<EditingService['save']>[0]) => editing.save(input),
      import: (input: Parameters<EditingService['import']>[0]) => editing.import(input),
      renameSource: (input: Parameters<EditingService['renameSource']>[0]) =>
        editing.renameSource({
          videoId: id(input.videoId),
          sourceId: id(input.sourceId),
          title: input.title,
        }),
      removeSource: (input: { videoId: string; sourceId: string }) =>
        media.withExclusiveAccess(() =>
          editing.removeSource({
            videoId: id(input.videoId),
            sourceId: id(input.sourceId),
          }),
        ),
      useSharedAudio: (input: Parameters<EditingService['useSharedAudio']>[0]) =>
        editing.useSharedAudio({
          videoId: id(input.videoId),
          assetId: id(input.assetId),
          versionId: input.versionId === undefined ? undefined : id(input.versionId),
        }),
      setInLibrary: (input: Parameters<EditingService['setInLibrary']>[0]) =>
        editing.setInLibrary({ ...input, videoId: id(input.videoId) }),
      render: (input: Parameters<EditingService['render']>[0]) => editing.render(input),
      exportSubtitles: (input: Parameters<EditingService['exportSubtitles']>[0]) =>
        editing.exportSubtitles({ ...input, videoId: id(input.videoId) }),
      cancelRender: (input: { videoId: string; outputId: string }) =>
        editing.cancelRender({ videoId: id(input.videoId), outputId: id(input.outputId) }),
      scriptGraphicAssets: (input: { videoId: string }) =>
        editing.scriptGraphicAssets({ videoId: id(input.videoId) }),
      shareGraphicAsset: (input: Parameters<EditingService['shareGraphicAsset']>[0]) =>
        editing.shareGraphicAsset({ ...input, videoId: id(input.videoId) }),
      copySharedGraphicAsset: (input: Parameters<EditingService['copySharedGraphicAsset']>[0]) =>
        editing.copySharedGraphicAsset({
          sessionId: input.sessionId && id(input.sessionId),
          videoId: id(input.videoId),
          sharedId: id(input.sharedId),
        }),
      removeSharedGraphicAsset: (input: { videoId: string; sharedId: string }) =>
        editing.removeSharedGraphicAsset({
          videoId: id(input.videoId),
          sharedId: id(input.sharedId),
        }),
      copySharedImage: (input: Parameters<EditingService['copySharedImage']>[0]) =>
        editing.copySharedImage({
          ...input,
          videoId: id(input.videoId),
          versionId: id(input.versionId),
        }),
      graphicImagePlayback: (input: { fileId: string }) =>
        editing.graphicImagePlayback(id(input.fileId)),
      updateGraphicDraft: (input: Parameters<EditingService['updateGraphicDraft']>[0]) =>
        editing.updateGraphicDraft(input),
      saveGraphicCanvas: (input: Parameters<EditingService['saveGraphicCanvas']>[0]) =>
        media.withExclusiveAccess(() =>
          editing.saveGraphicCanvas({ ...input, videoId: id(input.videoId) }),
        ),
      saveGraphicMotion: (input: Parameters<EditingService['saveGraphicMotion']>[0]) =>
        media.withExclusiveAccess(() =>
          editing.saveGraphicMotion({ ...input, videoId: id(input.videoId) }),
        ),
      importGraphicImage: (input: Parameters<EditingService['importGraphicImage']>[0]) =>
        editing.importGraphicImage({ ...input, videoId: id(input.videoId) }),
      transcribe: (input: Parameters<EditingService['transcribe']>[0]) =>
        editing.transcribe({ ...input, videoId: id(input.videoId) }),
    },
    subtitles: {
      modelStatus: () => subtitleModel.status(),
      downloadModel: () => subtitleModel.download(),
      cancelModelDownload: () => subtitleModel.cancelDownload(),
      chooseModel: (input?: { path?: string }) => subtitleModel.choose({ path: input?.path }),
      setEngine: (input: Parameters<SubtitleModelService['setEngine']>[0]) =>
        subtitleModel.setEngine(input),
      setPadding: (input: Parameters<SubtitleModelService['setPadding']>[0]) =>
        subtitleModel.setPadding(input),
    },
    system: {
      health: () => ({ dbReady: true, runnerReady: true }),
      chooseMediaRoot: (input?: { path?: string }) => {
        assert(input?.path, 'INVALID_PATH');
        assets.media.root = input.path;
        return settings.setMediaRoot(input.path);
      },
    },
    projects: {
      lastOpened: () => projects.lastOpened(),
      rememberOpened: (input: { projectId: string }) =>
        projects.rememberOpened(id(input.projectId)),
      create: (input: { name: string; style?: string; productionMode?: ProjectProductionMode }) =>
        projects.create(input),
      list: () => projects.list(),
      save: (input: Project) => projects.save(input),
      remove: (input: { projectId: string; expectedRevision: number }) =>
        projects.removeProject({ ...input, projectId: id(input.projectId) }),
    },
    videos: {
      remove: (input: { videoId: string; expectedRevision: number }) =>
        projects.removeVideo({ ...input, videoId: id(input.videoId) }),
      summaries: (input: { projectId: string }) => projects.videoSummaries(id(input.projectId)),
      saveGenerationSettings: (input: Parameters<ProjectService['saveGenerationSettings']>[0]) =>
        projects.saveGenerationSettings(input),
      create: (input: {
        projectId: string;
        title: string;
        brief?: string;
        productionMode?: ProductionMode;
        creativeSchemeId?: string;
      }) => projects.createVideo(input),
      list: (input: { projectId: string }) => projects.listVideos(id(input.projectId)),
      get: (input: { videoId: string }) => projects.workspace(id(input.videoId)),
      save: (input: Video) => projects.saveVideo(input),
    },
    promptTemplates: {
      schemes: () => schemeOptions(db),
      createScheme: (input: Parameters<CreativeSchemeService['create']>[0]) =>
        creativeSchemes.create(input),
      renameScheme: (input: Parameters<CreativeSchemeService['rename']>[0]) =>
        creativeSchemes.rename(input),
      removeScheme: (input: Parameters<CreativeSchemeService['remove']>[0]) =>
        creativeSchemes.remove(input),
      /** 设置页列出的全部模板及其自定义状态。 */
      catalog: () => {
        const catalog = templateCatalog(db);
        const paths = new Set(
          [
            ...catalog.schemes.flatMap((scheme) => [...scheme.operations, ...scheme.assets]),
            ...catalog.adapters.flatMap((adapter) => adapter.templates),
            ...catalog.tools,
          ].map((item) => item.path),
        );
        return {
          ...catalog,
          status: Object.fromEntries(
            promptOverrides
              .customizedPaths()
              .filter((path) => paths.has(path))
              .map((path) => {
                const state = promptOverrides.describe(path);
                return [path, { customized: true, builtinChanged: state.builtinChanged }];
              }),
          ),
        };
      },
      get: (input: { path: string }) => promptOverrides.describe(input.path),
      save: (input: Parameters<PromptOverrideService['save']>[0]) => promptOverrides.save(input),
      reset: (input: Parameters<PromptOverrideService['reset']>[0]) => promptOverrides.reset(input),
    },
    videoPrompts: {
      /** 视频中某个环节当前使用的模板；修改它即修改同一方案下所有视频使用的模板。 */
      get: (input: { videoId: string; operation: string }) => {
        const schemeId = videoSchemeId(db, input.videoId);
        return {
          ...promptOverrides.describe(videoTemplatePath(db, input.videoId, input.operation)),
          schemeId,
          schemeName: schemeName(schemeId, db),
        };
      },
      context: (
        input: Parameters<AuthoringService['templateContext']>[0] &
          Parameters<ContinuousAuthoringService['templateContext']>[0],
      ) =>
        input.operation.startsWith('continuous:')
          ? continuousAuthoring.templateContext(input)
          : authoring.templateContext(input),
      save: (input: {
        videoId: string;
        operation: string;
        systemPrompt: string;
        taskPrompt: string;
        expectedRevision: number;
      }) =>
        promptOverrides.save({
          path: videoTemplatePath(db, input.videoId, input.operation),
          systemPrompt: input.systemPrompt,
          taskPrompt: input.taskPrompt,
          expectedRevision: input.expectedRevision,
        }),
      reset: (input: { videoId: string; operation: string; expectedRevision: number }) =>
        promptOverrides.reset({
          path: videoTemplatePath(db, input.videoId, input.operation),
          expectedRevision: input.expectedRevision,
        }),
      preview: (
        input: Parameters<ContinuousAuthoringService['preview']>[0] & {
          generationMode?: import('../shared/domain').Mode;
          assetId?: string;
          shotId?: string;
          example?: boolean;
        },
      ) => {
        if (input.example) return authoring.previewExampleTemplate(input);
        if (!input.operation.startsWith('continuous:')) return authoring.previewTemplate(input);
        return continuousAuthoring.preview(input);
      },
    },
    continuous: {
      ensureTailSource: (input: Parameters<ContinuousService['ensureTailSource']>[0]) =>
        continuous.ensureTailSource(input),
      saveBrief: (input: Parameters<ContinuousService['saveBrief']>[0]) =>
        continuous.saveBrief(input),
      generate: (
        input: Parameters<ContinuousAuthoringService['generate']>[0] & { requestId?: string },
      ) =>
        llm.withCancellation(input.requestId, () =>
          continuousAuthoring.generate({
            videoId: input.videoId,
            operation: input.operation,
            segmentId: input.segmentId,
            workflowId: input.workflowId,
            videoGeneration: input.videoGeneration,
            templateOverride: input.templateOverride,
            step: input.step,
          }),
        ),
      prepare: (input: Parameters<ContinuousService['prepareContinuation']>[0]) =>
        continuous.prepareContinuation(input),
      adopt: (input: Parameters<ContinuousService['adoptCandidate']>[0]) =>
        continuous.adoptCandidate(input),
      confirmSeam: (input: Parameters<ContinuousService['confirmSeam']>[0]) =>
        continuous.confirmSeam(input),
      discard: (input: Parameters<ContinuousService['discardDraft']>[0]) =>
        continuous.discardDraft(input),
    },
    frames: {
      page: (input: Parameters<FrameService['page']>[0]) => frames.page(input),
      extract: (input: Parameters<FrameService['extract']>[0]) => frames.extract(input),
    },
    segments: { save: (input: Segment) => projects.saveSegment(input) },
    assets: {
      remove: (input: Parameters<AssetService['remove']>[0]) => {
        const result = assets.remove(input);
        notify({ type: 'asset.removed', entityId: input.assetId });
        return result;
      },
      share: (input: Parameters<AssetService['share']>[0]) => {
        const result = assets.share(input);
        notify({ type: 'asset.shared', entityId: result.id });
        return result;
      },
      previousTailFrame: (input: Parameters<AssetService['previousTailFrame']>[0]) =>
        assets.previousTailFrame(input),
      create: (input: Parameters<AssetService['create']>[0]) => assets.create(input),
      save: (input: Asset) => assets.save(input),
      updateTraits: (input: Parameters<AssetService['updateTraits']>[0]) => {
        assert(typeof input.traits === 'string', 'INVALID_INPUT', '角色特点必须是文字。');
        const result = assets.updateTraits({ ...input, assetId: id(input.assetId) });
        notify({ type: 'asset.updated', entityId: result.id });
        return result;
      },
      setDefaultVoice: (input: Parameters<AssetService['setDefaultVoice']>[0]) => {
        const result = assets.setDefaultVoice({
          assetId: id(input.assetId),
          expectedRevision: input.expectedRevision,
          voiceAssetId: input.voiceAssetId ? id(input.voiceAssetId) : undefined,
        });
        notify({ type: 'asset.updated', entityId: result.id });
        return result;
      },
      setDefaultReferenceRetention: (
        input: Parameters<AssetService['setDefaultReferenceRetention']>[0],
      ) => {
        const result = assets.setDefaultReferenceRetention({
          assetId: id(input.assetId),
          expectedRevision: input.expectedRevision,
          retention: input.retention,
        });
        notify({ type: 'asset.updated', entityId: result.id });
        return result;
      },
      getDraft: (input: Parameters<AssetDraftService['get']>[0]) =>
        assetDrafts.get({ ...input, assetId: id(input.assetId) }),
      saveDraft: (input: Parameters<AssetDraftService['save']>[0]) =>
        assetDrafts.save({ ...input, assetId: id(input.assetId) }),
      adopt: (input: Parameters<AssetDraftService['adopt']>[0]) => {
        const result = assetDrafts.adopt({
          ...input,
          assetId: id(input.assetId),
          versionId: id(input.versionId),
        });
        notify({ type: 'asset.adopted', entityId: result.id });
        return result;
      },
      removeVersion: (input: { assetId: string; versionId: string }) =>
        media.withExclusiveAccess(async () => {
          const result = await removeAssetVersion(db, {
            assetId: id(input.assetId),
            versionId: id(input.versionId),
          });
          notify({ type: 'asset.updated', entityId: result.assetId });
          return result;
        }),
      list: (input: { projectId: string }) => assets.list(id(input.projectId)),
      import: (input: { assetId: string; path?: string; draftRevision?: number }) => {
        assert(input.path, 'INVALID_PATH');
        const assetId = id(input.assetId);
        const draft =
          input.draftRevision !== undefined
            ? assetDrafts.readAsset({ assetId, expectedRevision: input.draftRevision }).draft
            : undefined;
        return assets.addVersion(assetId, input.path, undefined, draft?.content);
      },
    },
    voices: {
      sources: (input: { projectId: string }) =>
        voiceAssets.listVoiceSources({ projectId: id(input.projectId) }),
      prepare: (input: { path?: string; resultId?: string; fileId?: string }) =>
        voiceAssets.prepareVoiceSource({
          path: input.path,
          resultId: input.resultId === undefined ? undefined : id(input.resultId),
          fileId: input.fileId === undefined ? undefined : id(input.fileId),
        }),
      import: async (input: Parameters<VoiceAssetService['importVoice']>[0]) => {
        assert(input.fileId || input.path, 'INVALID_PATH', '请选择音频或视频文件。');
        const result = await voiceAssets.importVoice({
          ...input,
          assetId: id(input.assetId),
          fileId: input.fileId === undefined ? undefined : id(input.fileId),
        });
        notify({ type: 'asset.updated', entityId: result.assetId });
        return result;
      },
      upload: async (input: { projectId: string; type: 'bgm' | 'sfx'; paths?: string[] }) => {
        assert(
          Array.isArray(input.paths) && input.paths.length > 0,
          'INVALID_PATH',
          '请选择音频文件。',
        );
        const created = await voiceAssets.uploadAudioAssets({
          projectId: id(input.projectId),
          type: input.type,
          paths: input.paths,
        });
        for (const asset of created) notify({ type: 'asset.updated', entityId: asset.id });
        return created;
      },
      discardPrepared: (input: { fileId: string }) =>
        voiceAssets.discardPreparedSource({ fileId: id(input.fileId) }),
      clipFromResult: async (input: Parameters<VoiceAssetService['clipVoiceFromResult']>[0]) => {
        const result = await voiceAssets.clipVoiceFromResult({
          ...input,
          assetId: id(input.assetId),
          resultId: id(input.resultId),
        });
        notify({ type: 'asset.updated', entityId: result.assetId });
        return result;
      },
      updateProfile: (input: Parameters<VoiceAssetService['updateVoiceProfile']>[0]) => {
        assert(
          typeof input.name === 'string' &&
            typeof input.description === 'string' &&
            (input.voiceTranscript === undefined || typeof input.voiceTranscript === 'string') &&
            (input.voiceLanguage === undefined || typeof input.voiceLanguage === 'string'),
          'INVALID_INPUT',
          '音频资料必须是文字。',
        );
        const result = voiceAssets.updateVoiceProfile({ ...input, assetId: id(input.assetId) });
        notify({ type: 'asset.updated', entityId: result.id });
        return result;
      },
      adopt: (input: Parameters<VoiceAssetService['adoptVoice']>[0]) => {
        const result = voiceAssets.adoptVoice({
          ...input,
          assetId: id(input.assetId),
          versionId: id(input.versionId),
        });
        notify({ type: 'asset.adopted', entityId: result.id });
        return result;
      },
    },
    settings: {
      setSpeechWorkflow: (input: { workflowId: string }) => settings.setSpeechWorkflow(input),
      setImageGenerationDefaults: (input?: import('../shared/domain').ImageGenerationTarget) =>
        settings.setImageGenerationDefaults(input),
      removeComfyService: (input: { serviceId: string; revision: number }) =>
        settings.removeComfyService(input),
      setActiveComfyService: (input: { serviceId?: string }) => {
        const value = settings.setActiveComfyService(input);
        notify({ type: 'cloud.updated' });
        return value;
      },
      setGenerationDefaults: (input: import('../shared/domain').VideoGenerationSettings) =>
        settings.setGenerationDefaults(input),
      setH3UseLlm: (input: { enabled: boolean }) => settings.setH3UseLlm(input.enabled),
      setPromptLanguage: (input: { language: string }) =>
        settings.setPromptLanguage(input.language),
      list: () => settings.list(),
      fetchModels: (input: {
        id?: string;
        baseUrl: string;
        apiKey?: string;
        headers: Provider['headers'];
        clearKey?: boolean;
      }) => settings.fetchModels(input),
      saveProvider: (
        input: Partial<Provider> &
          Pick<Provider, 'name' | 'baseUrl' | 'headers' | 'models' | 'enabled'>,
      ) => settings.saveProvider(input),
      saveComfyService: (
        input: Partial<ComfyService> &
          Pick<ComfyService, 'name' | 'baseUrl' | 'headers' | 'enabled'>,
      ) => settings.saveComfyService(input),
      setDefaultModel: (input: { providerId: string; modelId: string }) =>
        settings.setDefaultModel(input),
      testModel: async (input: { providerId: string; modelId: string }) => {
        const p = settings.resolveProvider(input.providerId),
          m = p.models.find((m) => m.id === input.modelId);
        assert(m, 'MODEL_NOT_FOUND');
        assert(
          supportsModelCapability(m, 'text'),
          'IMAGE_MODEL_REQUIRES_GENERATION',
          '此模型请通过对应的图片或视频生成入口测试。',
        );
        await llm.generate(p, m, [{ role: 'user', content: 'Reply OK.' }], {
          stage: '模型连接测试',
        });
        return { connected: true };
      },
      testComfy: async (input: { serviceId: string }) => {
        const service = settings.resolveComfy(input.serviceId);
        if (!service.runningHub) return new ComfyClient(service).check();
        // RunningHub 没有节点列表接口，用账户接口确认 API Key 可用。
        await runningHub.client().accountStatus();
        return { connected: true, nodeCount: 0 };
      },
    },
    workflows: {
      nodeDefinitions: async ({
        serviceId,
        refresh = false,
      }: {
        serviceId: string;
        refresh?: boolean;
      }) => {
        const service = settings.resolveComfy(serviceId);
        const cacheKey = 'workflow-node-definitions:' + service.id;
        const cached = db.get<{ baseUrl: string; definitions: NodeDefinitions }>(
          'preference',
          cacheKey,
        )?.data;
        if (!refresh) return cached?.baseUrl === service.baseUrl ? cached.definitions : {};
        assert(
          !service.runningHub,
          'RUNNINGHUB_UNVERIFIABLE',
          'RunningHub 工作流请使用平台提供的 API 文件。',
        );
        const info = await new ComfyClient(service).json('/object_info');
        const definitions = compactDefinitions(info);
        assert(Object.keys(definitions).length, 'COMFY_INVALID_RESPONSE', '服务没有返回节点定义。');
        db.put('preference', cacheKey, { baseUrl: service.baseUrl, definitions });
        return definitions;
      },
      remove: (input: { workflowId: string; revision: number }) => workflows.remove(input),
      autoBind: (input: Parameters<WorkflowAutoBinder['analyze']>[0]) =>
        new WorkflowAutoBinder(settings, llm, db).analyze(input),
      save: (
        input: Partial<Workflow> & Pick<Workflow, 'name' | 'outputType' | 'template' | 'mappings'>,
      ) => workflows.save(input),
      check: async (input: { workflowId: string; serviceId?: string }) => {
        const workflow = db.require<Workflow>('workflow', input.workflowId);
        const serviceId = resolveComfyServiceId(
          settings.list().activeComfyServiceId,
          workflow.serviceId,
          input.serviceId,
        );
        assert(
          serviceId,
          'COMFY_SERVICE_REQUIRED',
          '请设置系统默认 ComfyUI 服务，或为工作流指定服务。',
        );
        let result: Pick<WorkflowInspection, 'nodeCount' | 'modelCount' | 'issues'>;
        try {
          assert(
            !settings.resolveComfy(serviceId).runningHub,
            'RUNNINGHUB_UNVERIFIABLE',
            'RunningHub 不能预先检查节点和模型，提交任务时由平台校验。',
          );
          const info = await new ComfyClient(settings.resolveComfy(serviceId)).json('/object_info');
          assert(
            info && typeof info === 'object' && !Array.isArray(info),
            'COMFY_INVALID_RESPONSE',
          );
          result = inspectWorkflow(workflow.template, info);
        } catch (e) {
          result = {
            nodeCount: 0,
            modelCount: 0,
            issues: [
              {
                kind: 'connection',
                message: e instanceof StudioError ? e.message : '无法连接 ComfyUI，未能完成检查。',
              },
            ],
          };
        }
        // 检查期间可能已在其他窗口删除，迟到响应不能重新创建检查记录。
        db.require<Workflow>('workflow', workflow.id);
        const report = db.put('workflow_inspection', `inspection:${workflow.id}:${serviceId}`, {
          ...result,
          workflowId: workflow.id,
          serviceId,
          checkedAt: new Date().toISOString(),
        }).data;
        notify({ type: 'workflow.inspected' });
        return report;
      },
    },
    authoring: {
      cancel: (input: { requestId: string }) => llm.cancel(input.requestId),
      generateImageCreationStage: (
        input: Parameters<AuthoringService['generateImageCreationStage']>[0] & {
          requestId?: string;
        },
      ) =>
        llm.withCancellation(input.requestId, () =>
          authoring.generateImageCreationStage({
            projectId: input.projectId,
            assetType: input.assetType,
            name: input.name,
            stage: input.stage,
            brief: input.brief,
            design: input.design,
            prompt: input.prompt,
            templateSelections: input.templateSelections,
            assetId: input.assetId,
            draftRevision: input.draftRevision,
            imageSize: input.imageSize,
          }),
        ),
      generateAssetStage: (
        input: Parameters<AuthoringService['generateAssetStage']>[0] & { requestId?: string },
      ) =>
        llm.withCancellation(input.requestId, () =>
          authoring.generateAssetStage({
            videoId: input.videoId,
            assetId: input.assetId,
            stage: input.stage,
            draftRevision: input.draftRevision,
          }),
        ),
      templateContext: (input: Parameters<AuthoringService['templateContext']>[0]) =>
        authoring.templateContext(input),
      previewTemplate: (input: Parameters<AuthoringService['previewTemplate']>[0]) =>
        authoring.previewTemplate(input),
      generatePrompts: (
        input: Parameters<AuthoringService['generatePrompts']>[0] & { requestId?: string },
      ) =>
        llm.withCancellation(input.requestId, async () => {
          await storyboardContinuation.ensure({
            videoId: input.videoId,
            segmentId: input.segmentId,
          });
          return authoring.generatePrompts({
            videoId: input.videoId,
            segmentId: input.segmentId,
            step: input.step,
            workflowId: input.workflowId,
            videoGeneration: input.videoGeneration,
            direct: input.direct,
          });
        }),
      analyzeEditNotes: (
        input: Parameters<AuthoringService['analyzeEditNotes']>[0] & { requestId?: string },
      ) =>
        llm.withCancellation(input.requestId, () =>
          authoring.analyzeEditNotes({ videoId: input.videoId }),
        ),
      generateBRoll: (
        input: Parameters<AuthoringService['generateBRoll']>[0] & { requestId?: string },
      ) =>
        llm.withCancellation(input.requestId, () =>
          authoring.generateBRoll({ videoId: input.videoId }),
        ),
      rewriteBoardShots: (
        input: Parameters<AuthoringService['rewriteBoardShots']>[0] & { requestId?: string },
      ) =>
        llm.withCancellation(input.requestId, () =>
          authoring.rewriteBoardShots({ videoId: input.videoId, shotId: input.shotId }),
        ),
      save: (input: { videoId: string; stage: Stage; content: unknown }) => authoring.save(input),
      // 带 requestId 时可取消，并把模型写出的文字以 authoring.progress 事件逐段推给界面，界面追加到末尾。
      generate: (input: { videoId: string; stage: Stage; requestId?: string }) => {
        const { requestId, ...request } = input;
        if (!requestId) return authoring.generate(request);
        const progress = createTextProgress((delta) =>
          notify({ type: 'authoring.progress', requestId, delta }),
        );
        return llm
          .withCancellation(requestId, () =>
            authoring.generate(request, { onText: (text) => progress.push(text) }),
          )
          .then(
            (saved) => {
              progress.flush();
              return saved;
            },
            (error) => {
              progress.stop();
              throw error;
            },
          );
      },
      confirm: (input: Parameters<AuthoringService['confirm']>[0]) =>
        authoring.confirm(input, (assetId) =>
          jobs.generateAsset({ assetId, videoId: input.videoId }),
        ),
      translate: (input: { videoId: string; segmentId: string; from: 'zh' | 'en' }) =>
        authoring.translate(input),
    },
    jobs: {
      list: (input?: Parameters<GenerationService['list']>[0]) =>
        jobs.list(
          z
            .object({
              scope: z.enum(['active', 'all']).optional(),
              offset: z.number().int().min(0).optional(),
              limit: z.number().int().min(1).optional(),
            })
            .optional()
            .parse(input),
        ),
      stopFollowUp: (input: { jobId: string; source?: 'job' | 'image-creation' }) => {
        const source = z.enum(['job', 'image-creation']).default('job').parse(input.source);
        const taskId = id(input.jobId);
        return source === 'image-creation'
          ? images.stopFollowUp({ creationId: taskId })
          : jobs.stopFollowUp({ jobId: taskId });
      },
      cancel: (input: { jobId: string; source?: string }) =>
        input.source === 'image-creation'
          ? images.cancel(id(input.jobId))
          : jobs.cancel({ jobId: id(input.jobId) }),
      cancelAll: async () => {
        const legacy = db
          .list<import('../features/assets/image-types').ImageCreation>('image_creation')
          .filter(
            (item) =>
              !item.jobId &&
              ['running', 'downloading', 'unknown'].includes(item.status) &&
              !item.followUpStoppedAt,
          );
        for (const item of legacy) images.cancel(item.id);
        await jobs.cancelAll();
        return { cancelled: true };
      },
      retryImageDownload: (input: { jobId: string }) =>
        jobs.retryImageDownload({ jobId: id(input.jobId) }),
      enqueue: async (input: Parameters<GenerationService['enqueue']>[0]) => {
        for (const segmentId of input.segmentIds)
          await storyboardContinuation.ensure({ videoId: input.videoId, segmentId });
        return jobs.enqueue(input);
      },
      generateAsset: (input: Parameters<GenerationService['generateAsset']>[0]) =>
        jobs.generateAsset(input),
      trial: (input: Parameters<GenerationService['trial']>[0]) => jobs.trial(input),
      refresh: () => jobs.refresh(),
      get: (input: { jobId: string }) => ({
        job: db.require<Job>('job', input.jobId),
        results: db.list<any>('result', input.jobId),
      }),
    },
    history: {
      list: (input: Parameters<HistoryService['list']>[0]) => history.list(input),
      adopt: (input: Parameters<HistoryService['adopt']>[0]) => history.adopt(input),
      restore: (input: Parameters<HistoryService['restore']>[0]) => history.restore(input),
      deleteResult: (input: { videoId: string; resultId: string }) =>
        history.deleteResult({ videoId: id(input.videoId), resultId: id(input.resultId) }),
    },
    media: {
      thumbnail: (input: { fileId: string }) => media.thumbnail(input),
      filmstrip: (input: { fileId: string }) => media.filmstrip(input),
      waveform: (input: { fileId: string }) => media.waveform(input),
      preview: (input: Parameters<MediaService['preview']>[0]) => media.preview(input),
      saveAs: (input: { fileId: string; defaultName?: string }) => ({ fileId: input.fileId }),
    },
    compositions: {
      preview: (input: Parameters<CompositionService['preview']>[0]) => compositions.preview(input),
      prepare: (input: { videoId: string }) => compositions.prepare(input.videoId),
      render: (input: { videoId: string }) => compositions.render(input),
      confirm: (input: { compositionId: string }) => compositions.confirm(input),
    },
    hub: {
      listSources: () => fetchWebSources(),
      importSources: (input: Parameters<typeof importWebSources>[1]) => {
        const result = importWebSources(db, input);
        notify({ type: 'cloud.updated' });
        return result;
      },
      listWorkflows: () => fetchWebWorkflows(),
      fetchWorkflow: (input: { slug: string; baseUrl?: string }) =>
        fetchWebWorkflowBySlug({ slug: input.slug, baseUrl: input.baseUrl }),
      applyWorkflowDependencies: (
        input: Parameters<typeof applyWorkflowExternalDependencies>[1],
      ) => {
        const result = applyWorkflowExternalDependencies(db, input);
        notify({ type: 'cloud.updated' });
        return result;
      },
    },
    account: {
      status: () => account.status(),
      authorize: (input: { code?: string; token?: string; sourceUrl?: string }) =>
        account.authorize(input),
      refresh: () => account.refresh(),
      logout: () => account.logout(),
      openWeb: (input: { page: AccountWebPage; locale?: 'zh' | 'en' }) =>
        account.buildWebUrl(input.page, input.locale),
    },
  };
  return {
    routes,
    releaseWorkspaceDrafts: () => editing.releaseWorkspaceDrafts(),
    activeTasksSummary: () => ({
      activeJobs: jobs.list({ scope: 'active', limit: 1 }).total,
      activeMediaTools: activeMediaToolCount(),
    }),
    resolveFile: (fileId: string) => ({
      path: assets.media.resolve(fileId),
      file: db.require<any>('file', fileId),
    }),
    start: () => {
      jobs.start();
    },
    dispose: () => {
      colab.dispose();
      images.dispose();
      cloud.dispose();
      subtitleModel.dispose();
      jobs.stop();
      stopMediaTools();
      db.close();
    },
    projects,
    assets,
    settings,
    notify,
  };
}
export type Routes = ReturnType<typeof createRouter>['routes'];
