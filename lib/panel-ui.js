// Shared client helpers. Only the static icon paths below are inserted as markup.
import { readFileSync } from 'node:fs';

const click = readFileSync(new URL('./click.wav', import.meta.url)).toString('base64');

function uiTools(sound) {
  const paths = {
    service: 'M5 3h14q2 0 2 2v4q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM5 13h14q2 0 2 2v4q0 2-2 2H5q-2 0-2-2v-4q0-2 2-2ZM7 7h.5M7 17h.5M16 7h1M16 17h1',
    script: 'M5 5l7 7-7 7m8-1h6',
    page: 'M5 3.5h14q2 0 2 2v13q0 2-2 2H5q-2 0-2-2v-13q0-2 2-2ZM3 9h18M7 6.3h.2M10 6.3h.2M8 9v11',
    launch: 'M10 5H5q-2 0-2 2v12q0 2 2 2h12q2 0 2-2v-5M13 3h8v8M21 3 10 14',
    start: 'M6 4.8Q6 3 8 4l12 7q1.6 1 0 2L8 20q-2 1-2-.8Z',
    stop: 'M6 5h12q1 0 1 1v12q0 1-1 1H6q-1 0-1-1V6q0-1 1-1Z',
    add: 'M5 12h14M12 5v14',
    search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0Zm-2 5 5 5',
    settings: 'M9.5 4 10 2h4l.5 2 2.1 1.2 2.1-.6 2 3.5-1.6 1.6v4.6l1.6 1.6-2 3.5-2.1-.6-2.1 1.2-.5 2h-4l-.5-2-2.1-1.2-2.1.6-2-3.5 1.6-1.6V9.7L3.3 8.1l2-3.5 2.1.6ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
    more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
    grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    folder: 'M2 7q0-2 2-2h5l2 2h9q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM2 11h20',
    globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18M12 3C6 8 6 16 12 21 18 16 18 8 12 3Z',
    star: 'm12 2 3 6.4 7 .9-5.1 4.9 1.2 7-6.1-3.4-6.1 3.4 1.2-7L2 9.3l7-.9Z',
    bolt: 'M14 2 4 14h7l-1 8 10-12h-7Z',
    list: 'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
    restart:'M20 10a8.3 8.3 0 1 0-1 7M20 4v6h-6',
    ring:'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v6m0 8v6M2 12h6m8 0h6',
    split:'M4 4h16q1 0 1 1v14q0 1-1 1H4q-1 0-1-1V5q0-1 1-1ZM9 4v16',
    info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5M12 7h.01',
    clear:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
    copy:'M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM4 16q-1 0-1-2V5q0-2 2-2h9q2 0 2 2',
    close:'M6 6l12 12M6 18 18 6',
    logs: 'M4 5h16M4 10h16M4 15h10M4 20h6',
  };
  function icon(key) {
    const e = document.createElement('span');
    e.className = 'glyph';
    e.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="' +
      (key === 'more' ? 3.4 : 1.8) + '"><path d="' + (paths[key] || '') + '"/></svg>';
    return e;
  }
  // Image documents are isolated from the page, including in the file preview.
  function image(source, fallback) {
    const img = document.createElement('img');
    img.alt = '';
    img.className = 'dock-image';
    img.onerror = () => img.replaceWith(document.createTextNode(fallback));
    const ink = '#DFE5E5';
    const svg = source.trim().replace(/<svg(?=\s|>)(?![^>]*\sxmlns\s*=)/, '<svg xmlns="http://www.w3.org/2000/svg"')
      .replace(/\bcurrentColor\b/gi, ink);
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    return img;
  }
  let player, last = -Infinity, enabled = false;
  document.addEventListener('click', ev => {
    if (!ev.isTrusted || !enabled || !ev.target.closest('button,.card,.dcard,input[type=radio],input[type=checkbox],.link')) return;
    if (ev.target.id === 'clickSound' || ev.target.closest('[disabled],.busy')) return;
    const now = performance.now();
    if (now - last < 65) return;
    last = now;
    play();
  }, true);
  function play() {
    if (!player && window.Audio) player = new Audio('data:audio/wav;base64,' + sound);
    if (player) {
      player.currentTime = 0;
      player.play().catch(() => {});
    }
  }
  function preset(key) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><path d="' + paths[key] + '"/></svg>';
  }
  return { icon, image, preset, play, configure: settings => { enabled = settings.clickSound !== false; } };
}

export const UI_TOOLS = 'var ui = (' + uiTools.toString() + ')("' + click + '");';

