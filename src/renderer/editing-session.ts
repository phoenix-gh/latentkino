import { STAGES, type Stage, type Video } from '../shared/domain';
import { flowPageStage, getProductionFlow } from '../shared/production-flows';

const SESSION_KEY = 'last-editing-session-v1';
const PAGES = [
  'projects',
  'videos',
  'assets',
  'project-settings',
  'workspace',
  'comfy',
  'cloud',
  'settings',
] as const;
type Page = (typeof PAGES)[number];

export interface EditingSession {
  projectId: string;
  videoId: string;
  page: Page;
  stage: Stage;
}

/** 界面位置只在本机保存；损坏或过期记录回退到原有启动页面。 */
export function readEditingSession(): EditingSession | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
    if (!value || typeof value !== 'object') return;
    const candidate = value as Record<string, unknown>;
    if (
      typeof candidate.projectId !== 'string' ||
      typeof candidate.videoId !== 'string' ||
      !PAGES.includes(candidate.page as Page) ||
      !STAGES.includes(candidate.stage as Stage)
    )
      return;
    return candidate as unknown as EditingSession;
  } catch {
    return;
  }
}

export function writeEditingSession(session: EditingSession) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // 浏览器存储不可用时，继续使用项目原有的启动行为。
  }
}

export function restoredStage(video: Video, stage: Stage): Stage {
  const visibleStage = flowPageStage(video, stage);
  // 记住的阶段不在当前流程里时回到流程第一步（自由创作没有创意阶段）。
  const flow = getProductionFlow(video);
  return flow.stages.includes(visibleStage) ? visibleStage : flow.stages[0];
}

/** 编辑器内部的选中项与视图位置按内容所属的视频或项目分别保存。 */
export function readEditingPreference(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function writeEditingPreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 无法记住位置不影响编辑和保存。
  }
}
