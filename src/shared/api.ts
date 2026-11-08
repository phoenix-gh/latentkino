import type { Routes } from '../runner/router';
import type { Result } from './domain';
import type { DesktopApi } from './desktop-dialogs';
type Facade<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Result<Awaited<R>>>
    : Facade<T[K]>;
};
export type StudioApi = Facade<Routes> & {
  subscribe(listener: (event: any) => void): () => void;
  desktop: DesktopApi;
};
export const API_METHODS = {
  assetTemplates: ['options', 'history', 'compositionChoices'],
  assetCompositions: ['list', 'save', 'usage', 'remove'],
  promptFragments: ['list', 'save', 'remove'],
  styles: ['list', 'save', 'remove'],
  images: ['list', 'create', 'save', 'upload', 'uploadReferences', 'retryDownload'],
  cloud: [
    'updateConnection',
    'list',
    'lookupAccountName',
    'savePlatformSettings',
    'instances',
    'connect',
    'refresh',
    'advancedBoot',
    'cancelBoot',
    'boot',
    'shutdown',
    'scheduleShutdown',
    'setAutoShutdown',
    'acknowledge',
    'exitNotice',
    'openComfy',
  ],
  storyboard: [
    'clearAdoption',
    'get',
    'save',
    'imageAsset',
    'generatePrompt',
    'generateImage',
    'adopt',
    'addKeyframe',
    'removeKeyframe',
    'setFirstFrame',
    'generateKeyframePrompt',
    'generateKeyframeImage',
    'pickKeyframeVersion',
    'captureKeyframe',
    'adoptKeyframe',
    'clearKeyframeAdoption',
    'ensureTail',
  ],
  editing: [
    'waveform',
    'transitionSounds',
    'get',
    'save',
    'import',
    'render',
    'setInLibrary',
    'transcribe',
    'scriptGraphicAssets',
    'importGraphicImage',
  ],
  subtitles: [
    'modelStatus',
    'downloadModel',
    'cancelModelDownload',
    'chooseModel',
    'setEngine',
    'setPadding',
  ],
  system: ['health', 'chooseMediaRoot'],
  projects: ['create', 'list', 'save', 'lastOpened', 'rememberOpened', 'remove'],
  videos: ['remove', 'summaries', 'saveGenerationSettings', 'create', 'list', 'get', 'save'],
  promptTemplates: [
    'schemes',
    'catalog',
    'get',
    'save',
    'reset',
    'createScheme',
    'renameScheme',
    'removeScheme',
  ],
  videoPrompts: ['get', 'save', 'reset', 'preview', 'context'],
  continuous: [
    'ensureTailSource',
    'saveBrief',
    'generate',
    'prepare',
    'adopt',
    'confirmSeam',
    'discard',
  ],
  frames: ['page', 'extract'],
  segments: ['save'],
  assets: [
    'remove',
    'share',
    'create',
    'save',
    'updateTraits',
    'getDraft',
    'saveDraft',
    'adopt',
    'list',
    'import',
    'previousTailFrame',
  ],
  settings: [
    'setImageGenerationDefaults',
    'removeComfyService',
    'setActiveComfyService',
    'setGenerationDefaults',
    'setH3UseLlm',
    'setPromptLanguage',
    'list',
    'saveProvider',
    'fetchModels',
    'saveComfyService',
    'setDefaultModel',
    'testModel',
    'testComfy',
  ],
  workflows: ['save', 'remove', 'check', 'autoBind'],
  authoring: [
    'cancel',
    'generateImageCreationStage',
    'generateAssetStage',
    'templateContext',
    'previewTemplate',
    'save',
    'generate',
    'generatePrompts',
    'rewriteBoardShots',
    'generateBRoll',
    'analyzeEditNotes',
    'confirm',
    'translate',
  ],
  jobs: [
    'list',
    'stopFollowUp',
    'enqueue',
    'generateAsset',
    'trial',
    'refresh',
    'get',
    'retryImageDownload',
  ],
  history: ['list', 'adopt', 'restore'],
  media: ['preview', 'thumbnail', 'filmstrip', 'waveform', 'saveAs'],
  compositions: ['prepare', 'render', 'confirm', 'preview'],
} as const;
export function isAllowedMethod(method: unknown): method is string {
  if (typeof method !== 'string') return false;
  const [group, name, ...rest] = method.split('.');
  return (
    rest.length === 0 &&
    Object.hasOwn(API_METHODS, group) &&
    (API_METHODS[group as keyof typeof API_METHODS] as readonly string[]).includes(name)
  );
}
