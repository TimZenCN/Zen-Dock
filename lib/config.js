// lib/config.js —— 配置读写与校验
// 唯一真相是 hub.config.json（人可读可手改）；本模块只负责读、校验、原子写回。

import { readFile, writeFile, rename, access, copyFile, rm, mkdir, rmdir, link } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDockSvg } from './dock-svg.js';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const DATA_ROOT = process.env.ZEN_DOCK_DATA_DIR ? path.resolve(process.env.ZEN_DOCK_DATA_DIR) : ROOT;
export const CONFIG_PATH = path.join(DATA_ROOT, 'hub.config.json');
export const EXAMPLE_PATH = path.join(ROOT, 'hub.config.example.json');
export const STATE_PATH = path.join(DATA_ROOT, 'hub.state.json');
export const LOG_ROOT = path.join(DATA_ROOT, 'logs');
export const SHELL_DATA_ROOT = path.join(DATA_ROOT, 'shell');

// 配置里的 ./ 或 ../ 开头路径按项目根解析，这样配置可以跨机器复用。
// 绝对路径原样返回。配置文件本身永远存用户写的原样，解析只发生在运行时。
export function resolveLocal(p) {
  if (!p || typeof p !== 'string') return p;
  if (/^(?:\.\.?)[/\\]/.test(p)) return path.resolve(DATA_ROOT, p);
  return p;
}

export const KINDS = ['service', 'script', 'page', 'launch'];
export const SHELLS = ['powershell', 'python', 'bat'];
export const APPS_FOLDER_TARGET = /^shell:AppsFolder\\[^\\/]+$/i;
const ID_RE = /^[a-zA-Z0-9_-]+$/;

const DEFAULTS = {
  host: '127.0.0.1',
  port: 7717,
  logLines: 500,
  startTimeoutMs: 15000,
  items: [],
};

// 全局设置。openMode / closeAction / browser / hotkey 只有桌面外壳会用到，
// 但存在配置里才能让「设置页改完立刻生效」——外壳每次读文件，不做常驻缓存。
export const DEFAULT_SETTINGS = {
  openMode: 'window', // window | app
  closeAction: 'quit', // quit | tray
  autoStart: false,
  browser: '', // 空 = 自动，优先 Chrome
  hotkey: 'alt+x', // 唤出拓展坞的全局热键
  dockMode: 'ring', // ring | panel
  dockItems: null, // null = 没配过，自动填前 DOCK_MAX 个；[] = 用户显式清空
  dockAnimMs: 340, // 全局动画节奏基准（ms）。圆环展开与所有 CSS 过渡都按它换算
  animations: 'full', // full | reduced | off，动效总开关
  autoOpenOnDuplicate: true, // 重复启动已在跑的服务时，自动打开它的 Web 页面
  clickSound: true,
  preloadHome: true,
};

// 动画时长的合法范围。太短看不出过程，太长会让人觉得卡。
export const DOCK_ANIM_MIN = 100;
export const DOCK_ANIM_MAX = 800;
export const ANIM_BASE_MS = 340; // dockAnimMs / ANIM_BASE_MS 就是 CSS 的 --anim-scale

export const ANIM_MODES = ['full', 'reduced', 'off'];

const OPEN_MODES = ['window', 'app'];
const CLOSE_ACTIONS = ['quit', 'tray'];
const DOCK_MODES = ['ring', 'panel'];

// 圆环固定 8 个方位，12 点留给主页按钮，所以快捷项最多 7 个。
export const DOCK_MAX = 7;

async function exists(p) {
  try { await access(p); return true; } catch { return false; }
}

