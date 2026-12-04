import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pbkdf2Sync } from 'node:crypto';
import worker from '../backend/worker.mjs';

export const password = 'fixture-password-not-for-deployment';
export function environment(origin) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { bind: (...params) => ({
        first: () => statement.get(...params) ?? null,
        run: () => statement.run(...params)
      }) };
    },
    batch: queries => Promise.all(queries.map(query => query.run()))
  };
  const salt = Buffer.alloc(16, 1);
  return {
    DB: db, APP_ORIGIN: origin,
    PASSWORD_VERIFIER: salt.toString('hex') + ':' + pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex'),
    GEMINI_API_KEY: 'fixture-key-not-for-deployment',
    ALLOWED_MODELS: 'gemini-fixture'
  };
}

export async function listen(env) {
  const server = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const request = new Request('http://127.0.0.1' + incoming.url, {
      method: incoming.method, headers: incoming.headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined
    });
    const response = await worker.fetch(request, env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: 'http://127.0.0.1:' + server.address().port, close: () => server.close() };
}
