/**
 * 流式生成文字：发起带 requestId 的请求，把后台推送的 authoring.progress 新增文字追加到输出框末尾，
 * 并支持取消。取消或失败时不保留半截内容，由调用方继续显示原来的文字。
 *
 * 输出框在生成期间不由 React 赋值：新文字按屏幕刷新节奏合并后直接追加到原元素末尾，
 * 长脚本也不会每次整段重排；用户停在底部时自动跟随，往上翻看时不改变滚动位置。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { unwrap } from '../../renderer/ui';

import { StudioError } from '../../shared/domain';

export function isWritingCancelled(reason: unknown) {
  return reason instanceof StudioError && reason.code === 'LLM_CANCELLED';
}
/** 距底部不超过这个距离就算停在底部，追加后继续跟随。 */
const STICK_TO_BOTTOM_PX = 32;

type StreamingRequest = { id: string; cancelled: boolean };

export function useStreamingGeneration() {
  const [streaming, setStreaming] = useState(false);
  const active = useRef<StreamingRequest>(undefined);
  const output = useRef<HTMLTextAreaElement | null>(null);
  // 已收到、还没写进输出框的文字；输出框还没挂载时也先存在这里。
  const pending = useRef('');
  const frame = useRef<number>(undefined);

  /** 把积攒的文字一次追加到输出框末尾。 */
  const writePending = useCallback(() => {
    frame.current = undefined;
    const element = output.current;
    if (!element || !pending.current) return;
    const atBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight <= STICK_TO_BOTTOM_PX;
    const end = element.value.length;
    element.setRangeText(pending.current, end, end, 'preserve');
    pending.current = '';
    if (atBottom) element.scrollTop = element.scrollHeight;
  }, []);

  const scheduleWrite = useCallback(() => {
    if (frame.current === undefined) frame.current = requestAnimationFrame(writePending);
  }, [writePending]);

  /** 交给生成期间的输出框；挂载时写入挂载前已经收到的文字。 */
  const outputRef = useCallback(
    (element: HTMLTextAreaElement | null) => {
      output.current = element;
      if (element) scheduleWrite();
    },
    [scheduleWrite],
  );

  function resetOutput() {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    pending.current = '';
  }

  // 离开页面时取消仍在进行的请求，避免后台继续写入。
  useEffect(
    () => () => {
      resetOutput();
      const request = active.current;
      if (!request) return;
      request.cancelled = true;
      void window.studio.authoring.cancel({ requestId: request.id });
    },
    [],
  );

  /**
   * 执行一次生成；start 收到 requestId 后发起请求。
   * 返回结果；被取消时返回 undefined，其他错误照常抛出。
   */
  async function run<T>(start: (requestId: string) => Promise<T>): Promise<T | undefined> {
    const request: StreamingRequest = { id: crypto.randomUUID(), cancelled: false };
    resetOutput();
    active.current = request;
    setStreaming(true);
    const unsubscribe = window.studio.subscribe((event) => {
      if (event?.type !== 'authoring.progress' || event.requestId !== request.id) return;
      if (active.current !== request || request.cancelled) return;
      pending.current += event.delta;
      scheduleWrite();
    });
    try {
      return await start(request.id);
    } catch (error) {
      if (request.cancelled || isWritingCancelled(error)) return undefined;
      throw error;
    } finally {
      unsubscribe();
      if (active.current === request) {
        active.current = undefined;
        resetOutput();
        setStreaming(false);
      }
    }
  }

  /** 取消进行中的生成；界面立即回到原来的文字，不等后台确认。 */
  async function cancel() {
    const request = active.current;
    if (!request) return;
    request.cancelled = true;
    active.current = undefined;
    resetOutput();
    setStreaming(false);
    await unwrap(window.studio.authoring.cancel({ requestId: request.id }));
  }

  return { streaming, outputRef, run, cancel };
}