export const INTERACTION_CSS = `
:root{
  --graphite:#191a1e;--rail:#1d1e23;--paper:#202126;--edge:#33353c;--border:#41434c;
  --fg:#eeeff3;--quiet:#9c9ea9;--highlight:#2a2c32;--wash:#293331;--console:#131418;
  --sea:#b3dacf;--ink:#152422;--lamp:#73c69b;--idle:#555864;--ok:#88c6a1;
  --error:#ffa7a2;--warn:#e1bb79;--hot:#df7472;--sky:#a3b6cf;--iris:#bdaecc;--clay:#e5ba92;
  --shade:#0003;--shade-deep:0 18px 70px #0008;--backdrop:#020306a1;
  --sans:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif;
  --fixed:"Cascadia Mono",Consolas,monospace;
  --t-fast:calc(.15s * var(--anim-scale));--t-pulse:1.1s;
  --spring:cubic-bezier(.2,.9,.3,1.05);
  accent-color:var(--sea)
}
/* Keep both WebViews on the selected graphite palette as the desktop tint changes. */
body{
  color-scheme:dark;font-family:var(--sans);--mono:var(--fixed);
  --bg:var(--graphite);--panel:var(--rail);--card:var(--paper);--text:var(--fg);
  --muted:var(--quiet);--dim:var(--quiet);--line:var(--edge);--line2:var(--border);
  --blue:var(--sea);--accent:var(--sea);--link:var(--sea);--green:var(--lamp);--red:var(--hot);--amber:var(--warn);
  --success-text:var(--ok);--danger-text:var(--error);--warning-text:var(--warn);
  --success-soft:color-mix(in srgb,var(--green) 12%,var(--card));
  --danger-soft:color-mix(in srgb,var(--red) 12%,var(--card));
  --theme-hover:var(--highlight);--theme-accent-soft:var(--wash);
  --shadow:var(--shade-deep);--scrim:var(--backdrop);--log-bg:var(--console);--log-line:var(--line)
}
.glyph{display:inline-flex;width:16px;height:16px;flex:none;vertical-align:middle;pointer-events:none}
.glyph svg{width:100%;height:100%}
.dock-image{display:block;width:30px;height:30px;object-fit:contain}
button,.card,.dcard{touch-action:manipulation}
button:not(:disabled){transition:background-color var(--t-fast),color var(--t-fast),border-color var(--t-fast),box-shadow var(--t-fast),scale calc(.1s * var(--anim-scale)) var(--spring)}

html[data-motion=full] button:enabled:active{scale:.95}
.card,.dcard{
  --tone:var(--sea);isolation:isolate;
  transition:translate calc(.16s * var(--anim-scale)) var(--ease-out),scale calc(.16s * var(--anim-scale)) var(--ease-out),border-color var(--t-fast),box-shadow var(--t-fast)
}
[data-kind=script]{--tone:var(--iris)}
[data-kind=page]{--tone:var(--sky)}
[data-kind=launch]{--tone:var(--clay)}
.card::before,.dcard::before{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:-1;
  background:radial-gradient(ellipse at 12% 0%,color-mix(in srgb,var(--tone) 15%,transparent),transparent 74%);opacity:0;transition:opacity var(--t-fast)}
.card:is(:hover,:focus-within),.dcard:is(:hover,:focus-visible){
  border-color:color-mix(in srgb,var(--tone) 54%,var(--line));
  box-shadow:0 9px 25px var(--shade),0 0 17px color-mix(in srgb,var(--tone) 13%,transparent)}
.card:is(:hover,:focus-within)::before,.dcard:is(:hover,:focus-visible)::before{opacity:.9}
html[data-motion=full] :is(.card,.dcard):hover{translate:0 -3px;scale:1.012}
html[data-motion=full] :is(.card,.dcard):active{translate:0 0;scale:.995}
html:not([data-motion=full]) .dot{animation:none}
:focus-visible{outline:2px solid var(--sea);outline-offset:3px}
[hidden]{display:none!important}
`;

