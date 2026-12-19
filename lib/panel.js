// lib/panel.js —— 管理页（内联 HTML + CSS + JS，无构建步骤）
// 客户端渲染全部用 createElement + textContent，配置里的名字带尖括号也不会出问题。

const CSS = `
*{box-sizing:border-box}
:root{
  --bg:#0b0e14;--bg-top:color-mix(in srgb,var(--bg),var(--text) 4%);--panel:#12161f;--card:#161b26;--line:#232a38;--line2:#2f3949;
  --text:#dfe6f0;--muted:#7d8799;--dim:color-mix(in srgb,var(--muted),var(--text) 12%);--accent:#58a6ff;
  --green:#3fb950;--red:#f85149;--amber:#d29922;--blue:var(--accent);
  --success-text:#7ee787;--danger-text:#ff9c96;--warning-text:#e3b341;--link:var(--accent);
  --success-soft:color-mix(in srgb,var(--green) 16%,var(--card));
  --danger-soft:color-mix(in srgb,var(--red) 16%,var(--card));
  --warning-soft:color-mix(in srgb,var(--amber) 16%,var(--card));
  --theme-hover:color-mix(in srgb,var(--card),var(--accent) 10%);
  --theme-accent-soft:color-mix(in srgb,var(--accent),var(--bg) 86%);
  --log-bg:#070a0f;--log-line:#1a2130;--scrim:rgba(0,0,0,.58);
  --shadow:0 10px 28px rgba(0,0,0,.45);--on-danger:#ffffff;
  --mono:ui-monospace,SFMono-Regular,"Cascadia Mono",Consolas,monospace;
  /* 全局动效节奏：滑块改 --anim-rate，动效模式改 --anim-mode */
  --anim-rate:1;--anim-mode:1;--anim-scale:calc(var(--anim-rate) * var(--anim-mode));
  --ease-out:cubic-bezier(.2,.8,.2,1);--ease-emph:cubic-bezier(.22,1,.36,1);--ease-in:cubic-bezier(.4,0,.9,.4);
  --t-fast:calc(.12s * var(--anim-scale));--t-base:calc(.18s * var(--anim-scale));
  --t-drawer:calc(.2s * var(--anim-scale));--t-pane:calc(.26s * var(--anim-scale));
  --t-settings:calc(.28s * var(--anim-scale));--t-card:calc(.34s * var(--anim-scale));
  --t-flip:calc(.38s * var(--anim-scale));--t-toast:calc(.2s * var(--anim-scale));--t-pulse:1.1s;
}
html[data-motion="reduced"]{--anim-mode:.3}
html[data-motion="off"]{--anim-mode:0}
html[data-motion="reduced"] .card.enter,html[data-motion="reduced"] .pane.on{animation:none}
html[data-motion="off"] *,html[data-motion="off"] *::before,html[data-motion="off"] *::after{
  animation-duration:.01ms !important;animation-delay:0s !important;
  animation-iteration-count:1 !important;transition-duration:.01ms !important
}
@media (prefers-reduced-motion:reduce){
  :root{--anim-mode:.3}
  .card.enter,.pane.on{animation:none}
}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
header{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:12px;padding:14px 20px;background:var(--bg-top);border-bottom:1px solid var(--line)}
.brand{font-size:15px;font-weight:600;letter-spacing:.01em}
.brand small{color:var(--dim);font-weight:400;font-size:11px;margin-left:6px}
.spacer{flex:1}
input,select,textarea{background:var(--panel);border:1px solid var(--line2);color:var(--text);border-radius:6px;padding:6px 9px;font:inherit;font-size:12px;outline:none}
input:focus,select:focus,textarea:focus{border-color:var(--accent)}
button{font:inherit;font-size:12px;background:transparent;border:1px solid var(--line2);color:var(--muted);border-radius:6px;padding:5px 11px;cursor:pointer;transition:var(--t-fast)}
button:hover{background:var(--theme-hover);color:var(--text);border-color:var(--accent)}
button:disabled{opacity:.4;cursor:not-allowed}
button.primary{color:var(--success-text);border-color:color-mix(in srgb,var(--green),var(--line) 55%)}
button.primary:hover{background:color-mix(in srgb,var(--green),var(--bg) 90%)}
button.danger{color:var(--danger-text);border-color:color-mix(in srgb,var(--red),var(--line) 55%)}
button.danger:hover{background:color-mix(in srgb,var(--red),var(--bg) 90%)}
button.ghost{border-color:transparent;color:var(--dim)}
button.ghost:hover{border-color:var(--line2)}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
#grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;padding:20px;max-width:1400px;margin:0 auto}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:10px;cursor:pointer;transition:border-color var(--t-fast),background var(--t-fast)}
.card:hover{border-color:var(--line2);background:var(--theme-hover)}
@keyframes cardIn{from{opacity:0;transform:translateY(18px) scale(.97)}to{opacity:1;transform:none}}
.card.enter{animation:cardIn var(--t-card) var(--ease-out) backwards}
.card.add{justify-content:center;align-items:center;border-style:dashed;color:var(--dim);font-size:13px;min-height:104px}
.card.add:hover{color:var(--text)}
.row{display:flex;align-items:center;gap:8px;min-width:0}
.name{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.tag{font-size:10px;color:var(--dim);border:1px solid var(--line2);border-radius:4px;padding:0 5px;line-height:16px;flex:none}
.meta{font-family:var(--mono);font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.acts{display:flex;gap:6px;flex-wrap:wrap}
.dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--dim)}
.dot.running{background:var(--green);box-shadow:0 0 0 3px color-mix(in srgb,var(--green) 15%,transparent)}
.dot.starting,.dot.stopping{background:var(--amber);animation:pulse var(--t-pulse) ease-in-out 3}
.dot.crashed,.dot.failed{background:var(--red)}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.35}}
.empty{padding:60px 20px;text-align:center;color:var(--dim);font-size:13px}
#overlay{position:fixed;inset:0;background:var(--scrim);opacity:0;pointer-events:none;transition:opacity var(--t-base);z-index:40}
#overlay.on{opacity:1;pointer-events:auto}
#drawer{position:fixed;top:0;right:0;bottom:0;width:min(680px,92vw);background:var(--panel);border-left:1px solid var(--line2);transform:translateX(101%);transition:transform var(--t-drawer) var(--ease-out);z-index:50;display:flex;flex-direction:column}
#drawer.on{transform:translateX(0)}
.dhead{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.dbody{flex:1;display:grid;grid-template-columns:minmax(0,1fr) 210px;gap:12px;padding:12px 16px 16px;min-height:0}
@media(max-width:720px){.dbody{grid-template-columns:1fr}}
#log{background:var(--log-bg);border:1px solid var(--log-line);border-radius:8px;padding:10px 12px;font-family:var(--mono);font-size:11.5px;line-height:1.75;overflow:auto;min-height:0;white-space:pre-wrap;word-break:break-word}
#log .ln{display:block}
#log .ts{color:var(--dim);margin-right:8px;user-select:none}
#log .err{color:var(--danger-text)}
#log .warn{color:var(--warning-text)}
#log .sys{color:var(--muted);font-style:italic}
.side{display:flex;flex-direction:column;gap:12px;overflow:auto}
.side h4{margin:0;font-size:11px;font-weight:500;color:var(--dim);letter-spacing:.04em}
.field{display:flex;flex-direction:column;gap:4px}
.field label{font-size:11px;color:var(--muted)}
.field input{font-family:var(--mono);font-size:12px;width:100%}
#modal{position:fixed;inset:0;display:none;align-items:center;justify-content:center;z-index:60;padding:20px}
#modal.on{display:flex}
.mbox{background:var(--panel);border:1px solid var(--line2);border-radius:12px;width:min(560px,100%);max-height:88vh;overflow:auto;padding:20px}
.mbox h3{margin:0 0 16px;font-size:14px;font-weight:500}
.mrow{display:grid;grid-template-columns:110px 1fr;gap:10px;align-items:center;margin-bottom:10px}
.mrow>label{font-size:12px;color:var(--muted)}
.mrow input,.mrow select,.mrow textarea{width:100%}
.mrow textarea{font-family:var(--mono);font-size:12px;resize:vertical;min-height:56px}
.mfoot{display:flex;gap:8px;justify-content:flex-end;margin-top:18px}
.hint{font-size:11px;color:var(--dim);margin-top:-4px;margin-bottom:10px;line-height:1.5}
.more{margin-left:auto;padding:3px 8px;line-height:1;font-size:14px;color:var(--dim);border-color:transparent}
.more:hover{color:var(--text);border-color:var(--line2)}
#menu{position:fixed;z-index:70;min-width:158px;padding:4px;background:var(--card);border:1px solid var(--line2);border-radius:8px;box-shadow:var(--shadow);display:none}
#menu.on{display:block}
#menu button{display:block;width:100%;text-align:left;border:none;background:transparent;color:var(--text);padding:7px 10px;border-radius:5px;font-size:12px}
#menu button:hover{background:var(--theme-hover)}
#menu button.danger{color:var(--danger-text)}
#menu button.danger:hover{background:var(--danger-soft)}
#menu hr{border:none;border-top:1px solid var(--line);margin:4px 2px}
#settings{position:fixed;top:0;right:0;bottom:0;width:min(680px,94vw);background:var(--panel);border-left:1px solid var(--line2);transform:translateX(101%);transition:transform var(--t-settings) var(--ease-emph);z-index:55;display:flex;flex-direction:column}
#settings.on{transform:translateX(0)}
.swrap{flex:1;display:flex;min-height:0}
.snav{width:154px;flex:none;border-right:1px solid var(--line);padding:10px 8px;display:flex;flex-direction:column;gap:2px}
.snav button{border:none;background:transparent;text-align:left;padding:8px 11px;border-radius:6px;color:var(--muted);font-size:12.5px;transition:background var(--t-fast),color var(--t-fast)}
.snav button:hover{background:var(--theme-hover);color:var(--text);border-color:transparent}
.snav button.on{background:var(--theme-accent-soft);color:var(--text)}
.sbody{flex:1;overflow:auto;padding:18px 20px;min-width:0}
.pane{display:none}
.pane.on{display:block;animation:paneIn var(--t-pane) var(--ease-out)}
@keyframes paneIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.pane section{margin-bottom:22px}
.pane h4{margin:0 0 10px;font-size:12px;font-weight:500;color:var(--muted);letter-spacing:.04em}
.opt{display:flex;align-items:flex-start;gap:9px;padding:9px 11px;border:1px solid var(--line);border-radius:8px;margin-bottom:8px;cursor:pointer}
.opt:hover{border-color:var(--line2);background:var(--theme-hover)}
.opt input{margin:2px 0 0;flex:none}
.opt .txt{display:flex;flex-direction:column;gap:2px}
.opt .txt b{font-size:12px;font-weight:500}
.opt .txt span{font-size:11px;color:var(--dim);line-height:1.5}
.badge{font-size:10px;padding:1px 6px;border-radius:4px;border:1px solid var(--line2);color:var(--dim)}
input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:4px;border-radius:2px;background:var(--line2);outline:none;margin:12px 0 4px;cursor:pointer}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;border-radius:50%;background:var(--blue);border:none;cursor:pointer;transition:background var(--t-fast)}
input[type=range]::-webkit-slider-thumb:hover{background:color-mix(in srgb,var(--accent),var(--text) 18%)}
.badge.on{color:var(--success-text);border-color:color-mix(in srgb,var(--green),var(--line) 55%);background:var(--success-soft)}
.kv{display:flex;justify-content:space-between;gap:14px;padding:7px 0;border-bottom:1px solid var(--line);font-size:12px}
.kv:last-child{border-bottom:none}
.kv .k{color:var(--dim);flex:none}
.kv .v{color:var(--text);font-family:var(--mono);font-size:11px;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kv .v.path{color:var(--link);cursor:pointer}
.kv .v.path:hover{text-decoration:underline}
/* ---- 浮层入场：以前 display 直接切换，是纯硬闪 ---- */
@keyframes fadeIn{from{opacity:0}to{opacity:1}}
@keyframes popIn{from{opacity:0;transform:translateY(8px) scale(.97)}to{opacity:1;transform:none}}
#modal.on{display:flex;animation:fadeIn var(--t-base) var(--ease-out)}
#modal.on .mbox{animation:popIn var(--t-base) var(--ease-out)}
#menu.on{display:block;animation:popIn var(--t-fast) var(--ease-out)}
html[data-motion="off"] #modal.on,html[data-motion="off"] #menu.on{animation:none}
#toast{position:fixed;left:50%;bottom:24px;transform:translate(-50%,8px);background:var(--card);border:1px solid var(--line2);color:var(--text);box-shadow:var(--shadow);padding:9px 16px;border-radius:8px;font-size:12px;opacity:0;pointer-events:none;z-index:80;transition:opacity var(--t-toast),transform var(--t-toast) var(--ease-out)}
#toast.on{opacity:1;transform:translate(-50%,0)}

/* ---- 关于页 ---- */
.verbar{display:flex;align-items:center;gap:12px;padding-bottom:11px;border-bottom:1px solid var(--line)}
.verbar-main{flex:1;display:flex;align-items:baseline;gap:8px;min-width:0;font-size:13px}
.verbar-main b{font-size:14px;font-weight:600}
.verbar-main .ver{font-family:var(--mono);font-size:11px;color:var(--dim)}
.verbar-main .sep{color:var(--line2)}
.verstate{margin-top:11px;font-size:12px;line-height:1.6;color:var(--muted);min-height:19px}
.verstate.new .msg{color:var(--warning-text)}
.verstate.ok .msg{color:var(--success-text)}
.update-notes{margin-top:9px;font-size:11px;line-height:1.6;color:var(--dim);max-height:130px;overflow:auto;white-space:pre-wrap;padding:8px 10px;border-radius:6px;background:var(--log-bg)}
.link{color:var(--link);cursor:pointer}
.link:hover{text-decoration:underline}
.kv .v.link{color:var(--link);cursor:pointer}
.docklist{display:flex;flex-direction:column;gap:6px}
.ditem{display:flex;align-items:center;gap:8px;padding:6px 10px;border:1px solid var(--line);border-radius:7px;font-size:12px;transition:opacity var(--t-fast)}
.ditem .idx{font-family:var(--mono);font-size:10px;color:var(--dim);width:14px;flex:none}
.ditem .nm{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ditem .mv{border:none;background:transparent;color:var(--dim);padding:2px 5px;border-radius:4px;font-size:12px;line-height:1}
.ditem .mv:hover{background:var(--theme-hover);color:var(--text);border-color:transparent}
.ditem.off{opacity:.4}

/* ---- 无边框窗口：自绘标题栏 / 窗口按钮 / 缩放热区 ---- */
body.shell #titlebar{user-select:none;-webkit-user-select:none}
.wctl{display:none;align-items:center;gap:1px;margin-left:2px;padding-left:10px;border-left:1px solid var(--line)}
body.shell .wctl{display:flex}
.wctl button{width:30px;height:24px;padding:0;border:none;background:transparent;color:var(--muted);font-size:11px;line-height:1;border-radius:5px;display:flex;align-items:center;justify-content:center}
.wctl button:hover{background:var(--theme-hover);color:var(--text);border-color:transparent}
.wctl button[data-w=close]:hover{background:var(--red);color:var(--on-danger)}

/* 边框内化：整页一圈 1px 内描边。inset 阴影不占布局、不吃点击，
   比 border 更适合"窗口无边框、但视觉上要有边界"这个诉求。 */
body::after{content:"";position:fixed;inset:0;z-index:200;pointer-events:none;box-shadow:inset 0 0 0 1px var(--line2)}

#rz{display:none}
body.shell #rz{display:block}
#rz i{position:fixed;z-index:150;display:block}
#rz i[data-d=n]{left:9px;right:9px;top:0;height:4px;cursor:ns-resize}
#rz i[data-d=s]{left:9px;right:9px;bottom:0;height:4px;cursor:ns-resize}
#rz i[data-d=w]{top:9px;bottom:9px;left:0;width:4px;cursor:ew-resize}
#rz i[data-d=e]{top:9px;bottom:9px;right:0;width:4px;cursor:ew-resize}
#rz i[data-d=nw]{left:0;top:0;width:10px;height:10px;cursor:nwse-resize}
#rz i[data-d=ne]{right:0;top:0;width:10px;height:10px;cursor:nesw-resize}
#rz i[data-d=sw]{left:0;bottom:0;width:10px;height:10px;cursor:nesw-resize}
#rz i[data-d=se]{right:0;bottom:0;width:10px;height:10px;cursor:nwse-resize}
`;

