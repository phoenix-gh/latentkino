import type { Result } from './domain';

export interface FileDialogOptions {
  title: string;
  kind: 'open' | 'directory' | 'save';
  extensions?: string[];
  multiple?: boolean;
  initialPath?: string;
  defaultName?: string;
}

export interface FileSelection {
  paths: string[];
  overwrite: boolean;
}

export type DesktopDialogRequest = {
  id: string;
  type: 'leave';
  action: 'close' | 'reload';
  reason?: 'default' | 'update';
  cloudPending: boolean;
  cloudUnknown: boolean;
  activeJobsCount?: number;
  activeMediaToolsCount?: number;
};

export interface DesktopApi {
  systemLanguages: readonly string[];
  setInterfaceLanguage(language: import('./i18n/language').InterfaceLanguage): void;
  filePath(file: File): string;
  subscribe(listener: (request: DesktopDialogRequest) => void): () => void;
  ready(): Promise<void>;
  loadingFailed(message: string): Promise<void>;
  respond(id: string, value: boolean | null): Promise<void>;
  chooseFiles(options: FileDialogOptions): Promise<Result<FileSelection | null>>;
  readJson(input: { path: string }): Promise<Result<string>>;
  writeJson(input: { path: string; content: string; overwrite: boolean }): Promise<Result<boolean>>;
  /** 复制窗口中指定位置的图片，和系统右键菜单的“复制图片”一样；坐标是窗口内的 CSS 像素。 */
  copyImageAt(input: { x: number; y: number }): Promise<Result<boolean>>;
  reload(): Promise<void>;
  recover(): Promise<void>;
  failure(): Promise<{ title: string; message: string } | null>;
}
