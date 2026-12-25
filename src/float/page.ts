// The float window's page: one inline document, no network, no inline script. The viewer script
// is injected after load (see ../float.ts). Every visible change is a CSS transition here; the
// plugin only resizes the (transparent) window around it.

/** The marker that identifies Second Sight's one floating square among all windows (URL fragment and comment). */
export const MARKER = "second-sight-float-v1";
export const STALE_MS = 4000; // a vault that has not beaten for this long is dropped from the registry
export const GONE_MS = 6000; // no beat from anyone for this long: the page closes itself

export const SQ = 56; // the square
export const PW = 420; // the galaxy panel
export const NW = 820; // panel + note
export const PH = 520;
export const STRIP = 260; // the dimmed galaxy strip beside the note

const CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden;background:transparent;font:13px -apple-system,system-ui,sans-serif;color:#e8e8ea;user-select:none;-webkit-user-select:none}
button{font:inherit;color:inherit;cursor:pointer;border:0;background:none}
:root{--ease:cubic-bezier(.16,1,.3,1)}
#stage{position:absolute;right:0;overflow:hidden;
  top:calc(50% - ${SQ / 2}px);height:${SQ}px;width:${SQ}px;
  transition:width .2s var(--ease),height .2s var(--ease),top .2s var(--ease)}
body.pn #stage{top:0;height:100%;width:${PW}px}
body.nt #stage{top:0;height:100%;width:${NW}px}
body.sq #stage{transition-delay:.06s}
body.rz #stage{visibility:hidden;transition:none!important}
#sq{position:absolute;inset:0;background:#fff;border:1px solid rgba(0,0,0,.28);border-radius:12px;
  -webkit-app-region:no-drag;cursor:grab;transition:background-color .16s ease-out,border-color .16s ease-out}
body.pn #sq,body.nt #sq{background:rgba(255,255,255,0);border-color:rgba(255,255,255,0);-webkit-app-region:no-drag;pointer-events:none}
/* the whole square is one no-drag target: the page itself tells click from drag (see viewer.ts) */
#hit{position:absolute;inset:0;border-radius:11px;-webkit-app-region:no-drag;cursor:grab;touch-action:none;transition:background-color .12s,box-shadow .12s}
#hit:hover{background:rgba(0,0,0,.08);box-shadow:inset 0 0 0 1.5px rgba(0,0,0,.42)}
#hit:active{background:rgba(0,0,0,.16)}
body.dg #hit{cursor:grabbing}
body.pn #hit,body.nt #hit{display:none}
/* galaxy */
#gal{position:absolute;right:0;top:50%;margin-top:-${PH / 2}px;height:${PH}px;width:${PW}px;opacity:0;pointer-events:none;-webkit-app-region:no-drag;
  transform-origin:0 50%;transition:opacity .08s linear,transform .34s var(--ease)}
body.pn #gal{pointer-events:auto}
html[data-rdy] body.pn #gal{opacity:1;transition:opacity .16s ease-out .06s,transform .34s var(--ease)}
body.nt #gal{opacity:.5;pointer-events:none;transform:translateX(-${NW - PW}px) scale(${STRIP / PW});transition:opacity .34s ease-out,transform .34s var(--ease)}
/* the shade: white lines need something dark behind them over a bright page or photo. It takes the shape of what is
   drawn, so the rest of the panel stays clear: the drawing's own outline, blurred and darkened (SHADE below) */
#gal canvas{display:block;width:100%;height:100%;cursor:grab;
  filter:url(#shade)}
#gal canvas:active{cursor:grabbing}
html[data-rdy][data-view=list] body.pn #gal{opacity:0;pointer-events:none}
/* the vault picker: a HUD list over the empty panel */
#list{position:absolute;left:0;right:0;top:30px;bottom:0;display:none;flex-direction:column;opacity:0;pointer-events:none;-webkit-app-region:no-drag;
  font:11.5px ui-monospace,Menlo,monospace;transition:opacity .12s linear}