const THEME_BOOTSTRAP = String.raw`(function () {
  var KEYS = ['bg', 'panel', 'card', 'text', 'muted', 'line', 'accent'];
  var STATUS = {
    light: { green: '#1a7f37', red: '#cf222e', amber: '#9a6700',
             successText: '#116329', dangerText: '#b3241d', warningText: '#7a4d00' },
    dark: { green: '#3fb950', red: '#f85149', amber: '#d29922',
            successText: '#7ee787', dangerText: '#ff9c96', warningText: '#e3b341' }
  };
  var revision = 0;

  function valid(c) { return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c); }

  function apply(p) {
    if (!p || (p.mode !== 'light' && p.mode !== 'dark')) return false;
    if (!KEYS.every(function (k) { return valid(p[k]); })) return false;
    var s = document.documentElement.style;
    s.colorScheme = p.mode;
    KEYS.forEach(function (k) { s.setProperty('--' + k, p[k]); });
    var st = STATUS[p.mode];
    s.setProperty('--green', st.green);
    s.setProperty('--red', st.red);
    s.setProperty('--amber', st.amber);
    s.setProperty('--success-text', st.successText);
    s.setProperty('--danger-text', st.dangerText);
    s.setProperty('--warning-text', st.warningText);
    s.setProperty('--bg-top', p.mode === 'light'
      ? 'color-mix(in srgb,' + p.bg + ',white 35%)'
      : 'color-mix(in srgb,' + p.bg + ',black 16%)');
    s.setProperty('--line2', 'color-mix(in srgb,' + p.line + ',' + p.text + ' 22%)');
    s.setProperty('--dim', 'color-mix(in srgb,' + p.muted + ',' + p.text + ' 12%)');
    s.setProperty('--theme-hover', 'color-mix(in srgb,' + p.card + ',' + p.accent + ' 10%)');
    s.setProperty('--theme-accent-soft', 'color-mix(in srgb,' + p.accent + ',' + p.bg + ' 86%)');
    s.setProperty('--log-bg', p.mode === 'light'
      ? 'color-mix(in srgb,' + p.bg + ',black 4%)'
      : 'color-mix(in srgb,' + p.bg + ',black 28%)');
    s.setProperty('--log-line', 'color-mix(in srgb,' + p.line + ',' + p.text + ' 10%)');
    s.setProperty('--scrim', p.mode === 'light' ? 'rgba(24,32,46,.34)' : 'rgba(0,0,0,.58)');
    s.setProperty('--shadow', p.mode === 'light'
      ? '0 10px 28px rgba(23,32,48,.18)'
      : '0 10px 28px rgba(0,0,0,.45)');
    revision++;
    return true;
  }

  function surface() {
    var body = document.body;
    var ds = body && body.dataset;
    var rootDs = document.documentElement && document.documentElement.dataset;
    return (ds && ds.surface) || (rootDs && rootDs.surface) || 'main';
  }

  function browserFallback() {
    var light = false;
    try {
      light = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
    } catch (_) {}
    apply(light
      ? { mode: 'light', bg: '#f4f6fa', panel: '#ffffff', card: '#f8f9fc',
          text: '#202735', muted: '#566174', line: '#d9dee8', accent: '#2468c5' }
      : { mode: 'dark', bg: '#0b0e14', panel: '#12161f', card: '#161b26',
          text: '#dfe6f0', muted: '#7d8799', line: '#232a38', accent: '#58a6ff' });
  }

  var supplied = false;
  try {
    var match = String(location.hash || '').match(/(?:^#|&)zd-theme=([^&]*)/);
    if (match) supplied = apply(JSON.parse(decodeURIComponent(match[1])));
  } catch (_) {}
  if (!supplied) browserFallback();

  window.__zenDockApplyTheme = apply;
  window.addEventListener('pywebviewready', function () {
    var asked = revision;
    if (!(window.pywebview && window.pywebview.api && window.pywebview.api.get_theme)) return;
    try {
      Promise.resolve(window.pywebview.api.get_theme(surface())).then(function (p) {
        if (asked === revision) apply(p);
      }).catch(function () {});
    } catch (_) {}
  });
})();`;

