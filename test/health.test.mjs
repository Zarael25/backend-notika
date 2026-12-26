import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../dist/main.js';

test('health responds without Atlas and only under the versioned prefix', async t => {
  const app = await createApp();
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const response = await fetch(base + '/api/v1/health');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', service: 'Notika API', version: '1.0.0' });
  assert.equal((await fetch(base + '/health')).status, 404);
});

test('readiness returns 503 offline without disclosing connection details', async t => {
  const app = await createApp();
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const result = await fetch(await app.getUrl() + '/api/v1/health/ready');
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { status: 'unavailable' });
});

test('validation and missing routes never echo input', async t => {
  const app = await createApp();
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  for (const path of ['/api/v1/health?demo=private-example','/api/v1/health/ready?demo=private-example','/private-example']) {
    const response = await fetch(base + path);
    const body = await response.json();
    assert.equal(response.status, path.startsWith('/api') ? 400 : 404);
    assert.equal(body.statusCode, response.status);
    assert.equal(body.code, response.status === 400 ? 'BAD_REQUEST' : 'NOT_FOUND');
    assert.equal(typeof body.message, 'string');
    assert(!JSON.stringify(body).includes('private-example'));
  }
});

test('Swagger serves both endpoints and their response codes', async t => {
  const app = await createApp();
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  assert.equal((await fetch(base + '/api/docs')).status, 200);
  const spec = await (await fetch(base + '/api/docs.json')).json();
  assert.deepEqual(Object.keys(spec.paths['/api/v1/health'].get.responses), ['200','400']);
  assert.deepEqual(Object.keys(spec.paths['/api/v1/health/ready'].get.responses), ['200','400','503']);
});