export function validateItem(item, seenIds = new Set()) {
  const errs = [];
  const where = item?.id ? `item "${item.id}"` : 'item';

  if (!item || typeof item !== 'object') return ['item 必须是对象'];
  if (!item.id || !ID_RE.test(item.id)) errs.push(`${where}: id 必填，且只允许字母数字下划线连字符`);
  else if (seenIds.has(item.id)) errs.push(`${where}: id 重复`);
  if (!KINDS.includes(item.kind)) errs.push(`${where}: kind 必须是 ${KINDS.join(' / ')}`);
  if (!item.name || typeof item.name !== 'string') errs.push(`${where}: name 必填`);
  if (item.shortName !== undefined && typeof item.shortName !== 'string') {
    errs.push(`${where}: shortName 必须是字符串`);
  }
  if (item.dockSvg !== undefined) {
    const svgError = item.dockSvg === '' ? '' : validateDockSvg(item.dockSvg);
    if (svgError) errs.push(`${where}: dockSvg ${svgError}`);
  }
  if (item.dockSvgEnabled !== undefined && typeof item.dockSvgEnabled !== 'boolean') {
    errs.push(`${where}: dockSvgEnabled 必须是布尔值`);
  }

  if (item.kind === 'service') {
    if (!item.cmd) errs.push(`${where}: service 必须指定 cmd`);
    if (item.port != null && !Number.isInteger(item.port)) errs.push(`${where}: port 必须是整数`);
    // urlFrom 是从输出里抓真实地址的正则，第一个捕获组就是 URL
    if (item.urlFrom !== undefined) {
      if (typeof item.urlFrom !== 'string' || !item.urlFrom) {
        errs.push(`${where}: urlFrom 必须是非空字符串`);
      } else {
        try {
          new RegExp(item.urlFrom);
        } catch (e) {
          errs.push(`${where}: urlFrom 不是合法正则（${e.message}）`);
        }
      }
    }
  }
  if (item.kind === 'script') {
    if (!SHELLS.includes(item.shell)) errs.push(`${where}: shell 必须是 ${SHELLS.join(' / ')}`);
    if (!item.path) errs.push(`${where}: script 必须指定 path`);
  }
  if (item.kind === 'page') {
    if (!item.dir) errs.push(`${where}: page 必须指定 dir`);
  }
  if (item.kind === 'launch') {
    if (!Array.isArray(item.targets) || !item.targets.length || item.targets.some((target) =>
      typeof target !== 'string' || !target.trim() || target !== target.trim()
      || /["\x00-\x1f]/.test(target)
      || (!APPS_FOLDER_TARGET.test(target) && /:/.test(target.replace(/^[a-z]:[\\/]/i, '')))
    )) {
      errs.push(`${where}: launch 必须指定一个或多个文件、文件夹或 shell:AppsFolder 应用入口`);
    }
  }
  return errs;
}

export function validateConfig(cfg) {
  const errs = [];
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) errs.push('port 非法');
  if (typeof cfg.host !== 'string' || !cfg.host) errs.push('host 非法');
  if (!Number.isInteger(cfg.logLines) || cfg.logLines < 50) errs.push('logLines 至少 50');
  if (cfg.settings) {
    if (cfg.settings.openMode && !OPEN_MODES.includes(cfg.settings.openMode)) {
      errs.push(`settings.openMode 必须是 ${OPEN_MODES.join(' / ')}`);
    }
    if (cfg.settings.closeAction && !CLOSE_ACTIONS.includes(cfg.settings.closeAction)) {
      errs.push(`settings.closeAction 必须是 ${CLOSE_ACTIONS.join(' / ')}`);
    }
    if (cfg.settings.dockMode && !DOCK_MODES.includes(cfg.settings.dockMode)) {
      errs.push(`settings.dockMode 必须是 ${DOCK_MODES.join(' / ')}`);
    }
    if (cfg.settings.dockItems != null) {
      if (!Array.isArray(cfg.settings.dockItems)) {
        errs.push('settings.dockItems 必须是数组');
      } else if (cfg.settings.dockItems.length > DOCK_MAX) {
        errs.push(`settings.dockItems 最多 ${DOCK_MAX} 个`);
      }
    }
    if (cfg.settings.dockAnimMs != null) {
      const v = cfg.settings.dockAnimMs;
      if (!Number.isInteger(v) || v < DOCK_ANIM_MIN || v > DOCK_ANIM_MAX) {
        errs.push(`settings.dockAnimMs 必须是 ${DOCK_ANIM_MIN}~${DOCK_ANIM_MAX} 的整数`);
      }
    }
    if (cfg.settings.animations && !ANIM_MODES.includes(cfg.settings.animations)) {
      errs.push(`settings.animations 必须是 ${ANIM_MODES.join(' / ')}`);
    }
    if (cfg.settings.autoOpenOnDuplicate != null && typeof cfg.settings.autoOpenOnDuplicate !== 'boolean') {
      errs.push('settings.autoOpenOnDuplicate 必须是布尔值');
    }
    for (const key of ['clickSound', 'preloadHome']) {
      if (cfg.settings[key] != null && typeof cfg.settings[key] !== 'boolean') errs.push(`settings.${key} 必须是布尔值`);
    }
  }
  if (!Array.isArray(cfg.items)) errs.push('items 必须是数组');
  else {
    const seen = new Set();
    for (const it of cfg.items) {
      errs.push(...validateItem(it, seen));
      if (it?.id) seen.add(it.id);
    }
  }
  return errs;
}

export function normalizeConfig(raw) {
  const cfg = { ...DEFAULTS, ...(raw || {}) };
  cfg.settings = { ...DEFAULT_SETTINGS, ...(cfg.settings || {}) };
  cfg.items = Array.isArray(cfg.items) ? cfg.items : [];
  cfg.items = cfg.items.map((it) => ({
    ...it,
    enabled: it.enabled !== false,
  }));

  // dockItems 用 null 当哨兵：没配过就默认填前 7 个可用项，
  // 显式配成 [] 就尊重用户"一个都不要进坞"的选择，不再自动填。
  const ids = new Set(cfg.items.map((i) => i.id));
  if (cfg.settings.dockItems == null) {
    cfg.settings.dockItems = cfg.items
      .filter((i) => i.enabled)
      .slice(0, DOCK_MAX)
      .map((i) => i.id);
  } else {
    cfg.settings.dockItems = [...new Set(cfg.settings.dockItems)]
      .filter((id) => ids.has(id))
      .slice(0, DOCK_MAX);
  }
  return cfg;
}

/** 圆环里显示的名字：优先 shortName，否则使用完整名称，由渲染端按像素宽度裁切。 */
export function dockLabel(item) {
  return (item.shortName || item.name || item.id || '').trim();
}