const CLIENT_JS = String.raw`
(function () {
  var state = { items: [], hub: null };
  var cards = new Map();
  var drawer = { id: null, follow: true, stream: null };
  var editing = null;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function $(s) { return document.querySelector(s); }

  function fmtUptime(ms) {
    if (!ms || ms < 0) return '';
    var s = Math.floor(ms / 1000);
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm' + (s % 60) + 's';
    var h = Math.floor(m / 60);
    return h + 'h' + (m % 60) + 'm';
  }
  function fmtTime(ts) {
    var d = new Date(ts);
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function baseName(p) {
    if (!p) return '';
    var parts = String(p).split(/[\\/]/);
    return parts[parts.length - 1];
  }

  function statusOf(item) {
    var rt = item.runtime;
    if (!rt) return { cls: '', text: item.kind === 'launch' ? '按需打开' : '静态' };
    var map = {
      running: { cls: 'running', text: '运行中' },
      starting: { cls: 'starting', text: '启动中' },
      stopping: { cls: 'stopping', text: '停止中' },
      stopped: { cls: '', text: '已停止' },
      crashed: { cls: 'crashed', text: '已崩溃' },
      failed: { cls: 'failed', text: '失败' },
      idle: { cls: '', text: '待运行' },
      done: { cls: '', text: '完成' }
    };
    return map[rt.status] || { cls: '', text: rt.status };
  }

  function metaOf(item) {
    var rt = item.runtime || {};
    if (item.kind === 'service') {
      var host = item.port ? (item.url ? item.url.replace(/^https?:\/\//, '').replace(/\/.*$/, '') : '127.0.0.1:' + item.port) : (item.cmd || '');
      var tail = '';
      if (rt.status === 'running' && rt.uptimeMs) tail = ' · ' + fmtUptime(rt.uptimeMs);
      else if (rt.status === 'running' && rt.external) tail = ' · 外部';
      else if (rt.exitCode != null) tail = ' · exit ' + rt.exitCode;
      return host + tail;
    }
    if (item.kind === 'script') {
      var s = baseName(item.path);
      if (rt.status === 'running') s += ' · 运行中';
      else if (rt.exitCode != null) s += ' · exit ' + rt.exitCode;
      return s;
    }
    if (item.kind === 'launch') return item.targets.length === 1 ? baseName(item.targets[0]) : item.targets.length + ' 个目标';
    return '/s/' + item.id + '/';
  }

  function actionsOf(item) {
    var rt = item.runtime || {};
    var out = [];
    if (item.kind === 'service') {
      if (rt.status === 'running' || rt.status === 'starting') out.push(['stop', '停止', 'danger']);
      else out.push(['start', '启动', 'primary']);
      if (item.url || rt.url) out.push(['open', '打开页面', '']);
    } else if (item.kind === 'script') {
      if (rt.status === 'running') out.push(['stop', '停止', 'danger']);
      else out.push(['run', '运行', 'primary']);
    } else if (item.kind === 'launch') {
      out.push(['launch', '打开', 'primary']);
    } else {
      out.push(['open', '打开页面', 'primary']);
    }
    return out;
  }

  function buildCard(item) {
    var c = el('div', 'card');
    c.dataset.id = item.id;
    // 入场动画只给新建的卡片，复用的一律不重播
    c.classList.add('enter');
    c.style.animationDelay = (cards.size * 28) + 'ms';
    c.appendChild(el('div', 'row')).appendChild(el('span', 'dot'));
    c.firstChild.appendChild(el('span', 'name'));
    c.firstChild.appendChild(el('span', 'tag'));
    c.appendChild(el('div', 'meta'));
    c.appendChild(el('div', 'acts'));
    updateCard(c, item);
    return c;
  }

  function updateCard(c, item) {
    var st = statusOf(item);
    var row = c.children[0];
    var dot = row.children[0];
    dot.className = 'dot ' + st.cls;
    row.children[1].textContent = item.name;
    row.children[2].textContent = { service: '服务', script: '脚本', page: '页面', launch: '直接启动文件' }[item.kind] || item.kind;
    c.children[1].textContent = metaOf(item);

    var acts = c.children[2];
    acts.textContent = '';
    actionsOf(item).forEach(function (a) {
      var b = el('button', a[2], a[1]);
      b.dataset.act = a[0];
      acts.appendChild(b);
    });
    var more = el('button', 'more', '⋮');
    more.dataset.act = 'menu';
    more.title = '更多';
    acts.appendChild(more);

    c.dataset.kind = item.kind;
    c.dataset.url = item.url || '';
  }

  function render() {
    var grid = $('#grid');
    var seen = new Set();
    state.items.forEach(function (item) {
      seen.add(item.id);
      var c = cards.get(item.id);
      if (!c) {
        c = buildCard(item);
        cards.set(item.id, c);
        grid.appendChild(c);
      } else {
        updateCard(c, item);
      }
    });
    cards.forEach(function (c, id) {
      if (!seen.has(id)) { c.remove(); cards.delete(id); }
    });
    if (!state.items.length) {
      if (!$('#empty')) grid.appendChild(el('div', 'empty', '还没有配置任何项。点右下角「+ 添加」或直接改 hub.config.json。')).id = 'empty';
    } else {
      var e = $('#empty');
      if (e) e.remove();
    }
    var addBtn = $('#addCard');
    if (addBtn) {
      if (!addBtn.dataset.animated) {
        addBtn.dataset.animated = '1';
        addBtn.classList.add('enter');
        addBtn.style.animationDelay = (cards.size * 28) + 'ms';
      }
      grid.appendChild(addBtn);
    }
  }

  // ---- 列数切换 ----
  // CSS media query 改列数时拿不到"重排前"的位置，做不了 FLIP，卡片会瞬跳。
  // 所以列数改由 JS 控制：宽度跨阈值时先记录每张卡的 rect，改完 gridTemplateColumns
  // 再用 transform 反向偏移、下一帧过渡回 0。
  var cols = 3;

  function targetCols() {
    var w = window.innerWidth;
    if (w <= 640) return 1;
    if (w <= 980) return 2;
    return 3;
  }

  function setCols(n) {
    cols = n;
    $('#grid').style.gridTemplateColumns = 'repeat(' + n + ',minmax(0,1fr))';
  }

  var flipCleanup = 0;
  var flipNodes = [];

  function flipTo(n) {
    if (n === cols) return;
    var nodes = [];
    cards.forEach(function (c) { nodes.push(c); });
    var addBtn = $('#addCard');
    if (addBtn) nodes.push(addBtn);
    if (!nodes.length) { setCols(n); return; }

    // 上一次 FLIP 没收尾就又跨了阈值：先撤掉旧的 inline 样式和 timer，
    // 否则两个 setTimeout 会互相清 transition，动画播到一半被打断。
    clearTimeout(flipCleanup);
    flipNodes.forEach(function (c) {
      c.style.transition = '';
      c.style.animation = '';
      c.style.transform = '';
    });

    var before = nodes.map(function (c) { return c.getBoundingClientRect(); });
    setCols(n);

    var moved = [];
    nodes.forEach(function (c, i) {
      var a = before[i];
      var b = c.getBoundingClientRect();
      var dx = a.left - b.left;
      var dy = a.top - b.top;
      if (!dx && !dy) return;
      c.style.animation = 'none'; // 入场动画会跟 FLIP 抢 transform
      c.style.transition = 'none';
      c.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
      moved.push(c);
    });
    flipNodes = moved;
    if (!moved.length) return;

    var cs = getComputedStyle(document.documentElement);
    var rate = (parseFloat(cs.getPropertyValue('--anim-rate')) || 1)
      * (parseFloat(cs.getPropertyValue('--anim-mode')) || 1);
    var dur = Math.round(380 * rate);

    requestAnimationFrame(function () {
      moved.forEach(function (c) {
        c.style.transition = 'transform ' + dur + 'ms cubic-bezier(.2,.8,.2,1)';
        c.style.transform = '';
      });
      flipCleanup = setTimeout(function () {
        moved.forEach(function (c) {
          c.style.transition = '';
          c.style.animation = ''; // 关键：把入场动画还回去，以前这里永久掐掉了
          c.style.transform = '';
        });
        flipNodes = [];
      }, dur + 40);
    });
  }

  var resizeRaf = 0;
  window.addEventListener('resize', function () {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(function () {
      resizeRaf = 0;
      flipTo(targetCols());
    });
  });

  async function api(path, opts) {
    var r = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
    var data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
    return data;
  }

  async function loadState() {
    var d = await api('/api/state');
    state.items = d.items || [];
    state.hub = d.hub;
    state.settings = d.settings || {};
    if (drawer.id && !findItem(drawer.id)) closeDrawer();
    // 首次加载、以及 SSE config 热重载都从这里过，动效设置才不会只在
    // 打开设置页之后才生效。
    applyMotion(state.settings);
    render();
  }

  function findItem(id) {
    for (var i = 0; i < state.items.length; i++) if (state.items[i].id === id) return state.items[i];
    return null;
  }

  function appendLog(entry) {
    var log = $('#log');
    if (!log) return;
    var atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    var line = el('span', 'ln');
    line.appendChild(el('span', 'ts', fmtTime(entry.ts)));
    var body = el('span', entry.stream === 'err' ? 'err' : entry.stream === 'sys' ? 'sys' : '');
    var text = entry.text || '';
    if (entry.stream === 'out' && /\b(ERROR|error|Error|FATAL|fail)/.test(text)) body.className = 'err';
    else if (entry.stream === 'out' && /\b(WARN|warn|Warning)/.test(text)) body.className = 'warn';
    body.textContent = text;
    line.appendChild(body);
    log.appendChild(line);
    if (drawer.follow && atBottom) log.scrollTop = log.scrollHeight;
  }

  function setDrawerHeader(item) {
    var st = statusOf(item);
    var head = $('#dhead');
    head.textContent = '';
    var dot = el('span', 'dot ' + st.cls);
    head.appendChild(dot);
    head.appendChild(el('span', 'name', item.name));
    head.appendChild(el('span', 'meta', st.text));
    var meta = el('span', 'meta', metaOf(item));
    head.appendChild(meta);
    head.appendChild(el('div', 'spacer'));
    if (item.kind === 'launch') {
      var launch = el('button', 'primary', '打开');
      launch.dataset.act = 'launch';
      launch.dataset.id = item.id;
      head.appendChild(launch);
      var close = el('button', 'ghost', '✕');
      close.dataset.act = 'close';
      head.appendChild(close);
      return;
    }
    if (item.kind !== 'page') {
      var b = el('button', st.cls === 'running' || st.cls === 'starting' ? 'danger' : 'primary',
        st.cls === 'running' || st.cls === 'starting' ? '停止' : (item.kind === 'script' ? '运行' : '启动'));
      b.dataset.act = st.cls === 'running' || st.cls === 'starting' ? 'stop' : (item.kind === 'script' ? 'run' : 'start');
      b.dataset.id = item.id;
      head.appendChild(b);
    }
    if (item.url || (item.runtime && item.runtime.url) || item.kind === 'page') {
      var o = el('button', '', '打开页面');
      o.dataset.act = 'open';
      o.dataset.id = item.id;
      head.appendChild(o);
    }
    var lf = el('button', 'ghost', '日志文件');
    lf.dataset.act = 'logfile';
    lf.dataset.id = item.id;
    lf.title = '在资源管理器里定位落盘的日志文件';
    head.appendChild(lf);
    var clr = el('button', 'ghost', '清空');
    clr.dataset.act = 'clear';
    clr.dataset.id = item.id;
    head.appendChild(clr);
    var x = el('button', 'ghost', '✕');
    x.dataset.act = 'close';
    head.appendChild(x);
  }

  function renderSide(item) {
    var side = $('#dside');
    side.textContent = '';
    if (item.kind !== 'script') {
      side.appendChild(el('h4', '', '信息'));
      [['类型', item.kind], ['ID', item.id], ['路径', item.dir || item.cwd || item.path || '']].forEach(function (p) {
        var f = el('div', 'field');
        f.appendChild(el('label', '', p[0]));
        var v = el('div', 'meta', p[1] || '—');
        v.style.whiteSpace = 'normal';
        v.style.wordBreak = 'break-all';
        f.appendChild(v);
        side.appendChild(f);
      });
      return;
    }
    side.appendChild(el('h4', '', '启动参数'));
    if (!item.params || !item.params.length) {
      side.appendChild(el('div', 'meta', '这个脚本没有可配参数'));
    } else {
      item.params.forEach(function (p) {
        var f = el('div', 'field');
        f.appendChild(el('label', '', p.name + (p.flag ? '  ' + p.flag : '')));
        var inp = el('input');
        if (p.type === 'boolean') { inp.type = 'checkbox'; inp.checked = !!p.default; }
        else { inp.type = p.type === 'number' ? 'number' : 'text'; inp.value = p.default != null ? p.default : ''; }
        inp.dataset.param = p.name;
        inp.dataset.ptype = p.type || 'text';
        f.appendChild(inp);
        side.appendChild(f);
      });
    }
    var run = el('button', 'primary', '运行');
    run.dataset.act = 'run';
    run.dataset.id = item.id;
    run.style.marginTop = '4px';
    side.appendChild(run);
  }

  function openDrawer(id) {
    var item = findItem(id);
    if (!item) return;
    if (drawer.stream) drawer.stream.close();
    drawer.id = id;
    drawer.follow = true;
    setDrawerHeader(item);
    renderSide(item);
    var log = $('#log');
    log.textContent = '';
    $('#drawer').classList.add('on');
    $('#overlay').classList.add('on');
    drawer.stream = null;
    if (item.kind === 'launch') {
      log.textContent = item.targets.join('\n');
      return;
    }
    var stream = new EventSource('/api/items/' + encodeURIComponent(id) + '/logs/stream');
    drawer.stream = stream;
    stream.addEventListener('log', function (ev) {
      if (drawer.stream === stream) appendLog(JSON.parse(ev.data));
    });
    stream.addEventListener('cleared', function () {
      if (drawer.stream === stream) log.textContent = '';
    });
    stream.addEventListener('gap', function (ev) {
      if (drawer.stream !== stream) return;
      var missed = JSON.parse(ev.data).missed;
      appendLog({ stream: 'sys', text: '有 ' + missed + ' 行日志已超出回放范围', ts: Date.now() });
    });
  }

  function closeDrawer() {
    if (drawer.stream) drawer.stream.close();
    drawer.stream = null;
    drawer.id = null;
    $('#drawer').classList.remove('on');
    $('#overlay').classList.remove('on');
  }

  async function doAction(id, act, extra) {
    var item = findItem(id);
    if (!item) return;

    if (act === 'logs') { openDrawer(id); return; }
    if (act === 'edit') { openEditor(item); return; }
    if (act === 'close') { closeDrawer(); return; }
    if (act === 'delete') {
      confirmDialog({
        title: '删除「' + item.name + '」',
        text: '正在运行的话会先停掉再删。配置里的这一项会被移除。',
        okText: '删除',
        danger: true,
        onOk: async function () {
          await api('/api/items/' + id, { method: 'DELETE' });
          if (drawer.id === id) closeDrawer();
          await loadState();
        },
      });
      return;
    }

    try {
      if (act === 'start') {
        await api('/api/items/' + id + '/start', { method: 'POST' });
      } else if (act === 'stop') {
        await api('/api/items/' + id + '/stop', { method: 'POST' });
      } else if (act === 'run') {
        var values = {};
        document.querySelectorAll('#dside [data-param]').forEach(function (inp) {
          values[inp.dataset.param] = inp.dataset.ptype === 'boolean' ? inp.checked : inp.value;
        });
        Object.assign(values, extra || {});
        await api('/api/items/' + id + '/run', { method: 'POST', body: JSON.stringify({ values: values }) });
        if (drawer.id !== id) openDrawer(id);
      } else if (act === 'launch') {
        await api('/api/items/' + id + '/launch', { method: 'POST' });
        return;
      } else if (act === 'open') {
        // runtime.url 是从输出里抓到的真实地址（可能带一次性 token），优先用它
        var url = (item.runtime && item.runtime.url) || item.url || ('/s/' + id + '/');
        if (url.charAt(0) === '/') url = location.origin + url;
        await api('/api/open-window', { method: 'POST', body: JSON.stringify({ url: url }) });
      } else if (act === 'reveal') {
        await api('/api/items/' + id + '/reveal', { method: 'POST' });
      } else if (act === 'clear') {
        await api('/api/items/' + id + '/clear-logs', { method: 'POST' });
      } else if (act === 'logfile') {
        await api('/api/items/' + id + '/logfile', { method: 'POST' });
      }
    } catch (e) {
      toast(e.message);
    }
    await loadState();
  }

  var toastTimer = null;
  var toastSeq = 0;
  function toast(msg) {
    var t = $('#toast');
    if (!t) return;
    var seq = ++toastSeq;
    clearTimeout(toastTimer);
    t.textContent = msg;
    // 连续提示要重播入场：先摘掉 class 并让样式落成，再加回来。
    // 以前只改 opacity，第二条消息只是换了文字，看起来像粘在屏幕上。
    t.classList.remove('on');
    void t.offsetWidth;
    t.classList.add('on');
    toastTimer = setTimeout(function () {
      if (seq === toastSeq) t.classList.remove('on');
    }, 3200);
  }

  function connect() {
    var es = new EventSource('/api/events');
    es.addEventListener('state', function (ev) {
      var d = JSON.parse(ev.data);
      var item = findItem(d.id);
      if (item && item.kind === d.kind) {
        item.runtime = d;
        var c = cards.get(d.id);
        if (c) updateCard(c, item);
        if (drawer.id === d.id) setDrawerHeader(item);
      }
    });
    es.addEventListener('config', function () { loadState(); });
    es.addEventListener('config-error', function (ev) {
      var d = JSON.parse(ev.data);
      toast('配置有问题：' + d.message);
    });
    es.addEventListener('log-file-error', function (ev) {
      var d = JSON.parse(ev.data);
      toast(d.why ? '日志落盘失败（' + d.id + '）：' + d.why : '日志落盘已恢复（' + d.id + '）');
    });
    es.onerror = function () { /* 浏览器会自动重连 */ };
  }

  function openEditor(item) {
    editing = item || null;
    var box = $('#mbox');
    box.textContent = '';
    box.appendChild(el('h3', '', item ? '编辑 ' + item.name : '添加一项'));

    function row(label, node) {
      var r = el('div', 'mrow');
      r.appendChild(el('label', '', label));
      r.appendChild(node);
      box.appendChild(r);
      return node;
    }

    var kindSel = el('select');
    [['service', '常驻服务'], ['script', '一次性脚本'], ['page', '静态页面'], ['launch', '直接启动文件']].forEach(function (k) {
      var o = el('option', '', k[1]);
      o.value = k[0];
      if (item && item.kind === k[0]) o.selected = true;
      kindSel.appendChild(o);
    });
    if (item) kindSel.disabled = true;
    row('类型', kindSel);

    var idInp = el('input');
    idInp.value = item ? item.id : '';
    idInp.placeholder = 'relay（字母数字下划线连字符）';
    if (item) idInp.disabled = true;
    row('ID', idInp);

    var nameInp = el('input');
    nameInp.value = item ? item.name : '';
    nameInp.placeholder = 'Provider Relay';
    row('名称', nameInp);

    var dyn = el('div');
    box.appendChild(dyn);

    function field(label, key, value, ph, hint) {
      var i = el('input');
      i.value = value != null ? value : '';
      i.placeholder = ph || '';
      i.dataset.key = key;
      row(label, i);
      if (hint) {
        var h = el('div', 'hint', hint);
        box.appendChild(h);
      }
      return i;
    }

    function rebuild() {
      dyn.textContent = '';
      var kind = kindSel.value;
      var saved = {};
      box.querySelectorAll('[data-key]').forEach(function (i) { saved[i.dataset.key] = i.value; });
      box.querySelectorAll('.mrow').forEach(function (r) {
        var lab = r.children[0].textContent;
        if (['命令', '参数', '工作目录', '端口', '面板地址', 'Shell', '脚本路径', '目录', '入口文件', '启动目标'].indexOf(lab) >= 0) r.remove();
      });
      box.querySelectorAll('.hint').forEach(function (h) { h.remove(); });

      if (kind === 'service') {
        field('命令', 'cmd', item && item.kind === 'service' ? item.cmd : saved.cmd, 'node', '可执行文件名或绝对路径，例如 node、python');
        field('参数', 'args', item && item.kind === 'service' ? (item.args || []).join(' ') : saved.args, 'index.mjs', '空格分隔，带空格的用引号包起来');
        field('工作目录', 'cwd', item && item.kind === 'service' ? item.cwd : saved.cwd, 'D:/work/xxx');
        field('端口', 'port', item && item.kind === 'service' ? item.port : saved.port, '8787', '用于 TCP 探活，留空则只检查进程存活');
        field('面板地址', 'url', item && item.kind === 'service' ? item.url : saved.url, 'http://127.0.0.1:8787/');
      } else if (kind === 'script') {
        var sel = el('select');
        ['powershell', 'python', 'bat'].forEach(function (s) {
          var o = el('option', '', s);
          o.value = s;
          if ((item && item.shell === s) || (!item && s === 'python')) o.selected = true;
          sel.appendChild(o);
        });
        sel.dataset.key = 'shell';
        row('Shell', sel);
        field('脚本路径', 'path', item && item.kind === 'script' ? item.path : saved.path, 'D:/work/xxx/run.ps1');
        field('参数', 'args', item && item.kind === 'script' ? (item.args || []).join(' ') : saved.args, '--verbose', '固定参数，空格分隔');
        field('工作目录', 'cwd', item && item.kind === 'script' ? item.cwd : saved.cwd, 'D:/work/xxx');
      } else if (kind === 'launch') {
        var targets = el('textarea');
        targets.dataset.key = 'targets';
        targets.value = item ? item.targets.join('\n') : saved.targets || '';
        targets.placeholder = '每行一个文件、文件夹或 Windows 应用入口';
        row('启动目标', targets);
      } else {
        field('目录', 'dir', item && item.kind === 'page' ? item.dir : saved.dir, 'D:/work/notes');
        field('入口文件', 'entry', item && item.kind === 'page' ? item.entry : saved.entry, 'index.html');
      }
    }
    kindSel.addEventListener('change', rebuild);
    rebuild();

    var foot = el('div', 'mfoot');
    if (item) {
      var del = el('button', 'danger', '删除');
      del.onclick = async function () {
        if (!confirm('确定删除「' + item.name + '」？如果它正在运行会先停掉。')) return;
        try { await api('/api/items/' + item.id, { method: 'DELETE' }); closeEditor(); await loadState(); }
        catch (e) { toast(e.message); }
      };
      foot.appendChild(del);
    }
    foot.appendChild(el('div', 'spacer'));
    var cancel = el('button', '', '取消');
    cancel.onclick = closeEditor;
    foot.appendChild(cancel);
    var ok = el('button', 'primary', '保存');
    ok.onclick = saveEditor;
    foot.appendChild(ok);
    box.appendChild(foot);

    $('#modal').classList.add('on');

    async function saveEditor() {
      var body = { id: idInp.value.trim(), name: nameInp.value.trim(), kind: kindSel.value };
      box.querySelectorAll('[data-key]').forEach(function (i) {
        var k = i.dataset.key;
        var v = i.value;
        if (k === 'args') { body.args = v.trim() ? v.trim().match(/(?:[^\s"]+|"[^"]*")+/g).map(function (s) { return s.replace(/^"|"$/g, ''); }) : []; }
        else if (k === 'targets') { body.targets = v.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean); }
        else if (k === 'port') { body.port = v ? Number(v) : undefined; }
        else body[k] = v;
      });
      try {
        await api('/api/items', { method: 'POST', body: JSON.stringify(body) });
        closeEditor();
        await loadState();
      } catch (e) { toast(e.message); }
    }
  }

  function closeEditor() {
    editing = null;
    $('#modal').classList.remove('on');
  }

  function confirmDialog(opts) {
    var box = $('#mbox');
    box.textContent = '';
    box.appendChild(el('h3', '', opts.title));
    if (opts.text) box.appendChild(el('div', 'hint', opts.text));
    var foot = el('div', 'mfoot');
    var c = el('button', '', '取消');
    c.onclick = closeEditor;
    foot.appendChild(c);
    var ok = el('button', opts.danger ? 'danger' : 'primary', opts.okText || '确定');
    ok.onclick = async function () {
      ok.disabled = true;
      try {
        await opts.onOk();
        closeEditor();
      } catch (e) {
        toast(e.message);
        ok.disabled = false;
      }
    };
    foot.appendChild(ok);
    box.appendChild(foot);
    $('#modal').classList.add('on');
  }

  function confirmStopAll() {
    confirmDialog({
      title: '停止全部',
      text: '会 taskkill /T /F 掉所有正在运行的服务和脚本（含孙进程）。已经在运行的外部进程也会被杀掉。',
      okText: '全部停止',
      danger: true,
      onOk: async function () {
        await api('/api/stop-all', { method: 'POST' });
        await loadState();
      },
    });
  }

  // ---- 卡片右下角的三点菜单 ----
  var menuTarget = null;

  function openMenu(btn, id) {
    if (!findItem(id)) return;
    menuTarget = id;
    var menu = $('#menu');
    menu.textContent = '';

    function add(act, label, danger) {
      var b = el('button', danger ? 'danger' : '', label);
      b.dataset.menu = act;
      menu.appendChild(b);
    }
    if (findItem(id).kind === 'launch') {
      add('logs', '启动目标');
    } else {
      add('logs', '日志');
      add('reveal', '打开所在文件夹');
    }
    menu.appendChild(el('hr'));
    add('edit', '编辑');
    add('delete', '删除', true);

    // 先隐藏显示一次拿到真实尺寸，再定位，避免闪一下
    menu.style.visibility = 'hidden';
    menu.classList.add('on');
    var r = btn.getBoundingClientRect();
    var w = menu.offsetWidth;
    var h = menu.offsetHeight;
    var left = Math.min(r.right - w, window.innerWidth - w - 8);
    var top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = r.top - h - 6;
    menu.style.left = Math.max(8, left) + 'px';
    menu.style.top = Math.max(8, top) + 'px';
    menu.style.visibility = '';
  }

  function closeMenu() {
    $('#menu').classList.remove('on');
    menuTarget = null;
  }

  // ---- 设置 ----
  var ANIM_BASE_MS = 340;
  var ANIM_LABEL = { full: '完整', reduced: '减弱', off: '关闭' };

  /** 把动效模式和节奏落到 html 上，CSS 侧统一读 --anim-scale。 */
  function applyMotion(s) {
    var mode = ANIM_LABEL[s.animations] ? s.animations : 'full';
    var sysReduce = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.documentElement.dataset.motion =
      (mode === 'full' && sysReduce) ? 'reduced' : mode;
    var ms = Number(s.dockAnimMs) || ANIM_BASE_MS;
    document.documentElement.style.setProperty('--anim-rate', String(ms / ANIM_BASE_MS));
  }

  function fillSettings() {
    var s = state.settings || {};
    applyMotion(s);
    document.querySelectorAll('input[name="animations"]').forEach(function (r) {
      r.checked = r.value === (s.animations || 'full');
    });
    var motionBadge = $('#motionBadge');
    if (motionBadge) motionBadge.textContent = ANIM_LABEL[s.animations] || '完整';
    document.querySelectorAll('input[name="openMode"]').forEach(function (r) {
      r.checked = r.value === (s.openMode || 'window');
    });
    document.querySelectorAll('input[name="closeAction"]').forEach(function (r) {
      r.checked = r.value === (s.closeAction || 'quit');
    });
    document.querySelectorAll('input[name="dockMode"]').forEach(function (r) {
      r.checked = r.value === (s.dockMode || 'ring');
    });
    var range = $('#animRange');
    if (range) {
      var ms = Number(s.dockAnimMs) || 340;
      range.value = ms;
      var badge = $('#animBadge');
      if (badge) badge.textContent = ms + ' ms';
    }
    var box = $('#autoStartBox');
    if (box) box.checked = !!(state.autoStart && state.autoStart.enabled);
    var dupBox = $('#autoOpenDupBox');
    if (dupBox) dupBox.checked = s.autoOpenOnDuplicate !== false;
  }

  function renderAutoStart(st) {
    var badge = $('#autoStartBadge');
    var hint = $('#autoStartHint');
    if (!st) return;
    if (!st.supported) {
      badge.textContent = '不支持';
      badge.className = 'badge';
      hint.textContent = '只有 Windows 支持开机自启。';
      return;
    }
    badge.textContent = st.enabled ? '已注册' : '未注册';
    badge.className = 'badge' + (st.enabled ? ' on' : '');

    if (!st.ready) {
      hint.textContent = '还没建 .venv，先跑 shell/setup.bat。否则注册了也起不来。';
    } else if (st.enabled && st.stale) {
      hint.textContent = '注册的命令是旧版本（缺 --hidden 之类的参数），取消再勾一次即可更新。';
    } else if (st.enabled && st.method === 'task') {
      hint.textContent = '登录后立即启动（当前用户计划任务）：' + st.taskName;
    } else if (st.enabled && st.method === 'startup') {
      hint.textContent = '注册表写不进去，已改用启动文件夹：' + (st.vbsPath || 'Startup\\Zen-Dock.vbs');
    } else if (st.enabled) {
      hint.textContent = '兼容自启入口：' + (st.command || 'Zen-Dock');
    } else if (st.taskError || st.regError) {
      hint.textContent = '无法完整读取 Windows 自启状态，请检查任务计划程序和注册表权限。';
    } else {
      hint.textContent = '勾选后优先使用当前用户的登录任务，受限时尝试注册表或启动文件夹。';
    }
  }

  var currentPane = 'general';

  function switchPane(name) {
    currentPane = name;
    document.querySelectorAll('.snav button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.pane === name);
    });
    document.querySelectorAll('.sbody .pane').forEach(function (pane) {
      // display:none → block 本身就会重新触发 CSS animation。
      // 以前靠清空 style.animation 再读 offsetWidth 强制重播，
      // 那是一次同步布局，切页时白扔一帧；这里交给浏览器自己处理。
      pane.classList.toggle('on', pane.dataset.pane === name);
    });
  }

  function kvRow(k, v, cls) {
    var row = el('div', 'kv');
    row.appendChild(el('span', 'k', k));
    row.appendChild(el('span', 'v' + (cls ? ' ' + cls : ''), v));
    return row;
  }

  /** 打开 package.json 里配好的 GitHub 链接。前端只传 kind，传不了任意 URL。 */
  async function openExternal(kind) {
    try {
      await api('/api/open-external', { method: 'POST', body: JSON.stringify({ kind: kind }) });
    } catch (e) {
      toast(e.message);
    }
  }

  var checkingUpdate = false;

  async function doCheckUpdate(force) {
    if (checkingUpdate) return;
    checkingUpdate = true;
    var btn = $('#checkBtn');
    var msg = $('#updateMsg');
    var box = $('#updateBox');
    var notes = $('#updateNotes');
    if (!btn || !msg || !box) { checkingUpdate = false; return; }

    btn.disabled = true;
    box.className = 'verstate';
    notes.hidden = true;
    msg.textContent = '检查中…';

    try {
      var d = await api('/api/update-check' + (force ? '?force=1' : ''));
      if (!d.ok) {
        // 失败不报红字，降级成"手动去看看"——没网、没 Release、被限流都走这条
        msg.textContent = d.message || '检查失败';
        if (d.reason !== 'no-repo') {
          msg.appendChild(document.createTextNode(' · '));
          var a = el('span', 'link', '手动去看看');
          a.onclick = function () { openExternal('releases'); };
          msg.appendChild(a);
        }
      } else if (d.hasUpdate) {
        box.className = 'verstate new';
        msg.textContent = '发现新版本 v' + d.latest + '（当前 v' + d.current + '）· ';
        var go = el('span', 'link', '去下载');
        go.onclick = function () { openExternal('releases'); };
        msg.appendChild(go);
        if (d.notes) {
          notes.hidden = false;
          notes.textContent = d.notes;
        }
      } else {
        box.className = 'verstate ok';
        msg.textContent = '已是最新版本（v' + d.current + '）';
      }
    } catch (e) {
      msg.textContent = e.message;
      box.className = 'verstate';
    } finally {
      checkingUpdate = false;
      btn.disabled = false;
    }
  }

  async function loadAbout() {
    var box = $('#aboutKv');
    try {
      var d = await api('/api/about');

      // ---- 顶部：版本 + 仓库 ----
      $('#heroVer').textContent = 'v' + (d.version || '—');

      // ---- 作者 ----
      $('#authorName').textContent = d.author || '未署名';
      var authorLink = $('#authorLink');
      authorLink.textContent = d.authorUrl
        ? d.authorUrl.replace(/^https?:\/\//, '')
        : 'package.json 里没写 author';
      authorLink.onclick = function () { openExternal('author'); };
      if (!d.authorUrl) authorLink.classList.remove('link');

      // ---- 许可证 ----
      $('#licenseName').textContent = d.license || '未声明';
      var licLink = $('#licenseLink');
      licLink.onclick = function () { openExternal('license'); };
      licLink.style.display = d.repoUrl ? '' : 'none';

      // ---- 仓库链接 ----
      var repoLink = $('#repoLink');
      repoLink.onclick = function () { openExternal('repo'); };
      if (!d.repoUrl) {
        repoLink.style.opacity = '.35';
        repoLink.onclick = null;
      }

      // ---- 检查更新 ----
      var checkBtn = $('#checkBtn');
      checkBtn.onclick = function () { doCheckUpdate(true); };
      if (!d.repoUrl) {
        checkBtn.disabled = true;
        $('#updateMsg').textContent = 'package.json 里没写 repository，没法检查更新';
      }

      // ---- 环境 ----
      box.textContent = '';
      [
        ['Node', d.node],
        ['平台', d.platform + ' · ' + d.arch],
        ['WebView2', d.webview2 || '未检测到'],
        ['pywebview', d.pywebview || '未安装'],
        ['桌面外壳', d.shellReady ? '就绪' : '缺 .venv'],
        ['进程', 'pid ' + d.pid],
        ['已运行', fmtUptime(d.uptime * 1000)],
      ].forEach(function (r) { box.appendChild(kvRow(r[0], r[1])); });

      var paths = $('#aboutPaths');
      paths.textContent = '';
      [
        ['项目目录', d.rootPath, 'root'],
        ['配置文件', d.configPath, 'config'],
        ['外壳日志', d.logDir, 'log'],
        ['服务日志', d.itemLogDir, 'itemLogs'],
      ].forEach(function (r) {
        var row = kvRow(r[0], r[1], 'path');
        var v = row.children[1];
        v.title = '点击打开所在文件夹';
        v.onclick = function () {
          api('/api/reveal', { method: 'POST', body: JSON.stringify({ kind: r[2] }) }).catch(function (e) {
            toast(e.message);
          });
        };
        paths.appendChild(row);
      });

      var keys = $('#aboutKeys');
      keys.textContent = '';
      [
        ['唤出 / 收起快捷坞', 'Alt + X'],
        ['关闭抽屉、菜单或快捷坞', 'Esc'],
        ['启动服务 / 打开页面', '单击卡片'],
        ['日志 / 文件夹 / 编辑 / 删除', '卡片右下 ⋮'],
        ['启动服务 / 打开页面', '坞内单击扇形'],
        ['日志 / 文件夹 / 编辑 / 删除', '坞内右键扇形'],
      ].forEach(function (r) { keys.appendChild(kvRow(r[0], r[1])); });
    } catch (e) {
      box.textContent = '读取失败：' + e.message;
    }
  }

  var DOCK_MAX = 7;

  function dockPicked() {
    return ((state.settings && state.settings.dockItems) || []).slice();
  }

  function dockRow(item, index, total, on) {
    var row = el('div', 'ditem' + (on ? '' : ' off'));
    row.appendChild(el('span', 'idx', on ? String(index + 1) : '·'));
    row.appendChild(el('span', 'nm', item.name));

    if (on) {
      var up = el('button', 'mv', '\u2191');
      up.title = '上移';
      up.disabled = index === 0;
      up.onclick = function (ev) { ev.stopPropagation(); moveDock(index, -1); };
      var down = el('button', 'mv', '\u2193');
      down.title = '下移';
      down.disabled = index === total - 1;
      down.onclick = function (ev) { ev.stopPropagation(); moveDock(index, 1); };
      row.appendChild(up);
      row.appendChild(down);
    }

    var toggle = el('button', 'mv', on ? '移除' : '加入');
    toggle.disabled = !on && total >= DOCK_MAX;
    toggle.title = toggle.disabled ? '圆环最多 7 项' : '';
    toggle.onclick = function (ev) { ev.stopPropagation(); toggleDock(item.id, !on); };
    row.appendChild(toggle);
    return row;
  }

  function renderDockList() {
    var box = $('#dockList');
    if (!box) return;
    box.textContent = '';
    var picked = dockPicked();
    var badge = $('#dockCount');
    if (badge) {
      badge.textContent = picked.length + ' / ' + DOCK_MAX;
      badge.classList.toggle('on', picked.length === DOCK_MAX);
    }

    picked.forEach(function (id, i) {
      var it = findItem(id);
      if (it) box.appendChild(dockRow(it, i, picked.length, true));
    });
    state.items.forEach(function (it) {
      if (picked.indexOf(it.id) < 0) box.appendChild(dockRow(it, -1, picked.length, false));
    });
    if (!state.items.length) box.appendChild(el('p', 'hint', '还没有任何项'));
  }

  async function toggleDock(id, add) {
    var picked = dockPicked();
    if (add) {
      if (picked.length >= DOCK_MAX) return toast('最多 ' + DOCK_MAX + ' 项');
      if (picked.indexOf(id) >= 0) return;
      picked.push(id);
    } else {
      picked = picked.filter(function (x) { return x !== id; });
    }
    await saveSetting({ dockItems: picked });
    renderDockList();
  }

  async function moveDock(index, delta) {
    var picked = dockPicked();
    var j = index + delta;
    if (j < 0 || j >= picked.length) return;
    var t = picked[index];
    picked[index] = picked[j];
    picked[j] = t;
    await saveSetting({ dockItems: picked });
    renderDockList();
  }

  async function openSettings() {
    closeMenu();
    closeDrawer();
    $('#settings').classList.add('on');
    $('#overlay').classList.add('on');
    switchPane(currentPane);
    fillSettings();
    loadAbout();
    try {
      var d = await api('/api/settings');
      state.settings = d.settings;
      state.autoStart = d.autoStart;
      fillSettings();
      renderAutoStart(d.autoStart);
      loadBrowsers();
      renderDockList();
      $('#hotkeyInput').value = (d.settings && d.settings.hotkey) || 'alt+x';
    } catch (e) {
      toast(e.message);
    }
  }

  function closeSettings() {
    $('#settings').classList.remove('on');
    $('#overlay').classList.remove('on');
  }

  async function saveSetting(patch) {
    try {
      var d = await api('/api/settings', { method: 'POST', body: JSON.stringify(patch) });
      state.settings = d.settings;
      toast('已保存');
    } catch (e) {
      toast(e.message);
    }
  }

  async function toggleAutoStart(enabled) {
    try {
      var st = await api('/api/autostart', { method: 'POST', body: JSON.stringify({ enabled: enabled }) });
      state.autoStart = st;
      renderAutoStart(st);
      fillSettings();
      if (st && st.note) toast(st.note);
      else toast(enabled ? '已注册开机自启' : '已取消开机自启');
    } catch (e) {
      toast(e.message);
      $('#autoStartBox').checked = !enabled;
    }
  }

  async function loadBrowsers() {
    var sel = $('#browserSel');
    try {
      var d = await api('/api/browsers');
      sel.textContent = '';
      var auto = el('option', '', '自动（优先 Chrome）');
      auto.value = '';
      sel.appendChild(auto);
      (d.browsers || []).forEach(function (b) {
        var o = el('option', '', b.name + ' — ' + b.path);
        o.value = b.path;
        sel.appendChild(o);
      });
      sel.value = d.current || '';
      $('#browserHint').textContent = (d.browsers || []).length
        ? '检测到 ' + d.browsers.length + ' 个 Chromium 系浏览器。'
        : '没检测到 Chromium 系浏览器，会退回系统默认（只能开成标签页）。';
    } catch (e) {
      $('#browserHint').textContent = '读取失败：' + e.message;
    }
  }

  async function applyHotkey() {
    var spec = $('#hotkeyInput').value.trim().toLowerCase();
    if (!spec) {
      toast('先填一个组合键');
      return;
    }
    var badge = $('#hotkeyBadge');
    badge.textContent = '注册中';
    badge.className = 'badge';

    if (window.pywebview && window.pywebview.api && window.pywebview.api.set_hotkey) {
      try {
        var r = await window.pywebview.api.set_hotkey(spec);
        if (r && r.ok) {
          badge.textContent = '已生效';
          badge.className = 'badge on';
          $('#hotkeyHint').textContent = '当前：' + (r.spec || spec);
          toast('快捷键已生效');
        } else {
          badge.textContent = '冲突';
          badge.className = 'badge';
          $('#hotkeyHint').textContent = '注册失败：' + ((r && r.error) || '这个组合可能被别的程序占了');
          toast('注册失败，换一个组合');
        }
      } catch (e) {
        toast(e.message);
      }
      return;
    }

    // 浏览器里没有 pywebview，只能先存配置
    await saveSetting({ hotkey: spec });
    badge.textContent = '待重启';
    badge.className = 'badge';
    $('#hotkeyHint').textContent = '已保存。热键由桌面窗口注册，重启后生效。';
  }

  document.addEventListener('click', function (ev) {
    var mbtn = ev.target.closest('button[data-menu]');
    if (mbtn) {
      ev.stopPropagation();
      var targetId = menuTarget;
      closeMenu();
      doAction(targetId, mbtn.dataset.menu);
      return;
    }

    var btn = ev.target.closest('button[data-act]');
    if (btn) {
      ev.stopPropagation();
      var card = btn.closest('.card');
      var id = btn.dataset.id || (card && card.dataset.id) || drawer.id;
      if (btn.dataset.act === 'menu') {
        openMenu(btn, id);
      } else {
        closeMenu();
        doAction(id, btn.dataset.act);
      }
      return;
    }

    closeMenu();

    var c = ev.target.closest('.card');
    if (c && c.dataset.id) {
      openDrawer(c.dataset.id);
      return;
    }
  });

  $('#grid').addEventListener('click', function (ev) {
    if (ev.target.id === 'addCard') openEditor(null);
  });
  $('#addBtn').onclick = function () { openEditor(null); };
  $('#settingsBtn').onclick = openSettings;
  $('#closeSettingsBtn').onclick = closeSettings;
  $('#stopAll').onclick = confirmStopAll;
  $('#overlay').onclick = function () { closeDrawer(); closeSettings(); };

  document.querySelectorAll('input[name="openMode"]').forEach(function (r) {
    r.onchange = function () { saveSetting({ openMode: r.value }); };
  });
  document.querySelectorAll('input[name="closeAction"]').forEach(function (r) {
    r.onchange = function () { saveSetting({ closeAction: r.value }); };
  });
  $('#autoStartBox').onchange = function () { toggleAutoStart(this.checked); };
  $('#autoOpenDupBox').onchange = function () { saveSetting({ autoOpenOnDuplicate: this.checked }); };
  $('#browserSel').onchange = function () { saveSetting({ browser: this.value }); };
  $('#hotkeyApply').onclick = applyHotkey;
  document.querySelectorAll('.snav button').forEach(function (b) {
    b.onclick = function () { switchPane(b.dataset.pane); };
  });
  document.querySelectorAll('input[name="dockMode"]').forEach(function (r) {
    r.onchange = function () { saveSetting({ dockMode: this.value }); };
  });
  document.querySelectorAll('input[name="animations"]').forEach(function (r) {
    r.onchange = function () {
      var mode = this.value;
      var mb = $('#motionBadge');
      if (mb) mb.textContent = ANIM_LABEL[mode] || '完整';
      // 立刻生效，不用等接口回来；system reduce 的降级也在 applyMotion 里算
      applyMotion(Object.assign({}, state.settings || {}, { animations: mode }));
      saveSetting({ animations: mode });
    };
  });

  // 动画节奏：拖动实时预览（只改 CSS 变量），松手才写配置
  (function () {
    var range = document.getElementById('animRange');
    if (!range) return;
    range.addEventListener('input', function () {
      var ms = Number(this.value);
      var badge = document.getElementById('animBadge');
      if (badge) badge.textContent = ms + ' ms';
      document.documentElement.style.setProperty('--anim-rate', String(ms / ANIM_BASE_MS));
    });
    range.addEventListener('change', function () {
      saveSetting({ dockAnimMs: Number(this.value) });
    });
  })();

  $('#log').addEventListener('scroll', function () {
    var log = $('#log');
    drawer.follow = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  });
  $('#modal').addEventListener('click', function (ev) { if (ev.target.id === 'modal') closeEditor(); });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      closeEditor();
      closeDrawer();
      closeSettings();
      closeMenu();
    }
  });

  var addCard = el('div', 'card add', '+ 添加');
  addCard.id = 'addCard';
  $('#grid').appendChild(addCard);
  setCols(targetCols());

  // 给桌面外壳留的钩子：拓展坞里点「日志」/「编辑」时，
  // Python 侧会 evaluate_js 调这里，把主窗口切到对应视图。
  window.__zenDock = {
    openDrawer: function (id) { openDrawer(id); },
    openEditor: function (id) {
      var it = findItem(id);
      if (it) openEditor(it);
    },
    reload: function () { loadState(); },
    // 从托盘唤起时由 Python 调用。用 WAAPI 而不是 class 重播，避免强制重排。
    flashIn: function () {
      var root = document.documentElement;
      if (root.dataset.motion === 'off' || !document.body.animate) return;
      var cs = getComputedStyle(root);
      var rate = (parseFloat(cs.getPropertyValue('--anim-rate')) || 1)
        * (parseFloat(cs.getPropertyValue('--anim-mode')) || 1);
      document.body.animate(
        [{ opacity: 0.55 }, { opacity: 1 }],
        { duration: Math.round(220 * rate), easing: 'cubic-bezier(.2,.8,.2,1)' }
      );
    },
  };

  // ---- 桌面外壳（pywebview）集成 ----
  // 主窗口是无边框的，标题栏、窗口按钮、边缘缩放都得页面自己接。
  // 浏览器里打开时 shell.on 一直是 false，这些全部不生效。
  var shell = { on: false };

  function shellApi(name) {
    var a = window.pywebview && window.pywebview.api;
    if (!a || typeof a[name] !== 'function') return null;
    try { return a[name].apply(a, Array.prototype.slice.call(arguments, 1)); } catch (e) { return null; }
  }

  function syncMax(on) {
    var b = document.querySelector('#wctl button[data-w="max"]');
    if (!b) return;
    b.innerHTML = on
      ? '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect x="2" y="3.4" width="4.6" height="4.6" rx="0.6" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M3.7 3.4V2.2h4.1v4.1H6.6" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>'
      : '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect x="2.2" y="2.2" width="5.6" height="5.6" rx="0.6" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
    b.title = on ? '还原' : '最大化';
  }

  // 认外壳：旧版外壳没有 win_drag_begin，就当作普通网页处理，别把标题栏弄坏
  function markShell() {
    if (shell.on) return true;
    if (!(window.pywebview && window.pywebview.api && window.pywebview.api.win_drag_begin)) return false;
    shell.on = true;
    document.body.classList.add('shell');
    var st = shellApi('win_state');
    if (st && st.then) st.then(function (s) { if (s) syncMax(!!s.maximized); });
    return true;
  }

  // 拖动和缩放都在 JS 侧算位移，Python 侧只负责 SetWindowPos。
  // 用 screenX/screenY 而不是 clientX：窗口跟着鼠标动，client 坐标会互相抵消。
  var drag = null;
  var dragRaf = 0;

  // 边缘缩放。**不依赖热区元素命中**：直接按视口坐标算。
  // 之前用 8 个绝对定位的 i 元素做热区，实测点右下角没反应（事件落到了
  // 别的地方，日志里记的是"拖动开始"），改成算坐标就不会被任何层盖住。
  // CSS 里那 8 个 i 还留着，只负责给鼠标换 cursor。
  var EDGE = 5;

  function edgeDir(x, y) {
    var w = window.innerWidth;
    var h = window.innerHeight;
    var d = '';
    if (y <= EDGE) d += 'n';
    else if (y >= h - EDGE) d += 's';
    if (x <= EDGE) d += 'w';
    else if (x >= w - EDGE) d += 'e';
    return d;
  }

  function onDragMove(ev) {
    if (!drag) return;
    drag.dx = ev.screenX - drag.x0;
    drag.dy = ev.screenY - drag.y0;
    if (dragRaf) return;  // 一帧只发一次，别让 js_api 调用堆积
    dragRaf = requestAnimationFrame(function () {
      dragRaf = 0;
      if (drag) shellApi('win_drag_to', drag.dx, drag.dy);
    });
  }

  function onDragEnd() {
    drag = null;
    if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
    document.removeEventListener('mousemove', onDragMove);
    document.removeEventListener('mouseup', onDragEnd);
    shellApi('win_drag_end');
  }

  document.getElementById('titlebar').addEventListener('mousedown', function (ev) {
    if (!shell.on || ev.button !== 0) return;
    if (ev.target.closest('button')) return;  // 按钮区不拖动
    if (edgeDir(ev.clientX, ev.clientY)) return;  // 落在边缘上，让给缩放
    ev.preventDefault();
    shellApi('win_drag_begin');
    drag = { x0: ev.screenX, y0: ev.screenY, dx: 0, dy: 0 };
    document.addEventListener('mousemove', onDragMove);
    document.addEventListener('mouseup', onDragEnd);
  });

  document.getElementById('titlebar').addEventListener('dblclick', function (ev) {
    if (!shell.on || ev.target.closest('button')) return;
    var r = shellApi('win_maximize');
    if (r && r.then) r.then(function (s) { if (s) syncMax(!!s.maximized); });
  });

  document.getElementById('wctl').addEventListener('click', function (ev) {
    var b = ev.target.closest('button');
    if (!b || !shell.on) return;
    var w = b.getAttribute('data-w');
    if (w === 'min') shellApi('win_minimize');
    else if (w === 'close') shellApi('win_close');
    else if (w === 'max') {
      var r = shellApi('win_maximize');
      if (r && r.then) r.then(function (s) { if (s) syncMax(!!s.maximized); });
    }
  });

  var rz = null;
  var rzRaf = 0;

  function onRzMove(ev) {
    if (!rz) return;
    rz.dx = ev.screenX - rz.x0;
    rz.dy = ev.screenY - rz.y0;
    if (rzRaf) return;
    rzRaf = requestAnimationFrame(function () {
      rzRaf = 0;
      if (rz) shellApi('win_resize_to', rz.dx, rz.dy);
    });
  }

  function onRzEnd() {
    rz = null;
    if (rzRaf) { cancelAnimationFrame(rzRaf); rzRaf = 0; }
    document.removeEventListener('mousemove', onRzMove);
    document.removeEventListener('mouseup', onRzEnd);
    shellApi('win_resize_end');
  }

  document.getElementById('rz').addEventListener('mousedown', function (ev) {
    var d = ev.target.getAttribute('data-d');
    if (!d || !shell.on || ev.button !== 0) return;
    ev.preventDefault();
    startResize(d, ev);
  });

  // 兜底：热区元素没命中时也认边缘。document 级监听在 titlebar 之后跑，
  // 所以标题栏里靠边的那几像素已经被上面那个 handler 让出来了。
  document.addEventListener('mousedown', function (ev) {
    if (!shell.on || ev.button !== 0 || drag || rz) return;
    if (ev.target.closest && ev.target.closest('#rz')) return;  // 上面已经处理
    var d = edgeDir(ev.clientX, ev.clientY);
    if (!d) return;
    ev.preventDefault();
    startResize(d, ev);
  });

  function startResize(dir, ev) {
    shellApi('win_resize_begin', dir);
    rz = { x0: ev.screenX, y0: ev.screenY, dx: 0, dy: 0 };
    document.addEventListener('mousemove', onRzMove);
    document.addEventListener('mouseup', onRzEnd);
  }

  if (!markShell()) {
    window.addEventListener('pywebviewready', markShell);
    var shellTries = 0;
    var shellTimer = setInterval(function () {
      if (markShell() || ++shellTries > 40) clearInterval(shellTimer);
    }, 150);
  }

  loadState().then(connect).catch(function (e) { toast('加载失败：' + e.message); });
})();
`;