body.pn #list{display:flex}
html[data-view=list] body.pn #list{opacity:1;pointer-events:auto;transition:opacity .16s ease-out .06s}
#lh{flex:none;margin:6px 14px 8px;font-size:10px;letter-spacing:.16em;color:rgba(20,20,26,.7);text-shadow:0 0 6px rgba(255,255,255,.55)}
#li{flex:0 1 auto;min-height:0;overflow:auto;margin:0 10px 10px;border-radius:12px;background:rgba(12,13,17,.92);border:1px solid rgba(255,255,255,.16)}
.vi{display:flex;align-items:baseline;gap:12px;width:100%;padding:11px 14px;text-align:left;border-bottom:1px solid rgba(255,255,255,.08);color:#d8d8dc;
  transition:background-color .1s}
.vi:last-child{border-bottom:0}
.vi:hover,.vi:focus-visible{background:rgba(255,255,255,.07);outline:0}
.vi .vt{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:.04em;color:#f0f0f2}
.vi .vc{flex:none;color:#8b8b92;font-size:10.5px;letter-spacing:.06em}
.vi.last .vt::before{content:"\\25aa  ";color:#8b8b92}
#li .none{padding:14px;color:#8b8b92}
#tip{position:absolute;left:0;top:0;max-width:240px;padding:3px 8px;border-radius:6px;background:rgba(12,12,16,.88);color:#f0f0f2;
  font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;opacity:0;transition:opacity .12s}
#tip.on{opacity:1}
/* panel mode, row 1: the drag bar (nothing in it but close). Row 2: a no-drag strip with the vault chip and the search field.
   A frameless window's drag regions are unreliable around clickable controls, so nothing clickable shares a region with one:
   the bar is display:none outside panel mode, so a hidden bar never leaves a stale drag region over the square. */
@keyframes fi{from{opacity:0}to{opacity:1}}
#bar{position:absolute;left:0;right:0;top:0;height:26px;display:none;align-items:center;justify-content:flex-end;padding:0 6px;-webkit-app-region:drag;
  background:rgba(0,0,0,.004)} /* not quite clear, so a press on it never falls through to the app below */
body.pn #bar{display:flex;animation:fi .16s ease-out .06s both}
#row2{position:absolute;left:0;right:0;top:26px;height:34px;display:none;align-items:center;gap:8px;padding:0 10px;-webkit-app-region:no-drag}
html[data-view=gal] body.pn #row2{display:flex;animation:fi .16s ease-out .06s both}
#vn{flex:none;height:26px;max-width:150px;padding:0 9px;border-radius:6px;background:rgba(14,14,18,.62);color:#ececf0;font:10.5px ui-monospace,Menlo,monospace;
  letter-spacing:.08em;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;-webkit-app-region:no-drag;cursor:default}
#vn.pick{cursor:pointer}
#vn.pick:hover{background:rgba(14,14,18,.85)}
#vn.pick::after{content:" \\25be";opacity:.7}
#q{flex:1;min-width:0;height:26px;padding:0 10px;border-radius:6px;border:1px solid rgba(255,255,255,.14);outline:0;background:rgba(14,14,18,.72);color:#ececf0;
  font:11.5px ui-monospace,Menlo,monospace;letter-spacing:.02em;user-select:text;-webkit-user-select:text;-webkit-app-region:no-drag}
#q::placeholder{color:#8b8b92}
#q:focus{border-color:rgba(255,255,255,.34);background:rgba(14,14,18,.9)}
.xb{width:22px;height:22px;border-radius:6px;background:rgba(14,14,18,.62);color:#ececf0;font-size:15px;line-height:22px;-webkit-app-region:no-drag}
.xb:hover{background:rgba(14,14,18,.85)}
/* search results: the same HUD list as the picker */
#res{position:absolute;left:10px;right:10px;top:64px;max-height:380px;overflow:auto;display:none;border-radius:12px;background:rgba(12,13,17,.94);border:1px solid rgba(255,255,255,.16);
  font:11.5px ui-monospace,Menlo,monospace;-webkit-app-region:no-drag}
