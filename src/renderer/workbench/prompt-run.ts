/**
 * 段落提示词的模型适配选择。分镜制作与持续镜头共用：
 * 读取视频适配器列表与“视频 × 环节”的预选；用户改选只更新本地状态，实际适配成功后由服务记住。
 */
import { useEffect, useState } from 'react';
import type { PromptAdapterListItem, PromptRunChoice } from '../../shared/prompt-adapter';
import { unwrap } from '../ui';

export interface PromptRunControls {
  adapters: PromptAdapterListItem[];
  choice?: Required<PromptRunChoice>;
  onChoiceChange: (choice: Required<PromptRunChoice>) => void;
}

export function usePromptRun(videoId: string, operation: string): PromptRunControls {
  const [adapters, setAdapters] = useState<PromptAdapterListItem[]>([]);
  const [choice, setChoice] = useState<Required<PromptRunChoice>>();

  useEffect(() => {
    let live = true;
    void unwrap(window.studio.promptAdapters.list({ outputType: 'video' })).then((rows) => {
      if (live) setAdapters(rows);
    });
    return () => {
      live = false;
    };
  }, []);

  // 切换视频或环节（首段 / 续接）时重新读取预选，避免沿用另一环节的选择。
  useEffect(() => {
    let live = true;
    setChoice(undefined);
    void unwrap(window.studio.promptRuns.choice({ videoId, operation })).then((value) => {
      if (live) setChoice(value);
    });
    return () => {
      live = false;
    };
  }, [videoId, operation]);

  return { adapters, choice, onChoiceChange: setChoice };
}

/** 适配器下拉框显示最新版本；预选指向旧版本时也保留在列表中。 */
export function adapterOptions(adapters: PromptAdapterListItem[], selectedVersionId?: string) {
  return adapters.map((adapter) => {
    const selected = adapter.versions.find((version) => version.id === selectedVersionId);
    const version = selected ?? adapter.versions.at(-1)!;
    const suffix = adapter.versions.length > 1 ? ` · v${version.version}` : '';
    return { value: version.id, label: adapter.name + suffix };
  });
}