export function renderPanel() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Zen-Dock</title>
<script>${THEME_BOOTSTRAP}</script>
<style>${CSS}</style>
</head>
<body data-surface="main">
<header id="titlebar">
  <div class="brand">Zen-Dock<small>本地服务面板</small></div>
  <div class="spacer"></div>
  <button id="addBtn">+ 添加</button>
  <button id="settingsBtn">设置</button>
  <button id="stopAll" class="danger">全停</button>
  <div class="wctl" id="wctl">
    <button data-w="min" title="最小化"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 5h6" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" fill="none"/></svg></button>
    <button data-w="max" title="最大化"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect x="2.2" y="2.2" width="5.6" height="5.6" rx="0.6" fill="none" stroke="currentColor" stroke-width="1.2"/></svg></button>
    <button data-w="close" title="关闭"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.6 2.6l4.8 4.8M7.4 2.6l-4.8 4.8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" fill="none"/></svg></button>
  </div>
</header>
<main id="grid"></main>

<div id="rz"><i data-d="n"></i><i data-d="s"></i><i data-d="w"></i><i data-d="e"></i><i data-d="nw"></i><i data-d="ne"></i><i data-d="sw"></i><i data-d="se"></i></div>

<div id="overlay"></div>
<aside id="drawer">
  <div class="dhead" id="dhead"></div>
  <div class="dbody">
    <div id="log"></div>
    <div class="side" id="dside"></div>
  </div>
