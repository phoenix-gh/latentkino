import { test, expect, vi } from 'vitest';
import { ConsoleLlmLogger } from '../../src/features/logs/console';
import { writeLlmConsole } from '../../src/shared/console-log';
const input = {
  provider: 'P',
  model: 'm',
  endpoint: 'http://localhost',
  context: {},
  request: { messages: [] },
};
test('console logger emits request and completion, releases pending entries and tolerates broken console', () => {
  const emit = vi.fn(),
    logger = new ConsoleLlmLogger(emit),
    id = logger.start(input);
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
test('renderer prints structured request data and uses console error for failures', () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {}),
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const logger = new ConsoleLlmLogger(writeLlmConsole),
      id = logger.start(input);
    logger.finish(id, { status: 'failed', error: 'rejected' });
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('[LLM] pending'),
      expect.objectContaining({ request: input.request }),
    );
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('[LLM] failed'),
      expect.objectContaining({ error: 'rejected' }),
    );
  } finally {
    info.mockRestore();
    error.mockRestore();
  }
});