export async function loadConfig(file = CONFIG_PATH) {
  if (file === CONFIG_PATH && !(await exists(file))) {
    await mkdir(DATA_ROOT, { recursive: true });
    if (await exists(EXAMPLE_PATH)) {
      if (DATA_ROOT === ROOT) {
        await copyFile(EXAMPLE_PATH, file, constants.COPYFILE_EXCL).catch((error) => {
          if (error.code !== 'EEXIST') throw error;
        });
      } else {
        const sample = JSON.parse(await readFile(EXAMPLE_PATH, 'utf8'));
        sample.items = sample.items.filter((item) => item.kind === 'page');
        for (const item of sample.items) item.dir = path.resolve(ROOT, item.dir);
        await writeNewConfig(file, sample).catch((error) => {
          if (error.code !== 'EEXIST') throw error;
        });
      }
      console.log('[config] 没有 hub.config.json，已从 hub.config.example.json 复制一份');
    } else {
      const fresh = normalizeConfig({});
      await saveConfig(fresh);
      return fresh;
    }
  }
  const text = await readFile(file, 'utf8');
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`hub.config.json 不是合法 JSON：${e.message}`);
  }
  const cfg = normalizeConfig(raw);
  const errs = validateConfig(cfg);
  if (errs.length) throw new Error(`hub.config.json 校验失败：\n  - ${errs.join('\n  - ')}`);
  return cfg;
}

// Publish only after the full file is ready, and never overwrite a config that
// appeared while importing or while another process performed first-run setup.
async function writeNewConfig(file, value) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    await link(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function importConfig(source, destination = CONFIG_PATH) {
  const sourceRoot = path.dirname(path.resolve(source));
  const original = normalizeConfig(JSON.parse(await readFile(source, 'utf8')));
  const errors = validateConfig(original);
  if (errors.length) throw new Error(`配置校验失败：${errors.join('；')}`);

  for (const item of original.items) {
    if (item.kind === 'launch') {
      item.targets = item.targets.map((target) => APPS_FOLDER_TARGET.test(target) ? target : path.resolve(sourceRoot, target));
    }
    for (const key of ['cwd', 'path', 'dir']) {
      const value = item[key];
      if (typeof value === 'string' && value && !path.isAbsolute(value)
          && (key !== 'path' || /^(?:\.\.?)[/\\]/.test(value))) {
        item[key] = path.resolve(sourceRoot, value);
      }
    }
    if ((item.kind === 'service' || item.kind === 'script') && !item.cwd) item.cwd = sourceRoot;
  }

  await mkdir(path.dirname(destination), { recursive: true });
  try {
    await writeNewConfig(destination, original);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`目标已有配置，请先将它移到保留位置：${destination}`);
    throw error;
  }
  return destination;
}

// 原子写：先写临时文件再 rename，避免写一半崩掉留下坏配置
export async function saveConfig(cfg, file = CONFIG_PATH) {
  const errs = validateConfig(cfg);
  if (errs.length) throw new Error(`拒绝写入非法配置：\n  - ${errs.join('\n  - ')}`);
  await writeJson(file, cfg);
}

// 以锁目录串行化 hub 与离线 CLI 的读-改-写。锁无法取得时明确失败，
// 避免两个写入者各自用旧快照覆盖对方的更新。
export async function updateConfig(change, file = CONFIG_PATH) {
  const lock = `${file}.lock`;
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error('配置写入锁仍被占用，请重试');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  try {
    const cfg = await loadConfig(file);
    await change(cfg);
    await saveConfig(cfg, file);
    return cfg;
  } finally {
    await rmdir(lock);
  }
}

async function writeJson(file, value) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function loadState(file = STATE_PATH) {
  try {
    return JSON.parse(await readFile(file, 'utf8')) || {};
  } catch {
    return {};
  }
}

export async function saveState(state, file = STATE_PATH) {
  await writeJson(file, state);
}

export function findItem(cfg, id) {
  return cfg.items.find((it) => it.id === id) || null;
}

// 增改：有同 id 则整条替换（保留未提供的字段），否则追加
export function upsertItem(cfg, patch) {
  const idx = cfg.items.findIndex((it) => it.id === patch.id);
  if (idx >= 0) {
    const previous = cfg.items[idx];
    if (patch.kind === 'launch' && previous.kind !== 'launch') {
      const { id, name, enabled, shortName, dockSvg, dockSvgEnabled } = previous;
      cfg.items[idx] = { id, name, enabled, shortName, dockSvg, dockSvgEnabled, ...patch };
    } else {
      cfg.items[idx] = { ...previous, ...patch };
    }
  } else {
    cfg.items.push(patch);
  }
  return cfg;
}

export function removeItem(cfg, id) {
  const before = cfg.items.length;
  cfg.items = cfg.items.filter((it) => it.id !== id);
  if (cfg.items.length === before) return false;
  if (Array.isArray(cfg.settings?.dockItems)) {
    cfg.settings.dockItems = cfg.settings.dockItems.filter((itemId) => itemId !== id);
  }
  return true;
}
