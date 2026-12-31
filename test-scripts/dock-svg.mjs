import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { validateDockSvg, MAX_SVG_BYTES } from '../lib/dock-svg.js';
import { loadConfig, normalizeConfig, validateConfig, upsertItem } from '../lib/config.js';
import { createHub } from '../lib/server.js';
import { LogStore } from '../lib/logs.js';
import { ScriptRunner } from '../lib/scripts.js';
import { ServiceManager } from '../lib/services.js';

const good = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="g"><stop offset="0" stop-color="currentColor"/></linearGradient></defs><path fill="url(#g)" d="M1 1h22v22H1z"/></svg>';
assert.equal(validateDockSvg(good), '');
assert.equal(validateDockSvg(`<?xml version="1.0" encoding="UTF-8"?>\n<!-- icon -->\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24" aria-hidden="true" role="img" focusable="false" data-kind="dock"><use xlink:href="#shape"/><path id="shape" d="M1 1h22v22H1z"/></svg>`), '');
for (const bad of [
  '<svg><script>alert(1)</script></svg>',
  '<svg onload="x()"/>',
  '<svg><image href="https://example.test/a.png"/></svg>',
  '<svg><path fill="url(https://example.test/a)"/></svg>',
  '<svg><path fill="url(#missing)"/></svg>',
  '<svg><path></svg>',
  '<!DOCTYPE svg><svg/>',
  '<svg><foreignObject/></svg>',
  '<svg/>',
  '<svg><!-- unfinished</svg>',
  '<svg><path href="//example.test/x"/></svg>',
  '<svg><path style="fill:url(https://example.test/x)"/></svg>',
  '<svg><path aria-hidden="true" onload="run()"/></svg>',
]) assert.notEqual(validateDockSvg(bad), '', bad);
assert.notEqual(validateDockSvg(`<svg>${' '.repeat(MAX_SVG_BYTES)}</svg>`), '');

const reserve = createServer();
await new Promise((resolve) => reserve.listen(0, '127.0.0.1', resolve));
const isolatedPort = reserve.address().port;
await new Promise((resolve) => reserve.close(resolve));

const cfg = normalizeConfig({ port: isolatedPort, host: '127.0.0.1', logLines: 500, items: [{ id: 'a', kind: 'page', name: 'A', dir: '.', dockSvg: good }] });
assert.equal(cfg.settings.clickSound, true);
assert.equal(cfg.settings.preloadHome, true);
assert.deepEqual(validateConfig(cfg), []);
const defaultDock = normalizeConfig({ port: isolatedPort, host: '127.0.0.1', logLines: 500, items: [{ id: 'a', kind: 'page', name: 'A', dir: '.' }] });
assert.deepEqual(defaultDock.settings.dockItems, ['a']);
assert.deepEqual(normalizeConfig({ ...defaultDock, settings: { ...defaultDock.settings, dockItems: [] } }).settings.dockItems, []);
upsertItem(cfg, { id: 'a', kind: 'script', name: 'A', shell: 'python', path: 'a.py' });
assert.equal(cfg.items[0].dockSvg, good, 'kind changes preserve dock fields');

