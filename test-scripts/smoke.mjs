// 在临时目录和随机回环端口启动独立 hub，验证配置事务与三种脚本。
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, normalizeConfig, saveConfig, updateConfig } from '../lib/config.js';
import { LogStore } from '../lib/logs.js';
import { ScriptRunner } from '../lib/scripts.js';
import { createHub } from '../lib/server.js';
import { ServiceManager } from '../lib/services.js';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const cases = [
  { id: 'smoke-py', name: '冒烟 Python', shell: 'python', file: 't.py' },
  { id: 'smoke-bat', name: '冒烟 BAT', shell: 'bat', file: 't.bat' },
  { id: 'smoke-ps', name: '冒烟 PS1', shell: 'powershell', file: 't.ps1' },
];
const dir = await mkdtemp(path.join(tmpdir(), 'zd-smoke-'));
const configFile = path.join(dir, 'config.json');
const config = normalizeConfig({});
const logs = new LogStore({ dir: path.join(dir, 'logs') });
const services = new ServiceManager({ config, logs, stateFile: path.join(dir, 'state.json') });
const scripts = new ScriptRunner({ config, logs });
let hub;

try {
  await saveConfig(config, configFile);
  hub = createHub({ config, services, scripts, logs, configFile });
  const { port } = await hub.listen(0, '127.0.0.1');
  async function api(route, method = 'GET', body) {
    const r = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(`${route} → ${data.error || r.status}`);
    return data;
  }

  // hub 请求与直接配置事务同时发生，两边的独立更新都应落盘。
  await Promise.all([
    api('/api/settings', 'POST', { closeAction: 'tray' }),
    api('/api/settings', 'POST', { autoOpenOnDuplicate: false }),
    updateConfig((cfg) => { cfg.settings.dockAnimMs = 500; }, configFile),
  ]);
  const saved = await loadConfig(configFile);
  assert.equal(saved.settings.closeAction, 'tray');
  assert.equal(saved.settings.autoOpenOnDuplicate, false);
  assert.equal(saved.settings.dockAnimMs, 500);
  await assert.rejects(api('/api/settings', 'POST', { dockAnimMs: -1 }));
  assert.equal((await api('/api/state')).settings.dockAnimMs, 500);

  for (const dockAnimMs of [475, 525]) {
    await updateConfig((cfg) => { cfg.settings.dockAnimMs = dockAnimMs; }, configFile);
    let observed;
    for (let attempt = 0; attempt < 40; attempt++) {
      observed = (await api('/api/state')).settings.dockAnimMs;
      if (observed === dockAnimMs) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(observed, dockAnimMs, '替换配置文件后应持续热重载');
  }

  for (const { id, name, shell, file } of cases) {
    const route = `/api/items/${id}`;
    await api('/api/items', 'POST', {
      id, kind: 'script', name, shell, path: path.join(fixtures, file), cwd: fixtures,
    });
    await api(`${route}/run`, 'POST', {});

    let item;
    for (let i = 0; i < 60; i++) {
      item = await api(route);
      if (item.runtime.status !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const { lines } = await api(`${route}/logs?since=0`);
    assert.equal(item.runtime.status, 'done', `${name}：${JSON.stringify(lines)}`);
    assert.ok(lines.some((line) => line.text.includes('中文')), `${name} 没抓到中文输出`);
    assert.ok(lines.every((line) => !line.text.includes('\uFFFD')), `${name} 出现乱码`);
    await api(route, 'DELETE');
    console.log(`${name}通过`);
  }

  const longScript = path.join(dir, 'long.py');
  await writeFile(longScript, 'import time\nprint("ready")\ntime.sleep(30)\n');
  const longItem = { id: 'smoke-delete', name: '运行中删除', kind: 'script', shell: 'python', path: longScript };
  const longRoute = `/api/items/${longItem.id}`;
  await api('/api/items', 'POST', longItem);
  const { runtime } = await api(`${longRoute}/run`, 'POST', {});
  assert.ok(runtime.pid);
  await api(longRoute, 'DELETE');
  await api('/api/items', 'POST', longItem);
  assert.deepEqual((await api(`${longRoute}/logs`)).lines, []);
  assert.equal((await api(longRoute)).runtime.status, 'idle');
  console.log('运行中删除与同 ID 重建通过');
  console.log('隔离 hub 配置事务与脚本冒烟通过');
} finally {
  try {
    const results = await scripts.stopAll();
    assert.ok(results.every((result) => !result.error), JSON.stringify(results));
  } finally {
    try {
      await hub?.close();
    } finally {
      logs.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
}
