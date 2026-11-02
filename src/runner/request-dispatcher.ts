import { Agent, setGlobalDispatcher } from 'undici';

/**
 * runner 内所有对外 HTTP 请求（文字模型、生图、视频 API、ComfyUI、云 GPU）都走 Node 自带的 fetch。
 * 它的底层 undici 默认 300 秒等不到响应头、或两段数据间隔超过 300 秒就断开；非流式的模型请求要等
 * 生成完才返回响应头，模型配置里更长的超时因此失效。这里关闭这两个默认超时，
 * 每个请求只按调用方传入的取消信号（各自的超时设置）结束。
 */
export function installRequestDispatcher() {
  setGlobalDispatcher(new Agent({ headersTimeout: 0, bodyTimeout: 0 }));
}
