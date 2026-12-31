#!/usr/bin/env node
// test-scripts/run.mjs —— 统一测试入口
//
//   npm test            跑离线部分（语法 + 单元测试），不需要 hub、不需要 .venv
//   npm run test:all    再加上回环通信、独立 hub 和真实进程测试
//
// 分层的原因：语法和单元测试在任何机器上都该能跑（CI 就跑这个），
// 端到端要起进程、要 Windows 桌面环境，只能本地跑。

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const VENV_PY = path.join(ROOT, '.venv', 'Scripts', 'python.exe');

let failed = 0;
let passed = 0;

function step(name, fn) {
  process.stdout.write(`\n── ${name}\n`);
  try {
    fn();
    passed++;
  } catch (e) {
    failed++;
    console.log(`  ✗ ${e.message.split('\n').slice(0, 8).join('\n  ')}`);
  }
}

function run(cmd, args, opt = {}) {
  return execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', ...opt });
}

function nodeCheck(files) {
  const bad = [];
  for (const f of files) {
    try {
      run(process.execPath, ['--check', f]);
    } catch (e) {
      bad.push(`${path.relative(ROOT, f)}\n${e.stderr || e.message}`);
    }
  }
  if (bad.length) throw new Error(bad.join('\n\n'));
  console.log(`  ✓ ${files.length} 个 JS 文件语法通过`);
}

function listJs() {
  const out = [];
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.venv' || ent.name === '.git') continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(mjs|js)$/.test(ent.name)) out.push(p);
    }
  };
  walk(path.join(ROOT, 'lib'));
  walk(path.join(ROOT, 'bin'));
  walk(HERE);
  out.push(path.join(ROOT, 'index.mjs'));
  return out.filter((f) => existsSync(f));
}

function pyCheck() {
  if (!existsSync(VENV_PY)) {
    console.log('  – 跳过（没有 .venv）');
    return;
  }
  const files = readdirSync(path.join(ROOT, 'shell'))
    .filter((f) => f.endsWith('.py'))
    .map((f) => path.join('shell', f));
  run(VENV_PY, ['-m', 'py_compile', ...files]);
  console.log(`  ✓ ${files.length} 个 Python 文件语法通过`);
}

function runTest(file) {
  const out = run(process.execPath, [path.join('test-scripts', file)]);
  const last = out.trimEnd().split('\n').pop();
  console.log(`  ✓ ${file}  ${last}`);
}

// ---- 离线部分 ----

step('JS 语法', () => nodeCheck(listJs()));
step('Python 语法', pyCheck);
step('日志落盘', () => runTest('logs.mjs'));
step('服务指纹匹配', () => runTest('dedupe.mjs'));
step('服务生命周期', () => runTest('service-lifecycle.mjs'));
step('重复启动打开地址', () => runTest('auto-open.mjs'));
step('Windows 文件直启', () => runTest('launch.mjs'));
step('Windows 登录任务', () => runTest('autostart-task.test.mjs'));
step('Web 主题', () => runTest('theme-web.mjs'));
step('安装版配置与导入', () => runTest('installed-config.mjs'));
step('桌面主题', () => {
  if (!existsSync(VENV_PY)) {
    console.log('  – 跳过（没有现成的 .venv Python）');
    return;
  }
  const out = run(VENV_PY, [path.join('test-scripts', 'test_theme.py')]);
  const summary = out.trimEnd().split('\n').find((line) => /^Ran \d+ tests?/.test(line));
  console.log(`  ✓ test_theme.py  ${summary || '通过'}`);
});

// ---- 隔离端到端 ----

if (process.argv.includes('--all')) {
  step('SVG 图标与 CLI 在线离线配置', () => runTest('dock-svg.mjs'));
  if (process.platform === 'win32' && existsSync(VENV_PY)) {
    for (const file of ['test_svg_icon.py', 'test_ring_style.py']) {
      step(file, () => run(VENV_PY, [path.join('test-scripts', file)]));
    }
  }
  step('hub 身份识别与安全重启', () => runTest('hub-identity.mjs'));
  step('条目生命周期 HTTP', () => runTest('item-lifecycle.mjs'));
  step('日志订阅 HTTP 与客户端', () => runTest('log-streams.mjs'));
  step('桌面单实例与静默唤醒', () => {
    const python = existsSync(VENV_PY) ? VENV_PY : process.platform === 'win32' ? 'python' : 'python3';
    try {
      run(python, [path.join('test-scripts', 'test_desktop_lifecycle.py')]);
      console.log('  ✓ test_desktop_lifecycle.py 通过');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      console.log('  – 跳过（找不到 Python）');
    }
  });
  if (process.platform === 'win32') {
    step('独立 hub 配置事务与三种 shell 冒烟', () => runTest('smoke.mjs'));
  } else {
    console.log('\n── 三种 shell 冒烟\n  – 跳过（需要 Windows）');
  }
  step('服务接管与启停', () => runTest('dedupe-e2e.mjs'));
}

console.log(`\n${failed === 0 ? '✓ 全过' : '✗ 有失败'}  ${passed} 组通过 / ${failed} 组失败`);
process.exit(failed === 0 ? 0 : 1);
