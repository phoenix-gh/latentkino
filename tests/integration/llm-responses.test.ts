import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { LlmClient } from '../../src/features/authoring/llm-client';
test('Responses maps multimodal input, token limits and ordered output without retries', async () => {
  const requests: any[] = [];
  let reply: any = {
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [] },
      {
        type: 'message',
        content: [
          { type: 'output_text', text: '第一行' },
          { type: 'output_text', text: '第二行' },
        ],
      },
    ],
  };
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ path: req.url, body: JSON.parse(raw), key: req.headers.authorization });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(reply));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const provider: any = {
      apiType: 'responses',
      baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
      apiKey: 'mock',
      headers: [],
    };
    const model = {
      id: 'm',
      name: 'm',
      model: 'chosen',
      timeoutMs: 1000,
      maxTokens: 500,
      tokenLimitField: 'max_completion_tokens' as const,
    };
    const events: any[] = [];
    const client = new LlmClient({
      start: (entry: any) => {
        events.push(entry);
        return String(events.length);
      },
      finish: (_id: string, entry: any) => {
        events.push(entry);
      },
    } as any);
    expect(
      await client.generate(provider, model, [
        { role: 'system', content: '规则' },
        {
          role: 'user',
          content: [
            { type: 'text', text: '描述' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          ],
        },
      ]),
    ).toBe('第一行第二行');
    expect(requests[0]).toMatchObject({
      path: '/v1/responses',
      key: 'Bearer mock',
      body: {
        model: 'chosen',
        stream: false,
        max_output_tokens: 500,
        input: [
          { role: 'system', content: [{ type: 'input_text', text: '规则' }] },
          {
            role: 'user',
            content: [
              { type: 'input_text', text: '描述' },
              { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
            ],
          },
        ],
      },
    });
    expect(requests[0].body.messages).toBeUndefined();
    expect(requests[0].body.max_completion_tokens).toBeUndefined();
    // 截断的输出说明截断原因；其余无可用文字的回复仍按无效响应处理。
    for (const [bad, code] of [
      [
        {
          status: 'incomplete',
          output: [{ type: 'message', content: [{ type: 'output_text', text: '截断' }] }],
        },
        'LLM_OUTPUT_TRUNCATED',
      ],
      [{ status: 'failed', error: { message: 'failure' } }, 'LLM_INVALID_RESPONSE'],
      [
        {
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'refusal', refusal: '拒绝' }] }],
        },
        'LLM_INVALID_RESPONSE',
      ],
    ] as const) {
      reply = bad;
      await expect(client.generate(provider, model, [])).rejects.toMatchObject({ code });
    }
    expect(requests).toHaveLength(4);
    expect(events[0]).toMatchObject({
      endpoint: provider.baseUrl + '/responses',
      request: requests[0].body,
    });
    expect(events[1]).toMatchObject({ status: 'succeeded', response: { status: 'completed' } });
    expect(events.filter((event) => event.status === 'failed')).toHaveLength(3);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
