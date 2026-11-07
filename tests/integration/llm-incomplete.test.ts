/**
 * 模型输出被截断时（内容过滤、长度上限），提示要写明真实原因，而不是笼统的“未返回可用文字”。
 * 网关常见做法：HTTP 200，Responses 的 status 为 incomplete 并给出 incomplete_details.reason；
 * Chat Completions 的 finish_reason 为 content_filter 或 length。
 */
import { test, expect } from 'vitest';
import { createServer, type ServerResponse } from 'node:http';
import { LlmClient } from '../../src/features/authoring/llm-client';

async function withServer(
  handler: (body: any, response: ServerResponse) => void,
  run: (baseUrl: string) => Promise<void>,
) {
  const server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => (raw += chunk));
    request.on('end', () => handler(JSON.parse(raw || '{}'), response));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as any).port}/v1`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const model: any = { model: 'chosen', timeoutMs: 5000 };
const responsesProvider = (baseUrl: string): any => ({
  baseUrl,
  apiKey: 'k',
  headers: [],
  apiType: 'responses',
});
const chatProvider = (baseUrl: string): any => ({ baseUrl, apiKey: 'k', headers: [] });

function json(response: ServerResponse, data: unknown) {
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(data));
}

function incompleteResponse(reason: string) {
  return {
    id: 'r',
    object: 'response',
    status: 'incomplete',
    incomplete_details: { reason },
    output: [
      {
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: '{"en": "subject_definitions:' }],
      },
    ],
  };
}

test('Responses 被内容过滤截断时，提示内容过滤并建议换模型', () =>
  withServer(
    (_body, response) => json(response, incompleteResponse('content_filter')),
    async (baseUrl) => {
      await expect(
        new LlmClient().generate(responsesProvider(baseUrl), model, [
          { role: 'user', content: '写' },
        ]),
      ).rejects.toMatchObject({
        code: 'LLM_OUTPUT_FILTERED',
        message: expect.stringContaining('内容过滤'),
      });
    },
  ));

test('Responses 超过输出长度上限时，提示长度上限', () =>
  withServer(
    (_body, response) => json(response, incompleteResponse('max_output_tokens')),
    async (baseUrl) => {
      await expect(
        new LlmClient().generate(responsesProvider(baseUrl), model, [
          { role: 'user', content: '写' },
        ]),
      ).rejects.toMatchObject({
        code: 'LLM_OUTPUT_TRUNCATED',
        message: expect.stringContaining('长度上限'),
      });
    },
  ));

test('Chat Completions 的 finish_reason 为 content_filter 时，提示内容过滤', () =>
  withServer(
    (_body, response) =>
      json(response, {
        id: 'c',
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            finish_reason: 'content_filter',
            message: { role: 'assistant', content: '' },
          },
        ],
      }),
    async (baseUrl) => {
      await expect(
        new LlmClient().generate(chatProvider(baseUrl), model, [{ role: 'user', content: '写' }]),
      ).rejects.toMatchObject({ code: 'LLM_OUTPUT_FILTERED' });
    },
  ));

test('Responses 流式以 response.incomplete 结束时，提示内容过滤', () =>
  withServer(
    (_body, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (data: unknown) => response.write(`data: ${JSON.stringify(data)}\n\n`);
      send({ type: 'response.output_text.delta', delta: '第一幕', item_id: 'i', output_index: 0 });
      send({ type: 'response.incomplete', response: incompleteResponse('content_filter') });
      response.end();
    },
    async (baseUrl) => {
      await expect(
        new LlmClient().generate(
          responsesProvider(baseUrl),
          model,
          [{ role: 'user', content: '写' }],
          {},
          { onText: () => {} },
        ),
      ).rejects.toMatchObject({ code: 'LLM_OUTPUT_FILTERED' });
    },
  ));
