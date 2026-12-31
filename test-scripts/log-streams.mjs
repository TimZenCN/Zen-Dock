import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate as turn, setTimeout as delay } from 'node:timers/promises';
import vm from 'node:vm';
import { HubClient } from '../lib/cli/client.js';
import { normalizeConfig, saveConfig } from '../lib/config.js';
import { LogStore } from '../lib/logs.js';
import { renderPanel } from '../lib/panel.js';
import { ScriptRunner } from '../lib/scripts.js';
import { createHub } from '../lib/server.js';
import { ServiceManager } from '../lib/services.js';

const items = ['a', 'b'].map((id) => ({ id, name: id, kind: 'service', cmd: process.execPath }));
const add = (logs, text, id = 'a') => logs.append(id, 'out', text);

async function testHub() {
  const dir = await mkdtemp(path.join(tmpdir(), 'zd-log-streams-'));
  const configFile = path.join(dir, 'config.json');
  const config = normalizeConfig({ items });
  const logs = new LogStore({ maxLines: 3 });
  const services = new ServiceManager({ config, logs, stateFile: path.join(dir, 'state.json') });
  const scripts = new ScriptRunner({ config, logs });
  let hub;
  const signal = AbortSignal.timeout(10000);
  const streamPath = '/api/items/a/logs/stream?limit=1';
  const streams = [];

  try {
    await saveConfig(config, configFile);
    hub = createHub({ config, services, scripts, logs, configFile });
    const { port } = await hub.listen(0, '127.0.0.1');
    const client = new HubClient({ port });

    function connect(path, cursor) {
      const stream = client.events(signal, path, cursor);
      streams.push(stream);
      return stream;
    }

    async function next(stream, type, text) {
      const { done, value } = await stream.next();
      assert.equal(done, false);
      assert.equal(value.event, type);
      if (text != null) assert.equal(value.data.text, text);
      return value;
    }

    add(logs, 'old');
    add(logs, 'history');
    const stream = connect(streamPath);
    await next(stream, 'log', 'history');
    add(logs, 'another item', 'b');
    add(logs, 'first live');
    await next(stream, 'ready');
    const firstLive = await next(stream, 'log', 'first live');
    await stream.return();

    const liveOnly = connect('/api/items/b/logs/stream?limit=0');
    await next(liveOnly, 'ready');
    add(logs, 'b live only', 'b');
    await next(liveOnly, 'log', 'b live only');
    await liveOnly.return();

    for (let i = 1; i <= 5; i++) add(logs, `offline ${i}`);
    const resumed = connect(streamPath, firstLive.id);
    assert.equal((await next(resumed, 'gap')).data.missed, 2);
    await next(resumed, 'log', 'offline 3');
    await next(resumed, 'log', 'offline 4');
    await next(resumed, 'log', 'offline 5');
    const beforeClear = await next(resumed, 'ready');

    await client.post('/api/items/a/clear-logs');
    await next(resumed, 'cleared');
    add(logs, 'after clear 1');
    const after = await next(resumed, 'log', 'after clear 1');
    assert.equal(after.data.seq, 1);
    await resumed.return();
    add(logs, 'after clear 2');
    const reset = connect(streamPath, beforeClear.id);
    await next(reset, 'cleared');
    await next(reset, 'log', 'after clear 1');
    await next(reset, 'log', 'after clear 2');
    await next(reset, 'ready');
    assert.deepEqual((await client.logs('a')).map((line) => line.text), ['after clear 1', 'after clear 2']);

    // Follow through the CLI client, including an actual socket disconnect.
    const followController = new AbortController();
    const followSignal = AbortSignal.any([signal, followController.signal]);
    const seen = [];
    const following = client.followLogs('a', (line) => {
      if (line.stream === 'out') seen.push(line.text);
    }, { signal: followSignal, limit: 1 });
    try {
      await waitFor(() => seen.length === 1);
      hub.server.closeAllConnections();
      logs.clear('a');
      add(logs, 'during reconnect');
      await waitFor(() => seen.length === 2);
      add(logs, 'reconnected live');
      await waitFor(() => seen.length === 3);
      assert.deepEqual(seen, ['after clear 2', 'during reconnect', 'reconnected live']);
    } finally {
      followController.abort();
      await following;
    }

    const shutdown = connect(streamPath);
    await next(shutdown, 'log', 'reconnected live');
    const beforeDelete = await next(shutdown, 'ready');
    await client.removeItem('a');
    const afterDelete = await next(shutdown, 'cleared');
    assert.notEqual(afterDelete.id.split(':')[0], beforeDelete.id.split(':')[0]);
    await client.upsertItem(items[0]);
    add(logs, 'recreated item');
    const recreated = await next(shutdown, 'log', 'recreated item');
    assert.equal(recreated.data.seq, 1);
    const resumedRecreated = connect(streamPath, beforeDelete.id);
    await next(resumedRecreated, 'cleared');
    await next(resumedRecreated, 'log', 'recreated item');
    await next(resumedRecreated, 'ready');

    await hub.close();
    hub = null;
    assert.equal((await shutdown.next()).done, true);
  } finally {
    await Promise.allSettled(streams.map((stream) => stream.return()));
    await hub?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 160; attempt++) {
    if (predicate()) return;
    await delay(25);
  }
  assert.fail('等待日志超时');
}