const temp = await mkdtemp(path.join(os.tmpdir(), 'zen-dock-svg-'));
try {
  const svgPath = path.join(temp, 'icon.svg');
  await writeFile(svgPath, good, 'utf8');
  const env = { ...process.env, ZEN_DOCK_DATA_DIR: temp };
  const root = fileURLToPath(new URL('../', import.meta.url));
  await writeFile(path.join(temp, 'hub.config.json'), JSON.stringify(normalizeConfig({
    port: isolatedPort, host: '127.0.0.1', logLines: 500, items: [], settings: { dockItems: [] },
  })), 'utf8');
  const run = (args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['bin/zd.mjs', ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (status) => resolve({ status, stdout, stderr }));
  });
  const add = await run(['add', 'page', 'cli-test', '--dir', '.', '--dock-svg', svgPath, '--short-name', 'Test', '--json']);
  assert.equal(add.status, 0, add.stderr);
  assert.equal(JSON.parse(add.stdout).via, 'file');
  let persisted = await loadConfig(path.join(temp, 'hub.config.json'));
  let cliItem = persisted.items.find((item) => item.id === 'cli-test');
  assert.equal(cliItem.dockSvg, good);
  assert.equal(cliItem.dockSvgEnabled, true);
  const settings = await run(['settings', 'clickSound=false', 'preloadHome=false', 'dockMode=panel', 'dockAnimMs=420', 'animations=reduced', 'dockItems=[]']);
  assert.equal(settings.status, 0, settings.stderr);
  persisted = await loadConfig(path.join(temp, 'hub.config.json'));
  assert.equal(persisted.settings.clickSound, false);
  assert.equal(persisted.settings.preloadHome, false);
  assert.equal(persisted.settings.dockMode, 'panel');
  assert.equal(persisted.settings.dockAnimMs, 420);
  assert.equal(persisted.settings.animations, 'reduced');
  assert.deepEqual(persisted.settings.dockItems, []);
  const edit = await run(['edit', 'cli-test', '--dock-svg-enabled', 'false']);
  assert.equal(edit.status, 0, edit.stderr);
  persisted = await loadConfig(path.join(temp, 'hub.config.json'));
  cliItem = persisted.items.find((item) => item.id === 'cli-test');
  assert.equal(cliItem.dockSvg, good);
  assert.equal(cliItem.dockSvgEnabled, false);
  const clear = await run(['edit', 'cli-test', '--clear-dock-svg']);
  assert.equal(clear.status, 0, clear.stderr);
  persisted = await loadConfig(path.join(temp, 'hub.config.json'));
  assert.equal(persisted.items.find((item) => item.id === 'cli-test').dockSvg, '');

  // Exercise the same CLI writes through the running hub API in a temporary data root.
  const port = isolatedPort;
  await writeFile(path.join(temp, 'hub.config.json'), JSON.stringify(normalizeConfig({
    port, host: '127.0.0.1', logLines: 500, items: [], settings: { dockItems: [] },
  })), 'utf8');
  const configFile = path.join(temp, 'hub.config.json');
  const config = await loadConfig(configFile);
  const logs = new LogStore();
  const services = new ServiceManager({config, logs, stateFile:path.join(temp,'state.json')});
  const scripts = new ScriptRunner({config, logs});
  const hub = createHub({config, services, scripts, logs, configFile});
  await hub.listen(port, '127.0.0.1');
  try {
    const onlineAdd = await run(['add', 'page', 'online-test', '--dir', '.', '--dock-svg', svgPath, '--short-name', 'Online', '--json']);
    assert.equal(onlineAdd.status, 0, onlineAdd.stderr);
    assert.equal(JSON.parse(onlineAdd.stdout).via, 'api');
    const onlineEdit = await run(['edit', 'online-test', '--dock-svg-enabled', 'false', '--short-name', 'Changed']);
    assert.equal(onlineEdit.status, 0, onlineEdit.stderr);
    const onlineSettings = await run(['settings', 'clickSound=false', 'preloadHome=false', 'dockItems=["online-test"]']);
    assert.equal(onlineSettings.status, 0, onlineSettings.stderr);
    persisted = await loadConfig(path.join(temp, 'hub.config.json'));
    const onlineItem = persisted.items.find((item) => item.id === 'online-test');
    assert.equal(onlineItem.dockSvg, good);
    assert.equal(onlineItem.dockSvgEnabled, false);
    assert.equal(onlineItem.shortName, 'Changed');
    assert.equal(persisted.settings.clickSound, false);
    assert.equal(persisted.settings.preloadHome, false);
    assert.deepEqual(persisted.settings.dockItems, ['online-test']);
    const setDock = (dockSvg) => fetch('http://127.0.0.1:' + port + '/api/items/online-test/dock', {
      method: 'POST', body: JSON.stringify({shortName:'API', dockSvg, dockSvgEnabled:true, dir:'ignored'})
    });
    assert.equal((await setDock('<svg onload="x()"/>')).status, 400);
    assert.equal((await setDock(good)).status, 200);
    const saved = (await loadConfig(configFile)).items[0];
    assert.equal(saved.dir, '.');
    assert.equal(saved.shortName, 'API');
    assert.equal(saved.dockSvgEnabled, true);
  } finally {
    await hub.close();
    logs.close();
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
console.log('dock SVG validation, config, online and offline CLI passed');
