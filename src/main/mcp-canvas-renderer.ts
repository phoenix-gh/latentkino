/**
 * 在 Electron 主进程里把图文子画布（GraphicCanvas）渲染成透明 PNG dataUrl。
 *
 * 与界面 GraphicCanvasStage（Konva）使用相同的 Chromium 字体与 Canvas 2D 引擎、
 * 相同的折行方式（wrap="char"）和行高（1.15），保证外部 agent 改动文字图层后
 * 生成的标题栏/角标与界面编辑完全一致。
 */
import { BrowserWindow } from 'electron';
import { readFile } from 'node:fs/promises';
import type { GraphicCanvas } from '../features/editing/graphic-canvas';
import type { Result } from '../shared/domain';

type StudioRequest = (method: string, input?: unknown) => Promise<Result<any>>;

const RENDER_HTML =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    '<!doctype html><html><body style="margin:0;background:transparent"><canvas id="c"></canvas></body></html>',
  );

/** 创建子画布渲染器；按需打开一个隐藏离屏窗口绘制后销毁，不干扰主窗口。 */
export function createGraphicCanvasRenderer(callStudio: StudioRequest) {
  return async function renderGraphicCanvas(canvas: GraphicCanvas): Promise<string> {
    const imageDataUrls: Record<string, string> = {};
    for (const layer of canvas.layers) {
      if (layer.kind !== 'image' || imageDataUrls[layer.fileId]) continue;
      const resolved = await callStudio('_files.resolve', { id: layer.fileId });
      if (!resolved.ok || typeof resolved.value?.path !== 'string') {
        throw new Error(`找不到图文子画布引用的图片文件：${layer.fileId}`);
      }
      const bytes = await readFile(resolved.value.path);
      const mime = typeof resolved.value.mime === 'string' ? resolved.value.mime : 'image/png';
      imageDataUrls[layer.fileId] = `data:${mime};base64,${bytes.toString('base64')}`;
    }

    const window = new BrowserWindow({
      show: false,
      width: Math.max(64, canvas.width),
      height: Math.max(64, canvas.height),
      webPreferences: {
        offscreen: true,
        contextIsolation: true,
        sandbox: true,
      },
    });
    try {
      await window.loadURL(RENDER_HTML);
      const payload = JSON.stringify({ canvas, imageDataUrls });
      const dataUrl = (await window.webContents.executeJavaScript(
        `(${drawGraphicCanvasInPage.toString()})(${payload})`,
      )) as string;
      return dataUrl;
    } finally {
      if (!window.isDestroyed()) window.destroy();
    }
  };
}

/**
 * 在隐藏 Chromium 页面内执行的纯 Canvas 2D 绘制函数（会被序列化注入页面，不能引用外部闭包）。
 * 逐层绘制 image / line / text，对齐 GraphicCanvasStage.tsx 的渲染参数（wrap="char"、lineHeight 1.15）。
 */
async function drawGraphicCanvasInPage(input: {
  canvas: GraphicCanvas;
  imageDataUrls: Record<string, string>;
}): Promise<string> {
  const { canvas, imageDataUrls } = input;
  const element = document.getElementById('c') as HTMLCanvasElement;
  element.width = canvas.width;
  element.height = canvas.height;
  const ctx = element.getContext('2d');
  if (!ctx) throw new Error('无法初始化子画布 2D 上下文。');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const loadImage = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('无法加载子画布图片图层。'));
      img.src = src;
    });

  const wrapChars = (text: string, maxWidth: number) => {
    const lines: string[] = [];
    for (const paragraph of text.split(/\r?\n/)) {
      if (!paragraph) {
        lines.push('');
        continue;
      }
      let current = '';
      for (const ch of paragraph) {
        const candidate = current + ch;
        if (current && ctx.measureText(candidate).width > maxWidth) {
          lines.push(current);
          current = ch;
        } else {
          current = candidate;
        }
      }
      if (current) lines.push(current);
    }
    return lines;
  };

  for (const layer of canvas.layers) {
    if (layer.kind === 'line') {
      ctx.fillStyle = layer.fill;
      ctx.fillRect(layer.x, layer.y, layer.width, layer.height);
    } else if (layer.kind === 'image') {
      const src = imageDataUrls[layer.fileId];
      if (!src) continue;
      const img = await loadImage(src);
      ctx.drawImage(img, layer.x, layer.y, layer.width, layer.width / layer.aspect);
    } else if (layer.kind === 'text') {
      const weight = layer.bold ? 'bold ' : '';
      ctx.font = `${weight}${layer.size}px "${layer.font}", sans-serif`;
      ctx.fillStyle = layer.fill;
      ctx.textBaseline = 'top';
      ctx.textAlign = layer.align;
      const lineHeight = layer.size * 1.15;
      const anchorX =
        layer.align === 'center'
          ? layer.x + layer.width / 2
          : layer.align === 'right'
            ? layer.x + layer.width
            : layer.x;
      const lines = wrapChars(layer.text, layer.width);
      // Konva 文本在每行垂直居中于 lineHeight 盒内，加半个行距差值与界面高度对齐。
      const verticalOffset = (lineHeight - layer.size) / 2;
      lines.forEach((line, index) => {
        ctx.fillText(line, anchorX, layer.y + index * lineHeight + verticalOffset);
      });
    }
  }
  return element.toDataURL('image/png');
}
