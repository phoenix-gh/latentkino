/** 一轮动画各帧的结束时刻，单位为微秒。时间轴统一循环到图文出点。 */
export type ImagePlayback = { format: 'gif' | 'apng'; frameEndsUs: number[] };

export function animationFrameAt(frameEndsUs: number[], localUs: number) {
  const time = Math.max(0, localUs) % frameEndsUs[frameEndsUs.length - 1];
  let low = 0;
  let high = frameEndsUs.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (time < frameEndsUs[middle]) high = middle;
    else low = middle + 1;
  }
  return low;
}
