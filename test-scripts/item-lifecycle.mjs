import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig, normalizeConfig, removeItem, saveConfig, updateConfig } from '../lib/config.js';
import { LogStore } from '../lib/logs.js';
import { createHub } from '../lib/server.js';

class ProcessManager extends EventEmitter {
  active = new Set();
  beforeStop = async () => {};

  get(id) {
    return this.hasActive(id) ? { status: 'running', pid: 42 } : { status: 'stopped', pid: null };
  }

  hasActive(id) {
    return this.active.has(id);
  }

  start(item) {
    this.active.add(item.id);
    return this.get(item.id);
  }

  async stop(id) {
    await this.beforeStop(id);
    this.active.delete(id);
  }

  async stopAll() {
    const results = [];
    for (const id of this.active) {
      try {
        await this.stop(id);
        results.push({ id });
      } catch (error) {
        results.push({ id, error: error.message });
      }
    }
    return results;
  }

  syncItems() {}
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const directory = await mkdtemp(path.join(tmpdir(), 'zd-items-'));
const configFile = path.join(directory, 'config.json');
const definition = { id: 'example', name: '条目', kind: 'service', cmd: 'fixture' };
const config = normalizeConfig({ items: [definition], settings: { dockItems: ['example'] } });
const logs = new LogStore();
const services = new ProcessManager();
const scripts = new ProcessManager();
await saveConfig(config, configFile);
const hub = createHub({ config, logs, services, scripts, configFile });
const { port } = await hub.listen(0, '127.0.0.1');
const itemRoute = '/api/items/example';

async function api(route, method = 'GET', body) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  return { status: response.status, ...(await response.json()) };
}

try {
  assert.equal((await api(`${itemRoute}/start`, 'POST')).status, 200);
  logs.append('example', 'out', 'keep this line');
  services.beforeStop = async () => { throw new Error('停止夹具失败'); };
  assert.deepEqual(await api(itemRoute, 'DELETE'), { status: 409, error: '停止夹具失败' });
  assert.equal((await loadConfig(configFile)).items.length, 1);
  assert.equal((await api(`${itemRoute}/logs`)).lines.length, 1);

  const stopping = deferred();
  const finishStop = deferred();
  services.beforeStop = async () => {
    stopping.resolve();
    await finishStop.promise;
  };
  const deletion = api(itemRoute, 'DELETE');
  try {
    await Promise.race([
      stopping.promise,
      deletion.then(() => assert.fail('删除应等待进程停止')),
    ]);
    assert.equal((await api(`${itemRoute}/start`, 'POST')).status, 409);
    assert.equal((await api('/api/items', 'POST', definition)).status, 409);
    assert.equal((await api(itemRoute, 'DELETE')).status, 409);
  } finally {
    finishStop.resolve();
  }
  assert.deepEqual(await deletion, { status: 200, ok: true });
  assert.equal((await api(itemRoute)).status, 404);
  assert.deepEqual((await api('/api/state')).settings.dockItems, []);
  assert.equal(logs.lines('example').length, 0);

  assert.equal((await api('/api/items', 'POST', definition)).status, 200);
  assert.equal((await api(`${itemRoute}/start`, 'POST')).status, 200);
  const replacement = { id: 'example', name: '脚本', kind: 'script', shell: 'python', path: 'fixture.py' };
  assert.equal((await api('/api/items', 'POST', replacement)).status, 200);
  assert.equal((await api(`${itemRoute}/run`, 'POST', {})).status, 409);

  await updateConfig((fresh) => removeItem(fresh, 'example'), configFile);
  const deadline = Date.now() + 4000;
  while ((await api(itemRoute)).status === 200) {
    assert.ok(Date.now() < deadline, '通过文件删除的条目应热重载');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal((await api(`${itemRoute}/stop`, 'POST')).status, 200);
  assert.equal((await api(`${itemRoute}/stop`, 'POST')).status, 404);

  assert.equal((await api('/api/items', 'POST', definition)).status, 200);
  assert.equal((await api(`${itemRoute}/start`, 'POST')).status, 200);
  const bulkStopping = deferred();
  const finishBulkStop = deferred();
  services.beforeStop = async () => {
    bulkStopping.resolve();
    await finishBulkStop.promise;
  };
  const bulkStop = api('/api/stop-all', 'POST');
  try {
    await Promise.race([
      bulkStopping.promise,
      bulkStop.then(() => assert.fail('全部停止应等待进程停止')),
    ]);
    assert.equal((await api(`${itemRoute}/start`, 'POST')).status, 409);
  } finally {
    finishBulkStop.resolve();
  }
  assert.deepEqual(await bulkStop, { status: 200, ok: true, stopped: 1 });
  assert.equal((await api(`${itemRoute}/start`, 'POST')).status, 200);
  console.log('条目删除、类型变更、热重载与全部停止通过');
} finally {
  await hub.close();
  logs.close();
  await rm(directory, { recursive: true, force: true });
}
