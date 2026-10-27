export interface DevelopmentSessionRecord {
  sessionId: string;
  pid: number;
  projectRoot: string;
  token: string;
  controlUrl: string;
  [key: string]: unknown;
}

export interface DevelopmentSessionClaim {
  sessionId: string;
  directory: string;
  write(record: Record<string, unknown>): Promise<DevelopmentSessionRecord>;
  release(): Promise<void>;
}

export function claimDevelopmentSession(options: {
  directory: string;
  projectRoot: string;
  pid?: number;
  isProcessAlive?: (pid: number) => boolean | Promise<boolean>;
}): Promise<DevelopmentSessionClaim>;

export function readDevelopmentSession(directory: string): Promise<DevelopmentSessionRecord | null>;

export function createDevelopmentControlServer(options: {
  token: string;
  getStatus: () => unknown | Promise<unknown>;
  onRestart: () => unknown | Promise<unknown>;
  onStop: () => unknown | Promise<unknown>;
  onError?: (error: unknown) => void;
}): Promise<{ url: string; close(): Promise<void> }>;

export function requestDevelopmentControl(
  record: DevelopmentSessionRecord,
  action: 'status' | 'restart' | 'stop',
): Promise<unknown>;
