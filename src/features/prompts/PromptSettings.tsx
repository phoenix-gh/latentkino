import { PromptTemplateBrowser } from './PromptTemplateBrowser';
import type { ViewProps } from '../../renderer/ui';

/** 在统一的模板类别中管理方案、适配、工具和提示词片段。 */
export function PromptSettings({
  onDirtyChange,
}: ViewProps & { onDirtyChange: (dirty: boolean) => void }) {
  return <PromptTemplateBrowser onDirtyChange={onDirtyChange} />;
}
