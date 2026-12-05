// Shared startup/restart preflight for the Windows launchers.
import { parseArgs } from 'node:util';
import { CONFIG_PATH, loadConfig } from '../lib/config.js';
import { prepareHub } from '../lib/hub-identity.js';
import { openInBrowser } from '../lib/system.js';

try {
  const { values } = parseArgs({
    options: {
      port: { type: 'string' },
      host: { type: 'string' },
      stop: { type: 'boolean' },
      'expected-pid': { type: 'string' },
      'no-open': { type: 'boolean' },
      'open-existing': { type: 'boolean' },
    },
  });
  const config = await loadConfig();
  const port = Number(values.port ?? config.port);
  const bindHost = values.host ?? config.host;
  const host = bindHost === '0.0.0.0' ? '127.0.0.1' : bindHost === '::' ? '::1' : bindHost;
  const expectedPid = values['expected-pid'] === undefined ? undefined : Number(values['expected-pid']);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid hub port.');
  if (expectedPid !== undefined && (!Number.isInteger(expectedPid) || expectedPid < 1)) throw new Error('Invalid hub PID.');
  const status = await prepareHub({ port, host, configFile: CONFIG_PATH, stop: values.stop, expectedPid });
  if (status === 'running' && values['open-existing'] && !values['no-open']) {
    const hostname = host.includes(':') ? `[${host}]` : host;
    openInBrowser(`http://${hostname}:${port}/`);
  }
  console.log(status);
} catch (error) {
  console.error(`[zen-dock] ${error.message}`);
  process.exitCode = 1;
}
