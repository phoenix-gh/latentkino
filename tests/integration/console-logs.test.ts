import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleLlmLogger } from '../../src/features/logs/console';
import { writeLlmConsole } from '../../src/shared/console-log';
import type { LlmLogEntry } from '../../src/shared/llm-log';

const input = {
  provider: 'P',
  model: 'm',
  endpoint: 'http://localhost',
  context: {},
  request: { messages: [] },
};

const completedEntry: LlmLogEntry = {
  ...input,
  id: '12345678-abcd-4321-abcd-123456789012',
  startedAt: '2026-10-25T00:00:00.000Z',
  finishedAt: '2026-10-25T00:00:01.250Z',
  durationMs: 1250,
  status: 'succeeded',
  httpStatus: 200,
  context: {
    stage: '素材图片提示词',
    projectName: '测试项目',
    template: { key: 'asset', label: '素材模板', revision: 3, customized: true },
  },
  request: {
    messages: [
      { role: 'system', content: '写一个分镜。' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '清晨的街道\n保持中文换行。' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
        ],
      },
    ],
  },
  response: { choices: [{ message: { content: '镜头缓缓推进。\n行人走过街道。' } }] },
};

afterEach(() => vi.restoreAllMocks());

function captureConsole() {
  const group = vi.spyOn(console, 'groupCollapsed').mockImplementation(() => {});
  const end = vi.spyOn(console, 'groupEnd').mockImplementation(() => {});
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  return { group, end, info, error, warn };
}

test('console logger emits request and completion, releases pending entries and tolerates broken console', () => {
  const emit = vi.fn();
  const logger = new ConsoleLlmLogger(emit);
  const id = logger.start(input);
  logger.finish(id, { status: 'succeeded', response: { ok: true } });
  logger.finish(id, { status: 'failed' });
  expect(emit).toHaveBeenCalledTimes(2);
  expect(emit.mock.calls[0][0]).toMatchObject({ id, status: 'pending' });
  expect(emit.mock.calls[1][0]).toMatchObject({ id, status: 'succeeded', response: { ok: true } });
  const broken = new ConsoleLlmLogger(() => {
    throw Error('closed');
  });
  expect(() => broken.finish(broken.start(input), { status: 'succeeded' })).not.toThrow();
});
test('completed requests expose readable messages and replies alongside complete structured data', () => {
  const output = captureConsole();

  writeLlmConsole(completedEntry);

  expect(output.group).toHaveBeenCalledWith(
    expect.stringMatching(/\[LLM\].*已完成.*素材图片提示词.*m.*1\.25 s.*12345678/),
  );
  expect(output.info).toHaveBeenCalledWith(
    '[LLM] 请求信息',
    expect.objectContaining({ id: completedEntry.id, httpStatus: 200, provider: 'P' }),
  );
  expect(output.info).toHaveBeenCalledWith('[LLM] 业务上下文 / 模板', completedEntry.context);
  expect(output.info).toHaveBeenCalledWith(expect.stringContaining('system\n写一个分镜。'));
  expect(output.info).toHaveBeenCalledWith(
    expect.stringContaining('user\n清晨的街道\n保持中文换行。'),
  );
  expect(output.info).toHaveBeenCalledWith('[LLM] 实际请求 JSON', completedEntry.request);
  expect(output.info).toHaveBeenCalledWith('[LLM] 返回正文\n镜头缓缓推进。\n行人走过街道。');
  expect(output.info).toHaveBeenCalledWith('[LLM] 实际返回 JSON', completedEntry.response);
  expect(output.info).toHaveBeenCalledWith('[LLM] 完整日志', completedEntry);
  expect(output.error).not.toHaveBeenCalled();
  expect(output.end).toHaveBeenCalledTimes(1);
});

test('Responses input and completed output display text without reasoning or image payloads', () => {
  const output = captureConsole();
  const entry: LlmLogEntry = {
    ...completedEntry,
    request: {
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: '描述这个画面。' },
            { type: 'input_image', image_url: 'data:image/png;base64,aGVsbG8=' },
          ],
        },
      ],
    },
    response: {
      status: 'completed',
      output: [
        { type: 'reasoning', content: [{ type: 'output_text', text: '内部推理' }] },
        {
          type: 'message',
          status: 'completed',
          content: [{ type: 'output_text', text: '宁静的清晨。' }],
        },
      ],
    },
  };

  writeLlmConsole(entry);

  expect(output.info).toHaveBeenCalledWith(expect.stringContaining('user\n描述这个画面。'));
  expect(output.info).toHaveBeenCalledWith('[LLM] 返回正文\n宁静的清晨。');
  const readableLines = output.info.mock.calls.filter((arguments_) => arguments_.length === 1);
  expect(JSON.stringify(readableLines)).not.toContain('内部推理');
  expect(JSON.stringify(readableLines)).not.toContain('base64');
});

