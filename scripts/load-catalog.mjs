import assert from 'node:assert/strict';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { configuration, createApp } from '../server/app.mjs';

const clients = 8;
const requests = 240;
const app = createApp({ ...configuration({}), databasePath: ':memory:' });
app.server.listen(0, '127.0.0.1');
await once(app.server, 'listening');
const base = `http://127.0.0.1:${app.server.address().port}`;

async function get(path) {
  const result = await fetch(base + path, { signal: AbortSignal.timeout(10_000) });
  assert.equal(result.status, 200);
  return result.json();
}

async function run(path, verify) {
  await Promise.all(Array.from({ length: clients }, () => get(path)));
  const latencies = [];
  const started = performance.now();
  const workers = Array.from({ length: clients }, async () => {
    for (let request = 0; request < requests / clients; request++) {
      const began = performance.now();
      verify(await get(path));
      latencies.push(performance.now() - began);
    }
  });
  const outcomes = await Promise.allSettled(workers);
  const failure = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failure) throw failure.reason;
  const throughput = requests * 1000 / (performance.now() - started);
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.ceil(latencies.length * 0.95) - 1];
  console.log(`${path}: ${requests} successful, ${throughput.toFixed(1)} requests/s, p95 ${p95.toFixed(2)} ms`);
}

try {
  const catalog = await get('/api/products');
  assert.equal(catalog.products.length, 70);
  const core = catalog.products.find(({ id }) => id === 'core');
  assert.ok(core?.variants.length);
  await run('/api/products', ({ products }) => assert.equal(products.length, 70));
  await run('/api/products/core', ({ product }) => assert.deepEqual(product, core));
} finally {
  const closed = once(app.server, 'close');
  app.server.close();
  await closed;
}
