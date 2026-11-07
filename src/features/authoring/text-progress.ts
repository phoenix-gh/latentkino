/**
 * 合并模型流式输出的进度推送：push 收到到目前为止的全文，send 只发出上次之后新增的部分。
 * 第一段立即发出，之后每个间隔最多发一次，避免每个字都跨进程发一次事件；
 * 界面把收到的各段依次追加到末尾，不必每次替换整段文字。
 */
export function createTextProgress(send: (delta: string) => void, intervalMs = 50) {
  let latest = '';
  let sentLength = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  /** 发出还没发的部分；有内容发出时开始下一个间隔。 */
  function sendPending(): boolean {
    if (latest.length <= sentLength) return false;
    const delta = latest.slice(sentLength);
    sentLength = latest.length;
    send(delta);
    return true;
  }

  function onInterval() {
    timer = undefined;
    if (sendPending()) timer = setTimeout(onInterval, intervalMs);
  }

  return {
    push(text: string) {
      // 取消后流可能还会晚到几段，不再推送。
      if (stopped) return;
      latest = text;
      if (!timer) onInterval();
    },
    /** 生成完成时立即发出剩下的部分并停止计时。 */
    flush() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      sendPending();
    },
    /** 取消或失败时丢弃还没发出的内容，结束后不再推送。 */
    stop() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      stopped = true;
    },
  };
}
