import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
export async function continuousServer(videoPath: string, imagePath: string) {
  const submissions: any[] = [],
    requests: any[] = [],
    history = new Map<string, any>();
  let fail = false,
    uploads = 0,
    gate: Promise<void> | undefined;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/upload/image') {
      uploads++;
      res.end(JSON.stringify({ name: 'continuation.png', subfolder: '', type: 'input' }));
      return;
    }
    const body = raw.length ? JSON.parse(raw.toString()) : {};
    if (req.url === '/v1/chat/completions') {
      requests.push(body);
      const waiting = gate;
      gate = undefined;
      if (waiting) await waiting;
      const system = body.messages[0].content;
      const text = system.includes('type(character/scene/prop)')
        ? JSON.stringify([
            {
              name: '林间女孩',
              type: 'character',
              description: '穿着黄色雨衣的女孩',
              prompt: 'A girl in a yellow raincoat',
            },
          ])
        : system.includes('按叙事分镜')
          ? JSON.stringify([
              {
                title: '推开木门',
                description: '女孩站在木门前，林间透入晨光',
                shots: [{ start: 0, end: 1, text: '镜头缓慢向前' }],
                seconds: 1,
                assetNames: ['林间女孩'],
              },
              {
                title: '走进森林',
                description: '女孩走进森林',
                shots: [{ start: 0, end: 1, text: '跟随前行' }],
                seconds: 1,
                assetNames: ['林间女孩'],
              },
            ])
          : system.includes('将完整视频内容拆分')
            ? JSON.stringify({
                segments: [
                  { title: '穿过树林', description: '沿林间小路持续前行', seconds: 1 },
                  { title: '抵达溪边', description: '保持前进抵达溪边', seconds: 1 },
                  { title: '沿溪前行', description: '沿溪流继续前行', seconds: 1 },
                ],
              })
            : system.includes('将用户文字创意展开')
              ? '镜头沿森林小路缓慢向前，保持速度和方向。'
              : JSON.stringify({
                  zh: '镜头持续向前移动，不停顿。',
                  en: 'Continue moving forward steadily without stopping.',
                });
      res.end(JSON.stringify({ choices: [{ message: { content: text } }] }));
    } else if (req.url === '/object_info')
      res.end(JSON.stringify({ SaveVideo: {}, SaveImage: {} }));
    else if (req.url === '/prompt') {
      const node = body.prompt['1'];
      submissions.push(node);
      const bad = fail;
      fail = false;
      history.set(body.prompt_id, {
        outputs: bad
          ? {}
          : {
              '1':
                node.class_type === 'SaveImage'
                  ? { images: [{ filename: 'initial.png', type: 'output' }] }
                  : { videos: [{ filename: 'clip.mp4', type: 'output' }] },
            },
        status: { completed: true, status_str: bad ? 'error' : 'success' },
      });
      res.end(JSON.stringify({ prompt_id: body.prompt_id }));
    } else if (req.url?.startsWith('/history/')) {
      const id = req.url.slice(9);
      res.end(JSON.stringify(history.has(id) ? { [id]: history.get(id) } : {}));
    } else if (req.url?.startsWith('/history?'))
      res.end(JSON.stringify(Object.fromEntries(history)));
    else if (req.url === '/queue')
      res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
    else if (req.url?.startsWith('/view?')) {
      const isImage =
        new URL(req.url, 'http://local').searchParams.get('filename') === 'initial.png';
      res.setHeader('Content-Type', isImage ? 'image/png' : 'video/mp4');
      res.end(readFileSync(isImage ? imagePath : videoPath));
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as any).port}`,
    submissions,
    requests,
    get uploads() {
      return uploads;
    },
    holdNext() {
      let release!: () => void;
      gate = new Promise<void>((r) => (release = r));
      return release;
    },
    failNext() {
      fail = true;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