</aside>

<div id="menu"></div>

<aside id="settings">
  <div class="dhead">
    <span class="name">设置</span>
    <div class="spacer"></div>
    <button id="closeSettingsBtn">✕</button>
  </div>
  <div class="swrap">
    <nav class="snav">
      <button data-pane="general" class="on">通用</button>
      <button data-pane="window">窗口</button>
      <button data-pane="dock">快捷坞</button>
      <button data-pane="system">系统</button>
      <button data-pane="about">关于</button>
    </nav>
    <div class="sbody">
      <div class="pane on" data-pane="general">
        <section>
          <h4>打开页面</h4>
          <label class="opt">
            <input type="radio" name="openMode" value="window">
            <span class="txt"><b>新浏览器窗口</b><span>带地址栏，能复制 URL、前进后退</span></span>
          </label>
          <label class="opt">
            <input type="radio" name="openMode" value="app">
            <span class="txt"><b>无地址栏独立窗口</b><span>像独立应用，但没有地址栏和标签栏</span></span>
          </label>
          <label class="opt">
            <input type="checkbox" id="autoOpenDupBox">
            <span class="txt"><b>重复启动时自动打开页面</b><span>服务已在运行时再点启动，按上面的方式打开它的 Web 页面（真实地址 &gt; 配置的 url &gt; 127.0.0.1:端口）</span></span>
          </label>
        </section>
        <section>
          <h4>打开页面用的浏览器</h4>
          <select id="browserSel" style="width:100%"></select>
          <p class="hint" id="browserHint"></p>
        </section>
        <section>
          <h4>动画 <span class="badge" id="motionBadge">完整</span></h4>
          <label class="opt">
            <input type="radio" name="animations" value="full">
            <span class="txt"><b>完整</b><span>入场、收起、hover 渐变、抽屉滑动全部保留</span></span>
          </label>
          <label class="opt">
            <input type="radio" name="animations" value="reduced">
            <span class="txt"><b>减弱</b><span>只留短淡入淡出，去掉位移、回弹和错峰</span></span>
          </label>
          <label class="opt">
            <input type="radio" name="animations" value="off">
            <span class="txt"><b>关闭</b><span>所有界面切换瞬时完成</span></span>
          </label>
          <p class="hint">系统开启「减少动态效果」时，即便选「完整」也会自动按「减弱」渲染。</p>
        </section>
        <section>
          <h4>动画节奏 <span class="badge" id="animBadge">340 ms</span></h4>
          <input type="range" id="animRange" min="100" max="800" step="20" value="340">
          <p class="hint">全局基准：既是圆环展开时长，也是所有界面动画的倍率。拖动即时预览，松手保存。</p>
        </section>
      </div>
      <div class="pane" data-pane="window">
        <section>
          <h4>关闭窗口时</h4>
          <label class="opt">
            <input type="radio" name="closeAction" value="quit">
            <span class="txt"><b>退出程序</b><span>连自己启动的服务一起停掉</span></span>
          </label>
          <label class="opt">
            <input type="radio" name="closeAction" value="tray">
            <span class="txt"><b>最小化到托盘</b><span>服务继续跑，从托盘图标恢复窗口</span></span>
          </label>
          <p class="hint">只在桌面窗口里有效；用浏览器访问时这条不起作用</p>
        </section>
      </div>
      <div class="pane" data-pane="dock">
        <section>
          <h4>坞形态</h4>
          <label class="opt">
            <input type="radio" name="dockMode" value="ring">
            <span class="txt"><b>圆环</b><span>围绕鼠标弹出八块扇形，12 点固定是主页</span></span>
          </label>
          <label class="opt">
            <input type="radio" name="dockMode" value="panel">
            <span class="txt"><b>面板</b><span>原来的矩形卡片列表，信息更密</span></span>
          </label>
        </section>
        <section>
          <h4>动画</h4>
          <p class="hint">动效模式和节奏在「通用」里设置，圆环坞和整个界面共用同一套。</p>
        </section>
        <section>
          <h4>唤出快捷键 <span class="badge" id="hotkeyBadge">未检测</span></h4>
          <div style="display:flex;gap:8px;align-items:center">
            <input id="hotkeyInput" placeholder="alt+x" style="flex:1;font-family:var(--mono)">
            <button id="hotkeyApply">应用</button>
          </div>
          <p class="hint" id="hotkeyHint">形如 alt+x、ctrl+alt+space。注册失败说明这个组合已被别的程序占用。</p>
        </section>
        <section>
          <h4>坞内快捷项 <span class="badge" id="dockCount">0 / 7</span></h4>
          <p class="hint">圆环只有 8 个方位，12 点留给「主页」，所以最多 7 项。列表顺序就是方位顺序。</p>
          <div class="docklist" id="dockList"></div>
        </section>
      </div>
      <div class="pane" data-pane="system">
        <section>
          <h4>开机自启 <span class="badge" id="autoStartBadge">检查中</span></h4>
          <label class="opt">
            <input type="checkbox" id="autoStartBox">
            <span class="txt"><b>开机时自动启动 Zen-Dock</b><span>优先使用当前用户登录计划任务，无延迟、普通权限</span></span>
          </label>
          <p class="hint" id="autoStartHint"></p>
        </section>
      </div>
      <div class="pane" data-pane="about">
        <section>
          <div class="verbar">
            <div class="verbar-main">
              <b>Zen-Dock</b>
              <span class="ver" id="heroVer">v—</span>
              <span class="sep">·</span>
              <span class="link" id="repoLink">项目仓库</span>
            </div>
            <button id="checkBtn">检查更新</button>
          </div>
          <div class="verstate" id="updateBox">
            <span class="msg" id="updateMsg">点「检查更新」看看有没有新版</span>
          </div>
          <div class="update-notes" id="updateNotes" hidden></div>
        </section>

        <section>
          <h4>作者</h4>
          <div class="kv">
            <span class="k" id="authorName">—</span>
            <span class="v link" id="authorLink">—</span>
          </div>
        </section>

        <section>
          <h4>许可证</h4>
          <div class="kv">
            <span class="k" id="licenseName">—</span>
            <span class="v link" id="licenseLink">查看协议全文</span>
          </div>
        </section>

        <section>
          <h4>环境</h4>
          <div id="aboutKv"></div>
        </section>
        <section>
          <h4>路径</h4>
          <div id="aboutPaths"></div>
        </section>
        <section>
          <h4>快捷键</h4>
          <div id="aboutKeys"></div>
        </section>
      </div>
    </div>
  </div>
