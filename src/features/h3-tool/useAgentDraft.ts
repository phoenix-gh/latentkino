/**
 * 取用外部 agent 推送的工具箱草稿。
 *
 * 页面可用时取一次（覆盖页面未打开期间推送的草稿），打开期间收到推送事件再取。
 * 后台取出即删除，同一份草稿只会填入一次；页面忙碌时暂不取，等可用后再取。
 */
import { useEffect, useRef } from 'react';
import { unwrap } from '../../renderer/ui';
import { AGENT_DRAFT_EVENT, type AgentToolboxDraft, type AgentToolboxKind } from '../agent/types';

type DraftOf<K extends AgentToolboxKind> = Extract<AgentToolboxDraft, { kind: K }>['draft'];

export function useAgentDraft<K extends AgentToolboxKind>({
  kind,
  enabled,
  onApply,
  onError,
}: {
  kind: K;
  enabled: boolean;
  onApply: (draft: DraftOf<K>) => void;
  onError: (message: string) => void;
}) {
  const callbacks = useRef({ onApply, onError });
  callbacks.current = { onApply, onError };
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    async function takeDraft() {
      try {
        const stored = await unwrap(window.studio.agent.takeToolboxDraft({ kind }));
        // 取出后草稿已从后台删除；只要页面还在就填入，避免忙碌状态切换时丢失。
        if (mounted.current && stored?.kind === kind)
          callbacks.current.onApply(stored.draft as DraftOf<K>);
      } catch (error) {
        if (mounted.current)
          callbacks.current.onError(error instanceof Error ? error.message : String(error));
      }
    }
    void takeDraft();
    return window.studio.subscribe((event) => {
      if (event?.type === AGENT_DRAFT_EVENT && event.payload?.kind === kind) void takeDraft();
    });
  }, [kind, enabled]);
}
