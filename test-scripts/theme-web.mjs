// Web 主题层自测：node test-scripts/theme-web.mjs
//
// 只读 renderPanel()/renderDock() 的真实输出，不启动 hub、不连 pywebview。
// 覆盖首屏 #zd-theme、浏览器回退、运行时更新、异步 bridge 结果过期，
// 以及明暗两套状态色的对比度。

import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderDock, renderPanel } from '../lib/panel.js';

let pass = 0;
let fail = 0;

async function t(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`ok    ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL  ${name}\n      ${String(e.message).split('\n').join('\n      ')}`);
  }
}

function inlineBlocks(html, tag) {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g');
  return [...html.matchAll(re)].map((m) => m[1]);
}

function inlineScripts(html) {
  return inlineBlocks(html, 'script');
}

function inlineStyles(html) {
  return inlineBlocks(html, 'style');
}

function themeScript(html) {
  const scripts = inlineScripts(html);
  assert.equal(scripts.length, 2, '主页面/坞页面都应有主题脚本 + 业务脚本');
  return scripts[0];
}

function makeSandbox({ hash = '', light = false, surface = 'main', bridge = null } = {}) {
  const vars = new Map();
  const listeners = new Map();
  const matchMediaCalls = [];
  const style = {
    colorScheme: '',
    setProperty(name, value) { vars.set(name, value); },
    getPropertyValue(name) { return vars.get(name) || ''; },
  };
  const sandbox = {
    console,
    document: {
      documentElement: { style, dataset: {} },
      body: surface == null ? null : { dataset: { surface } },
    },
    location: { hash },
    matchMedia(query) {
      matchMediaCalls.push(query);
      return { matches: light };
    },
    addEventListener(type, fn) { listeners.set(type, fn); },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  if (bridge) sandbox.pywebview = bridge;
  vm.createContext(sandbox);
  new vm.Script(themeScript(renderPanel()), { filename: 'theme-bootstrap.js' })
    .runInContext(sandbox);
  return { sandbox, vars, listeners, matchMediaCalls, style };
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function lightPalette() {
  return {
    mode: 'light', bg: '#f4f6fa', panel: '#ffffff', card: '#f8f9fc',
    text: '#202735', muted: '#566174', line: '#d9dee8', accent: '#2468c5',
  };
}

function darkPalette() {
  return {
    mode: 'dark', bg: '#0b0e14', panel: '#12161f', card: '#161b26',
    text: '#dfe6f0', muted: '#7d8799', line: '#232a38', accent: '#58a6ff',
  };
}

function customPalette(mode) {
  return mode === 'light'
    ? {
        mode: 'light', bg: '#eef2f8', panel: '#fffdf8', card: '#f7f4ec',
        text: '#1e2633', muted: '#5d6675', line: '#d4d9e2', accent: '#1f6fbf',
      }
    : {
        mode: 'dark', bg: '#0d1118', panel: '#151b25', card: '#1a2230',
        text: '#e8eef8', muted: '#98a4b6', line: '#2b3544', accent: '#5aa7ff',
      };
}

function themeHash(palette) {
  return '#zd-theme=' + encodeURIComponent(JSON.stringify(palette));
}

function assertPalette(vars, palette) {
  for (const key of ['bg', 'panel', 'card', 'text', 'muted', 'line', 'accent']) {
    assert.equal(vars.get('--' + key), palette[key], `--${key} 应来自调色板`);
  }
}

function channel(value) {
  const v = parseInt(value, 16) / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function luminance(hex) {
  assert.match(hex, /^#[0-9a-f]{6}$/i, `需要 #rrggbb 颜色，收到 ${hex}`);
  return 0.2126 * channel(hex.slice(1, 3))
    + 0.7152 * channel(hex.slice(3, 5))
    + 0.0722 * channel(hex.slice(5, 7));
}

function contrast(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

// ---- 1. 实际渲染出的内联脚本必须能解析 ----
await t('渲染出的内联 <script> 全部语法通过', () => {
  for (const [name, html] of [['panel', renderPanel()], ['dock', renderDock()]]) {
    const scripts = inlineScripts(html);
    assert.equal(scripts.length, 2, `${name} 应有两个内联脚本`);
    scripts.forEach((code, i) => {
      new vm.Script(code, { filename: `${name}-inline-${i + 1}.js` });
    });
  }
});

// ---- 2. 首屏 hash 主题优先，且不触发浏览器回退 ----
await t('首屏 #zd-theme 在绘制前应用且不查询 prefers-color-scheme', () => {
  const palette = customPalette('dark');
  const h = makeSandbox({ hash: themeHash(palette), light: true });
  assertPalette(h.vars, palette);
  assert.equal(h.style.colorScheme, 'dark');
  assert.equal(h.matchMediaCalls.length, 0, '有效 hash 不应调用 matchMedia');
  assert.equal(typeof h.sandbox.__zenDockApplyTheme, 'function');
  assert.equal(h.vars.get('--line2'), `color-mix(in srgb,${palette.line},${palette.text} 22%)`);
  assert.equal(h.vars.get('--theme-hover'), `color-mix(in srgb,${palette.card},${palette.accent} 10%)`);
  assert.ok(h.vars.get('--log-bg'));
  assert.ok(h.vars.get('--scrim'));
  assert.ok(h.vars.get('--shadow'));
});

// ---- 3. 浏览器回退只发生一次 ----
await t('无 hash 时按 prefers-color-scheme 回退，且每页只查询一次', () => {
  const light = makeSandbox({ light: true });
  assertPalette(light.vars, lightPalette());
  assert.equal(light.style.colorScheme, 'light');
  assert.equal(light.matchMediaCalls.length, 1);
  assert.equal(light.sandbox.__zenDockApplyTheme({ mode: 'dark' }), false);
  assert.equal(light.matchMediaCalls.length, 1, '后续非法调用不应再次回退');

  const dark = makeSandbox({ light: false });
  assertPalette(dark.vars, darkPalette());
  assert.equal(dark.style.colorScheme, 'dark');
  assert.equal(dark.matchMediaCalls.length, 1);
});

// ---- 4. 非法 hash / 非法调色板都回退 ----
await t('非法 hash、缺字段、坏色值都回退到浏览器配色', () => {
  const brokenJson = makeSandbox({ hash: '#zd-theme=%7Bnot-json', light: true });
  assertPalette(brokenJson.vars, lightPalette());

  const shortColor = makeSandbox({
    hash: themeHash({ ...darkPalette(), accent: '#58a6' }),
    light: true,
  });
  assertPalette(shortColor.vars, lightPalette());

  const wrongMode = makeSandbox({
    hash: themeHash({ ...darkPalette(), mode: 'sepia' }),
    light: false,
  });
  assertPalette(wrongMode.vars, darkPalette());
});

// ---- 5. 运行时更新与非法更新 ----
await t('__zenDockApplyTheme 更新主题，非法输入不污染已应用的值', () => {
  const first = customPalette('dark');
  const h = makeSandbox({ hash: themeHash(first) });
  const second = customPalette('light');

  assert.equal(h.sandbox.__zenDockApplyTheme(second), true);
  assertPalette(h.vars, second);
  assert.equal(h.style.colorScheme, 'light');

  const snapshot = new Map(h.vars);
  for (const bad of [null, {}, { ...second, accent: 'blue' }, { ...second, mode: 'auto' }]) {
    assert.equal(h.sandbox.__zenDockApplyTheme(bad), false, '非法输入应返回 false');
  }
  for (const [key, value] of snapshot) {
    assert.equal(h.vars.get(key), value, `非法更新不应改动 ${key}`);
  }
});

// ---- 6. bridge 回调使用 body 的 surface，且过期结果不能覆盖新主题 ----
await t('get_theme 收到 body surface，过期 bridge 结果被丢弃', async () => {
  for (const surface of ['main', 'dock']) {
    let resolveBridge;
    const pending = new Promise((resolve) => { resolveBridge = resolve; });
    const requested = [];
    const bridge = {
      api: {
        get_theme(gotSurface) {
          requested.push(gotSurface);
          return pending;
        },
      },
    };
    const initial = customPalette('dark');
    const h = makeSandbox({ hash: themeHash(initial), surface, bridge });
    const ready = h.listeners.get('pywebviewready');
    assert.equal(typeof ready, 'function');
    ready();
    assert.deepEqual(requested, [surface], 'surface 应来自 document.body.dataset.surface');

    const newer = customPalette('light');
    assert.equal(h.sandbox.__zenDockApplyTheme(newer), true);
    resolveBridge(initial);
    await flush();
    assertPalette(h.vars, newer);
    assert.equal(h.style.colorScheme, 'light', '过期的 bridge 结果不应改回旧模式');
  }
});

await t('没有更新的主题时，bridge 结果正常应用', async () => {
  let resolveBridge;
  const pending = new Promise((resolve) => { resolveBridge = resolve; });
  const bridgePalette = customPalette('light');
  const h = makeSandbox({
    light: false,
    surface: 'dock',
    bridge: { api: { get_theme: () => pending } },
  });
  h.listeners.get('pywebviewready')();
  resolveBridge(bridgePalette);
  await flush();
  assertPalette(h.vars, bridgePalette);
  assert.equal(h.style.colorScheme, 'light');
});

// ---- 7. 明暗两套状态色既互相区分，又有足够对比度 ----
await t('状态色在 light/dark 下互相区分且文字对比度 >= 4.5', () => {
  for (const palette of [lightPalette(), darkPalette()]) {
    const h = makeSandbox({ hash: themeHash(palette) });
    const textRoles = ['--success-text', '--danger-text', '--warning-text'];
    const fillRoles = ['--green', '--red', '--amber'];
    const texts = textRoles.map((key) => h.vars.get(key));
    const fills = fillRoles.map((key) => h.vars.get(key));

    assert.equal(new Set(texts).size, 3, `${palette.mode} 三种状态文字色应不同`);
    assert.equal(new Set(fills).size, 3, `${palette.mode} 三种状态填充色应不同`);
    for (const color of texts) {
      assert.ok(contrast(color, palette.panel) >= 4.5,
        `${palette.mode} ${color} 对 panel 的对比度 ${contrast(color, palette.panel).toFixed(2)} 不足`);
    }
    for (const color of fills) {
      assert.ok(contrast(color, palette.card) >= 3,
        `${palette.mode} ${color} 对 card 的对比度 ${contrast(color, palette.card).toFixed(2)} 不足`);
    }
    assert.ok(contrast(palette.muted, palette.panel) >= 4.5, `${palette.mode} muted 文字偏暗`);
    assert.ok(contrast(palette.accent, palette.panel) >= 4.5, `${palette.mode} accent 偏暗`);
  }
});

// ---- 8. CSS 只保留根变量里的颜色字面量，不使用通配 selector 覆盖 ----
await t('CSS 硬编码深色填充已收敛到角色变量', () => {
  for (const [name, html] of [['panel', renderPanel()], ['dock', renderDock()]]) {
    const css = inlineStyles(html).join('\n');
    assert.ok(!/\*\{border-color:/i.test(css), `${name} 不应使用 * 覆盖边框色`);
    const outsideRoot = css.replace(/:root\{[^}]*\}/g, '');
    assert.ok(!/#[0-9a-f]{3,4}(?![0-9a-f])|#[0-9a-f]{6}(?![0-9a-f])|#[0-9a-f]{8}(?![0-9a-f])/i.test(outsideRoot),
      `${name} 在 :root 外仍有十六进制颜色`);
    assert.ok(!/rgba?\(/i.test(outsideRoot), `${name} 在 :root 外仍有 rgba() 颜色`);
    assert.ok(css.includes('var(--accent)'), `${name} 应使用 accent 角色`);
    assert.ok(css.includes('var(--muted)'), `${name} 应使用 muted 角色`);
  }
  const panelCss = inlineStyles(renderPanel()).join('\n');
  assert.ok(panelCss.includes('#log{background:var(--log-bg)'));
  assert.ok(panelCss.includes('.badge.on{color:var(--success-text)'));
  assert.ok(panelCss.includes('#log .err{color:var(--danger-text)}'));
  const dockCss = inlineStyles(renderDock()).join('\n');
  assert.ok(dockCss.includes('.dcard{position:relative;background:var(--card)'));
  assert.ok(dockCss.includes('.errmsg{font-size:10px;color:var(--danger-text)'));
});

// ---- 9. 两个页面都带 surface 标记 ----
await t('主页面与坞页面分别标记 data-surface="main"/"dock"', () => {
  assert.match(renderPanel(), /<body data-surface="main">/);
  assert.match(renderDock(), /<body data-surface="dock">/);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);