</aside>

<div id="modal"><div class="mbox" id="mbox"></div></div>
<div id="toast"></div>

<script>${CLIENT_JS}</script>
</body>
</html>`;
}

// ============================================================
// 拓展坞页面（/dock）
// 无标题栏、置顶、鼠标附近弹出、真失焦自动关闭。
// 卡片整块可点即启动，其余操作收进右下角三点菜单。
// ============================================================

const DOCK_CSS = `
*{box-sizing:border-box}
:root{--bg:#0b0e14;--panel:#12161f;--card:#161b26;--text:#dfe6f0;--muted:#7d8799;--line:#232a38;--accent:#58a6ff;--line2:#2f3949;--dim:color-mix(in srgb,var(--muted),var(--text) 12%);
  --green:#3fb950;--red:#f85149;--amber:#d29922;--blue:var(--accent);
  --success-text:#7ee787;--danger-text:#ff9c96;--warning-text:#e3b341;
  --success-soft:color-mix(in srgb,var(--green) 16%,var(--card));
  --danger-soft:color-mix(in srgb,var(--red) 16%,var(--card));
  --theme-hover:color-mix(in srgb,var(--card),var(--accent) 10%);
  --theme-accent-soft:color-mix(in srgb,var(--accent),var(--bg) 86%);
  --shadow:0 10px 28px rgba(0,0,0,.45);--on-danger:#ffffff}
html,body{height:100%;margin:0;overflow:hidden}
body{background:var(--bg);color:var(--text);font:13px/1.5 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased;user-select:none}
#wrap{height:100%;display:flex;flex-direction:column;padding:10px}
#head{display:flex;align-items:center;gap:8px;padding:0 2px 8px;flex:none}
#head .t{font-size:12px;color:var(--muted)}
#head .k{margin-left:auto;font-size:10px;color:var(--dim);font-family:ui-monospace,Consolas,monospace}
#dgrid{flex:1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;align-content:start;overflow-y:auto;padding-right:2px}
#dgrid::-webkit-scrollbar{width:0}
.dcard{position:relative;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:9px 11px 11px;display:flex;flex-direction:column;gap:4px;cursor:pointer;transition:border-color var(--t-fast),background var(--t-fast)}
.dcard:hover{border-color:var(--line2);background:var(--theme-hover)}
.dcard.busy{opacity:.55;pointer-events:none}
.dcard.err{border-color:color-mix(in srgb,var(--red),var(--line) 55%)}
.row{display:flex;align-items:center;gap:7px;min-width:0}
.dot{width:7px;height:7px;border-radius:50%;background:var(--dim);flex:none}
.dot.running{background:var(--green)}
.dot.starting,.dot.stopping{background:var(--amber);animation:pulse var(--t-pulse) 3}
.dot.crashed,.dot.failed{background:var(--red)}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.35}}
.name{font-size:12px;font-weight:500;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.meta{font-family:ui-monospace,Consolas,monospace;font-size:10px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.errmsg{font-size:10px;color:var(--danger-text);line-height:1.4}
.more{position:absolute;right:2px;bottom:0;border:none;background:transparent;color:var(--dim);font-size:13px;line-height:1;padding:3px 6px;cursor:pointer;border-radius:4px}
.more:hover{color:var(--text);background:var(--theme-hover)}
#dmenu{position:fixed;z-index:99;min-width:152px;padding:4px;background:var(--card);border:1px solid var(--line2);border-radius:8px;box-shadow:var(--shadow);display:none}
#dmenu.on{display:block}
#dmenu button{display:block;width:100%;text-align:left;border:none;background:transparent;color:var(--text);padding:7px 10px;border-radius:5px;font-size:12px;cursor:pointer}
#dmenu button:hover{background:var(--theme-hover)}
#dmenu button.danger{color:var(--danger-text)}
#dmenu button.danger:hover{background:var(--danger-soft)}
#dmenu hr{border:none;border-top:1px solid var(--line);margin:4px 2px}
#empty{grid-column:1/-1;text-align:center;color:var(--muted);font-size:12px;padding:44px 0}
/* 焦点环在所有外壳里保持一致。 */
button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
/* 面板坞入场/退场。以前窗口一创建就是终态，硬闪一下。 */
:root{--anim-rate:1;--anim-mode:1;--anim-scale:calc(var(--anim-rate) * var(--anim-mode));--ease-out:cubic-bezier(.2,.8,.2,1);--ease-in:cubic-bezier(.4,0,.9,.4)}
html[data-motion="reduced"]{--anim-mode:.3}
html[data-motion="off"]{--anim-mode:0}
@keyframes dockIn{from{opacity:0;transform:translateY(10px) scale(.97)}to{opacity:1;transform:none}}
@keyframes dockOut{to{opacity:0;transform:translateY(6px) scale(.98)}}
#wrap{animation:dockIn calc(.26s * var(--anim-scale)) var(--ease-out)}
#wrap.leaving{animation:dockOut calc(.14s * var(--anim-scale)) var(--ease-in) forwards}
@media (prefers-reduced-motion:reduce){:root{--anim-mode:.3}}
`;

const DOCK_JS = String.raw`
(function () {
  var items = [];
  var menuId = null;

  // 独立窗口也要读到同一份动效设置，否则关掉动画只影响主界面。
  (function () {
    var sys = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.documentElement.dataset.motion = sys ? 'reduced' : 'full';
    fetch('/api/settings').then(function (r) { return r.json(); }).then(function (s) {
      if (!s) return;
      var mode = s.animations || 'full';
      if (mode === 'full' && sys) mode = 'reduced';
      document.documentElement.dataset.motion = mode;
      document.documentElement.style.setProperty(
        '--anim-rate', String((Number(s.dockAnimMs) || 340) / 340)
      );
    }).catch(function () {});
  })();

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function $(s) { return document.querySelector(s); }
  function findItem(id) {
    for (var i = 0; i < items.length; i++) if (items[i].id === id) return items[i];
    return null;
  }
  function baseName(p) {
    if (!p) return '';
    var parts = String(p).split(/[\\/]/);
    return parts[parts.length - 1];
  }
  function statusCls(item) {
    var rt = item.runtime || {};
    if (!rt.status) return '';
    if (rt.status === 'running') return 'running';
    if (rt.status === 'starting' || rt.status === 'stopping') return 'starting';
    if (rt.status === 'crashed' || rt.status === 'failed') return 'crashed';
    return '';
  }
  function metaOf(item) {
    var rt = item.runtime || {};
    if (item.kind === 'service') {
      var head = item.port ? ':' + item.port : (item.cmd || '');
      if (rt.status === 'running') return head + ' · 运行中';
      if (rt.exitCode != null) return head + ' · exit ' + rt.exitCode;
      return head;
    }
    if (item.kind === 'script') {
      var s = baseName(item.path);
      if (rt.status === 'running') return s + ' · 运行中';
      if (rt.exitCode != null) return s + ' · exit ' + rt.exitCode;
      return s;
    }
    if (item.kind === 'launch') return item.targets.length === 1 ? baseName(item.targets[0]) : item.targets.length + ' 个目标';
    return '/s/' + item.id + '/';
  }

  async function api(path, opts) {
    var r = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
    var data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
    return data;
  }

  function callPy(method, arg) {
    if (window.pywebview && window.pywebview.api && typeof window.pywebview.api[method] === 'function') {
      try {
        var r = window.pywebview.api[method](arg);
        if (r && typeof r.catch === 'function') r.catch(function () {});
        return r;
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  var dockLeaving = false;

  // JS 可控的关闭路径统一播退场。失焦/热键那条在 Python 侧直接 destroy，
  // 从子线程调 evaluate_js 会撞 WebView2 的 COM 限制，不强做动画。
  function leaveDock(after) {
    if (dockLeaving) return;
    dockLeaving = true;
    var root = document.documentElement;
    if (root.dataset.motion === 'off') { after(); return; }
    var wrap = document.getElementById('wrap');
    if (wrap) wrap.classList.add('leaving');
    var cs = getComputedStyle(root);
    var rate = (parseFloat(cs.getPropertyValue('--anim-rate')) || 1)
      * (parseFloat(cs.getPropertyValue('--anim-mode')) || 1);
    setTimeout(after, Math.round(140 * rate));
  }

  function closeDock() {
    leaveDock(function () { if (callPy('close') === null) window.close(); });
  }
  function showLogs(id) {
    leaveDock(function () { if (callPy('show_logs', id) === null) window.close(); });
  }
  function showEdit(id) {
    leaveDock(function () { if (callPy('show_edit', id) === null) window.close(); });
  }

  function buildCard(item) {
    var c = el('div', 'dcard');
    c.dataset.id = item.id;
    var row = el('div', 'row');
    row.appendChild(el('span', 'dot'));
    row.appendChild(el('span', 'name'));
    c.appendChild(row);
    c.appendChild(el('div', 'meta'));
    var more = el('button', 'more', '\u22EE');
    more.title = '更多';
    c.appendChild(more);
    updateCard(c, item);
    return c;
  }

  function updateCard(c, item) {
    c.children[0].children[0].className = 'dot ' + statusCls(item);
    c.children[0].children[1].textContent = item.name;
    c.children[1].textContent = metaOf(item);
  }

  function render() {
    var grid = $('#dgrid');
    grid.textContent = '';
    if (!items.length) {
      var e = el('div', '', '没有可用的项');
      e.id = 'empty';
      grid.appendChild(e);
      return;
    }
    items.forEach(function (it) { grid.appendChild(buildCard(it)); });
  }

  async function load() {
    try {
      var d = await api('/api/state');
      items = d.items || [];
      render();
    } catch (e) {
      var grid = $('#dgrid');
      grid.textContent = '';
      var m = el('div', '', '连不上服务：' + e.message);
      m.id = 'empty';
      grid.appendChild(m);
    }
  }

  function showError(id, msg) {
    var card = document.querySelector('.dcard[data-id="' + id + '"]');
    if (!card) return;
    card.classList.add('err');
    var old = card.querySelector('.errmsg');
    if (old) old.remove();
    card.appendChild(el('div', 'errmsg', msg));
  }

  async function openPage(item) {
    var url = (item.runtime && item.runtime.url) || item.url || ('/s/' + item.id + '/');
    if (url.charAt(0) === '/') url = location.origin + url;
    await api('/api/open-window', { method: 'POST', body: JSON.stringify({ url: url }) });
  }

  async function activate(item) {
    var rt = item.runtime || {};

    if (item.kind === 'page') {
      try {
        await openPage(item);
        closeDock();
      } catch (e) { showError(item.id, e.message); }
      return;
    }

    if (rt.status === 'running') {
      if (item.kind === 'service' && (item.url || rt.url)) {
        try { await openPage(item); closeDock(); } catch (e) { showError(item.id, e.message); }
      } else {
        closeDock();
      }
      return;
    }
    if (rt.status === 'starting') return;

    var card = document.querySelector('.dcard[data-id="' + item.id + '"]');
    if (card) {
      card.classList.add('busy');
      card.classList.remove('err');
      var old = card.querySelector('.errmsg');
      if (old) old.remove();
    }

    try {
      if (item.kind === 'service') {
        var r = await api('/api/items/' + item.id + '/start', { method: 'POST' });
        if (r.runtime && r.runtime.status === 'running') {
          closeDock();
        } else {
          showError(item.id, '启动失败：' + ((r.runtime && r.runtime.status) || '未知'));
        }
      } else if (item.kind === 'launch') {
        await api('/api/items/' + item.id + '/launch', { method: 'POST' });
        closeDock();
      } else {
        await api('/api/items/' + item.id + '/run', { method: 'POST', body: '{}' });
        closeDock();
      }
    } catch (e) {
      showError(item.id, e.message);
    } finally {
      if (card) card.classList.remove('busy');
    }
  }

  function openMenu(btn, id) {
    if (!findItem(id)) return;
    menuId = id;
    var menu = $('#dmenu');
    menu.textContent = '';
    function add(act, label, danger) {
      var b = el('button', danger ? 'danger' : '', label);
      b.dataset.menu = act;
      menu.appendChild(b);
    }
    if (findItem(id).kind === 'launch') {
      add('logs', '启动目标');
    } else {
      add('logs', '日志');
      add('reveal', '打开所在文件夹');
    }
    menu.appendChild(el('hr'));
    add('edit', '编辑');
    add('delete', '删除', true);

    menu.style.visibility = 'hidden';
    menu.classList.add('on');
    var r = btn.getBoundingClientRect();
    var w = menu.offsetWidth, h = menu.offsetHeight;
    var left = Math.min(r.right - w, window.innerWidth - w - 6);
    var top = r.bottom + 4;
    if (top + h > window.innerHeight - 6) top = r.top - h - 4;
    menu.style.left = Math.max(6, left) + 'px';
    menu.style.top = Math.max(6, top) + 'px';
    menu.style.visibility = '';
  }

  function closeMenu() {
    $('#dmenu').classList.remove('on');
    menuId = null;
  }

  async function handleMenu(id, act) {
    var item = findItem(id);
    if (!item) return;
    if (act === 'logs') { showLogs(id); return; }
    if (act === 'edit') { showEdit(id); return; }
    try {
      if (act === 'reveal') {
        await api('/api/items/' + id + '/reveal', { method: 'POST' });
      } else if (act === 'delete') {
        if (!confirm('删除「' + item.name + '」？')) return;
        await api('/api/items/' + id, { method: 'DELETE' });
        await load();
      }
    } catch (e) {
      showError(id, e.message);
    }
  }

  document.addEventListener('click', function (ev) {
    var mb = ev.target.closest('button[data-menu]');
    if (mb) {
      ev.stopPropagation();
      var act = mb.dataset.menu;
      var id = menuId;
      closeMenu();
      handleMenu(id, act);
      return;
    }
    var more = ev.target.closest('.more');
    if (more) {
      ev.stopPropagation();
      var card = more.closest('.dcard');
      openMenu(more, card.dataset.id);
      return;
    }
    closeMenu();
    var c = ev.target.closest('.dcard');
    if (c && c.dataset.id) {
      var item = findItem(c.dataset.id);
      if (item) activate(item);
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      closeMenu();
      closeDock();
    }
  });

  load();
})();
`;

function renderPanelDock() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Zen-Dock</title>
<script>${THEME_BOOTSTRAP}</script>
<style>${DOCK_CSS}</style>
</head>
<body data-surface="dock">
<div id="wrap">
  <div id="head">
    <span class="t">快速启动</span>
    <span class="k">Esc 关闭</span>
  </div>
  <div id="dgrid"></div>
</div>
<div id="dmenu"></div>
<script>${DOCK_JS}</script>
</body>
</html>`;
}

// ============================================================
// /dock 的入口。
//
// 圆环形态**不再走这里** —— 它由 shell/ring.py 用分层窗口 + GDI+ 自绘，
// 因为 WebView2 在这套栈里做不出 per-pixel alpha（详见 ring.py 顶部注释）。
// 这个端点现在只服务面板形态，保留它是因为面板形态还是 pywebview 开的网页。
// ============================================================
export function renderDock() {
  return renderPanelDock();
}
