import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = await mkdtemp(path.join(os.tmpdir(), 'zen-dock-install-'));
const sourceRoot = path.join(fixture, '旧版 with spaces');
const dataRoot = path.join(fixture, '用户 data');
const freshRoot = path.join(fixture, '首次启动');
const source = path.join(sourceRoot, 'hub.config.json');
const target = path.join(dataRoot, 'hub.config.json');

function run(dataDir, args) {
  return spawnSync(process.execPath, ['bin/zd.mjs', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ZEN_DOCK_DATA_DIR: dataDir },
  });
}

try {
  await mkdir(sourceRoot);
  const config = JSON.stringify({ port: 61777, items: [
    { id: 'demo', name: 'Demo', kind: 'page', dir: '../mypage', entry: 'index.html' },
    { id: 'once', name: 'Once', kind: 'script', shell: 'powershell', path: './tools/start.ps1', cwd: './tools' },
    { id: 'worker', name: 'Worker', kind: 'service', cmd: 'node', args: ['serve.mjs'] },
  ] });
  await writeFile(source, config);
  const imported = run(dataRoot, ['import-config', source, '--json']);
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(JSON.parse(imported.stdout).config, target);
  const options = JSON.parse(await readFile(target, 'utf8'));
  assert.equal(options.items[0].dir, path.join(fixture, 'mypage'));
  assert.equal(options.items[1].path, path.join(sourceRoot, 'tools', 'start.ps1'));
  assert.equal(options.items[1].cwd, path.join(sourceRoot, 'tools'));
  assert.equal(options.items[2].cwd, sourceRoot);
  assert.deepEqual(options.items[2].args, ['serve.mjs']);
  assert.equal(await readFile(source, 'utf8'), config);
  assert.equal(run(dataRoot, ['import-config', source]).status, 1);
  assert.equal(JSON.parse(await readFile(target, 'utf8')).port, 61777);

  const firstRun = run(freshRoot, ['list', '--hub-port', '1']);
  assert.equal(firstRun.status, 0, firstRun.stderr);
  const fresh = JSON.parse(await readFile(path.join(freshRoot, 'hub.config.json'), 'utf8'));
  assert.deepEqual(fresh.items.map(({ id }) => id), ['demo']);
  assert.equal(fresh.items[0].dir, path.join(root, 'sites', 'demo'));
  console.log('首次运行、用户数据目录、旧路径迁移及防覆盖通过');
} finally {
  await rm(fixture, { recursive: true, force: true });
}
