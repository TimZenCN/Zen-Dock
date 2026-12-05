// 真实子进程验证接管、并发启动和停止，状态只写入临时目录。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ServiceManager } from '../lib/services.js';
import { LogStore } from '../lib/logs.js';

const dir = await mkdtemp(path.join(tmpdir(), 'zd-service-'));
const stateFile = path.join(dir, 'state.json');
const code = 'setTimeout(()=>{},300000)';
const marker = randomUUID();
const base = {
  id: 'dedupe', kind: 'service', name: '去重', cmd: process.execPath,
  args: ['-e', code, marker],
};
const concurrent = { ...base, id: 'concurrent', args: ['-e', code, marker + '-parallel'], dedupe: false };
const config = { items: [base, concurrent], settings: { autoOpenOnDuplicate: false } };
const logs = new LogStore({ maxLines: 200 });
const mgr = new ServiceManager({ config, logs, stateFile });
const manual = spawn(base.cmd, base.args, { stdio: 'ignore', windowsHide: true });
const decoyArgs = ['-e', code, randomUUID()];
const decoy = spawn(base.cmd, decoyArgs, { stdio: 'ignore', windowsHide: true });
let recovery;

try {
  await Promise.all([once(manual, 'spawn'), once(decoy, 'spawn')]);
  await writeFile(stateFile, JSON.stringify({ [base.id]: { pid: decoy.pid } }));
  await mgr.init();
  assert.equal(mgr.get(base.id).pid, null, '拒绝接管命令不匹配的 PID');
  const taken = await mgr.start(base);
  assert.equal(taken.pid, manual.pid);
  assert.equal(taken.external, true);

  const bypass = { ...base, id: 'bypass', dedupe: false };
  const independent = await mgr.start(bypass);
  assert.notEqual(independent.pid, manual.pid);
  await mgr.stop(bypass.id);

  const [first, second] = await Promise.all([mgr.start(concurrent), mgr.start(concurrent)]);
  assert.ok(first.pid);
  assert.equal(second.pid, first.pid);
  assert.equal(second.alreadyRunning, true);

  const restarted = await mgr.restart(concurrent);
  assert.equal(restarted.status, 'running');
  assert.notEqual(restarted.pid, first.pid);

  config.items = [];
  mgr.syncItems();
  assert.equal(mgr.get(base.id).pid, manual.pid, '热重载移除后仍能管理进程');
  assert.ok((await mgr.stopAll()).every((result) => !result.error));
  await mgr.shutdown();
  assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')), {});
  assert.equal(decoy.exitCode, null, '无关进程没有被停止');

  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));

  const cold = { ...base, id: 'cold', args: decoyArgs, port, startTimeoutMs: 500 };
  const recoveryState = path.join(dir, 'recovery.json');
  await writeFile(recoveryState, JSON.stringify({ [cold.id]: { pid: decoy.pid } }));
  recovery = new ServiceManager({ config: { items: [cold] }, logs, stateFile: recoveryState });
  await recovery.init();
  const limit = AbortSignal.timeout(20000);
  while (recovery.get(cold.id).status === 'starting') {
    await once(recovery, 'change', { signal: limit });
  }
  assert.equal(recovery.get(cold.id).status, 'failed', '接管后未就绪应在超时后结束 starting');
  assert.equal(recovery.get(cold.id).pid, decoy.pid, '未就绪的进程仍可停止');
  await recovery.stop(cold.id);
  console.log('接管身份与就绪超时、并发启停、重启、热重载和状态清理通过');
} finally {
  try {
    await recovery?.stopAll();
    await recovery?.shutdown();
    await mgr.stopAll();
    await mgr.shutdown();
  } finally {
    manual.kill();
    decoy.kill();
    await rm(dir, { recursive: true, force: true });
  }
}
