import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Express } from 'express';
import { DocumentBuilder, SwaggerModule, type ExampleObject, type SchemaObject } from '@nestjs/swagger';
import { apiReference } from '@scalar/nestjs-api-reference';
import { z } from 'zod';
import { schemas } from './decide/event.schema.js';

const DESCRIPTION = `Night Watch scores one bank's night of events, one request per event, and answers each with a decision.

To try it, open \`POST /decide\`, pick an example and press *Test Request*. Send the examples in order
(\`SESSION_START\` first). A night is keyed by \`session_id\`: change it to start a fresh night.

- Events are processed in \`seq\` order per night, whatever order they arrive in. An event that arrives early waits
  for the missing seqs, at most \`gap_timeout_ms\` (from \`SESSION_START\`); then the missing seqs are given up and a
  late copy is answered \`409 STALE_SEQ\`.
- A duplicate delivery (same \`session_id\` and \`seq\`, same payload) gets the stored answer again; a different payload
  is \`409 PAYLOAD_MISMATCH\`.
- Rules arrive in plain English in \`config.rules\` and \`RULES_UPDATE\`, and are compiled to exact rules when they arrive.
- Money events (\`TRANSFER\`, \`MFS_CASHOUT\`, \`CARD_PAYMENT\`, \`BILL_PAY\`, \`SALARY_CREDIT\`, \`REMITTANCE_IN\`) carry
  \`balance_after\` and the \`facts\` the matched rules read.`;

const customer = {
  id: 'C-113',
  segment: 'SALARIED',
  age_band: '26-35',
  avg_monthly_out: 30000,
  home_geo: 'Rajshahi',
  account_age_days: 1460,
  last_active_days: 1,
};
const at = (time: string) => ({ ts: `2026-12-10T${time}:00+06:00`, received_at: `2026-12-10T${time}:00+06:00` });

// The sample night shipped with the problem statement, shortened: start, a failed login, a SIM swap, a transfer, end.
const examples: Record<string, ExampleObject> = {
  start: {
    summary: '1. SESSION_START',
    value: {
      session_id: 'DEMO-1',
      seq: 1,
      type: 'SESSION_START',
      ...at('22:30'),
      config: {
        night_start: '2026-12-10T22:30:00+06:00',
        night_end: '2026-12-11T04:00:00+06:00',
        hold_capacity_per_hour: 5,
        gap_timeout_ms: 1500,
        accounts: [{ account_id: 'A-113', customer_id: 'C-113', balance: 80000 }],
        rules: {
          version: 'R-1',
          default: { decision: 'APPROVE', reason: 'NONE' },
          rules: [
            {
              id: 'R-ATO-03',
              priority: 20,
              enabled: true,
              text: "If the customer has failed to log in 1 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, put it on hold as an account takeover.",
            },
          ],
        },
      },
    },
  },
  login: {
    summary: '2. LOGIN (failed)',
    value: { session_id: 'DEMO-1', seq: 2, type: 'LOGIN', ...at('23:00'), customer, device_id: 'D-ff02', geo: 'Dhaka', success: false },
  },
  simSwap: {
    summary: '3. SIM_SWAP',
    value: { session_id: 'DEMO-1', seq: 3, type: 'SIM_SWAP', ...at('23:05'), customer },
  },
  transfer: {
    summary: '4. TRANSFER (held)',
    value: {
      session_id: 'DEMO-1',
      seq: 4,
      type: 'TRANSFER',
      ...at('23:20'),
      customer,
      account_id: 'A-113',
      rail: 'NPSB',
      device_id: 'D-ff02',
      geo: 'Dhaka',
      counterparty: { account_id: 'X-771', bank: 'Eastern Bank', name: 'Rakib Traders', first_seen: null },
      amount: 15000,
      memo: 'invest bonus',
    },
  },
  end: {
    summary: '5. SESSION_END',
    value: { session_id: 'DEMO-1', seq: 5, type: 'SESSION_END', ...at('23:30') },
  },
};

