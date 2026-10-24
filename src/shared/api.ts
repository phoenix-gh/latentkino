import type { Routes } from '../runner/router';
import type { Result } from './domain';
type Facade<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Result<Awaited<R>>>
    : Facade<T[K]>;
};
export type StudioApi = Facade<Routes> & { subscribe(listener: (event: any) => void): () => void };
export const API_METHODS = {
  styles: ['list', 'save', 'remove'],
  images: ['list', 'create', 'save', 'upload', 'retryDownload'],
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
  videoPrompts: ['get', 'save', 'saveProfile', 'preview'],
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
  assets: ['remove', 'share', 'create', 'save', 'list', 'import', 'previousTailFrame'],
  settings: [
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
  promptTemplates: ['list', 'save', 'preview'],
  workflows: ['save', 'remove', 'restore', 'check', 'autoBind'],
  authoring: ['generateAssetPrompt', 'save', 'generate', 'generatePrompts', 'confirm', 'translate'],
  jobs: ['enqueue', 'generateAsset', 'trial', 'refresh', 'get'],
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
