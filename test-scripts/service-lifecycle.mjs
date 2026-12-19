import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { LogStore } from '../lib/logs.js';
import { ServiceManager } from '../lib/services.js';

const command = 'service-lifecycle-fixture';
const item = { id: 'service', kind: 'service', cmd: command };
const external = { pid: 900_001, createdAt: 4000, cmdline: command };
const portItem = { ...item, port: 8123, startTimeoutMs: 600 };

async function fixture(t, configured = item, saved = null) {
  const dir = await mkdtemp(path.join(tmpdir(), 'zd-lifecycle-'));
  const stateFile = path.join(dir, 'state.json');
  if (saved) await writeFile(stateFile, JSON.stringify(saved));
  let time = 10000;
  const clock = {
    now: () => time,
    sleep: async (ms) => { time += ms; },
  };
  const live = new Map();
  const spawned = [];
  const stopped = [];
  const logs = new LogStore({ maxLines: 100 });
  const processes = {
    listProcesses: async () => [...live.values()],
    readProcess: async (pid) => live.get(pid),
    isPidAlive: (pid) => live.has(pid),
    findPidByPort: async () => null,
    probePort: async () => false,
    spawn(cmd) {
      const child = new EventEmitter();
      child.pid = 910_000 + spawned.length;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      spawned.push(child);
      live.set(child.pid, { pid: child.pid, createdAt: clock.now(), cmdline: cmd });
      return child;
    },
    async terminate(pid) {
      stopped.push(pid);
      live.delete(pid);
    },
  };
  const config = { items: [configured], settings: { autoOpenOnDuplicate: false } };
  const services = new ServiceManager({ config, logs, stateFile, clock, processes });
  t.after(async () => {
    await services.shutdown();
    await rm(dir, { recursive: true, force: true });
  });
  return { services, processes, live, spawned, stopped, logs, clock, stateFile };
}

test('cold login skips process enumeration when no configured port is listening', async (t) => {
  const { services, processes } = await fixture(t, portItem);
  processes.listProcesses = async () => assert.fail('unnecessary process scan');
  await services.init();
  assert.equal(services.hasActive(portItem.id), false);
});

test('start during restore waits for process ownership without spawning a duplicate', async (t) => {
  const { services, live, processes, spawned } = await fixture(t, item, { [item.id]: external });
  live.set(external.pid, external);
  let resume;
  const scan = new Promise(resolve => { resume = resolve; });
  processes.listProcesses = () => scan;
  const restore = services.init();
  assert.equal(services.init(), restore);
  const start = services.start(item);
  assert.equal(services.operations.size, 0);
  resume([external]);
  await restore;
  await start;
  assert.equal(services.get(item.id).pid, external.pid);
  assert.equal(spawned.length, 0);
});

test('restoring a saved PID rejects a newer process with the same command', async (t) => {
  const { services, live, stateFile } = await fixture(t, item, { [item.id]: external });
  live.set(external.pid, { ...external, createdAt: 5000 });
  await services.init();
  assert.equal(services.hasActive(item.id), false);
  assert.equal(services.get(item.id).pid, null);
  assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')), {});
});

test('port readiness cannot adopt a PID that changed identity during the probe', async (t) => {
  const { services, live, processes, stopped } = await fixture(t, portItem);
  live.set(external.pid, external);
  processes.probePort = async () => {
    live.set(external.pid, { ...external, createdAt: 5000 });
    return true;
  };
  const statuses = [];
  services.on('change', ({ status }) => statuses.push(status));
  assert.equal((await services.start(portItem)).status, 'stopped');
  assert.deepEqual(statuses, ['starting', 'stopped']);
  assert.equal(services.hasActive(item.id), false);
  assert.deepEqual(stopped, []);
});

test('stop verifies adopted PID identity and does not terminate a replacement', async (t) => {
  const { services, live, processes, stopped } = await fixture(t);
  live.set(external.pid, external);
  const adopted = await services.start(item);
  assert.equal(adopted.adopted, true);
  assert.equal(adopted.status, 'running');
  assert.deepEqual(adopted.opened, { skipped: 'disabled' });

  const readProcess = processes.readProcess;
  processes.readProcess = async () => null;
  await assert.rejects(services.stop(item.id), /无法确认/);
  assert.equal(services.get(item.id).status, 'running');

  processes.readProcess = readProcess;
  live.set(external.pid, { ...external, createdAt: 5000 });
  await services.stop(item.id);
  assert.equal(services.hasActive(item.id), false);
  assert.equal(live.has(external.pid), true);
  assert.deepEqual(stopped, []);
});

