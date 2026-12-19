// lib/services.js —— 常驻进程：启动、探活、强杀、接管
//
// Windows 上没有优雅停止：SIGTERM 等于 TerminateProcess，taskkill 不带 /F 发的是
// WM_CLOSE（只对 GUI 窗口有效）。所以「停止」就是 taskkill /T /F 杀整棵进程树。

import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { loadState, saveState, resolveLocal } from './config.js';
import { openInBrowser } from './system.js';

const execFileAsync = promisify(execFile);
const isWin = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 进程去重 ----------
//
// 端口探活只能发现"正在监听"的重复实例；不带端口的服务、或者进程卡住还没
// 监听的情况它看不见。所以启动前额外扫一次全量进程命令行，发现同一条命令
// 已经在跑就直接接管，不再 spawn 第二个。
//
// 扫描用 PowerShell + CIM（wmic 在新版 Windows 上已被移除）。并发启动时
// 共享同一次扫描，避免 N 个服务排队等 N 次 PowerShell 冷启动。

let procScan = null;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function scanProcesses(pid) {
  if (!isWin) {
    try {
      const selection = pid ? ['-p', String(pid), '-o'] : ['-eo'];
      const { stdout } = await execFileAsync('ps', [...selection, 'pid=,lstart=,args='], {
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, LC_ALL: 'C' },
      });
      return stdout
        .split(/\r?\n/)
        .map((line) => {
          const m = line.trim().match(/^(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
          return m ? { pid: Number(m[1]), createdAt: Date.parse(m[2]), cmdline: m[3] } : null;
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }
  try {
    const filter = pid ? `-Filter 'ProcessId = ${pid}' ` : '';
    const { stdout } = await execFileAsync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process ${filter}| Where-Object { $_.CommandLine } | ` +
          "Select-Object ProcessId,CommandLine,@{Name='CreatedAt';Expression={" +
          '$_.CreationDate.ToUniversalTime().ToString("o")}} | ConvertTo-Json -Compress',
      ],
      { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 15000 }
    );
    const raw = (stdout || '').trim();
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return (Array.isArray(arr) ? arr : [arr])
      .filter((p) => p && p.CommandLine)
      .map((p) => ({ pid: Number(p.ProcessId), cmdline: String(p.CommandLine), createdAt: Date.parse(p.CreatedAt) }));
  } catch {
    // 扫描失败不该阻断启动，退化成只有端口检测
    return [];
  }
}

function listProcesses() {
  if (!procScan) {
    procScan = scanProcesses().finally(() => {
      procScan = null;
    });
  }
  return procScan;
}

// 命令行指纹：可执行体名必须出现，且配置里每个参数 token 都要出现在命令行里。
// 不做严格全等，是因为 cmd 可能写成 node / node.exe / 绝对路径，
// 参数也可能被 shell 加了引号或换过顺序。
export function fingerprint(item) {
  const exe = String(item.cmd || '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.(exe|cmd|bat|com|ps1|py)$/i, '')
    .toLowerCase();
  if (!exe) return null;
  if (item.args != null && !Array.isArray(item.args)) return null;
  const args = (item.args || [])
    .map((a) => String(a).trim().toLowerCase())
    .filter(Boolean);
  return { exe, args };
}

// Windows 命令行里的路径是反斜杠，而配置里常写正斜杠，比较前统一成 /
function normPath(s) {
  return String(s).toLowerCase().replace(/\\/g, '/');
}

export function looksLike(cmdline, fp) {
  const low = normPath(cmdline);
  const re = new RegExp(
    `(^|[\\s"'/])${escapeRe(fp.exe)}(\\.[a-z0-9]+)?(["'\\s]|$)`
  );
  if (!re.test(low)) return false;
  return fp.args.every((a) => low.includes(normPath(a)));
}

// 重复启动时该打开哪个页面：日志里抓到的真实地址（可能带一次性 token）优先，
// 其次配置里的 url，最后有端口就按本机回环地址拼。
// 都没有返回 null —— 不是 Web 服务，别硬开一个无关页面。
export function webUrlOf(item, rt = {}) {
  const url = (rt && rt.url) || item.url || (item.port ? `http://127.0.0.1:${item.port}/` : null);
  return url ? String(url) : null;
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

export function probePort(port, host = '127.0.0.1', timeout = 800) {
  return new Promise((resolve) => {
    if (!port) return resolve(false);
    const sock = net.connect({ port, host });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeout);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

let netstatScan = null;
function scanListeners() {
  return netstatScan ||= execFileAsync('netstat', ['-ano'], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 15000 })
    .finally(() => { netstatScan = null; });
}

// 按端口反查监听进程（Windows: netstat -ano）
export async function findPidByPort(port) {
  if (!isWin) {
    try {
      const { stdout } = await execFileAsync('lsof', ['-ti', `:${port}`, '-sTCP:LISTEN']);
      const pid = parseInt(stdout.trim().split('\n')[0], 10);
      return Number.isInteger(pid) ? pid : null;
    } catch {
      return null;
    }
  }
  try {
    const { stdout } = await scanListeners();
    for (const line of stdout.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 5 || cols[0].toUpperCase() !== 'TCP') continue;
      if (!cols[1].endsWith(`:${port}`)) continue;
      if (cols[3].toUpperCase() !== 'LISTENING') continue;
      const pid = Number(cols[4]);
      if (Number.isInteger(pid)) return pid;
    }
  } catch {
    /* netstat 拿不到就放弃 */
  }
  return null;
}

async function terminate(pid, stillOwnsPid, wait) {
  if (isWin) {
    await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  } else {
    process.kill(pid, 'SIGTERM');
    await wait(1200);
    if (await stillOwnsPid()) process.kill(pid, 'SIGKILL');
  }
}

async function readProcess(pid) {
  const [proc] = await scanProcesses(pid);
  return proc;
}

const systemProcesses = { listProcesses, readProcess, findPidByPort, isPidAlive, probePort, spawn, terminate };
const systemClock = { now: Date.now, sleep };

function processMatches(candidate, fp) {
  return fp && candidate.pid !== process.pid && candidate.createdAt && looksLike(candidate.cmdline, fp);
}

function commandKey(item) {
  const fp = fingerprint(item);
  return fp && JSON.stringify([fp.exe, [...new Set(fp.args.map(normPath))].sort()]);
}

export class ServiceManager extends EventEmitter {
  constructor({ config, logs, stateFile, processes = systemProcesses, clock = systemClock }) {
    super();
    this.config = config;
    this.logs = logs;
    this.rt = new Map(); // id -> status object
    this.operations = new Map();
    this.instances = new Map(); // id -> 当前接管的进程身份或本次拉起的子进程
    this.launches = new Map(); // 从异步预检开始到进程登记为止占用命令和端口
    this.processes = processes;
    this.clock = clock;
    this.stateFile = stateFile;
    this.stateWrite = Promise.resolve();
    this.lastSavedState = null;
    this.urlRes = new Map(); // id -> RegExp（urlFrom 编译结果）

    // 有些服务的真实地址要等它自己打印出来才知道（典型是带一次性 token 的 URL）。
    // 配了 urlFrom 就在输出里抓，抓到存进 runtime.url，卡片的「打开页面」优先用它。
    this.logs.on('log', (entry) => this.captureUrl(entry));
  }

  captureUrl(entry) {
    if (entry.stream === 'sys') return;
    const instance = this.instances.get(entry.id);
    if (!instance || instance.exited) return;
    const item = this.config.items.find((i) => i.id === entry.id);
    if (!item || item.kind !== 'service' || !item.urlFrom) return;

    let cached = this.urlRes.get(item.id);
    if (cached?.source !== item.urlFrom) {
      cached = { source: item.urlFrom, re: new RegExp(item.urlFrom) };
      this.urlRes.set(item.id, cached);
    }

    const m = cached.re.exec(entry.text);
    if (!m) return;
    const url = (m[1] || m[0] || '').trim();
    if (!/^https?:\/\//.test(url)) return;
    if (this.get(entry.id).url === url) return; // 没变就不 emit，省一次全量刷新
    this.set(entry.id, { url });
  }

  blank(status = 'stopped') {
    return {
      status,
      pid: null,
      startedAt: null,
      exitCode: null,
      external: false,
      port: null,
      expectExit: false,
      url: null, // 从输出里抓到的真实地址（urlFrom），没配就一直是 null
    };
  }

  get(id) {
    return this.rt.get(id) || this.blank();
  }

  hasActive(id) {
    // 退出后的管道可能还有日志。删除条目前仍须用 stop 撤销这份实例。
    return this.operations.has(id) || this.instances.has(id);
  }

  snapshot() {
    const out = {};
    for (const [id, st] of this.rt) {
      out[id] = { ...st, uptimeMs: st.startedAt != null ? this.clock.now() - st.startedAt : null };
    }
    return out;
  }

  set(id, patch) {
    const cur = this.get(id);
    const next = { ...cur, ...patch };
    this.rt.set(id, next);
    this.emit('change', { id, ...next });
    this.persist();
  }

  // 配置热重载后同步：新增的补空状态，删掉的清掉
  syncItems() {
    const ids = new Set(this.config.items.filter((i) => i.kind === 'service').map((i) => i.id));
    for (const id of ids) if (!this.rt.has(id)) this.rt.set(id, this.blank());
    for (const id of this.rt.keys()) {
      if (!ids.has(id) && !this.hasActive(id)) this.rt.delete(id);
    }
    for (const id of [...this.urlRes.keys()]) if (!ids.has(id)) this.urlRes.delete(id);
  }

  // 找"同一条命令"的既有进程。找到就接管，不 spawn 第二个。
  async findDuplicate(item) {
    const fp = fingerprint(item);
    if (!fp) return null;
    const procs = await this.processes.listProcesses();
    const hits = procs.filter((candidate) => processMatches(candidate, fp));
    if (!hits.length) return null;
    hits.sort((a, b) => a.pid - b.pid); // 多个候选时固定按 PID 选择
    return hits[0];
  }

  track(item, { child, identity, startedAt = this.clock.now() }) {
    const instance = {
      pid: child?.pid ?? identity?.pid ?? null,
      identity,
      command: commandKey(item),
      port: item.port,
    };
    this.instances.set(item.id, instance);
    this.set(item.id, {
      ...this.blank('starting'),
      pid: instance.pid,
      startedAt,
      external: Boolean(identity),
      port: item.port ?? null,
    });
    return instance;
  }

  finish(id, instance, status, exitCode = null) {
    if (!this.release(id, instance)) return;
    this.set(id, { ...this.blank(status), exitCode });
    this.syncItems();
  }

  release(id, instance) {
    if (this.instances.get(id) !== instance) return false;
    this.instances.delete(id);
    this.logs.flush(id);
    return true;
  }

  isCurrent(id, instance) {
    return this.instances.get(id) === instance && !instance.exited && this.processes.isPidAlive(instance.pid);
  }

  async inspectIdentity(id, instance) {
    if (!this.isCurrent(id, instance)) return 'gone';
    if (!instance.identity) return 'current';
    const observed = await this.processes.readProcess(instance.pid);
    if (!this.isCurrent(id, instance)) return 'gone';
    if (observed?.pid !== instance.pid || !observed.createdAt) return 'unknown';
    return observed.createdAt === instance.identity.createdAt ? 'current' : 'gone';
  }

  async waitUntilReady(item, instance) {
    const { id, port } = item;
    const adopted = Boolean(instance.identity);
    const { now, sleep: wait } = this.clock;
    const began = now();
    const timeout = item.startTimeoutMs ?? this.config.startTimeoutMs ?? 15000;
    const deadline = began + timeout;
    let portReady = !port;
    if (!port) await wait(adopted ? 300 : 400);
    while (port && this.isCurrent(id, instance)) {
      const probeBudget = deadline - now();
      if (probeBudget <= 0) break;
      const reachable = await this.processes.probePort(port, '127.0.0.1', Math.min(800, probeBudget));
      portReady = reachable && now() <= deadline;
      if (portReady || !this.isCurrent(id, instance)) break;
      const remaining = deadline - now();
      if (remaining > 0) await wait(Math.min(300, remaining));
    }

    const identity = await this.inspectIdentity(id, instance);
    if (this.instances.get(id) !== instance || instance.exited) return false;
    if (identity === 'gone') {
      this.logs.append(id, 'err', adopted
        ? `接管的进程 pid=${instance.pid} 已退出或身份已变更`
        : `进程在探活时退出（pid ${instance.pid}）`);
      this.finish(id, instance, adopted ? 'stopped' : 'failed');
      return false;
    }
    if (identity === 'unknown' || !portReady) {
      const reason = identity === 'unknown'
        ? '无法确认接管进程的身份'
        : `${adopted ? '接管后' : '启动超时：'}${timeout}ms 内端口 ${port} 未就绪`;
      this.logs.append(id, 'err', reason);
      this.set(id, { status: 'failed' });
      return false;
    }

    if (port) {
      const detail = adopted ? '（接管）' : `，用时 ${now() - began}ms`;
      this.logs.append(id, 'sys', `端口 ${port} 已就绪${detail}`);
    }
    this.set(id, { status: 'running' });
    return true;
  }

  async adopt(item, proc, { startedAt, openPage = true } = {}) {
    const instance = this.track(item, { identity: proc, startedAt });
    this.logs.append(
      item.id,
      'sys',
      `接管已在运行的进程 pid=${instance.pid}（不是本实例启动的，停止时会强杀整棵进程树）`
    );

    const ready = await this.waitUntilReady(item, instance);
    const rt = this.get(item.id);
    return ready ? { ...rt, adopted: true, opened: openPage ? this.autoOpenPage(item, rt) : undefined } : rt;
  }

  // 重复启动（含 dedupe 接管）时，按设置把已有服务的页面打开。
  // 打开失败只记日志：这是「已经在跑」的成功路径，不能因为浏览器起不来就报启动失败。
  autoOpenPage(item, rt) {
    const settings = this.config.settings || {};
    if (settings.autoOpenOnDuplicate === false) return { skipped: 'disabled' };

    const url = webUrlOf(item, rt);
    if (!url) {
      this.logs.append(item.id, 'sys', '已在运行；没有配置 url / port，跳过自动打开页面');
      return { skipped: 'no-url' };
    }

    try {
      const r = openInBrowser(url, settings.openMode || 'window', settings.browser || '');
      this.logs.append(item.id, 'sys', `已在运行，已自动打开 ${url}`);
      return { url, ...r };
    } catch (e) {
      this.logs.append(item.id, 'err', `自动打开页面失败：${e.message}`);
      return { url, error: e.message };
    }
  }

  persist(force = false) {
    const state = {};
    for (const [id, st] of this.rt) {
      if (!st.pid || st.status === 'stopped') continue;
      const createdAt = this.instances.get(id)?.identity?.createdAt;
      state[id] = { pid: st.pid, startedAt: st.startedAt, createdAt, spawned: !st.external };
    }
    const snapshot = JSON.stringify(state);
    this.stateWrite = this.stateWrite
      .then(async () => {
        if (!force && snapshot === this.lastSavedState) return;
        await saveState(state, this.stateFile);
        this.lastSavedState = snapshot;
      })
      .catch((error) => console.error(`[state] 保存失败：${error.message}`));
    return this.stateWrite;
  }

  // 启动时把上次遗留的进程认回来
  init() {
    return this.initialization ||= this.restore().then(() => { this.initialized = true; });
  }

  async restore() {
    for (const item of this.config.items) {
      if (item.kind === 'service') this.rt.set(item.id, this.blank());
    }
    const saved = await loadState(this.stateFile);
    const items = this.config.items.filter((item) => item.kind === 'service');
    const portPids = new Map(await Promise.all([...new Set(items.map(item => item.port).filter(Boolean))]
      .map(async port => [port, await this.processes.findPidByPort(port)])));
    // 刚登录时通常没有候选进程，不必为一组空闲端口启动 PowerShell 枚举全机进程。
    const processes = items.some(item => saved[item.id]?.pid || portPids.get(item.port))
      ? await this.processes.listProcesses() : [];
    const claimed = new Set();
    for (const item of items) {
      const rec = saved[item.id];
      const fp = fingerprint(item);
      const matches = (candidate) => !claimed.has(candidate.pid) && processMatches(candidate, fp);
      const savedIdentityMatches = (candidate) => {
        if (rec.createdAt) return candidate.createdAt === rec.createdAt;
        // 系统的创建时间精度因平台而异，容许和 spawn 时钟有少量偏差。
        return !rec.spawned || Math.abs(candidate.createdAt - rec.startedAt) <= 5000;
      };
      let proc = processes.find((p) => p.pid === rec?.pid && matches(p) && savedIdentityMatches(p));
      if (!proc && item.port) {
        const pid = portPids.get(item.port);
        proc = processes.find((p) => p.pid === pid && p.pid !== rec?.pid && matches(p));
      }
      if (!proc) continue;
      claimed.add(proc.pid);
      this.operate(item.id, () => this.adopt(item, proc, {
        startedAt: proc.pid === rec?.pid ? rec.startedAt : undefined,
        openPage: false,
      })).catch((error) => this.logs.append(item.id, 'err', error.message));
    }
    await this.persist();
  }

  operate(id, operation) {
    const previous = this.operations.get(id) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation).finally(() => {
      if (this.operations.get(id) !== next) return;
      this.operations.delete(id);
      this.syncItems();
    });
    this.operations.set(id, next);
    return next;
  }

  start(item) {
    if (this.initialization && !this.initialized) return this.initialization.then(() => this.start(item));
    return this.operate(item.id, () => this.startService(item));
  }

  restart(item) {
    if (this.initialization && !this.initialized) return this.initialization.then(() => this.restart(item));
    return this.operate(item.id, async () => {
      await this.stopService(item.id);
      return this.startService(item);
    });
  }

  reserveLaunch(item) {
    const claim = { command: commandKey(item), port: item.port };
    const check = (id, other) => {
      if (item.dedupe !== false && claim.command && claim.command === other.command) {
        throw new Error(`相同命令的进程已由 ${id} 启动或管理`);
      }
      if (claim.port && claim.port === other.port) {
        throw new Error(`端口 ${claim.port} 已由 ${id} 占用`);
      }
    };
    for (const [id, launch] of this.launches) check(id, launch);
    for (const [id, instance] of this.instances) {
      // 外部进程仍由实时扫描和实际端口探测判断，本地实例可在系统扫描看见之前登记。
      if (!instance.identity && this.isCurrent(id, instance)) check(id, instance);
    }
    this.launches.set(item.id, claim);
  }

  async startService(item) {
    const existing = this.instances.get(item.id);
    if (existing) {
      const identity = await this.inspectIdentity(item.id, existing);
      if (this.instances.get(item.id) === existing) {
        if (identity === 'unknown') throw new Error('无法确认接管进程的身份');
        if (identity === 'current' && !existing.exited) {
          const cur = this.get(item.id);
          if (cur.status === 'running') {
            return { ...cur, alreadyRunning: true, opened: this.autoOpenPage(item, cur) };
          }
          if (cur.status === 'starting') throw new Error('正在启动中，等它起来再说');
          throw new Error('上一次启动的进程仍在运行，请先停止');
        }
        this.finish(item.id, existing, 'stopped');
      }
    }

    this.reserveLaunch(item);
    try {
      // 端口检测看不到尚未监听的重复实例，先扫命令行决定是否接管。
      if (item.dedupe !== false) {
        const dup = await this.findDuplicate(item);
        if (dup) {
          const owner = [...this.instances].find(([, proc]) => !proc.exited && proc.pid === dup.pid);
          if (owner) throw new Error(`相同命令的进程已由 ${owner[0]} 管理`);
          this.logs.append(item.id, 'sys', `检测到相同命令的进程已在运行（pid ${dup.pid}），直接接管`);
          return this.adopt(item, dup);
        }
      }
      const instance = await this.launch(item);
      return this.waitForStartup(item, instance);
    } finally {
      this.launches.delete(item.id);
    }
  }

  async launch(item) {
    if (item.port && (await this.processes.probePort(item.port))) {
      const pid = await this.processes.findPidByPort(item.port);
      throw new Error(`端口 ${item.port} 已被占用${pid ? `（pid ${pid}）` : ''}，先停掉它或改端口`);
    }

    const args = item.args ?? [];
    this.logs.append(item.id, 'sys', `$ ${item.cmd} ${args.join(' ')}`.trim());
    this.logs.append(item.id, 'sys', `cwd: ${resolveLocal(item.cwd) || process.cwd()}`);

    let child;
    try {
      child = this.processes.spawn(item.cmd, args, {
        cwd: resolveLocal(item.cwd) || undefined,
        env: { ...process.env, ...(item.env || {}) },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      this.logs.append(item.id, 'err', `spawn 失败：${e.message}`);
      this.set(item.id, { ...this.blank('failed'), exitCode: null });
      throw e;
    }

    const instance = this.track(item, { child });
    const isTracked = () => this.instances.get(item.id) === instance;
    child.stdout?.on('data', (buffer) => {
      if (isTracked()) this.logs.write(item.id, 'out', buffer);
    });
    child.stderr?.on('data', (buffer) => {
      if (isTracked()) this.logs.write(item.id, 'err', buffer);
    });

    child.on('error', (e) => {
      if (!isTracked()) return;
      this.logs.append(item.id, 'err', `进程错误：${e.message}`);
      this.finish(item.id, instance, 'failed');
    });

    child.on('exit', (code, signal) => {
      if (!isTracked()) return;
      const st = this.get(item.id);
      // expectExit 是主动停止的标记。taskkill 的退出码不是 0，但这是预期内的，
      // 不能记成 crashed——否则点「停止」之后卡片会变红。
      const stoppedByUser = st.expectExit || st.status === 'stopping';
      instance.exited = { code, signal };
      this.set(item.id, {
        ...this.blank(stoppedByUser || code === 0 ? 'stopped' : 'crashed'),
        exitCode: code,
      });
    });

    // exit 之后管道可能还有输出。自然退出时接收至 close，停机或新启动则先撤销旧实例。
    child.on('close', () => {
      if (!this.release(item.id, instance)) return;
      if (instance.exited) {
        const { code, signal } = instance.exited;
        this.logs.append(item.id, 'sys', `进程退出 code=${code}${signal ? ` signal=${signal}` : ''}`);
      }
      this.syncItems();
    });
    return instance;
  }

  async waitForStartup(item, instance) {
    const ready = await this.waitUntilReady(item, instance);
    if (ready && item.port && item.urlFrom) {
      // 端口就绪后，日志里的实际 URL 可能还没到。
      const waitMs = item.urlWaitMs ?? 10000;
      const deadline = this.clock.now() + waitMs;
      const waitForUrl = () => this.instances.get(item.id) === instance && !instance.exited && !this.get(item.id).url;
      while (waitForUrl() && this.clock.now() < deadline) {
        await this.clock.sleep(Math.min(200, deadline - this.clock.now()));
      }
      if (waitForUrl()) {
        this.logs.append(item.id, 'sys', `urlFrom 在 ${waitMs}ms 内没匹配到，先用兜底地址`);
      }
    }
    return this.get(item.id);
  }

  stop(id) {
    if (this.initialization && !this.initialized) return this.initialization.then(() => this.stop(id));
    return this.operate(id, () => this.stopService(id));
  }

  async stopService(id) {
    const st = this.get(id);
    const instance = this.instances.get(id);
    if (!instance) {
      this.set(id, this.blank('stopped'));
      return;
    }
    const identity = await this.inspectIdentity(id, instance);
    if (this.instances.get(id) !== instance) return;
    if (identity === 'unknown') throw new Error('无法确认接管进程的身份');
    if (identity === 'gone') {
      this.finish(id, instance, 'stopped');
      return;
    }

    if (instance.exited) {
      this.finish(id, instance, 'stopped');
      return;
    }
    this.set(id, { status: 'stopping', expectExit: true });
    this.logs.append(id, 'sys', `taskkill /PID ${st.pid} /T /F`);

    const stillOwnsPid = async () => (await this.inspectIdentity(id, instance)) === 'current';
    const { now, sleep: wait } = this.clock;
    try {
      if (this.isCurrent(id, instance)) {
        await this.processes.terminate(st.pid, stillOwnsPid, wait);
      }
    } catch (e) {
      this.logs.append(id, 'sys', `taskkill 报错（进程可能已退出）：${e.message}`);
    }

    const deadline = now() + 1500;
    while (this.isCurrent(id, instance) && now() < deadline) await wait(50);
    const remainingIdentity = await this.inspectIdentity(id, instance);
    if (remainingIdentity !== 'gone' && this.instances.get(id) === instance && !instance.exited) {
      this.set(id, { status: st.status, expectExit: false });
      throw new Error(`进程 ${st.pid} 仍在运行，停止失败`);
    }
    if (instance.exited && this.get(id).status === 'stopped') {
      if (this.release(id, instance)) this.syncItems();
    } else {
      this.finish(id, instance, 'stopped');
    }
  }

  async stopAll() {
    await this.initialization;
    const results = [];
    for (const id of new Set([...this.operations.keys(), ...this.rt.keys()])) {
      if (this.hasActive(id)) {
        try {
          await this.stop(id);
          results.push({ id });
        } catch (error) {
          results.push({ id, error: error.message });
        }
      }
    }
    return results;
  }

  async shutdown() {
    await this.initialization;
    await Promise.allSettled([...this.operations.values()]);
    // 退出前不杀子进程，交给 state.json 下次接管
    await this.persist(true);
  }
}
