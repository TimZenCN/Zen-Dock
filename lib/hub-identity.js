import { createHash, randomBytes } from 'node:crypto';
import { rm, watchFile, unwatchFile } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const HUB_PRODUCT = 'zen-dock';
const INSTANCE_ID = /^[a-f0-9]{32}$/;

export function hubConfigId(configFile) {
  const absolute = path.resolve(configFile);
  const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  return createHash('sha256').update(key).digest('hex');
}

function stopFile(configFile, instanceId) {
  if (!INSTANCE_ID.test(instanceId)) throw new Error('Invalid Zen-Dock instance ID.');
  return path.join(path.dirname(configFile), `.hub-stop-${instanceId}`);
}

export function createHubIdentity(configFile, shutdown) {
  const configId = hubConfigId(configFile);
  const instanceId = shutdown ? randomBytes(16).toString('hex') : null;
  const file = instanceId ? stopFile(configFile, instanceId) : null;
  let watching = false;

  function onStopRequest(current) {
    if (!current.nlink || !watching) return;
    close();
    Promise.resolve().then(shutdown).catch((error) => console.error('[shutdown]', error));
  }

  function close() {
    if (!watching) return;
    watching = false;
    unwatchFile(file, onStopRequest);
    rm(file, { force: true }, (error) => {
      if (error) console.error('[shutdown]', error);
    });
  }

  return {
    status: () => ({ ok: true, product: HUB_PRODUCT, configId, pid: process.pid, instanceId, uptime: process.uptime() }),
    listen() {
      if (!file || watching) return;
      watching = true;
      watchFile(file, { interval: 150, persistent: false }, onStopRequest);
    },
    close,
  };
}

export async function readHubIdentity(base, timeout = 600) {
  try {
    const res = await fetch(`${base}/health`, {
      signal: AbortSignal.timeout(timeout),
      redirect: 'error',
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.ok === true && data.product === HUB_PRODUCT && /^[a-f0-9]{64}$/.test(data.configId) &&
        Number.isSafeInteger(data.pid) && data.pid > 0) return data;
  } catch {
    // A non-HTTP listener or an older hub may own the port.
  }
  return null;
}

function isVacant(port, host) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    const done = (vacant) => {
      socket.destroy();
      resolve(vacant);
    };
    socket.setTimeout(600, () => done(false));
    socket.once('connect', () => done(false));
    socket.once('error', (error) => done(error.code === 'ECONNREFUSED'));
  });
}

function hasExited(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

export async function prepareHub({ port, host = '127.0.0.1', configFile, stop = false, expectedPid, timeout = 10000 }) {
  const base = `http://${net.isIPv6(host) ? `[${host}]` : host}:${port}`;
  const identity = await readHubIdentity(base);
  if (!identity) {
    if (await isVacant(port, host)) return 'vacant';
    throw new Error(`Port ${port} is occupied by a listener that did not identify itself as Zen-Dock.`);
  }
  if (identity.configId !== hubConfigId(configFile) || (expectedPid && identity.pid !== expectedPid)) {
    throw new Error(`Port ${port} is occupied by a different Zen-Dock instance.`);
  }
  if (!stop) return 'running';
  if (!INSTANCE_ID.test(identity.instanceId)) throw new Error('This Zen-Dock version does not support graceful restart.');
  const file = stopFile(configFile, identity.instanceId);
  try {
    await writeFile(file, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const expires = Date.now() + timeout;
  do {
    if (hasExited(identity.pid) && await isVacant(port, host)) return 'vacant';
    await delay(100);
  } while (Date.now() < expires);
  throw new Error(`Zen-Dock did not release port ${port} after a graceful stop request.`);
}