#res.on{display:block}
#res .rh{padding:9px 14px 5px;font-size:10px;letter-spacing:.16em;color:#8b8b92}
#res .rn{padding:8px 14px 10px;color:#8b8b92;font-size:10.5px}
.ri{display:block;width:100%;padding:8px 14px;text-align:left;border-bottom:1px solid rgba(255,255,255,.07);color:#d8d8dc}
.ri:last-child{border-bottom:0}
.ri.sel,.ri:hover{background:rgba(255,255,255,.08)}
.ri .rt{display:flex;align-items:baseline;gap:10px;white-space:nowrap}
.ri .rn1{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;color:#f0f0f2;letter-spacing:.02em}
.ri .rf{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;color:#8b8b92;font-size:10.5px;text-align:right}
.ri .rs{margin-top:3px;color:#9a9aa2;font-size:10.5px;line-height:1.45;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}
.ri b{color:#f4f4f6;font-weight:700}
/* the dimmed galaxy strip: click = back */
#strip{position:absolute;left:0;top:0;bottom:0;width:${STRIP}px;display:none;cursor:pointer;-webkit-app-region:no-drag}
body.nt #strip{display:block}
/* note */
#note{position:absolute;top:0;bottom:0;left:calc(100% - ${NW - STRIP}px);right:0;display:flex;flex-direction:column;background:#111214;
  border:1px solid rgba(255,255,255,.16);border-radius:12px;overflow:hidden;opacity:0;pointer-events:none;transform:translateX(28px);
  transition:opacity .12s linear,transform .12s linear}
body.nt #note{opacity:1;pointer-events:auto;transform:none;transition:opacity .28s ease-out .08s,transform .34s var(--ease)}
#nbar{height:42px;flex:none;display:flex;align-items:center;gap:8px;padding:0 8px;border-bottom:1px solid rgba(255,255,255,.1);-webkit-app-region:no-drag}
#nbar button{-webkit-app-region:no-drag}
#nbar #ntitle,#nbar #nstat{-webkit-app-region:drag}
#back{width:28px;height:28px;border-radius:6px;background:#222427;font-size:15px}
#back:hover,#obs:hover{background:#2c2f33}
#ntitle{flex:1;min-width:0;font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#obs,#edit{height:28px;padding:0 10px;border-radius:6px;background:#222427;font-size:12px;white-space:nowrap}
#edit:hover{background:#2c2f33}
#edit.on{background:#3b3f6b}
#nstat{flex:none;font-size:11px;color:#8b8b92;white-space:nowrap}
#nstat.err{color:#e8a36b}
#nconf{display:none;flex:none;flex-wrap:wrap;align-items:center;gap:10px;padding:7px 14px;background:#3a2c14;color:#f0cf9a;font-size:12px;border-bottom:1px solid rgba(255,200,120,.25)}
#note.conf #nconf{display:flex}
#nconf button{padding:3px 10px;border-radius:5px;background:#5a4420;color:#fff2da;font-size:12px}
#nconf button:hover{background:#6c5126}
#ned{display:none;flex:1;min-height:0;width:100%;resize:none;border:0;outline:0;border-radius:0;padding:16px 20px 28px;background:#0b0c0e;color:#d6d6da;
  font:12.5px/1.6 ui-monospace,Menlo,monospace;user-select:text;-webkit-user-select:text;-webkit-app-region:no-drag;tab-size:2;white-space:pre-wrap;overflow:auto}
#ned::selection{background:rgba(120,140,255,.35)}
#note.ed #nbody{display:none}
#note.ed #ned{display:block}
#nbar .xb{background:#222427;width:28px;height:28px;line-height:28px}
#nbody{flex:1;overflow:auto;padding:16px 20px 28px;user-select:text;-webkit-user-select:text;line-height:1.6;font-size:13.5px;color:#d6d6da;-webkit-app-region:no-drag}
#nbody h1,#nbody h2,#nbody h3,#nbody h4,#nbody h5,#nbody h6{color:#f4f4f6;line-height:1.25;margin:1.1em 0 .45em}
#nbody h1{font-size:1.6em}#nbody h2{font-size:1.35em}#nbody h3{font-size:1.15em}#nbody h4,#nbody h5,#nbody h6{font-size:1em}
#nbody>:first-child{margin-top:0}
#nbody p,#nbody ul,#nbody ol,#nbody blockquote,#nbody pre,#nbody table{margin:0 0 .8em}
#nbody ul,#nbody ol{padding-left:1.4em}
#nbody a,#nbody .internal-link{color:#b9c2ff;text-decoration:none;border-bottom:1px solid rgba(185,194,255,.35);cursor:pointer}
#nbody code{font:12px ui-monospace,Menlo,monospace;background:#1d1f23;padding:1px 5px;border-radius:4px}
#nbody pre{background:#1a1c20;padding:10px 12px;border-radius:8px;overflow:auto}
#nbody pre code{background:none;padding:0}
#nbody blockquote{border-left:2px solid rgba(255,255,255,.22);padding-left:12px;color:#a9a9b0}
#nbody hr{border:0;border-top:1px solid rgba(255,255,255,.14);margin:1.2em 0}
#nbody table{border-collapse:collapse}
#nbody th,#nbody td{border:1px solid rgba(255,255,255,.14);padding:4px 8px}
#nbody .tag{color:#9aa0b8}
#nbody mark{background:rgba(255,214,102,.25);color:inherit}
#nbody .empty{color:#8b8b92}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;

// Fine lines cover little of what is behind them, so the blurred outline is strengthened, and the lines a little too.
const SHADE =
  `<svg width=0 height=0 style="position:absolute" aria-hidden=true><filter id=shade x=0 y=0 width=1 height=1 color-interpolation-filters=sRGB>` +
  `<feGaussianBlur in=SourceAlpha stdDeviation=10 result=b /><feColorMatrix in=b values="0 0 0 0 .02 0 0 0 0 .024 0 0 0 0 .035 0 0 0 1 0" />` +
  `<feComponentTransfer><feFuncA type=linear slope=7 intercept=-.09 /></feComponentTransfer>` + // the faintest rings get none
  `<feComponentTransfer result=d><feFuncA type=linear slope=.86 /></feComponentTransfer>` +
  `<feComponentTransfer in=SourceGraphic result=l><feFuncA type=linear slope=1.15 /></feComponentTransfer>` +
  `<feMerge><feMergeNode in=d /><feMergeNode in=l /></feMerge></filter></svg>`;

export const PAGE_HTML =
  `<!doctype html><!--${MARKER}--><meta charset=utf-8>` +
  `<meta http-equiv="Content-Security-Policy" content="connect-src 'none'; img-src data:; frame-src 'none'; object-src 'none'; form-action 'none'">` +
  `<style>${CSS}</style><body class=sq>` +
  SHADE +
  `<div id=stage>` +
  `<div id=sq><div id=hit></div></div>` +
  `<div id=gal><div id=tip></div></div>` +
  `<div id=list><div id=lh>VAULTS OPEN IN OBSIDIAN</div><div id=li></div></div>` +
  `<div id=bar><button class=xb id=x title=Close>\u00d7</button></div>` +
  `<div id=row2><button id=vn title="Choose a vault"></button><input id=q type=text placeholder="Search notes" spellcheck=false autocomplete=off autocapitalize=off></div>` +
  `<div id=res></div>` +
  `<div id=strip title="Back to the galaxy"></div>` +
  `<div id=note><div id=nbar><button id=back title=Back>\u2190</button><div id=ntitle></div>` +
  `<span id=nstat></span><button id=edit title="Edit this note">\u270e Edit</button>` +
  `<button id=obs>Open in Obsidian</button><button class=xb id=x2 title=Close>\u00d7</button></div>` +
  `<div id=nconf><span id=nwhy></span><button id=reload></button><button id=copy>Copy my text</button><button id=drop>Leave, don\u2019t save</button></div>` +
  `<div id=nbody></div><textarea id=ned spellcheck=false autocomplete=off autocapitalize=off></textarea></div>` +
  `</div>`;
