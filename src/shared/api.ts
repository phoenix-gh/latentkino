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
  assetTemplates: [
    'list',
    'get',
    'create',
    'saveVersion',
    'archive',
    'resolve',
    'setProjectDefault',
    'preview',
    'history',
  ],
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
    'ensureTail',
  ],
  editing: ['waveform', 'get', 'save', 'import', 'render'],
  system: ['health', 'chooseMediaRoot'],
  projects: ['create', 'list', 'save', 'lastOpened', 'rememberOpened'],
  videos: ['remove', 'summaries', 'saveGenerationSettings', 'create', 'list', 'get', 'save'],
  promptPresets: ['list', 'get', 'saveAs'],
  promptAdapters: ['list', 'get', 'create', 'saveVersion', 'archive'],
  promptRuns: ['choice'],
  videoPrompts: ['get', 'save', 'preview', 'context'],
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
    'list',
    'saveProvider',
    'fetchModels',
    'saveComfyService',
    'setDefaultModel',
    'testModel',
    'testComfy',
  ],
  workflows: ['save', 'remove', 'restore', 'check', 'autoBind'],
  authoring: [
    'generateImageCreationStage',
    'generateAssetStage',
    'templateContext',
    'previewTemplate',
    'save',
    'generate',
    'generatePrompts',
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
  media: ['preview', 'thumbnail', 'saveAs'],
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
