/** 元素 id：渲染进程和主进程都可用的随机串（不依赖 node:crypto）。 */
export function randomId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `el-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