test('pending and terminal groups close synchronously and share a request identifier', () => {
  const output = captureConsole();
  const logger = new ConsoleLlmLogger(writeLlmConsole);

  const id = logger.start(input);
  expect(output.end).toHaveBeenCalledTimes(1);
  logger.finish(id, { status: 'succeeded', response: { choices: [] } });

  expect(output.group.mock.calls[0][0]).toContain('请求中');
  expect(output.group.mock.calls[1][0]).toContain('已完成');
  expect(output.group.mock.calls.every(([title]) => String(title).includes(id.slice(0, 8)))).toBe(
    true,
  );
  expect(output.end).toHaveBeenCalledTimes(2);
  expect(output.end.mock.invocationCallOrder[0]).toBeLessThan(
    output.group.mock.invocationCallOrder[1],
  );
});

test('failures and interruptions retain their console severity and raw non-JSON replies', () => {
  const output = captureConsole();
  const failure: LlmLogEntry = {
    ...completedEntry,
    status: 'failed',
    durationMs: 230,
    httpStatus: 502,
    error: '服务暂时不可用',
    response: '<html>Bad Gateway</html>',
  };
  const interruption: LlmLogEntry = { ...completedEntry, status: 'interrupted' };

  writeLlmConsole(failure);
  writeLlmConsole(interruption);

  expect(output.group.mock.calls[0][0]).toContain('失败');
  expect(output.group.mock.calls[0][0]).toContain('230 ms');
  expect(output.error).toHaveBeenCalledWith('[LLM] 请求错误', '服务暂时不可用');
  expect(output.error).toHaveBeenCalledWith('[LLM] 完整日志', failure);
  expect(output.info).toHaveBeenCalledWith('[LLM] 返回正文\n<html>Bad Gateway</html>');
  expect(output.warn).toHaveBeenCalledWith('[LLM] 完整日志', interruption);
  expect(output.group.mock.calls[1][0]).toContain('已中断');
});

test('interruption reasons stay warnings without producing a failed request error', () => {
  const output = captureConsole();
  const interruption: LlmLogEntry = {
    ...completedEntry,
    status: 'interrupted',
    error: '用户取消了请求',
  };

  writeLlmConsole(interruption);

  expect(output.warn).toHaveBeenCalledWith('[LLM] 中断原因', '用户取消了请求');
  expect(output.warn).toHaveBeenCalledWith('[LLM] 完整日志', interruption);
  expect(output.error).not.toHaveBeenCalled();
});

test('all detail lines remain visible when Console is filtered by the LLM prefix', () => {
  const output = captureConsole();

  writeLlmConsole(completedEntry);
  writeLlmConsole({ ...completedEntry, status: 'failed', error: '请求失败' });
  writeLlmConsole({ ...completedEntry, status: 'interrupted', error: '请求取消' });
  writeLlmConsole({
    ...completedEntry,
    request: { input: '直接输入正文' },
    error: '补充说明',
  });

  const detailLines = [
    ...output.info.mock.calls,
    ...output.error.mock.calls,
    ...output.warn.mock.calls,
  ];
  expect(detailLines.length).toBeGreaterThan(0);
  for (const [label] of detailLines) expect(label).toMatch(/^\[LLM\]/);
});

test('broken console output never escapes into application events and still closes an opened group', () => {
  const output = captureConsole();
  output.info.mockImplementation(() => {
    throw Error('Console closed');
  });

  expect(() => writeLlmConsole(completedEntry)).not.toThrow();
  expect(output.end).toHaveBeenCalledTimes(1);

  output.group.mockImplementation(() => {
    throw Error('Console unavailable');
  });
  expect(() => writeLlmConsole(completedEntry)).not.toThrow();
});

/** 本地时间的时:分:秒，和控制台标题里的格式一致。 */
function localClock(iso: string) {
  const time = new Date(iso);
  return [time.getHours(), time.getMinutes(), time.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

test('日志标题开头带本地时间：请求中显示开始时间，结束后显示结束时间', () => {
  const output = captureConsole();
  const { finishedAt: _finishedAt, durationMs: _durationMs, ...started } = completedEntry;

  writeLlmConsole({ ...started, status: 'pending' });
  writeLlmConsole(completedEntry);

  const [pendingTitle, finishedTitle] = output.group.mock.calls.map(([title]) => String(title));
  expect(pendingTitle.startsWith(`[LLM] ${localClock(completedEntry.startedAt)} · 请求中`)).toBe(
    true,
  );
  expect(finishedTitle.startsWith(`[LLM] ${localClock(completedEntry.finishedAt!)} · 已完成`)).toBe(
    true,
  );
});
