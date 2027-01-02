/** Host style tokens first, Claude's documented values as the fallback for hosts that send none. */
export const closeoutStyle = `
:root{color-scheme:light dark}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;background:transparent}
.card{
  --bg:var(--color-background-primary,light-dark(#fff,#30302e));
  --soft:var(--color-background-secondary,light-dark(#f5f4ed,#262624));
  --text:var(--color-text-primary,light-dark(#141413,#faf9f5));
  --muted:var(--color-text-secondary,light-dark(#3d3d3a,#c2c0b6));
  --faint:light-dark(#65645e,#a8a69d);
  --line:var(--color-border-tertiary,light-dark(#1f1e1d26,#dedcd126));
  --edge:var(--color-border-secondary,light-dark(#1f1e1d4d,#dedcd14d));
  --strong:var(--color-background-inverse,light-dark(#141413,#faf9f5));
  --on-strong:var(--color-text-inverse,light-dark(#fff,#141413));
  --good:var(--color-text-success,light-dark(#265b19,#7ab948));--good-bg:var(--color-background-success,light-dark(#e9f1dc,#1b4614));
  --bad:var(--color-text-danger,light-dark(#7f2c28,#ee8884));--bad-bg:var(--color-background-danger,light-dark(#f7ecec,#602a28));
  --warn:var(--color-text-warning,light-dark(#5a4815,#d1a041));--warn-bg:var(--color-background-warning,light-dark(#f6eedf,#483a0f));
  --info:var(--color-text-info,light-dark(#3266ad,#80aadd));--info-bg:var(--color-background-info,light-dark(#d6e4f6,#253e5f));
  --wrong:light-dark(#b4402b,#ec8571);--partial:light-dark(#8a6114,#dfab4c);--right:light-dark(#40725a,#7fc4a2);
  container:card/inline-size;position:relative;display:grid;max-width:680px;grid-template-columns:minmax(0,1fr);background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:12px;
  font:14px/1.5 var(--font-sans,"Anthropic Sans",system-ui,sans-serif);overflow:hidden}
.loading{padding:20px!important;color:var(--muted)}
.in{padding:20px;display:grid;gap:20px;grid-template-columns:minmax(0,1fr)}
.foot{padding:0 20px 20px;display:grid;gap:12px}
.tail{padding:0 20px 20px}
.card h2,.card h3,.card h4,.card p,.card ul,.card ol{margin:0;padding:0}
.card h2{font-size:20px;line-height:1.3;font-weight:600;text-wrap:balance;overflow-wrap:anywhere}
.card h3{font-size:14px;line-height:1.4;font-weight:600;margin-bottom:6px}
.card h4{font-size:13px;line-height:1.4;font-weight:400;color:var(--muted)}
.card p,.card li,.card td{overflow-wrap:anywhere}
/* The result goes above the title where both do not fit side by side. */
.head{display:flex;flex-wrap:wrap-reverse;justify-content:space-between;align-items:flex-end;gap:8px 16px}
.head>div{flex:1 1 190px;min-width:0;display:grid;gap:4px}
.badge{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;font-weight:600;font-size:13px;line-height:1;padding:6px 10px 6px 8px;border-radius:99px}
.badge.good{color:light-dark(#265b19,#a3d67a);background:var(--good-bg)}.badge.bad{color:light-dark(#7f2c28,#f7b5b2);background:var(--bad-bg)}
.badge.warn{color:light-dark(#5a4815,#e6bd6a);background:var(--warn-bg)}.badge.idle{color:var(--muted);background:var(--soft)}.badge.info{color:light-dark(#2b5a99,#a9c8ee);background:var(--info-bg)}
.next{color:var(--muted)}
svg.i{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.t-good{color:var(--good)}.t-bad{color:var(--bad)}.t-warn{color:var(--warn)}.t-idle{color:var(--faint)}.t-info{color:var(--info)}
.card table{width:100%;border-collapse:collapse}
.card th{font-weight:400;color:var(--faint);font-size:12px;text-align:left;padding:0 0 6px}
.card td{padding:9px 0;border-top:1px solid var(--line);vertical-align:top}
.card th:not(:first-child),.card td:not(:first-child){padding-left:16px}
.res{white-space:nowrap;width:1%}
.res span{display:inline-flex;align-items:center;gap:6px}
.note{display:block;color:var(--muted);font-size:13px;margin-top:2px}
.card .sub td{border-top:0;padding-top:0}
.checks{list-style:none;display:grid;gap:10px;padding:10px 12px!important;background:var(--soft);border-radius:8px}
.checks li{display:grid;grid-template-columns:16px minmax(0,1fr);gap:8px;align-items:start}
.checks li:has(button){grid-template-columns:16px minmax(0,1fr) auto}
.checks svg{margin-top:2.5px}.checks b{font-weight:600}
.card button.small{padding:4px 10px;background:var(--bg)}
.crit{display:flex;flex-wrap:wrap;gap:6px 18px;list-style:none;color:var(--muted)}
.crit li{position:relative;display:flex;gap:6px;align-items:flex-start}.crit svg{margin-top:2.5px}
.dots{list-style:none;display:grid;gap:4px}
.dots li{padding-left:16px;position:relative}.dots li:before{content:"";position:absolute;left:3px;top:.65em;width:5px;height:5px;border-radius:9px;background:var(--faint)}
.sol{display:grid;gap:10px;grid-template-columns:minmax(0,1fr)}.sol h3{margin:0}
.sol td,.sol th{min-width:4.5em}
.sol ol{padding-left:22px}
.card pre{margin:0;padding:12px 14px;border-radius:8px;overflow-x:auto;font:12.5px/1.55 var(--font-mono,ui-monospace,Menlo,monospace);tab-size:2;
  background:linear-gradient(90deg,var(--soft) 30%,transparent) 0 0/32px 100% local no-repeat,linear-gradient(270deg,var(--soft) 30%,transparent) 100% 0/32px 100% local no-repeat,linear-gradient(90deg,#0003,transparent) 0 0/10px 100% scroll no-repeat,linear-gradient(270deg,#0003,transparent) 100% 0/10px 100% scroll no-repeat,var(--soft)}
.card code{font:.9em var(--font-mono,ui-monospace,Menlo,monospace);background:var(--soft);border-radius:4px;padding:1px 4px}
.card pre code{font:inherit;background:none;padding:0}
.card a{color:var(--info)}
.card .words{white-space:pre-wrap;padding:10px 12px;border-radius:8px;background:var(--soft)}
.files{list-style:none;border-top:1px solid var(--line)}
.files li{display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:10px;padding:8px 0;border-bottom:1px solid var(--line);align-items:start}
.files svg{margin-top:2.5px}.files .st{color:var(--faint);white-space:nowrap}
.files+.said{margin-top:8px!important}
.files .why{color:var(--bad);font-size:13px;display:block}
.spin{animation:s 1s linear infinite}@keyframes s{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.spin{animation:none}}
.card .msg{display:flex;gap:10px;padding:12px 14px;border-radius:8px;background:var(--soft)}
.msg svg{margin-top:2.5px}.card .msg.bad{background:var(--bad-bg)}.card .msg.warn{background:var(--warn-bg)}.card .msg.info{background:var(--info-bg)}
.msg b{display:block;font-weight:600}
.act{display:flex;flex-wrap:wrap;gap:8px}
.card button{font:inherit;font-weight:500;min-height:40px;padding:8px 14px;border-radius:8px;border:1px solid var(--edge);background:transparent;color:var(--text);cursor:pointer}
.card button:hover{background:var(--soft)}
.card button.main{background:var(--strong);color:var(--on-strong);border-color:transparent}
.card button.main:hover{opacity:.88}
.card button[aria-disabled=true]{cursor:default;opacity:.55}
.card :focus-visible{outline:2px solid var(--info);outline-offset:2px}
.card .said{color:var(--muted);font-size:13px}
.card details{border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.card summary{cursor:pointer;padding:11px 0;font-weight:500}
.card details>div{padding:6px 0 18px;display:grid;gap:20px;grid-template-columns:minmax(0,1fr)}
.cap{display:flex;justify-content:space-between;gap:12px;align-items:baseline;margin-bottom:8px}.card .cap h3{margin:0}.cap span{color:var(--muted);white-space:nowrap}
.kind{margin-bottom:6px}.kinds{display:grid;gap:12px}
.path{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);color:var(--muted);font-size:12px;line-height:1.35;text-align:center;font-variant-numeric:tabular-nums}
.path div{position:relative;padding:22px 2px 0}
.path div:before,.path div:after{content:"";position:absolute;box-sizing:border-box}
.path div:before{top:7px;left:calc(-50% + 7px);width:calc(100% - 14px);border-top:2px solid var(--edge)}.path div:first-child:before{display:none}
.path div:after{top:2px;left:calc(50% - 6px);width:12px;height:12px;border-radius:50%;background:var(--bg);border:2px solid var(--edge)}
.path .done:before,.path .here:before{border-color:var(--good)}.path .skip:before,.path .skip+.here:before{border-top-style:dashed;border-color:var(--edge)}
.path .done:after{background:var(--good);border-color:var(--good)}
.path .here{color:var(--text);font-weight:600}.path .here:after{border-color:var(--good);box-shadow:0 0 0 4px var(--good-bg)}
.path .retry:after{border-color:var(--warn);box-shadow:0 0 0 4px var(--warn-bg)}
.progress .next{font-size:13px;margin-top:8px}
.round,.chips{list-style:none}
.round{display:grid;gap:6px}
.round li{display:flex;flex-wrap:wrap;align-items:flex-start;gap:2px 10px;padding:9px 12px;border-radius:8px;background:color-mix(in srgb,var(--info-bg) 65%,var(--bg))}
.round svg,.chips svg{margin-top:2.5px}
.round .name{flex:1 1 150px;min-width:0;font-weight:500}
.told{position:relative;color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums}.round .word,.chips .word{color:var(--text);font-weight:500}
.then:before{content:" · "}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chips li{display:inline-flex;gap:6px;max-width:100%;padding:4px 11px 4px 9px;border:1px solid var(--edge);border-radius:15px;font-size:13px}
.chips svg{margin-top:1.75px}.chips .name{min-width:0}
.dashed{stroke-dasharray:2.5 2.4}
.now{display:inline-block;font-size:12px;color:var(--info);background:var(--info-bg);border-radius:4px;padding:0 6px;white-space:nowrap}
.card .saved>details{border-bottom:0}
.saved>details>summary{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 16px;font-size:13px;font-weight:400;color:var(--muted);list-style:none}.saved>details>summary::-webkit-details-marker{display:none}
.kept,.open{display:inline-flex;align-items:center;gap:6px}.kept{color:var(--good)}
.open{text-decoration:underline;text-underline-offset:3px}.saved>details>summary:hover .open{color:var(--text)}.saved>details[open]>summary .open svg{transform:rotate(180deg)}
.saved .said{display:flex;flex-wrap:wrap;align-items:center;gap:0 14px}
.card button.link{min-height:28px;padding:2px 4px;margin:0 -4px;border:0;font-size:13px;font-weight:500;text-decoration:underline;text-underline-offset:3px}
.hidden{position:absolute;top:0;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
/* A card with mistake notes: one color for each answer, as in the Knowledge Map. */
.a-wrong{--answer:var(--wrong)}.a-partial{--answer:var(--partial)}.a-right{--answer:var(--right)}
svg.a{flex:none;width:14px;height:14px;margin:0 1px;fill:none;stroke:var(--answer);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.badge.a-wrong,.badge.a-partial{color:var(--answer);background:color-mix(in srgb,var(--answer) 13%,transparent)}
.badge svg.a{margin:0}
.res .answer:not(.a-right){color:var(--answer);font-weight:600}
.round svg.a{margin-top:3.5px}.round svg.a+.name{flex-basis:120px}.chips svg.a{margin-top:2.75px}
.miss{border-left:3px solid var(--answer);padding:1px 0 1px 13px;display:grid;gap:2px}
.miss .key{font-weight:600}
.miss .lab,.miss dt{color:var(--muted)}
.miss .when{color:var(--answer);font-size:13px}
.card .miss details{border:0}
.card .miss summary{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 16px;padding:4px 0 0;font-size:13px;font-weight:400;list-style:none}
.miss summary::-webkit-details-marker{display:none}
.miss .open{color:var(--muted);text-decoration:none}.miss .open span{text-decoration:underline;text-underline-offset:3px}.miss summary:hover .open{color:var(--text)}
.miss details[open] .open svg{transform:rotate(180deg)}
.miss dl{margin:8px 0 4px;display:grid}
.miss dt{font-size:13px}.miss dd{margin:0 0 8px;overflow-wrap:anywhere}.miss dd:last-child{margin:0}
.card .sub:has(.miss) td{padding-bottom:14px}
.folds details+details{border-top:0}
.card h4.point{margin-bottom:6px}
/* The host shows less than the card needs: the content scrolls and the main button stays in view. */
.card.pinned{grid-template-rows:minmax(0,1fr) auto;height:var(--cap)}
.pinned .scroll{position:relative;overflow-y:auto;min-height:0}
.pinned .foot{padding:8px 12px;border-top:1px solid var(--line)}
.pinned .foot .act{flex-wrap:nowrap}
.pinned .foot .main{flex:1 1 auto}
.pinned .foot button{white-space:nowrap}
@container card (max-width:480px){
  .in{padding:16px;gap:18px}.foot{padding:0 16px 16px}.tail{padding:0 16px 16px}
  .card button,button{min-height:44px;padding:8px 10px}
  .card button.link{min-height:44px;margin-bottom:-10px}
  .free .act{display:grid;grid-template-columns:1fr 1fr}
  .free .act .main,.free .act .wide{grid-column:1/-1}
  .crit{display:grid;gap:4px}
  th:not(:first-child),td:not(:first-child){padding-left:12px!important}
}
`;
