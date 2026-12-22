import { jest } from '@jest/globals';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { loadConfig } from '../config.js';
import { createApp } from '../app.js';
import { MemoryStore } from '../store/memory.js';

describe('POST /v1/feedback (App Hub)', () => {
  const store = new MemoryStore();
  const app = createApp(
    store,
    loadConfig({ AUTH_MODE: 'dev', APP_ORIGIN: 'http://localhost:5173', CORS_ORIGINS: 'http://localhost:5173' }),
  );
  const sent: Record<string, unknown>[] = [];

  beforeAll(() => {
    process.env.APPHUB_FEEDBACK_BUCKET = 'apphub-feedback-test';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const capture = async (cmd: any) => (sent.push(cmd.input), {});
    jest.spyOn(DynamoDBDocumentClient.prototype, 'send').mockImplementation(capture as never);
    jest.spyOn(S3Client.prototype, 'send').mockImplementation(capture as never);
  });

  const post = (body: unknown) =>
    app.request('/v1/feedback', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer dev:user_a|ada@example.test|Ada',
      },
      body: JSON.stringify(body),
    });

  it('logs the signed-in member with an optional screenshot', async () => {
    const shot = 'data:image/png;base64,' + Buffer.from('png').toString('base64');
    const res = await post({ text: 'week view is off by a day', page: '/app/week', screenshot: shot });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(id).toMatch(/^FB-[A-Z2-9]{6}$/);
    const item = sent.find((s) => 'Item' in s)?.Item as Record<string, unknown>;
    expect(item).toMatchObject({ pk: 'accountabilabuddy', sk: id, source: 'web', status: 'open',
      reporter: { email: 'ada@example.test' }, context: { page: '/app/week' } });
    expect(sent.some((s) => s.Key === `accountabilabuddy/${id}/1-screenshot`)).toBe(true);
  });

  it('needs text', async () => {
    expect((await post({ text: ' ' })).status).toBe(400);
  });
});