test('a timed-out service stays tracked and can be stopped', async (t) => {
  const { services, processes, stopped, clock } = await fixture(t, portItem);
  const timeouts = [];
  processes.probePort = async (_port, _host, timeout) => {
    if (timeout !== undefined) timeouts.push(timeout);
    return false;
  };
  const runtime = await services.start(portItem);
  assert.deepEqual(timeouts, [600, 300]);
  assert.equal(clock.now(), 10600);
  assert.equal(runtime.status, 'failed');
  assert.equal(services.hasActive(item.id), true);
  await services.stop(item.id);
  assert.deepEqual(stopped, [runtime.pid]);
  assert.equal(services.get(item.id).status, 'stopped');
});

test('an exit from an owned child wins over probe success and keeps trailing output', async (t) => {
  const { services, processes, live, spawned, logs } = await fixture(t, portItem);
  processes.probePort = async () => {
    const [child] = spawned;
    if (!child) return false;
    live.delete(child.pid);
    child.stdout.emit('data', Buffer.from('trailing '));
    child.emit('exit', 2, null);
    child.stdout.emit('data', Buffer.from('output'));
    child.emit('close', 2, null);
    return true;
  };
  const result = await services.start(portItem);
  assert.equal(result.status, 'crashed');
  assert.equal(result.exitCode, 2);
  assert.equal(services.hasActive(item.id), false);
  assert.ok(logs.lines(item.id).some((entry) => entry.text === 'trailing output'));
});

test('start and stop serialize and callbacks from a reaped child cannot affect the next instance', async (t) => {
  const { services, spawned, stopped, logs } = await fixture(t);
  const first = services.start(item);
  const duplicate = services.start(item);
  const stop = services.stop(item.id);
  assert.equal(services.hasActive(item.id), true);
  const [started, repeated] = await Promise.all([first, duplicate, stop]);
  assert.equal(spawned.length, 1);
  assert.equal(repeated.alreadyRunning, true);
  assert.equal(repeated.pid, started.pid);
  assert.deepEqual(stopped, [started.pid]);
  assert.equal(services.hasActive(item.id), false);

  const [old] = spawned;
  logs.clear(item.id);
  old.stdout.emit('data', Buffer.from('stale output\n'));
  assert.deepEqual(logs.lines(item.id), []);
  const restarted = await services.start(item);
  old.emit('exit', 7, null);
  old.emit('close', 7, null);
  assert.equal(services.get(item.id).pid, restarted.pid);
  assert.equal(services.get(item.id).status, 'running');
  await services.stop(item.id);
});

test('simultaneous IDs with the same command admit one launch unless dedupe is disabled', async (t) => {
  const { services, spawned } = await fixture(t);
  const first = { ...item, args: ['--path', 'a/b'] };
  const second = { ...item, id: 'second', args: ['a\\b', '--path'] };
  const [winner, conflict] = await Promise.allSettled([services.start(first), services.start(second)]);
  assert.equal(winner.status, 'fulfilled');
  assert.equal(conflict.status, 'rejected');
  assert.match(conflict.reason.message, /相同命令/);
  assert.equal(spawned.length, 1);
  assert.notEqual((await services.start({ ...second, dedupe: false })).pid, winner.value.pid);
  await services.stopAll();
});

test('same-port admission is exclusive while distinct commands and ports proceed', async (t) => {
  const { services, processes } = await fixture(t, portItem);
  let enteredProbe;
  let releaseProbe;
  const probeStarted = new Promise((resolve) => { enteredProbe = resolve; });
  const waiting = new Promise((resolve) => { releaseProbe = resolve; });
  processes.probePort = async (port, _host, timeout) => {
    if (port === portItem.port && timeout === undefined) {
      enteredProbe();
      return waiting;
    }
    return timeout !== undefined;
  };
  const starting = services.start(portItem);
  await probeStarted;
  try {
    const competing = { ...portItem, id: 'competing', cmd: 'another', dedupe: false };
    await assert.rejects(services.start(competing), /端口 8123/);
    assert.equal((await services.start({ ...competing, port: 8124 })).status, 'running');
  } finally {
    releaseProbe(false);
  }
  assert.equal((await starting).status, 'running');
  await services.stopAll();
});
