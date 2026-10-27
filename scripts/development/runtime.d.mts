import type { ChildProcess, spawn } from 'node:child_process';
import type { DevelopmentRuntime, DevelopmentRuntimeCallbacks } from './lifecycle.mjs';

export function assertDevelopmentPortAvailable(port: number): Promise<void>;

export function createDevelopmentRuntime(
  options: Partial<DevelopmentRuntimeCallbacks> & {
    projectRoot: string;
    port?: number;
    cacheDirectory?: string;
    environment?: NodeJS.ProcessEnv;
    electronPath?: string;
    spawnProcess?: typeof spawn | any;
    viteApi?: any;
    checkPortAvailability?: (port: number) => Promise<void>;
  },
): DevelopmentRuntime & {
  launchApplication(): ChildProcess;
};
