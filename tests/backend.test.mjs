import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../backend/worker.mjs';
import { environment, password } from './fixture.mjs';

test('private API, origin validation, sessions, model allowlist and atomic usage limits', async context => {
  const origin = 'https://example.github.io';
  const env = environment(origin);
  env.DAILY_LIMIT = '2';
  env.MINUTE_LIMIT = '20';
  const upstream = context.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(request.headers['x-goog-api-key'], env.GEMINI_API_KEY);
    if (url.includes('?')) return Response.json({ models: [
      { name: 'models/gemini-fixture', displayName: 'Fixture', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/not-allowed', supportedGenerationMethods: ['generateContent'] }
    ] });
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'fixture' }] } }] });
  });
  async function send(path, { body, token, method, customOrigin } = {}) {
    return worker.fetch(new Request('https://backend.example/api/' + path, {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers: { Origin: customOrigin || origin, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    }), env);
  }
  assert.equal((await send('generate', { body: {} })).status, 401);
  assert.equal((await send('login', { body: { password }, customOrigin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await send('login', { body: { password: 'wrong' } })).status, 401);
  assert.equal(upstream.mock.callCount(), 0);
  const login = await send('login', { body: { password } });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  assert.equal(token.length, 64);
  assert.deepEqual(await (await send('models', { token })).json(), [{ name: 'gemini-fixture', label: 'Fixture' }]);
  assert.equal((await send('generate', { token, body: { model: 'wrong', parts: [{ text: 'task' }] } })).status, 400);
  const calls = await Promise.all(Array.from({ length: 4 }, () =>
    send('generate', { token, body: { model: 'gemini-fixture', parts: [{ text: 'task' }] } })));
  assert.deepEqual(calls.map(response => response.status).sort(), [200, 200, 429, 429]);
  assert.equal(upstream.mock.callCount(), 3);
  const usage = await (await send('usage', { token })).json();
  assert.equal(usage.used, 2);
  assert.equal(usage.limit, 2);
  await send('records/tracker', { token, method: 'PUT', body: { count: 6, done: [1] } });
  assert.deepEqual(await (await send('records/tracker', { token })).json(), { count: 6, done: [1] });
  await send('logout', { token, method: 'POST' });
  assert.equal((await send('usage', { token })).status, 401);
});

test('reference verification checks Crossref and the DOI resolver without following publisher redirects', async context => {
  const env = environment('https://example.github.io');
  const doi = '10.1234/example';
  const mock = context.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://api.crossref.org/works/10.1234%2Fexample') {
      return Response.json({ message: { DOI: doi, title: ['Verified source'], published: { 'date-parts': [[2024]] } } });
    }
    assert.equal(url, 'https://doi.org/' + doi);
    assert.equal(options.redirect, 'manual');
    return new Response(null, { status: 302, headers: { Location: 'https://publisher.example/article' } });
  });
  const login = await worker.fetch(new Request('https://backend.example/api/login', {
    method: 'POST', body: JSON.stringify({ password })
  }), env);
  const { token } = await login.json();
  const request = value => worker.fetch(new Request('https://backend.example/api/reference?doi=' + encodeURIComponent(value), {
    headers: { Authorization: 'Bearer ' + token }
  }), env);
  assert.equal((await request('https://external.example/')).status, 400);
  const reference = await (await request(doi)).json();
  assert.equal(reference.url, 'https://doi.org/' + doi);
  assert.equal(reference.title, 'Verified source');
  assert.equal(mock.mock.callCount(), 2);
});
