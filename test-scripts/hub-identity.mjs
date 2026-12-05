import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { HubClient } from '../lib/cli/client.js';
import { hubConfigId, prepareHub, readHubIdentity } from '../lib/hub-identity.js';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = await mkdtemp(path.join(tmpdir(), 'zd-identity-'));
const configFile = path.join(dir, 'hub.config.json');
const env = { ...process.env, ZEN_DOCK_DATA_DIR: dir };
const host = '127.0.0.1';
const foreign = http.createServer((_req, res) => res.end(JSON.stringify({ ok: true })));
let port;
let child;
let childExit;
let restart;
let restartExit;
let output = '';

async function waitForHub(base, predicate) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const identity = await readHubIdentity(base, 300);
    if (identity && predicate(identity)) return identity;
    await delay(100);
  }
  assert.fail(`Did not observe the expected hub.\n${output}`);
}

try {
  foreign.listen(0, host);
  await once(foreign, 'listening');
  ({ port } = foreign.address());
  const base = `http://${host}:${port}`;
  const args = { port, host, configFile };
  await writeFile(configFile, JSON.stringify({ host, port, items: [] }));
  const launcher = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'zen-dock.ps1')];

  assert.equal(await new HubClient({ port }).probe(), false);
  await assert.rejects(prepareHub({ ...args, stop: true }), /occupied/);
  if (process.platform === 'win32') {
    await assert.rejects(run('powershell.exe', [...launcher, '-Restart', '-NoOpen'], { env, timeout: 15000 }), /occupied/i);
  }
  assert.equal((await fetch(`${base}/health`)).ok, true);
  await new Promise((resolve) => foreign.close(resolve));
  assert.equal(await prepareHub(args), 'vacant');

  child = spawn(process.execPath, [path.join(root, 'index.mjs'), '--no-open'], {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  childExit = once(child, 'exit');
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const identity = await waitForHub(base, (current) => current.pid === child.pid);
  assert.equal(identity.configId, hubConfigId(configFile));
  assert.equal(await prepareHub(args), 'running');
  assert.equal(await new HubClient({ port, configFile }).probe(), true);
  const otherConfig = path.join(dir, 'other.json');
  assert.equal(await new HubClient({ port, configFile: otherConfig }).probe(), false);
  await assert.rejects(prepareHub({ ...args, configFile: otherConfig, stop: true }), /different/);
  await assert.rejects(prepareHub({ ...args, stop: true, expectedPid: child.pid + 1 }), /different/);
  if (process.platform === 'win32') {
    assert.match((await run('powershell.exe', [...launcher, '-NoOpen'], { env, timeout: 15000 })).stdout, /reusing/);
  }
  assert.equal((await readHubIdentity(base)).pid, child.pid);

  if (process.platform === 'win32') {
    restart = spawn('powershell.exe', [...launcher, '-Restart', '-NoOpen'], {
      env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    restartExit = once(restart, 'exit');
    restart.stdout.on('data', (chunk) => { output += chunk; });
    restart.stderr.on('data', (chunk) => { output += chunk; });
    const replacement = await waitForHub(base, (current) => current.instanceId !== identity.instanceId);
    assert.deepEqual(await childExit, [0, null], output);
    assert.equal(await prepareHub({ ...args, stop: true, expectedPid: replacement.pid }), 'vacant');
    assert.deepEqual(await restartExit, [0, null], output);
  } else {
    assert.equal(await prepareHub({ ...args, stop: true, expectedPid: child.pid }), 'vacant');
    assert.deepEqual(await childExit, [0, null], output);
  }
  assert.ok((await readdir(dir)).every((name) => !name.startsWith('.hub-stop-')));
  console.log('Hub identity, profile mismatch, foreign listener and graceful shutdown passed.');
} finally {
  if (foreign.listening) await new Promise((resolve) => foreign.close(resolve));
  if (restart && restart.exitCode === null && restart.signalCode === null) {
    await prepareHub({ port, host, configFile, stop: true, timeout: 5000 }).catch(() => {});
    if (restart.exitCode === null && restart.signalCode === null) restart.kill();
    await restartExit;
  }
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill();
    await childExit;
  }
  await rm(dir, { recursive: true, force: true });
}
