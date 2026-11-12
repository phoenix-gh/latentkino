/**
 * 截取弹窗的时长取整：选区以 0.1 秒为步长。总时长必须向下取整，
 * 否则默认终点可能比实际音频长，服务端会判为越界（例如 12.95 秒四舍五入成 13.0）。
 * 加一个极小量吸收 12.9 * 10 = 128.99999… 这类浮点误差。
 */
export function clipTotalSeconds(durationSeconds: number): number {
  return Math.floor(durationSeconds * 10 + 1e-6) / 10;
}