const errors = (...codes: string[]): Record<string, ExampleObject> =>
  Object.fromEntries(codes.map((code) => [code, { value: { error: code } }]));
const errorBody: SchemaObject = { type: 'object', properties: { error: { type: 'string' } }, required: ['error'] };
const json = (schema: SchemaObject, examples: Record<string, ExampleObject>) => ({
  content: { 'application/json': { schema, examples } },
});

export function setupDocs(app: NestExpressApplication): void {
  const builder = new DocumentBuilder().setTitle('Night Watch API').setVersion('1.0').setDescription(DESCRIPTION);
  const host = process.env.RAILWAY_PUBLIC_DOMAIN; // set by Railway; without it the code samples read `curl /decide`
  if (host) builder.addServer(`https://${host}`);
  const config = builder.build();
  const document = SwaggerModule.createDocument(app, config);

  const events = Object.values(schemas).map(
    (schema) =>
      z.toJSONSchema(schema, {
        target: 'openapi-3.0',
        io: 'input',
        unrepresentable: 'any',
        override: ({ jsonSchema }) => {
          // z.int() adds the safe-integer bounds, which only clutter the reference
          if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
          if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum;
        },
      }) as SchemaObject,
  );
  document.paths['/decide'].post = {
    ...document.paths['/decide'].post,
    summary: 'Decide one event',
    description: 'Every event type shares `session_id`, `seq`, `type`, `ts` and `received_at`. The body is read as JSON whatever the Content-Type.',
    requestBody: { required: true, ...json({ oneOf: events, discriminator: { propertyName: 'type' } }, examples) },
    responses: {
      200: {
        description: '`ACK` for events that move no money; `APPROVE`, `HOLD` or `DECLINE` with `balance_after` and `facts` for money events.',
        ...json(
          {
            type: 'object',
            properties: {
              decision: { type: 'string', enum: ['ACK', 'APPROVE', 'HOLD', 'DECLINE'] },
              reason_codes: { type: 'array', items: { type: 'string' } },
              matched_rules: { type: 'array', items: { type: 'string' } },
              actions: { type: 'array', items: { type: 'string' } },
              balance_after: { type: 'integer' },
              facts: { type: 'object', additionalProperties: true },
              explanation: { type: 'string' },
            },
            required: ['decision', 'reason_codes', 'matched_rules', 'actions'],
          },
          {
            ack: { value: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] } },
            held: {
              summary: 'Reply to example 4',
              value: {
                decision: 'HOLD',
                reason_codes: ['ACCOUNT_TAKEOVER'],
                matched_rules: ['R-ATO-03'],
                actions: [],
                facts: { 'f.failed_logins_45m': 1, 'f.mins_since_sim_swap': 15 },
                balance_after: 65000,
                explanation: 'HOLD: ACCOUNT_TAKEOVER (rules R-ATO-03 matched).',
              },
            },
          },
        ),
      },
      400: {
        description: 'The event cannot be read or refers to something unknown.',
        ...json(errorBody, errors('MALFORMED_JSON', 'MISSING_FIELD', 'INVALID_FIELD', 'UNKNOWN_TYPE', 'UNKNOWN_SESSION', 'UNKNOWN_ACCOUNT')),
      },
      409: { description: 'A seq that was given up, or a duplicate seq with a different payload.', ...json(errorBody, errors('STALE_SEQ', 'PAYLOAD_MISMATCH')) },
      422: { description: 'The ruleset cannot be compiled.', ...json(errorBody, errors('COMPILATION_FAILED')) },
    },
  };
  document.paths['/health'].get = {
    ...document.paths['/health'].get,
    summary: 'Liveness check',
    responses: { 200: { description: 'The service is up.', ...json({ type: 'object' }, { ok: { value: { status: 'ok' } } }) } },
  };

  SwaggerModule.setup('docs', app, document, { ui: false });
  app.use('/docs', apiReference({ content: document }));
  const server: Express = app.getHttpAdapter().getInstance();
  server.get('/', (_req, res) => res.redirect('/docs')); // the bare base URL opens the reference
}
