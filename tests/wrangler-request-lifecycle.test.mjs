import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function availablePort() {
  const reservation = net.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  return port;
}

function request(port, pathname, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: pathname,
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : {
        Origin: 'https://untrusted.invalid',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      }), ...extraHeaders },
      agent: false,
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', part => { text += part; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
      res.on('error', reject);
    });
    req.setTimeout(5000, () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

test('rejected request bodies cannot terminate the production Worker or its root readiness probe', { timeout: 120_000 }, async () => {
  const port = await availablePort();
  const canonicalOrigin = `https://127.0.0.1:${port}`;
  const state = await mkdtemp(path.join(os.tmpdir(), 'v3-wrangler-lifecycle-'));
  const cli = process.env.V3_WRANGLER_REGRESSION_CLI || path.join(root, 'node_modules/wrangler/bin/wrangler.js');
  const child = spawn(process.execPath, [
    cli, 'dev', '--config', 'dist/server/wrangler.json',
    '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state,
    '--compatibility-flags', 'nodejs_compat',
    '--compatibility-flags', 'nodejs_compat_populate_process_env',
    '--var', `V3_PUBLIC_APP_ORIGIN:${canonicalOrigin}`,
  ], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: '', NODE_ENV: 'production', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: path.join(state, 'wrangler.log') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', value => { log += value; });
  child.stderr.on('data', value => { log += value; });
  const exited = once(child, 'exit');
  try {
    const deadline = Date.now() + 90_000;
    while (true) {
      assert.equal(child.exitCode, null, `Worker exited before readiness: ${log}`);
      if (log.includes('Ready on')) {
        const response = await request(port, '/api/version').catch(() => null);
        if (response?.status === 200) break;
      }
      assert.ok(Date.now() < deadline, `Readiness timed out: ${log}`);
      await pause(100);
    }
    const initialPage = await request(port, '/');
    assert.equal(initialPage.status, 200);
    const assets = [...new Set([...initialPage.text.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1]))];
    assert.ok(assets.length > 0, 'Rendered HTML must reference the shipped static assets');
    for (const asset of assets) {
      assert.equal((await request(port, asset)).status, 200, `Static asset failed: ${asset}`);
    }
    assert.equal((await request(port, '/api/auth/login', '{}', { Origin: canonicalOrigin })).status, 400, 'A valid HTTPS Origin reaches JSON validation before any database access');
    for (const headers of [
      { Origin: `http://127.0.0.1:${port}` },
      { Origin: canonicalOrigin, Host: 'forged-host.invalid' },
      { Origin: canonicalOrigin, 'Sec-Fetch-Site': 'cross-site' },
    ]) {
      const forbidden = await request(port, '/api/auth/login', '{}', headers);
      assert.equal(forbidden.status, 403, 'Origin, Host and cross-site rejections must survive proxying');
      assert.equal(JSON.parse(forbidden.text).code, 'CSRF_REJECTED');
    }
    const denied = JSON.stringify({ accountId: 'ADMIN', password: 'never-authenticated', padding: 'x'.repeat(16_384) });
    for (let round = 0; round < 8; round++) {
      const response = await request(port, '/api/auth/login', denied);
      assert.equal(response.status, 403, `CSRF rejection changed: ${log}`);
      assert.equal(JSON.parse(response.text).code, 'CSRF_REJECTED');
      const readiness = await request(port, '/');
      assert.equal(readiness.status, 200, `Root readiness failed after rejected POST, round ${round}: ${log}`);
      assert.ok(readiness.text.includes('<html'), 'Root probe must receive actual rendered HTML');
      assert.equal((await request(port, '/api/version')).status, 200);
      assert.equal(child.exitCode, null, `Worker exited after rejected POST: ${log}`);
    }
    await pause(300);
    assert.equal(child.exitCode, null, `Worker stopped after probe: ${log}`);
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await Promise.race([exited, pause(5000)]);
  }
});
