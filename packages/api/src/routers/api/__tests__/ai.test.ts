import { SourceKind } from '@hyperdx/common-utils/dist/types';
import express from 'express';
import request from 'supertest';

const mockGenerateText = jest.fn();
const mockGetAllFields = jest.fn();
const mockGetKeyValues = jest.fn();
const mockLogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};
const mockConfig = {
  AI_PROVIDER: 'anthropic',
  AI_API_KEY: 'test-key',
  AI_INCLUDE_SAMPLE_VALUES: true,
};

jest.mock('ai', () => ({
  ...jest.requireActual('ai'),
  generateText: (opts: unknown) => mockGenerateText(opts),
}));
jest.mock('@hyperdx/common-utils/dist/core/metadata', () => ({
  ...jest.requireActual('@hyperdx/common-utils/dist/core/metadata'),
  getMetadata: () => ({
    getTableMetadata: async () => ({ primary_key: '' }),
    getAllFields: mockGetAllFields,
    getKeyValues: mockGetKeyValues,
  }),
}));
jest.mock('@/config', () => ({
  ...jest.requireActual('@/config'),
  get AI_PROVIDER() {
    return mockConfig.AI_PROVIDER;
  },
  get AI_API_KEY() {
    return mockConfig.AI_API_KEY;
  },
  get AI_INCLUDE_SAMPLE_VALUES() {
    return mockConfig.AI_INCLUDE_SAMPLE_VALUES;
  },
}));
jest.mock('@/controllers/connection', () => ({
  getConnectionById: async () => ({ host: 'http://localhost:8123' }),
}));
jest.mock('@/controllers/sources', () => ({
  getSource: async () => ({
    kind: SourceKind.Log,
    name: 'Logs',
    team: 'team-id',
    connection: 'connection-id',
    from: { databaseName: 'default', tableName: 'otel_logs' },
    timestampValueExpression: 'Timestamp',
  }),
}));
jest.mock('@/utils/logger', () => ({ __esModule: true, default: mockLogger }));

import aiRouter from '@/routers/api/ai';

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  Object.assign(req, { user: { _id: 'user-id', team: 'team-id' } });
  next();
});
app.use('/ai', aiRouter);

async function getPrompt(): Promise<string> {
  await request(app)
    .post('/ai/assistant')
    .send({ text: 'errors by service', sourceId: '507f1f77bcf86cd799439011' })
    .expect(200);
  expect(mockGenerateText).toHaveBeenCalledTimes(1);
  return mockGenerateText.mock.calls[0][0].prompt;
}

describe('POST /ai/assistant', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockConfig.AI_INCLUDE_SAMPLE_VALUES = true;
    mockGenerateText.mockResolvedValue({
      output: {
        displayType: 'line',
        select: [{ aggFn: 'count', valueExpression: '' }],
        groupBy: '',
        timeRange: 'last 1 hour',
      },
    });
    mockGetAllFields.mockResolvedValue([
      { path: ['ServiceName'], type: 'String', jsType: 'string' },
      { path: ['Body'], type: 'String', jsType: 'string' },
    ]);
    mockGetKeyValues.mockResolvedValue([
      { key: 'ServiceName', value: ['checkout'] },
      {
        key: 'Body',
        value: ['Authorization: Bearer abc123', 'GET /cb?token=s3cr3t&page=2'],
      },
      { key: 'SeverityNumber', value: [9, 17] },
      {
        key: 'LogAttributes',
        value: [{ password: 'hunter2', url: 'https://u:pw@db.test/' }],
      },
    ]);
  });

  it('redacts secrets in sample values without dropping the rest', async () => {
    const prompt = await getPrompt();

    expect(prompt).not.toContain('abc123');
    expect(prompt).not.toContain('s3cr3t');
    expect(prompt).toContain(
      JSON.stringify([
        { key: 'ServiceName', value: ['checkout'] },
        {
          key: 'Body',
          value: [
            'Authorization: Bearer [REDACTED]',
            'GET /cb?token=[REDACTED]&page=2',
          ],
        },
        { key: 'SeverityNumber', value: [9, 17] },
        {
          key: 'LogAttributes',
          value: [
            {
              password: '[REDACTED]',
              url: 'https://[REDACTED]:[REDACTED]@db.test/',
            },
          ],
        },
      ]),
    );
  });

  it('does not sample fields whose name marks them as secret', async () => {
    mockGetAllFields.mockResolvedValue(
      [
        ['ServiceName'],
        ['LogAttributes', 'password'],
        ['LogAttributes', 'http.request.header.x-api-key'],
        ['LogAttributes', 'gen_ai.usage.input_tokens'],
      ].map(path => ({ path, type: 'String', jsType: 'string' })),
    );

    const prompt = await getPrompt();

    const { keys } = mockGetKeyValues.mock.calls[0][0];
    expect([...keys].sort()).toEqual([
      "LogAttributes['gen_ai.usage.input_tokens']",
      'ServiceName',
    ]);
    expect(prompt).toContain("LogAttributes['password']");
  });

  it('sends only field names and types when sample values are disabled', async () => {
    mockConfig.AI_INCLUDE_SAMPLE_VALUES = false;

    const prompt = await getPrompt();

    expect(mockGetKeyValues).not.toHaveBeenCalled();
    expect(prompt).not.toContain('checkout');
    expect(prompt).not.toContain('example values');
    expect(prompt).toContain('{"field":"ServiceName","type":"String"}');
  });

  it('does not log the prompt or sample values', async () => {
    const prompt = await getPrompt();

    const logged = JSON.stringify(
      Object.values(mockLogger).flatMap(fn => fn.mock.calls),
    );
    expect(logged).not.toContain(JSON.stringify(prompt).slice(1, -1));
    expect(logged).not.toContain('checkout');
  });
});