class Element {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.style = { setProperty() {} };
    this.classList = { add() {}, remove() {}, contains() { return false; } };
    this.scrollHeight = this.scrollTop = this.clientHeight = 0;
    this.text = '';
  }

  get firstChild() { return this.children[0]; }
  get textContent() { return this.text + this.children.map((node) => node.textContent).join(''); }
  set textContent(value) { this.children = []; this.text = value; }
  appendChild(element) { this.children.push(element); return element; }
  setAttribute(name, value) { this[name] = String(value); }
  scrollIntoView() {}
  insertBefore(element, before) { this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, element); }
  addEventListener() {}
  remove() {}
}

async function testPanel() {
  const elements = new Map();
  function byId(id) {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  }
  const document = {
    querySelector: (selector) => byId(selector.slice(1)),
    getElementById: byId,
    querySelectorAll: () => [],
    createElement: () => new Element(),
    documentElement: new Element(),
    addEventListener() {},
  };
  const streams = new Map();
  class EventSource {
    constructor(url) {
      this.events = new Map();
      this.closed = false;
      streams.set(url, this);
    }
    addEventListener(type, listener) { this.events.set(type, listener); }
    close() { this.closed = true; }
    emit(type, data) { this.events.get(type)?.({ data: JSON.stringify(data) }); }
  }

  const window = { innerWidth: 1200, addEventListener() {} };
  const panelItems = [...items, {
    id: 'build', name: '构建脚本', kind: 'script', path: 'build.ps1',
    params: [{ name: 'target', type: 'text', default: 'debug' }],
  }];
  const panel = renderPanel();
  const [, clientScript] = Array.from(panel.matchAll(/<script>([\s\S]*?)<\/script>/g), (match) => match[1]);
  vm.runInNewContext(clientScript, {
    window,
    document,
    EventSource,
    fetch: async () => ({ ok: true, json: async () => ({ items: panelItems }) }),
    setInterval() {},
  });
  await turn();

  const a = streams.get('/api/items/a/logs/stream');
  assert.ok(a, '双栏布局自动选中第一项并订阅日志');
  window.__zenDock.openDrawer('a');
  assert.equal(streams.get('/api/items/a/logs/stream'), a, '重复选择同一项复用订阅');
  const log = byId('log');
  const entry = (text) => ({ ts: 0, stream: 'out', text });
  a.emit('log', entry('visible a'));
  assert.match(log.textContent, /visible a/);

  window.__zenDock.openDrawer('b');
  assert.ok(a.closed);
  const b = streams.get('/api/items/b/logs/stream');
  b.emit('log', entry('visible b'));
  a.emit('log', entry('stale a'));
  a.emit('cleared');
  assert.match(log.textContent, /visible b/);
  assert.doesNotMatch(log.textContent, /stale a/);
  b.emit('cleared');
  assert.equal(log.textContent, '');
  b.emit('log', entry('after clear'));
  assert.match(log.textContent, /after clear/);
  const search = byId('search');
  search.value = 'missing';
  search.oninput();
  assert.ok(b.closed, '筛选结果为空时取消订阅');
  assert.equal(byId('noSelection').hidden, false);
  b.emit('log', entry('stale b'));
  assert.doesNotMatch(log.textContent, /stale b/);
  search.value = '';
  search.oninput();
  assert.equal(byId('noSelection').hidden, true);
  const resumed = streams.get('/api/items/a/logs/stream');
  assert.notEqual(resumed, a, '清空筛选后重新订阅首项');
  resumed.emit('log', entry('resumed a'));
  assert.match(log.textContent, /resumed a/);
  assert.doesNotMatch(log.textContent, /after clear/);

  search.value = '构建脚本';
  search.oninput();
  assert.equal(byId('drawer').dataset.tab, 'info');
  const param = () => byId('dside').children.flatMap((row) => row.children)
    .find((field) => field.dataset.param === 'target');
  assert.equal(param()?.value, 'debug', '脚本参数输入框已挂载');
  param().value = 'release';
  window.__zenDock.reload();
  await turn();
  assert.equal(param()?.value, 'release', '状态刷新保留未提交的脚本参数');
}

await testHub();
await testPanel();
console.log('日志回放、清空、断线续接与抽屉切换通过');
