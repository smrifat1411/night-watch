import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupDocs } from '../src/docs.js';
import { configureApp } from '../src/setup.js';

let app: NestExpressApplication;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
  configureApp(app);
  setupDocs(app);
  await app.init();
});

afterAll(() => app.close());

describe('API docs', () => {
  it('serves the reference page', () => request(app.getHttpServer()).get('/docs').expect(200).expect('content-type', /html/));

  it('sends the bare base URL to the reference', () => request(app.getHttpServer()).get('/').expect(302).expect('location', '/docs'));

  it('documents answers the service really gives, for its examples sent in order', async () => {
    const { body: doc } = await request(app.getHttpServer()).get('/docs-json').expect(200);
    const decide = doc.paths['/decide'].post;
    const replies = [];
    for (const example of Object.values<{ value: object }>(decide.requestBody.content['application/json'].examples)) {
      replies.push((await request(app.getHttpServer()).post('/decide').send(example.value).expect(200)).body);
    }
    const documented = decide.responses['200'].content['application/json'].examples;
    expect(replies[0]).toEqual(documented.ack.value);
    expect(replies[3]).toEqual(documented.held.value);
  });
});
