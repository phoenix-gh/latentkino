import type { ChildProcess } from 'node:child_process';

export interface DevelopmentStatus {
  phase: 'starting' | 'running' | 'awaiting-confirmation' | 'restarting' | 'stopped' | 'error';
  rendererUrl: string | null;
  electronPid: number | null;
  userDataPath: string | null;
  dbPath: string | null;
  lastError: string | null;
  building: string[];
}

export interface DevelopmentRuntime {
  rendererUrl: string;
  initialize(): Promise<void>;
  launchApplication(): ChildProcess | any;
  close(): Promise<void>;
}

export interface DevelopmentRuntimeCallbacks {
  forceDependencies: boolean;
  onBuildStart(target: string): void;
  onBuildComplete(target: string): void;
  onBuildError(target: string, error: Error): void;
}

export function requestApplicationClose(application: any): Promise<boolean>;

export function createDevelopmentLifecycle(options: {
  createRuntime(callbacks: DevelopmentRuntimeCallbacks): DevelopmentRuntime;
  onStatus?(status: DevelopmentStatus): void;
  onStopped?(exitCode?: number): void | Promise<void>;
  log?(message: string): void;
  debounceMs?: number;
}): {
  start(): Promise<DevelopmentStatus>;
  requestRestart(options?: {
    full?: boolean;
  }): Promise<{ accepted: boolean; status: DevelopmentStatus }>;
  requestStop(): Promise<{ accepted: boolean; status: DevelopmentStatus }>;
  getStatus(): DevelopmentStatus;
};