export const HOME_CSS = `
:root{
  --surface:var(--paper);--cta:var(--sea);--rail-field:#15161a;--selected:#303335;
  --label:#dbdce2;--subtle:#898c99;--number:#dadce6;--tab:#1b1c21;--line-text:#d1d2d5;
  --log-time:#858693;--log-out:#b0c8c1;--statusbar:#1e1f24;--badge-ink:#b8dcd0;
  --badge-fill:#283231;--badge-border:#384645;--bar-button:#292a30;--tab-selected:#303137;
  --marker:#98c9bb;--bright:#fafbfd;--icon:#a4a7b4;--status-label:#a3a6b2
}
body{display:flex;flex-direction:column;overflow:hidden}
body:not(.shell)::after{display:none}
*{scrollbar-width:thin;scrollbar-color:var(--line2) transparent}
#titlebar{height:59px;flex:none;gap:11px;padding:0 22px;background:var(--panel);border-bottom:1px solid var(--line)}
.brand,#titlebar>button,.search,.views,.views button,.acts button,.status,.icon-controls,.icon-controls label,#footer,#stopAll,.detail-tabs,.detail-tabs button,.project-head,.project-head button,.specs{display:flex;align-items:center;gap:7px}
.brand{font:670 18px var(--sans);letter-spacing:-.4px;gap:9px}
.brand svg{color:var(--accent)}
.hubname{font-size:13px;color:var(--muted);padding-left:16px;margin-left:6px;border-left:1px solid var(--line)}
.divider{height:15px;border-left:1px solid var(--line);margin:0 6px}
#titlebar>button{color:var(--label);border:none;padding:0;justify-content:center;width:32px;height:32px}
#titlebar .glyph{width:17px;height:17px}
#titlebar .add-item{font-size:12.5px;font-weight:550;height:31px;padding:0 12px;width:auto;background:var(--bar-button);border:1px solid var(--line2)}
#titlebar .add-item:hover,.project-head button:not(.primary):hover{background:var(--line)}
.workspace{display:flex;flex:1;min-height:0}
.catalog{display:flex;flex-direction:column;width:100%;min-height:0;min-width:0}
.toolbar{display:flex;align-items:center;gap:12px;max-width:1560px;width:100%;margin:0 auto;padding:20px 3vw}
#filters{display:flex;gap:2px}
#filters button,.views button{border:0;border-radius:5px;padding:0 12px;font-size:12px;height:28px;white-space:nowrap}
#filters button[aria-pressed=true]{background:var(--tab-selected);color:var(--text);font-weight:500}
.search{height:35px;width:clamp(200px,22vw,320px);padding:0 10px;gap:8px;border:1px solid var(--line);background:var(--rail-field);border-radius:5px;color:var(--dim)}
.search input{min-width:0;flex:1;background:none;border:0;outline:none;padding:0;font-size:13px;color:var(--text)}
.search input::placeholder{color:var(--subtle)}
.search:focus-within{border-color:var(--accent)}
.search:focus-within kbd,.search:has(input:not(:placeholder-shown)) kbd{display:none}
kbd{white-space:nowrap;font:11px var(--sans);padding:2px 5px;border-radius:4px;border:1px solid var(--line);background:var(--theme-hover)}
.views{gap:4px}.views button{height:34px;font-size:13px}
.views [aria-pressed=true]{background:var(--wash);color:var(--accent)}
#footer{flex:none;min-height:32px;font:11.5px var(--mono);gap:10px;padding:0 20px;color:var(--status-label);border-top:1px solid var(--line);background:var(--statusbar)}
#footer .divider{height:11px}
#stopAll{padding:3px 7px;gap:6px;border:0;font:12px var(--sans);color:var(--dim)}
#stopAll .glyph{width:13px;height:13px}
#stopAll:enabled:hover{color:var(--danger-text);background:var(--danger-soft)}
.dot{background:var(--idle);width:7px;height:7px}.dot.running{box-shadow:none}
#grid{width:100%;min-height:0;align-content:start;overflow:auto;max-width:1560px;margin:0 auto;padding:0 3vw 20px;gap:16px}
.port{display:none}
.card{position:relative;min-width:0;padding:19px 20px 16px;gap:22px;border-radius:17px;border-color:var(--edge);
  background:linear-gradient(125deg,color-mix(in srgb,var(--tone) 3%,var(--surface)),var(--surface) 68%);
  box-shadow:inset 0 1px 0 color-mix(in srgb,white 7%,transparent),0 2px 5px color-mix(in srgb,var(--shade),transparent 60%)}
.card:hover{background-color:var(--surface)}
.card .row{gap:13px}
.kind-icon{position:relative;flex:none;display:grid;place-items:center;width:44px;height:44px;border-radius:14px;color:var(--tone);
  background:linear-gradient(145deg,color-mix(in srgb,var(--tone) 7%,var(--surface)),color-mix(in srgb,var(--tone) 21%,var(--surface)));
  box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--tone) 16%,transparent),inset 0 2px 2px color-mix(in srgb,white 18%,transparent);
  transition:scale calc(.14s * var(--anim-scale)) var(--spring),box-shadow var(--t-base)}
.kind-icon .glyph{width:23px;height:23px}
html[data-motion=full] .card:hover .kind-icon{scale:1.09;box-shadow:0 0 18px color-mix(in srgb,var(--tone) 22%,transparent)}
.info{min-width:0;flex:1}
.card .name{display:block;max-width:100%;font-size:16px;font-weight:600;border:0;background:none;color:var(--text);padding:0;text-align:left;scale:1!important}
.card .meta{font-size:12px;margin-top:3px;color:var(--dim)}
.card .more{display:grid;place-items:center;width:28px;height:28px;padding:0;align-self:start;flex:none}
.more .glyph{width:19px;height:19px}
.status{font-size:12px;color:var(--dim);gap:9px;margin-left:4px;white-space:nowrap}
.status.running{color:var(--success-text)}.status.failed,.status.crashed{color:var(--danger-text)}
.status .dot{width:7px;height:7px}
.status .dot:not([class*=running],[class*=failed],[class*=crashed],[class*=starting],[class*=stopping]){background:transparent;border:1.5px solid var(--muted)}
.acts{margin-left:auto;gap:7px}
.acts button{border:0;padding:6px 12px;gap:6px;font-size:13px;border-radius:9px;font-weight:500;background:var(--wash);color:var(--sea)}
.acts button.danger{background:color-mix(in srgb,var(--red) 9%,transparent);color:var(--danger-text)}
.acts button:hover{box-shadow:0 0 0 1px currentColor}
.acts .glyph{width:14px;height:14px}
#grid[data-layout=list]{gap:8px}
#grid[data-layout=list] .card{flex-direction:row;align-items:center;justify-content:space-between;padding:12px 20px;border-radius:13px}
#grid[data-layout=list] .row:first-child{flex:1}
#grid[data-layout=list] .row:last-child{width:270px}
#grid[data-layout=list] .kind-icon{width:36px;height:36px;border-radius:11px}
#grid[data-layout=list] .card:hover{translate:none;scale:1}
#settings,#drawer{width:min(780px,96vw);box-shadow:var(--shadow);visibility:hidden;transition:transform var(--t-settings) var(--ease-emph),visibility 0s var(--t-settings)}
#settings.on,#drawer.on{visibility:visible;transition-delay:0s}
#settings{top:50%;left:50%;height:min(630px,92vh);bottom:auto;border:1px solid var(--line);border-radius:10px;overflow:hidden;transform:translate(-50%,-48%);opacity:0;transition:opacity var(--t-base),transform var(--t-base),visibility 0s var(--t-base);background:var(--bg)}
#settings.on{transform:translate(-50%,-50%);opacity:1}
.dhead{padding:17px 22px}
.dhead .name,.mbox h3{font-size:17px;font-weight:600}
.snav{padding:18px 12px;gap:5px;background:color-mix(in srgb,var(--bg) 52%,var(--panel))}
.snav button{padding:10px 16px;font-size:14px;border-radius:7px}
.snav button.on{color:var(--sea);background:var(--wash);font-weight:600}
.sbody,.mbox{padding:24px}
.mbox{border-radius:18px;box-shadow:var(--shadow)}
.mrow{grid-template-columns:92px minmax(0,1fr)}
.mrow input,.icon-editor>input,#hotkeyInput,select.choice{padding:8px 10px;border-radius:7px;min-width:0;font-size:13px}
select.choice{
  display:block;width:100%;color:var(--text);background:var(--paper);border:1px solid var(--border);
  cursor:pointer;font:13px/1.5 var(--sans);transition:background var(--t-fast),border-color var(--t-fast)
}
select.choice:disabled{cursor:default;color:var(--muted);border-color:var(--line)}
select.choice:enabled:hover{background:var(--theme-hover);border-color:color-mix(in srgb,var(--border) 70%,var(--quiet))}
select.choice:focus-visible{outline:1px solid var(--marker);outline-offset:1px}
@supports (appearance:base-select) {
  select.choice,select.choice::picker(select){appearance:base-select}
  select.choice{display:flex;align-items:center;gap:10px;min-height:38px;padding:8px 14px 8px 11px}
  select.choice:open{border-color:var(--marker);background:var(--paper)}
  select.choice::picker-icon{
    content:"";width:7px;height:7px;flex:none;border:solid var(--quiet);border-width:0 1.5px 1.5px 0;
    transform:translateY(-2px) rotate(45deg);transition:transform var(--t-fast)
  }
  select.choice:open::picker-icon{border-color:var(--sea);transform:translateY(2px) rotate(225deg)}
  select.choice>button{display:contents;color:inherit;font:inherit}
  select.choice selectedcontent,select.choice option{
    display:flex;align-items:center;min-width:0;gap:10px;font:13px/1.5 var(--sans);text-align:left
  }
  select.choice selectedcontent,.choice-text{flex:1;min-width:0}
  select.choice .glyph{color:var(--icon)}
  .choice-text>*{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .choice-text small{margin-top:2px;font:11.5px/1.45 var(--mono);color:var(--muted)}
  select.choice selectedcontent small{display:none}
  select.choice::picker(select){
    box-sizing:border-box;width:anchor-size(width);max-width:calc(100vw - 24px);max-height:min(310px,48vh);
    margin-block:5px;padding:5px;overflow:auto;overscroll-behavior:contain;
    border:1px solid var(--border);border-radius:9px;background:var(--paper);
    color:var(--text);box-shadow:0 10px 26px var(--shade),0 2px 6px var(--shade)
  }
  select.choice option{padding:8px 10px;border-radius:5px;cursor:pointer}
  select.choice option+option{margin-top:2px}
  select.choice option:checked{color:var(--sea);background:var(--wash)}
  select.choice option:checked .glyph{color:inherit}
  select.choice option:hover{background:var(--highlight)}
  select.choice option:focus-visible:not(:checked){outline:1px solid var(--marker);outline-offset:-1px}
  select.choice option:focus-visible:checked{outline:none}
  select.choice option::checkmark{
    content:"";order:1;width:5px;height:10px;margin:0 4px 2px;flex:none;
    transform:rotate(45deg);border:solid var(--sea);border-width:0 1.6px 1.6px 0
  }
  select.choice option[value=""] small{font-family:var(--sans)}
}
#modal.on{background:var(--scrim)}
.mfoot .primary{color:var(--ink);background:var(--cta);border-color:transparent;padding:7px 20px}
.pane h4{font-size:14px;font-weight:600;color:var(--text)}
.opt,.ditem{border-radius:8px;padding:11px 13px}
.opt:has(:checked){background:var(--wash);border-color:color-mix(in srgb,var(--sea) 34%,var(--line))}
@media(forced-colors:none){
  :is(.opt,.settings-icons) input:is([type=radio],[type=checkbox]){
    appearance:none;display:grid;place-items:center;width:15px;height:15px;padding:0;border-radius:4px;
    background:var(--paper);border:1px solid var(--subtle);cursor:inherit
  }
  .opt input[type=radio]{border-radius:50%}
  :is(.opt,.settings-icons) input:checked{border-color:var(--sea)}
  .opt input[type=radio]:checked::before{content:"";border-radius:50%;width:7px;height:7px;background:var(--sea)}
  :is(.opt,.settings-icons) input[type=checkbox]:checked{background:var(--sea)}
  :is(.opt,.settings-icons) input[type=checkbox]:checked::before{content:"";width:4px;height:8px;transform:translateY(-1px) rotate(45deg);border:solid var(--ink);border-width:0 1.6px 1.6px 0}
  :is(.opt,.settings-icons) input:disabled{opacity:.5;cursor:default}
}
.opt .txt b,.ditem,.ditem .mv{font-size:13px}
.opt .txt span,.hint,.icon-editor small{font-size:12px;color:var(--dim)}
.hint{margin:6px 0 12px}
.ditem.off{opacity:1;color:var(--muted);border-color:transparent}
.ditem .mv{padding:6px}
.binding{min-width:78px;min-height:32px;padding:3px 6px;color:var(--sea);border-color:var(--line)}
.binding img{width:24px;height:24px;margin:auto}
.icon-editor{display:grid;grid-template-columns:92px minmax(0,1fr);gap:12px 10px;align-items:center;margin-top:17px;padding-top:17px;border-top:1px solid var(--line);font-size:12px;color:var(--dim)}
.icon-controls,.icon-editor small{grid-column:1/-1;flex-wrap:wrap}
.icon-controls label{cursor:pointer;gap:4px}
.presets{grid-column:1/-1;display:flex;gap:6px;flex-wrap:wrap}
.presets button{display:grid;place-items:center;width:38px;height:36px;border-color:var(--line);border-radius:9px;padding:0}
.presets button[aria-pressed=true]{color:var(--sea);background:var(--wash);border-color:var(--sea)}
.presets .glyph{width:19px;height:19px}
.preview{display:grid;place-items:center;width:46px;height:46px;border-radius:11px;background:var(--wash);margin-right:4px}
/* The icon editor also appears in the project form. Scope these controls to settings. */
#settings,.mbox:has(>.settings-icons){
  --control-border:color-mix(in srgb,var(--border) 70%,var(--quiet));
  --picked-border:color-mix(in srgb,var(--sea) 34%,var(--line));
  --control-height:38px
}
#settings .dhead{padding:14px 20px}
#settings .snav button,#settings #checkBtn,#settings #closeSettingsBtn{
  display:flex;align-items:center;gap:10px;min-height:var(--control-height);white-space:nowrap
}
#settings .snav button{padding:9px 13px;font:13px/1.5 var(--sans)}
#settings .snav .on{font-weight:550}
#settings .snav button:not(.on) .glyph{color:var(--icon)}
#settings #closeSettingsBtn{
  width:32px;min-height:32px;justify-content:center;padding:0;border:1px solid transparent;border-radius:7px
}
#settings #closeSettingsBtn:hover{background:var(--highlight);border-color:var(--border)}
#settings .pane h4{display:flex;align-items:center;gap:9px;letter-spacing:0}
#settings .badge{
  font:11px/18px var(--sans);font-variant-numeric:tabular-nums;padding:0 7px;
  border-radius:5px;background:var(--paper);border-color:var(--line);color:var(--muted)
}
#settings .badge.on,#settings #animBadge{background:var(--wash);color:var(--sea);border-color:var(--badge-border)}
#settings .views{
  display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:4px;
  background:var(--paper);border:1px solid var(--border);border-radius:8px
}
#settings .views button{justify-content:center;gap:8px;height:32px;padding:0}
#settings .views button[aria-pressed=true]{box-shadow:inset 0 0 0 1px var(--picked-border);font-weight:500}
#settings .opt{
  padding:10px 12px;background:var(--paper);border-color:var(--line);border-radius:7px;gap:10px;
  transition:background var(--t-fast),border-color var(--t-fast)
}
#settings .opt:has(:checked){background:var(--wash);border-color:var(--picked-border)}
#settings .opt:has(:checked) b{color:var(--sea)}
#settings .opt:has(:disabled){cursor:default;color:var(--muted)}
#settings .opt:has(:enabled):hover{border-color:var(--control-border)}
#settings .opt:not(:has(:checked,:disabled)):hover{background:var(--highlight)}
#settings .opt .txt{gap:3px;min-width:0}
#settings .hint,#settings .opt .txt span{line-height:1.6;overflow-wrap:anywhere}
#settings .hotkey-row{display:flex;gap:8px}
#settings #hotkeyInput{flex:1;font-family:var(--mono)}
#settings :where(#hotkeyInput,#checkBtn,#hotkeyApply,.ditem button),
.mbox:has(>.settings-icons) :where(#shortName,button){
  height:var(--control-height);padding:0 12px;min-width:0;font-size:13px;color:var(--text);
  background:var(--paper);border:1px solid var(--border);border-radius:7px;
  transition:background var(--t-fast),border-color var(--t-fast),color var(--t-fast)
}
#settings button:is(#checkBtn,#hotkeyApply,.binding,.mv),
.mbox:has(>.settings-icons) button{white-space:nowrap}
#settings :where(#hotkeyInput,#checkBtn,#hotkeyApply,.ditem button):enabled:hover,
.mbox:has(>.settings-icons) :where(#shortName,button):enabled:hover{
  background:var(--highlight);border-color:var(--control-border)
}
#settings #hotkeyApply,.mbox:has(>.settings-icons) button.primary,
.mbox:has(>.settings-icons) button[aria-pressed=true]{
  background:var(--wash);border-color:var(--picked-border);color:var(--sea);font-weight:550
}
#settings #hotkeyApply,.mbox:has(>.settings-icons) .mfoot button{padding-inline:19px}
#settings :is(button,input):focus-visible,.mbox:has(>.settings-icons) :is(button,input):focus-visible{
  outline:1px solid var(--marker);outline-offset:2px
}
#settings #hotkeyInput:focus,.mbox:has(>.settings-icons) #shortName:focus{
  border-color:var(--marker);outline:none;box-shadow:0 0 0 2px var(--wash)
}
#settings #animRange{height:20px;margin:0;border:0;border-radius:4px;padding:0;background:none;cursor:pointer}
#settings #animRange::-webkit-slider-runnable-track{
  height:4px;border-radius:2px;background:linear-gradient(to right,var(--marker) var(--filled),var(--border) var(--filled))
}
#settings #animRange::-webkit-slider-thumb{
  margin-top:-5px;background:var(--sea);box-shadow:0 0 0 3px var(--bg);transition:box-shadow var(--t-fast)
}
#settings #animRange:hover::-webkit-slider-thumb{box-shadow:0 0 0 4px var(--wash)}
#settings .ditem{gap:6px;padding:7px 9px;border-radius:7px}
#settings .ditem .idx{width:19px;text-align:center}
#settings .ditem .nm{margin-inline:2px 5px}
#settings .ditem button{height:32px;flex:none;padding:0 9px;font-size:12px}
#settings .ditem button.binding{min-width:76px}
#settings .ditem button.mv{width:30px;display:grid;place-items:center;padding:0;color:var(--muted)}
#settings .ditem button.mv:enabled:hover{color:var(--sea)}
#settings .ditem .shift-up::after,#settings .ditem .shift-down::after{
  content:"";width:7px;height:7px;border:solid currentColor;border-width:0 1.5px 1.5px 0;
  transform:translateY(-2px) rotate(45deg)
}
#settings .ditem .shift-up::after{transform:translateY(2px) rotate(225deg)}
#settings .ditem button.membership{width:50px}
#settings .ditem:not(.off) button.membership:hover{background:var(--danger-soft);border-color:transparent;color:var(--danger-text)}
#settings .ditem.off button.membership:enabled{background:var(--wash);color:var(--sea);border-color:var(--picked-border)}
#settings .verbar-main{flex-wrap:wrap}
#settings .verbar-main .link{white-space:nowrap}
.mbox:has(>.settings-icons){background:var(--bg);border-radius:10px}
.mbox:has(>.settings-icons) h3{overflow-wrap:anywhere}
.settings-icons .presets{display:grid;grid-template-columns:repeat(8,1fr)}
.mbox .settings-icons .presets button{width:100%;padding:0}
.settings-icons .preview{border-radius:7px;border:1px solid var(--badge-border)}
.settings-icons .icon-controls label{gap:7px;padding:0 4px}
.settings-icons .icon-controls input[type=checkbox]{margin:0}
.mbox:has(>.settings-icons) .presets button[aria-pressed=true]{border-color:var(--marker);color:var(--sea)}
#settings #hotkeyApply:hover,.mbox:has(>.settings-icons) button.primary:hover{border-color:var(--marker);background:var(--badge-border);color:var(--sea)}
@media(max-width:760px){
  #settings .snav{flex:none;gap:4px}
  #settings .snav button{justify-content:center;flex:1;padding:6px 8px;gap:6px}
  #settings .ditem{gap:4px;padding:6px 4px}
}
@media(max-width:540px){
  #settings .snav button .glyph,#settings .ditem .idx{display:none}
  #settings .snav button{padding-inline:4px}
  #settings .ditem button.binding{min-width:60px;padding-inline:4px}
  #settings .ditem button.membership{width:40px}
  #settings .verbar{flex-wrap:wrap}
  #settings .verbar-main{min-width:136px}
  .settings-icons .presets{grid-template-columns:repeat(4,1fr)}
  .settings-icons{grid-template-columns:1fr;gap:8px}
}
@media(max-width:760px){
 .hubname,.divider,#dockHint{display:none}
 .toolbar{flex-wrap:wrap;gap:10px}#filters{order:3;flex-basis:100%;justify-content:space-between}
 .search{flex:1}#filters button{padding:7px 10px}#host{display:none}
 .snav{width:auto;flex-direction:row;overflow:auto;padding:10px}.snav button{white-space:nowrap;padding:8px}
 .swrap{flex-direction:column}.sbody,.mbox{padding:15px}
 #grid[data-layout=list] .row:last-child{width:auto}
 #grid[data-layout=list] .status{display:none}
 .ditem{gap:3px;padding:6px}.ditem .mv{padding:4px}
}
@media(max-width:510px){#titlebar{gap:2px;padding:0 12px}.brand{font-size:15px}#titlebar>button{padding:5px}.workspace{padding:0 14px 20px}#grid[data-layout=list] .kind-icon{display:none}#grid[data-layout=list] .acts .glyph{display:none}#grid[data-layout=list] .acts button{padding:5px}#grid[data-layout=list] .card{gap:6px;padding:10px}}

/* Project rail */
[data-layout=split] .catalog{background:var(--rail);border-right:1px solid var(--line)}
[data-layout=split] .toolbar{display:block;padding:18px 16px 10px}
[data-layout=split] .search{width:100%}
[data-layout=split] #filters{margin-top:12px;justify-content:space-between}
[data-layout=split] #filters button{flex:1;padding:0 6px;height:27px}
#grid[data-layout=split]{display:flex;flex-direction:column;margin:0;gap:0;padding:0 10px 12px}
#grid[data-layout=split] .card{
  flex:none;flex-direction:row;align-items:center;gap:12px;border:none;background:none;
  box-shadow:none;scale:none;translate:none;padding:0 15px;border-radius:5px;
  height:clamp(39px,calc((100vh - 210px) / 12),57px);color:var(--label)
}
#grid[data-layout=split] .card::before{display:none}
#grid[data-layout=split] .card:hover{background:var(--highlight)}
#grid[data-layout=split] .current{background:var(--selected);color:var(--bright)}
#grid[data-layout=split] .current::after{content:"";position:absolute;left:0;top:22%;width:3px;height:56%;background:var(--marker);border-radius:3px}
#grid[data-layout=split] .card[data-disabled=true]{color:var(--subtle)}
[data-layout=split] .card .row:first-child{flex:1;gap:12px}
[data-layout=split] .card .kind-icon{width:16px;height:16px;background:none;box-shadow:none;color:var(--icon);scale:none}
[data-layout=split] .card .kind-icon .glyph{width:16px;height:16px}
[data-layout=split] .current .kind-icon{color:var(--badge-ink)}
[data-layout=split] .card .info{min-width:0}
[data-layout=split] .card .name{font-size:14px;color:inherit;font-weight:400;width:100%}
[data-layout=split] .card .meta,[data-layout=split] .card .acts,[data-layout=split] .card .status span+span{display:none}
[data-layout=split] .card .status{margin:0}
[data-layout=split] .card .dot{border:none!important;background:var(--idle)}
[data-layout=split] .card .dot.running{background:var(--green)}
[data-layout=split] .card .dot:is(.crashed,.failed){background:var(--red)}
[data-layout=split] .card .dot:is(.starting,.stopping){background:var(--amber)}
[data-layout=split] .card:is([data-kind=launch],[data-kind=page]) .dot{visibility:hidden}
[data-layout=split] .port{display:block;max-width:32%;font:12px var(--mono);color:var(--subtle);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
[data-layout=split] .current .port{color:var(--badge-ink)}
[data-layout=split] .card .more{position:absolute;right:5px;top:50%;transform:translateY(-50%);opacity:0;align-self:auto}
[data-layout=split] .card:is(:hover,:focus-within) .more{opacity:1}
[data-layout=split] .card:is(:hover,:focus-within) .status{visibility:hidden}
#noSelection{align-self:center;flex:1}
#dhead{padding:clamp(20px,4vh,42px) clamp(22px,3vw,50px) clamp(24px,4vh,46px);flex:none}
.project-head{gap:12px;flex-wrap:wrap}
.terminal-mark{display:grid;place-items:center;color:var(--badge-ink);background:var(--badge-fill);border:1px solid var(--badge-border);width:43px;height:43px;border-radius:9px}
.terminal-mark .glyph{width:25px;height:25px}
.project-head h1{font:600 25px/1.3 var(--sans);margin:0;letter-spacing:-.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.project-head .status{margin:0;gap:6px}
.project-head .acts{flex-wrap:wrap;align-items:center;gap:8px}
.project-head button{justify-content:center;height:35px;padding:0 13px;color:var(--text);font:500 13px var(--sans);background:var(--card);border:1px solid var(--line2);border-radius:5px}
.project-head .primary,.project-head .primary:hover,.mfoot .primary:hover{background:var(--accent);color:var(--ink);border-color:transparent}
.project-head .primary:hover{filter:brightness(1.06)}
.project-head button.danger{color:var(--text);background:var(--card);border-color:var(--line2)}
.project-head button.danger:hover{color:var(--danger-text)}
.project-head .ghost,.detail-tabs [data-act]{color:var(--dim);border:0;background:none;width:30px;height:30px;padding:0;justify-content:center}
.project-head .ghost .glyph{width:18px;height:18px}
.specs{margin-top:clamp(22px,4vh,42px);gap:clamp(28px,4.8vw,88px)}
.specs>div{min-width:0;display:grid;gap:7px}
.specs>div:not(:nth-child(2)){flex:none}
.specs small{color:var(--dim);font-size:12px}
.specs span{font:13px var(--mono);color:var(--number);white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
#drawer{background:var(--bg);overflow:auto}
.detail-tabs{height:46px;gap:6px;padding:0 clamp(20px,2.7vw,42px);flex:none;border-block:1px solid var(--line);background:var(--tab)}
.detail-tabs [data-detail]{height:100%;padding:2px 0 0;border:0;border-radius:0;border-bottom:2px solid transparent;font-size:13px;color:var(--muted);margin-right:18px}
.detail-tabs [data-detail]:hover{background:none;color:var(--text)}
.detail-tabs [aria-pressed=true]{color:var(--text);border-color:var(--accent);font-weight:500}
.detail-tabs [data-act]:hover{background:var(--highlight);color:var(--text)}
.detail-tabs [data-act=clear]:hover{color:var(--danger-text)}
#drawer:is([data-kind=launch],[data-tab=info]) .detail-tabs :is([data-act=logfile],[data-act=clear]){display:none}
#log,#dside{flex:1;min-height:120px;padding:20px clamp(20px,2.7vw,42px);border:0;border-radius:0;background:var(--console)}
#log{font:13px/clamp(25px,3.65vh,38px) var(--mono);color:var(--line-text);outline-offset:-2px;tab-size:4}
#log:empty::before{content:"暂无日志";color:var(--dim);font:13px var(--sans)}
#log .ln{display:grid;grid-template-columns:auto 40px minmax(0,1fr);gap:15px;overflow-wrap:anywhere}
#log .ts{color:var(--log-time);margin:0}
#log .level{color:var(--log-out);user-select:none}
#log .sys{color:var(--line-text);font-style:normal}
#log .level.sys{color:var(--iris)}
#log .level.err{color:var(--danger-text)}#log .level.warn{color:var(--warning-text)}
#dside h4{font-size:14px;color:var(--text)}
#dside .field{display:grid;grid-template-columns:minmax(92px,22%) minmax(0,1fr);align-items:center;gap:14px;border-bottom:1px solid var(--line);padding:8px 0;overflow-wrap:anywhere}
#dside .value{white-space:pre-wrap;font:13px/1.65 var(--mono)}
#dside .field label{font-size:13px}#dside input[type=checkbox]{width:auto;justify-self:start}
@media(min-width:811px){
 [data-layout=split] .workspace{display:grid;grid-template-columns:clamp(300px,28vw,420px) minmax(0,1fr)}
 [data-layout=split] #drawer{display:none;position:static;width:auto;transition:none;transform:none;box-shadow:none;min-height:0;border:none;z-index:auto}
 [data-layout=split] #drawer.on{display:flex}
}
@media(min-width:811px) and (max-width:1040px){
 [data-layout=split] .workspace{grid-template-columns:269px minmax(0,1fr)}
 .project-head{gap:9px}.project-head h1{font-size:22px}
 .terminal-mark{width:36px;height:36px}.terminal-mark .glyph{width:21px;height:21px}
 .project-head button:not(.ghost){height:32px;font-size:12px;padding:0 8px;gap:5px}
 .specs{gap:25px}#log{font-size:12px}#log .ln{gap:9px}
}
@media(max-height:650px){
 #titlebar{height:49px}
 [data-layout=split] .toolbar{padding:10px 12px 6px}
 [data-layout=split] #filters{margin-top:8px}
 #grid[data-layout=split] .card{height:35px}
 #dhead{padding-block:18px}.specs{margin-top:17px}#log{padding-top:12px}
}
@media(max-width:810px){
 #titlebar{padding:0 12px;gap:6px}#titlebar .hubname,#titlebar .divider{display:none}
 #grid[data-layout=split] .card{height:45px}
 #footer{font-size:10px;padding:0 9px;gap:6px}
 #dockHint,#footer .divider{display:none}
 .project-head .acts{gap:4px}
 .project-head button:not(.ghost){font-size:12px;height:31px;padding:0 8px}
 .specs{flex-wrap:wrap;gap:15px 22px}.specs span{font-size:12px}
 #dhead{padding:18px 14px}
 #log,#dside{padding:14px}#log{font-size:11px}#log .ln{gap:7px;grid-template-columns:auto 30px minmax(0,1fr)}
 .detail-tabs{padding:0 10px;gap:3px}.detail-tabs [data-detail]{margin-right:8px;font-size:12px}
}
@media(max-width:510px){
 [data-layout=split] .workspace{padding:0}
 .brand{font-size:16px;gap:6px}.brand svg{width:23px}
 #titlebar .add-item{font-size:12px;padding:0 8px}
 #drawer{width:100%}.project-head h1{font-size:20px}
}
`;

export const DOCK_STYLE = `
#wrap{padding:14px;background:var(--bg)}
#dgrid .dcard{--tone:var(--sea);border-radius:8px}
#head .k,#dgrid .meta{font-family:var(--mono)}
#head{padding:0 5px 6px}#head .t{font-size:14px;font-weight:600;color:var(--text)}
#dgrid{padding:6px;gap:10px}
.dcard{border-radius:13px;padding:10px 14px;min-height:78px;gap:4px;justify-content:center}
.dcard .name{font-size:14px;font-weight:550;white-space:normal;overflow-wrap:anywhere;line-height:1.3}
.dcard .row{margin-right:14px}
.dcard .meta{padding:0 14px}
.dcard .more{right:5px;bottom:6px;font-size:16px}
.dcard .dock-image{width:34px;height:34px;margin:auto}
.dcard:has(img) .dot{position:absolute;top:15px;left:14px}
.dcard:has(img) .row{margin:0}
.dcard:has(img) .meta{text-align:center}
html:not([data-motion=full]) #wrap{animation:none}
`;
