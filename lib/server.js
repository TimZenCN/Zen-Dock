// lib/server.js —— HTTP 路由
//
// 安全模型：只绑 127.0.0.1，另外校验 Origin 和 Sec-Fetch-Site。
// 后者很重要——你开着的任何网页都能 fetch('http://127.0.0.1:7717/api/...')，
// 没有这层校验等于给所有网站开了个能跑脚本的后门。

import http from 'node:http';
import { watchFile, unwatchFile, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { ItemLifecycle, ItemOperationError } from './item-lifecycle.js';
import { createLogStreams } from './log-streams.js';
import { createHubIdentity } from './hub-identity.js';
import { renderPanel, renderDock } from './panel.js';
import { serveSite } from './sites.js';
import {
  openInBrowser,
  revealPath,
  getAutoStart,
  setAutoStart,
  listBrowsers,
  aboutInfo,
  checkUpdate,
  openExternal,
} from './system.js';
import {
  updateConfig,
  validateItem,
  loadConfig,
  resolveLocal,
  CONFIG_PATH,
  LOG_ROOT,
  SHELL_DATA_ROOT,
  ROOT,
  DOCK_MAX,
  DOCK_ANIM_MIN,
  DOCK_ANIM_MAX,
  ANIM_MODES,
} from './config.js';

const MAX_BODY = 1 << 20; // 1MB

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('请求体太大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(new Error(`JSON 解析失败：${e.message}`));
      }
    });
    req.on('error', reject);
  });
}

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export function createHub({ config, services, scripts, logs, configFile = CONFIG_PATH, shutdown }) {
  const identity = createHubIdentity(configFile, shutdown);
  const clients = new Set();
  const items = new ItemLifecycle({ config, services, scripts, logs, changeConfig });
  const logStreams = createLogStreams(logs);
  let configOperation = Promise.resolve();

  function broadcast(event, data) {
    let payload;
    for (const res of clients) {
      if (event === 'log' && res.skipLogs) continue;
      payload ??= `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      try {
        res.write(payload);
      } catch {
        clients.delete(res);
      }
    }
  }

  logs.on('log', (entry) => broadcast('log', entry));
  logs.on('cleared', (e) => broadcast('cleared', e));
  logs.on('file-error', (e) => {
    if (e.why) console.error(`[logs] ${e.id}：${e.why}`);
    broadcast('log-file-error', e);
  });
  services.on('change', (s) => broadcast('state', { kind: 'service', ...s }));
  scripts.on('change', (s) => broadcast('state', { kind: 'script', ...s }));

  function statePayload(dock = false) {
    const selected = dock && Array.isArray(config.settings.dockItems)
      ? config.items.filter((it) => config.settings.dockItems.includes(it.id))
      : config.items;
    return {
      hub: { port: server.address()?.port ?? config.port, host: config.host, logLines: config.logLines },
      settings: config.settings,
      items: selected.map((it) => ({ ...it, runtime: items.runtimeOf(it) })),
    };
  }

  function originOk(req) {
    const origin = req.headers.origin;
    if (origin) {
      try {
        const u = new URL(origin);
        const hostOk = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname);
        const portOk = !u.port || Number(u.port) === (server.address()?.port ?? config.port);
        if (!hostOk || !portOk) return false;
      } catch {
        return false;
      }
    }
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return false;
    return true;
  }

  function applyConfig(fresh) {
    items.applyConfig(fresh);
    broadcast('config', { items: config.items.length });
  }

  function queueConfig(operation) {
    const result = configOperation.then(async () => {
      await services.initialization;
      return operation();
    });
    configOperation = result.catch(() => {});
    return result;
  }

  function changeConfig(change) {
    return queueConfig(async () => {
      const fresh = await updateConfig(change, configFile);
      applyConfig(fresh);
    });
  }

  async function reloadConfig() {
    try {
      applyConfig(await loadConfig(configFile));
      console.log(`[config] 已重新加载，${config.items.length} 项`);
    } catch (e) {
      console.error(`[config] 重载失败：${e.message}`);
      broadcast('config-error', { message: e.message });
    }
  }

  function onConfigChanged(current, previous) {
    if (current.mtimeMs === previous.mtimeMs && current.ino === previous.ino) return;
    queueConfig(reloadConfig);
  }
  // 磁盘配置用 rename 替换。轮询路径可跨文件替换持续观察。
  watchFile(configFile, { interval: 500, persistent: false }, onConfigChanged);

  async function handle(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const seg = url.pathname.split('/').filter(Boolean);
    const method = req.method || 'GET';

    if (!originOk(req)) {
      return json(res, 403, { error: '跨站请求被拒绝' });
    }

    // 静态站点 /s/<id>/...
    if (seg[0] === 's' && seg[1]) {
      const item = items.get(seg[1]);
      if (!item || item.kind !== 'page') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('404 没有这个页面项');
      }
      const sub = '/' + seg.slice(2).join('/');
      return serveSite(item, sub, res);
    }

    if (url.pathname === '/dock') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      return res.end(renderDock(config.settings.dockMode));
    }

    if (url.pathname === '/health' && method === 'GET') return json(res, 200, identity.status());

    if (seg[0] !== 'api') {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const html = renderPanel(config);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        return res.end(html);
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404');
    }

    // ---- /api/state ----
    if (seg[1] === 'state' && method === 'GET') {
      return json(res, 200, statePayload(url.searchParams.get('view') === 'dock'));
    }

    // ---- /api/events (SSE) ----
    if (seg[1] === 'events' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`retry: 2000\n\n`);
      res.write(`event: hello\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
      res.skipLogs = url.searchParams.get('logs') === '0';
      clients.add(res);
      const ping = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          /* ignore */
        }
      }, 25000);
      req.on('close', () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }

    // 恢复完成前允许读取面板，但修改必须等进程归属登记完成。
    if (!['GET', 'HEAD'].includes(method) && !(seg[1] === 'items' && ['launch', 'run'].includes(seg[3]))) {
      await services.initialization;
    }

    // ---- /api/settings ----
    if (seg[1] === 'settings') {
      if (method === 'GET') {
        return json(res, 200, { settings: config.settings, autoStart: await getAutoStart() });
      }
      if (method === 'POST') {
        const body = await readJson(req);
        const next = { ...config.settings, ...body };
        for (const key of ['clickSound', 'preloadHome']) {
          if (key in body && typeof next[key] !== 'boolean') return json(res, 400, { error: key + ' 只能是 true 或 false' });
        }
        if (next.openMode && !['window', 'app'].includes(next.openMode)) {
          return json(res, 400, { error: 'openMode 只能是 window 或 app' });
        }
        if (next.closeAction && !['quit', 'tray'].includes(next.closeAction)) {
          return json(res, 400, { error: 'closeAction 只能是 quit 或 tray' });
        }
        if (next.dockMode && !['ring', 'panel'].includes(next.dockMode)) {
          return json(res, 400, { error: 'dockMode 只能是 ring 或 panel' });
        }
        if (next.dockItems != null) {
          if (!Array.isArray(next.dockItems)) {
            return json(res, 400, { error: 'dockItems 必须是数组' });
          }
          if (next.dockItems.length > DOCK_MAX) {
            return json(res, 400, { error: `dockItems 最多 ${DOCK_MAX} 个` });
          }
          const known = new Set(config.items.map((i) => i.id));
          const bad = next.dockItems.filter((id) => !known.has(id));
          if (bad.length) {
            return json(res, 400, { error: `dockItems 里有不存在的项：${bad.join(', ')}` });
          }
        }
        if (next.dockAnimMs != null) {
          if (!Number.isInteger(next.dockAnimMs) || next.dockAnimMs < DOCK_ANIM_MIN || next.dockAnimMs > DOCK_ANIM_MAX) {
            return json(
              res,
              400,
              { error: `dockAnimMs 必须是 ${DOCK_ANIM_MIN}~${DOCK_ANIM_MAX} 的整数` }
            );
          }
        }
        if (next.animations != null && !ANIM_MODES.includes(next.animations)) {
          return json(res, 400, { error: `animations 必须是 ${ANIM_MODES.join(' / ')}` });
        }
        if (next.autoOpenOnDuplicate != null && typeof next.autoOpenOnDuplicate !== 'boolean') {
          return json(res, 400, { error: 'autoOpenOnDuplicate 只能是 true 或 false' });
        }
        await changeConfig((cfg) => {
          cfg.settings = { ...cfg.settings, ...body };
          const known = new Set(cfg.items.map((i) => i.id));
          if (body.dockItems?.some((id) => !known.has(id))) {
            throw new Error('dockItems 包含已移除的项');
          }
        });
        return json(res, 200, { ok: true, settings: config.settings });
      }
    }

    // ---- /api/about ----
    if (seg[1] === 'about' && method === 'GET') {
      return json(res, 200, aboutInfo());
    }

    // ---- /api/update-check ---- 查 GitHub 最新 Release，结果缓存 10 分钟
    if (seg[1] === 'update-check' && method === 'GET') {
      const force = url.searchParams.get('force') === '1';
      return json(res, 200, await checkUpdate(force));
    }

    // ---- /api/open-external ---- 只开 package.json 里配好的 GitHub 链接
    if (seg[1] === 'open-external' && method === 'POST') {
      const body = await readJson(req);
      try {
        return json(res, 200, { ok: true, ...openExternal(body.kind, config.settings.browser) });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    // ---- /api/reveal ---- 只允许打开项目内的几个固定位置，不接受任意路径
    if (seg[1] === 'reveal' && method === 'POST') {
      const body = await readJson(req);
      const targets = {
        root: ROOT,
        config: configFile,
        log: SHELL_DATA_ROOT,
        itemLogs: LOG_ROOT,
      };
      const target = targets[body.kind];
      if (!target) return json(res, 400, { error: 'kind 只能是 root / config / log / itemLogs' });
      if (!existsSync(target)) mkdirSync(target, { recursive: true });
      return json(res, 200, { ok: true, ...(await revealPath(target)) });
    }

    // ---- /api/browsers ----
    if (seg[1] === 'browsers' && method === 'GET') {
      return json(res, 200, { browsers: listBrowsers(), current: config.settings.browser || '' });
    }

    // ---- /api/open-window ----
    if (seg[1] === 'open-window' && method === 'POST') {
      const body = await readJson(req);
      if (!body.url) return json(res, 400, { error: '缺少 url' });
      const mode = body.mode || config.settings.openMode || 'window';
      try {
        return json(res, 200, { ok: true, ...openInBrowser(body.url, mode, config.settings.browser) });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    // ---- /api/autostart ----
    if (seg[1] === 'autostart') {
      if (method === 'GET') return json(res, 200, await getAutoStart());
      if (method === 'POST') {
        const body = await readJson(req);
        try {
          const st = await setAutoStart(!!body.enabled);
          await changeConfig((cfg) => { cfg.settings.autoStart = !!body.enabled; });
          return json(res, 200, st);
        } catch (e) {
          return json(res, 400, { error: e.message });
        }
      }
    }

    // ---- /api/stop-all ----
    if (seg[1] === 'stop-all' && method === 'POST') {
      const results = await items.stopAll();
      const failures = results.filter((result) => result.error);
      if (failures.length) {
        return json(res, 409, {
          error: failures.map(({ id, error }) => `${id}（${error}）`).join('；'),
          stopped: results.length - failures.length,
        });
      }
      return json(res, 200, { ok: true, stopped: results.length });
    }

    // ---- /api/items ----
    if (seg[1] === 'items') {
      // POST /api/items  → 新增或更新
      if (!seg[2] && method === 'POST') {
        const item = await items.save(await readJson(req));
        return json(res, 200, { ok: true, item });
      }

      // DELETE /api/items/:id
      if (seg[2] && !seg[3] && method === 'DELETE') {
        await items.remove(seg[2]);
        return json(res, 200, { ok: true });
      }

      const id = seg[2];
      const action = seg[3];
      if (['start', 'restart'].includes(action) && method === 'POST') {
        const runtime = await items.launchService(id, { restart: action === 'restart' });
        return json(res, 200, { ok: true, runtime });
      }
      if (action === 'stop' && method === 'POST') {
        await items.stop(id);
        return json(res, 200, { ok: true });
      }
      if (action === 'run' && method === 'POST') {
        const runtime = await items.runScript(id, async () => (await readJson(req)).values || {});
        return json(res, 200, { ok: true, runtime });
      }

      if (action === 'launch' && method === 'POST') {
        const targets = await items.openLaunchItem(id);
        return json(res, 200, { ok: true, targets });
      }

      const item = items.requireItem(id);
      if (action === 'dock' && method === 'POST') {
        const { shortName, dockSvg, dockSvgEnabled } = await readJson(req);
        if (typeof shortName !== 'string' || typeof dockSvg !== 'string' || typeof dockSvgEnabled !== 'boolean') {
          return json(res, 400, { error: '请提供简称、SVG 和启用状态' });
        }
        await changeConfig((cfg) => {
          const target = cfg.items.find((it) => it.id === id);
          if (!target) throw new ItemOperationError(404, '项目已删除');
          Object.assign(target, { shortName, dockSvg, dockSvgEnabled });
          const errors = validateItem(target);
          if (errors.length) throw new ItemOperationError(400, errors.join('；'));
        });
        return json(res, 200, { ok: true });
      }
      if (!action && method === 'GET') {
        return json(res, 200, { ...item, runtime: items.runtimeOf(item) });
      }

      if (action === 'logs' && seg[4] === 'stream' && method === 'GET') {
        return logStreams.serve(req, res, id, url.searchParams);
      }

      // GET /api/items/:id/logs?since=N
      if (action === 'logs' && method === 'GET') {
        const since = Number(url.searchParams.get('since') || 0);
        return json(res, 200, { lines: logs.since(id, since) });
      }

      if (action === 'clear-logs' && method === 'POST') {
        logs.clear(id);
        return json(res, 200, { ok: true });
      }

      // POST /api/items/:id/logfile —— 在资源管理器里定位这个 item 的日志文件。
      // 文件可能还不存在（从没启动过），那就打开 logs 目录，别让按钮点了没反应。
      if (action === 'logfile' && method === 'POST') {
        const file = logs.fileOf(id);
        if (!file) return json(res, 400, { error: '日志落盘没开启' });
        const dir = path.dirname(file);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        const target = existsSync(file) ? file : dir;
        return json(res, 200, { ok: true, path: file, ...(await revealPath(target)) });
      }

      if (action === 'reveal' && method === 'POST') {
        // 脚本定位到文件本身（explorer /select 会选中它），服务和页面定位到目录
        const target = item.kind === 'script' ? item.path : item.cwd || item.dir;
        try {
          return json(res, 200, { ok: true, ...(await revealPath(resolveLocal(target))) });
        } catch (e) {
          return json(res, 400, { error: e.message });
        }
      }
    }

    return json(res, 404, { error: `没有这个接口：${method} ${url.pathname}` });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (e instanceof ItemOperationError && !res.headersSent) {
        return json(res, e.statusCode, { error: e.message });
      }
      console.error('[http]', e);
      if (!res.headersSent) json(res, 500, { error: e.message });
      else res.end();
    });
  });

  return {
    server,
    listen: (port, host) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          identity.listen();
          resolve(server.address());
        });
      }),
    close: () => {
      identity.close();
      unwatchFile(configFile, onConfigChanged);
      logStreams.close();
      for (const res of clients) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
      clients.clear();
      return new Promise((r) => server.close(r)).then(() => configOperation);
    },
  };
}
