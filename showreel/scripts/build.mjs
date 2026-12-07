// Emits the showreel compositions and the root; output is plain HyperFrames HTML.
import { writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const P = fileURLToPath(new URL("..", import.meta.url));
const KIT = (f) => readFileSync(new URL(`kit/${f}`, import.meta.url), "utf8");
const S = 2; // still px per beat px
const r = (n) => Math.round(n * 1000) / 1000;
const js = (o) => JSON.stringify(o);
const MARK = KIT("rsi-mark.svg").trim();
const FONT = `@font-face { font-family: "Onest Variable"; src: url("assets/fonts/onest.woff2") format("woff2"); font-weight: 100 900; font-display: block; }
    @font-face { font-family: "VT323"; src: url("assets/fonts/vt323.woff2") format("woff2"); font-display: block; }`;
const G = { dir: "ui169", w: 3200, h: 1800 };
// fx: RsiGlass over the whole section (kit monitor/fx). The capture canvas is root's first child in the static
// markup, so the render pins one worker; wrap runs before the timeline registers.
const comp = (id, css, body, tl, dur, fx) => `<template>
  <style>
    ${FONT}
    #root { position: absolute; inset: 0; overflow: hidden; }
${css}
  </style>
  <div id="root" data-composition-id="${id}" data-width="1920" data-height="1080">
${fx ? `    <canvas id="${id}-glass" content="drawable" width="1920" height="1080"></canvas>\n` : ""}${body}
  </div>
${fx ? `  <script src="assets/fx/glass.js"></script>\n` : ""}  <script>
    (() => {
    ${fx ? `${fx.pre || ""}
    RsiGlass.wrap({ root: document.getElementById("${id}-glass").closest("[data-composition-id=${id}]"), strength: ${fx.strength}, hits: ${js(fx.hits || [])}, accent: "${fx.accent || "#ffaedb"}" });` : ""}
    const tl = gsap.timeline({ paused: true });
    ${tl.join("\n    ")}
    tl.set({}, {}, ${dur});
    window.__timelines["${id}"] = tl;
    })();
  </script>
</template>
`;
const write = (id, html) => writeFileSync(`${P}/compositions/${id}.html`, html);


// ---------- film plan (seconds) ----------
// Vaporwave 2-71: downbeats 2 + 3n, beats every 0.75. Synthwave 71-113: beats every 0.5.
// Chapter accents (website palette): colleagues magenta, tools blue, sync magenta, overview and next pink.
const MG = "#f900ed", BL = "#6aa9ff", PK = "#ffaedb";
const OVER = 11; // ls ~/fork overview, 6 s
const OP1 = 17; // cd colleagues, 1.5 s
const COL = 18.5; // colleagues chapter: calm, 30 s
const OP2 = 48.5; // cd tools, 1.5 s
const MONT = 50; // tools quick-fire: 6 x (0.75 typed + 2.25 close-up)
const OP3 = 68; // cd sync; git rebase upstream, 3 s
const SYNC = 71; // synth drop
const SY_DUR = 29; // fork-sync: calendar, catch-up, PRs, replay, lag, stock app
const NEXT = 100;
const CLOSE = 108;
const END = 111.6;
const TOTAL = 115.0;

// ---------- colleagues: calm scenes ----------
// cam: [t, [cx, cy, z, ry, rx], ease] in beat px (1600x900); z 1.25 is the full frame, punch-ins stay 1.6-1.85.
const W0 = [800, 450, 1.25, 0, 0];
const col = [
  { id: "share", still: "share-menu", dur: 4.5, tag: "share threads", tagIn: true,
    cam: [[0, W0], [1.4, [560, 452, 1.75, 3, 1], "power2.inOut"], [4.5, [575, 455, 1.8, 2, 1]]],
    lifts: [{ id: "with", box: [130, 443, 200, 32], at: 1.75, kind: "hover" }, { id: "jun", box: [340, 451, 122, 28], at: 2.5, kind: "click", scale: 1.12 }] },
  { id: "shared", still: "share-done", dur: 3.0, tag: "share threads",
    cam: [[0, [575, 455, 1.8, 2, 1]], [1.3, [1050, 320, 1.7, -3, 1], "power2.inOut"], [3.0, [1052, 312, 1.75, -3, 1]]],
    lifts: [{ id: "toast", box: [1210, 84, 382, 62], at: 1.0, kind: "pop", scale: 1.22 }] },
  { id: "faces", still: "faces", dur: 3.0, tag: "presence", tagIn: true,
    cam: [[0, W0], [1.2, [420, 300, 2.0, 4, 1], "power2.inOut"], [3.0, [425, 308, 2.05, 4, 1]]],
    lifts: [
      { id: "c1", box: [166, 190, 73, 20], at: 0.9, kind: "pop", scale: 1.35 },
      { id: "c2", box: [195, 273, 44, 20], at: 1.35, kind: "pop", scale: 1.35 },
      { id: "c3", box: [195, 356, 44, 20], at: 1.55, kind: "pop", scale: 1.35 },
    ] },
  { id: "draft", still: "live-draft", dur: 3.75, tag: "live drafts", tagIn: true,
    cam: [[0, W0], [1.1, [680, 650, 2.1, -3, 1], "power2.inOut"], [3.75, [688, 653, 2.18, -3, 1]]],
    type: { x: 485, y: 731, w: 372, h: 21, color: "#000", chars: 53, t0: 1.0, t1: 2.3 },
    lifts: [{ id: "writing", box: [481, 709, 84, 21], at: 0.9, kind: "pop", scale: 1.2 }] },
  { id: "wait", still: "guest-approval", dur: 3.0, tag: "guest messages", tagIn: true,
    cam: [[0, W0], [1.1, [985, 380, 1.75, -3, 1], "power2.inOut"], [3.0, [990, 382, 1.8, -3, 1]]],
    lifts: [{ id: "msg", box: [783, 350, 411, 36], at: 0.9, kind: "pop", scale: 1.06 }, { id: "send", box: [1034, 391, 66, 26], at: 1.9, kind: "click" }] },
  { id: "runs", still: "guest-message", dur: 3.0, tag: "guest messages",
    cam: [[0, [990, 382, 1.8, -3, 1]], [3.0, [960, 400, 1.7, -2, 1], "sine.inOut"]],
    covers: [{ box: [460, 482, 450, 27], at: 0.4, dur: 0.7, ease: "steps(14)" }] },
  { id: "mention", still: "mention-invite", dur: 3.0, tag: "mentions", tagIn: true,
    cam: [[0, W0], [1.0, [778, 560, 1.6, 3, 1], "power2.inOut"], [3.0, [780, 562, 1.65, 3, 1]]],
    type: { x: 694, y: 786, w: 24, h: 21, color: "#2e2e2e", chars: 3, t0: 1.0, t1: 1.35 },
    lifts: [{ id: "invite", box: [474, 489, 608, 28], at: 2.0, kind: "click" }] },
  { id: "mentioned", still: "mention-sent", dur: 3.0, tag: "mentions",
    cam: [[0, [780, 562, 1.65, 3, 1]], [1.2, [820, 337, 1.6, -2, 1], "power2.inOut"], [3.0, [826, 337, 1.65, -2, 1]]],
    lifts: [{ id: "chip", box: [1130, 212, 58, 23], at: 1.0, kind: "pop", scale: 1.4 }] },
  { id: "board", still: "inbox-all", dur: 3.75, tag: "team board", tagIn: true,
    cam: [[0, W0], [1.0, [565, 330, 1.7, 3, 1], "power2.inOut"], [3.75, [565, 575, 1.7, 2, 1], "sine.inOut"]],
    lifts: [{ id: "trig", box: [8, 58, 239, 30], at: 0.8, kind: "pop", scale: 1.15 }] },
];
let at = COL;
for (const sc of col) { sc.start = at; at = r(at + sc.dur); }
if (at !== OP2) throw new Error(`colleagues end ${at}`);

// ---------- tools: quick-fire close-ups (v3 cadence, kept) ----------
const montage = [
  { line: "thread groups", id: "m-groups", still: "groups",
    lifts: [{ id: "h", box: [8, 100, 119, 28], at: 0.22, kind: "pop", scale: 1.15 }],
    shots: [{ t: 0, f: [128, 200, 3.0, -12, 6], to: [128, 214, 3.1, -10, 6], d: 2.25 }] },
  { line: "fork a thread", id: "m-fork", still: "fork-thread",
    lifts: [{ id: "src", box: [740, 274, 175, 26], at: 0.3, kind: "pop", scale: 1.15 }],
    shots: [{ t: 0, f: [900, 302, 3.0, 12, 6], to: [912, 302, 3.1, 10, 6], d: 2.25 }] },
  { line: "cite sources", id: "m-cite", still: "citations",
    shots: [{ t: 0, f: [690, 262, 3.1, -12, 6], to: [705, 262, 3.25, -10, 6], d: 2.25 }] },
  { line: "rich markdown", id: "m-md", still: "markdown-rich",
    shots: [{ t: 0, f: [1240, 300, 3.0, 12, 6], to: [1240, 315, 3.15, 10, 6], d: 2.25 }] },
  { line: "live artifacts", id: "m-art", still: "artifacts-preview",
    shots: [{ t: 0, f: [1300, 240, 2.9, -12, 6], to: [1312, 247, 3.0, -10, 6], d: 2.25 }] },
  { line: "custom agents", id: "m-agent", still: "custom-agent",
    lifts: [{ id: "rev", box: [1041, 476, 262, 40], at: 1.35, kind: "click" }],
    shots: [{ t: 0, f: [1140, 430, 3.0, 12, 6], to: [1150, 436, 3.1, 10, 6], d: 2.25 }] },
];
montage.forEach((m, i) => Object.assign(m, { dur: 2.25, start: MONT + i * 3 + 0.75 }));
const scenes = [...col, ...montage];

const frame = ([cx, cy, z, ry, rx], k = 1, [ox, oy] = [cx, cy]) => {
  const sc = (z / S) * k;
  return {
    transformOrigin: `${ox * S}px ${oy * S}px`,
    x: r(960 - ox * S - sc * (cx - ox) * S),
    y: r(540 - oy * S - sc * (cy - oy) * S),
    scale: r(sc),
    rotationY: ry,
    rotationX: rx,
  };
};
const boxCss = ([x, y, w, h]) => `left:${x * S}px;top:${y * S}px;width:${w * S}px;height:${h * S}px`;

function scene(sc) {
  const id = sc.id;
  const src = `assets/${G.dir}/${sc.still}.png`;
  const P_ = `${id}-plane`;
  let html = "";
  const tl = [];
  if (sc.type) {
    const t = sc.type;
    html += `<div class="typewin" style="${boxCss([t.x, t.y, t.w, t.h])}"><div class="typecover" id="${id}-tc" style="background:${t.color}"><i class="caret"></i></div></div>\n`;
    tl.push(`tl.fromTo("#${id}-tc", { x: 0 }, { x: ${t.w * S}, duration: ${r(t.t1 - t.t0)}, ease: "steps(${t.chars})" }, ${t.t0});`);
  }
  for (const l of sc.lifts || []) {
    const lid = `${id}-${l.id}`;
    const [x, y] = l.box;
    html += `<div class="lift" id="${lid}" style="${boxCss(l.box)};background-position:${-x * S}px ${-y * S}px">${l.kind === "click" ? `<i class="ring" id="${lid}-ring"></i>` : ""}</div>\n`;
    if (l.kind === "hover") {
      tl.push(`tl.fromTo("#${lid}", { z: 0, scale: 1 }, { z: 40, scale: 1.04, duration: 0.15, ease: "back.out(1.7)" }, ${l.at});`);
      tl.push(`tl.to("#${lid}", { z: 0, scale: 1, duration: 0.2, ease: "power3.in" }, ${r(l.at + 0.24)});`);
    } else {
      const click = l.kind === "click";
      tl.push(`tl.fromTo("#${lid}", { z: 0, scale: 1 }, { z: 70, scale: ${l.scale || 1.08}, duration: ${click ? 0.15 : 0.45}, ease: "${click ? "back.out(1.7)" : "expo.out"}" }, ${l.at});`);
      if (click) tl.push(`tl.fromTo("#${lid}-ring", { opacity: 0, scale: 1.25 }, { opacity: 1, scale: 1, duration: 0.15, ease: "back.out(1.7)" }, ${l.at});`);
    }
  }
  (sc.covers || []).forEach((c, i) => {
    html += `<div class="cover" id="${id}-cv${i}" style="${boxCss(c.box)};background:${c.color || "#000"}"></div>\n`;
    tl.push(`tl.fromTo("#${id}-cv${i}", { scaleX: 1 }, { scaleX: 0, duration: ${c.dur || 0.16}, ease: "${c.ease || "power2.out"}" }, ${c.at});`);
  });
  if (sc.cam) {
    // One origin per scene, so glides between keys never jump.
    const o = sc.cam[0][1];
    tl.push(`tl.set("#${P_}", ${js(frame(o))}, 0);`);
    for (let i = 1; i < sc.cam.length; i++) {
      const [t, f, ease] = sc.cam[i];
      const t0 = sc.cam[i - 1][0];
      const { transformOrigin: _o, ...to } = frame(f, 1, o);
      tl.push(`tl.to("#${P_}", ${js({ ...to, duration: r(t - t0), ease: ease || "sine.inOut" })}, ${t0});`);
    }
  }
  for (const s of sc.shots || []) {
    tl.push(`tl.set("#${P_}", ${js(frame(s.f, 1.05))}, ${s.t});`);
    tl.push(`tl.to("#${P_}", { scale: ${r(s.f[2] / S)}, duration: 0.4, ease: "expo.out" }, ${s.t});`);
    const { transformOrigin: _o, ...to } = frame(s.to, 1, s.f);
    tl.push(`tl.to("#${P_}", ${js({ ...to, duration: r(s.d - 0.4), ease: "sine.inOut" })}, ${r(s.t + 0.4)});`);
  }
  if (sc.tag) {
    if (sc.tagIn) tl.push(`tl.fromTo("#${id}-tag", { opacity: 0, x: -24 }, { opacity: 1, x: 0, duration: 0.35, ease: "power2.out" }, 0.15);`);
  }
  return comp(
    id,
    `    #root { background: #000; }
    #${id}-wrap { position: absolute; inset: 0; background: #000; }
    #${id}-cam { position: absolute; inset: 0; perspective: 2200px; transform-style: preserve-3d; }
    #${P_} { position: absolute; left: 0; top: 0; width: ${G.w}px; height: ${G.h}px; transform-style: preserve-3d; background: #000;
      border-radius: 28px; box-shadow: 0 0 0 2px rgba(255,255,255,.07); }
    #${P_} > img { position: absolute; inset: 0; width: ${G.w}px; height: ${G.h}px; border-radius: 28px; }
    #${P_} .cover { position: absolute; transform-origin: 100% 50%; }
    #${P_} .typewin { position: absolute; overflow: hidden; }
    #${P_} .typecover { position: absolute; inset: 0; }
    #${P_} .caret { position: absolute; left: 2px; top: 4px; width: 3px; height: 34px; background: #f1f3f7; }
    #${P_} .lift { position: absolute; background-image: url("${src}"); background-size: ${G.w}px ${G.h}px;
      border-radius: 12px; box-shadow: 0 30px 70px rgba(0,0,0,.75), 0 0 0 1px rgba(255,255,255,.06); }
    #${P_} .ring { position: absolute; inset: -8px; border: 4px solid #6e9bfb; border-radius: 16px; opacity: 0; }
    #${id}-tag { position: absolute; left: 72px; bottom: 64px; padding: 14px 28px 16px; border-radius: 14px; background: rgba(18,17,16,.86);
      box-shadow: 0 0 0 2px rgba(243,242,239,.12); font: 600 48px/1 "Onest Variable", sans-serif; letter-spacing: -0.01em; color: #f3f2ef; white-space: nowrap; }`,
    `    <div id="${id}-wrap" data-layout-allow-overflow data-layout-ignore${sc.cam ? " data-hold" : ""}>
      <div id="${id}-cam">
        <div id="${P_}">
          <img src="${src}" alt="" />
${html}        </div>
      </div>
    </div>${sc.tag ? `\n    <div id="${id}-tag">${sc.tag}</div>` : ""}`,
    tl,
    sc.dur,
    { strength: 0.2, accent: sc.start < OP2 ? MG : BL },
  );
}
for (const sc of scenes) write(sc.id, scene(sc));
// ---------- phosphor screens: pool, phosphor field, accent counter and rule ----------
// No own scanlines: the glass supplies them.
const CRT_CSS = `
    #root { background: #020403; font-family: "VT323", monospace; color: #4bb868; }
    .glow { text-shadow: 0 0 10px rgba(75,184,104,.55), 0 0 34px rgba(75,184,104,.3); }
    .lbl { position: absolute; top: 150px; font-size: 60px; letter-spacing: .06em; opacity: .78; }
    .acc { color: var(--accent); opacity: 1; text-shadow: 0 0 12px color-mix(in srgb, var(--accent) 70%, transparent), 0 0 38px color-mix(in srgb, var(--accent) 35%, transparent); }
    .rule { position: absolute; left: 170px; right: 170px; top: 232px; height: 3px; opacity: .55;
      background: linear-gradient(90deg, #4bb868 0%, #4bb868 55%, var(--accent) 100%); box-shadow: 0 0 14px color-mix(in srgb, var(--accent) 40%, transparent); }
    .pool { position: absolute; inset: 0;
      background: radial-gradient(ellipse 52% 40% at 42% 48%, rgba(75,184,104,.13), transparent 70%),
        radial-gradient(ellipse 30% 70% at -4% 55%, color-mix(in srgb, var(--accent) 22%, transparent), transparent 70%),
        radial-gradient(ellipse 30% 70% at 104% 45%, rgba(169,200,255,.16), transparent 70%); }
    .field { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; opacity: .9;
      -webkit-mask-image: radial-gradient(ellipse 46% 46% at 50% 50%, transparent 55%, #000 100%);
      mask-image: radial-gradient(ellipse 46% 46% at 50% 50%, transparent 55%, #000 100%); }
    .ch { display: none; }
    .tline { color: #6fe08c; }
    .cur { display: inline-block; width: 0.5em; height: 0.82em; background: #8fe0a8; vertical-align: -0.06em; margin-left: 0.08em;
      box-shadow: 0 0 18px rgba(143,224,168,.7), 0 0 40px color-mix(in srgb, var(--accent) 30%, transparent); }`;
const LIGHT = (id) => `    <div class="pool"></div>
    <canvas class="field" id="${id}-field" width="1920" height="1080"></canvas>`;
// The site's PhosphorField (squareSize 2, gridGap 12, maxOpacity 0.16), one seeded frame.
const FIELD = (id) => `{ const f = document.getElementById("${id}-field").getContext("2d"); f.fillStyle = "#4bb868";
      for (let y = 0; y < 1080; y += 14) for (let x = 0; x < 1920; x += 14) { f.globalAlpha = (Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1) * 0.16; f.fillRect(x, y, 2, 2); } }`;
const crtFx = (id, accent, hits = []) => ({ strength: 0.35, hits, accent, pre: FIELD(id) });
const typed = (pre, text) =>
  `&gt; ${[...text].map((ch, j) => `<span class="ch" id="${pre}-${j}">${ch === " " ? "&#32;" : ch}</span>`).join("")}`;
const KEY = 0.0277; // one key every 0.0277 s

// Typed cards: label, counter and rule over typed lines; each line types from t0, one key per KEY.
// hit: the glass peak at the cut in, [strength, decay s].
function typedCard(id, { path, count, accent, lines, size = 168, hit, dur = 0.75 }) {
  const tl = [];
  const rows = lines.map((l, i) => {
    [...l.text].forEach((_, j) => tl.push(`tl.set("#${id}-l${i}-${j}", { display: "inline" }, ${r(l.t0 + j * KEY)});`));
    // A later line, prompt included, shows only once it starts typing.
    if (i) tl.push(`tl.set("#${id}-cur${i - 1}", { display: "none" }, ${l.t0});`, `tl.set("#${id}-cur${i}", { display: "inline-block" }, ${l.t0});`, `tl.set("#${id}-line${i}", { visibility: "visible" }, ${l.t0});`);
    return `<div class="line tline glow" id="${id}-line${i}" style="top:${l.top}px${i ? ";visibility:hidden" : ""}">${typed(`${id}-l${i}`, l.text)}<i class="cur" id="${id}-cur${i}" style="display:${i ? "none" : "inline-block"}"></i></div>`;
  });
  write(
    id,
    comp(
      id,
      `${CRT_CSS}
    #root { --accent: ${accent}; }
    .line { position: absolute; left: 170px; right: 170px; font-size: ${size}px; line-height: 1; white-space: nowrap; }`,
      `${LIGHT(id)}
    <div class="lbl glow" style="left:170px">${path}</div>
    <div class="lbl acc" style="right:170px">${count}</div>
    <div class="rule"></div>
    ${rows.join("\n    ")}`,
      tl,
      dur,
      crtFx(id, accent, hit ? [[0, ...hit]] : []),
    ),
  );
}
const one = (text) => [{ text, t0: 0.06, top: 430 }];
// tools quick-fire lines (0.75 s each; no hit, they are not chapter cuts)
montage.forEach((m, i) => typedCard(`ty${i + 1}`, { path: "~/fork/tools", count: `${i + 1}/6`, accent: BL, lines: one(m.line) }));
// chapter openers: a full-strength hit on the cut in
typedCard("op1", { path: "~/fork", count: "1/4", accent: MG, lines: one("cd colleagues"), hit: [1, 0.18], dur: 1.5 });
typedCard("op2", { path: "~/fork", count: "2/4", accent: BL, lines: one("cd tools"), hit: [1, 0.18], dur: 1.5 });
typedCard("op3", {
  path: "~/fork",
  count: "3/4",
  accent: MG,
  lines: [
    { text: "cd sync", t0: 0.1, top: 360 },
    { text: "git rebase upstream", t0: 1.5, top: 560 },
  ],
  size: 132,
  hit: [1, 0.3],
  dur: 3,
});
const OP_KEYS = { op1: "cd colleagues", op2: "cd tools" };

// ---------- overview: ls ~/fork ----------
const tree = [
  ["colleagues/", col.filter((s) => s.tagIn).map((s) => s.tag)],
  ["tools/", montage.map((m) => m.line)],
  ["sync/", ["since August", "replay on tags", "stock app works"]],
  ["next/", ["needs reply", "draft seen", "group wake-up", "every machine"]],
];
const OV_COL = (i) => r(0.06 + i * 0.75);
const OV_ITEM = (i, j) => r(OV_COL(i) + 0.12 + j * 0.06);
const OV_PICK = 5.25;
{
  const tl = [];
  const cols = tree.map(([h, items], i) => {
    tl.push(`tl.set("#ov-c${i}", { opacity: 1 }, ${OV_COL(i)});`);
    items.forEach((_, j) => tl.push(`tl.set("#ov-c${i}-${j}", { opacity: 1 }, ${OV_ITEM(i, j)});`));
    if (i) tl.push(`tl.to("#ov-c${i}", { opacity: 0.28, duration: 0.25, ease: "power2.out" }, ${OV_PICK});`);
    return `<div class="col" id="ov-c${i}" style="left:${140 + i * 410}px"><div class="hd glow">${h}</div>${items.map((it, j) => `<div class="it glow" id="ov-c${i}-${j}">${it}</div>`).join("")}</div>`;
  });
  tl.push(`tl.set("#ov-c0 .hd", { backgroundColor: "#4bb868", color: "#020403", textShadow: "none" }, ${OV_PICK});`);
  write(
    "overview",
    comp(
      "overview",
      `${CRT_CSS}
    #root { --accent: ${PK}; }
    #ov-cmd { position: absolute; left: 170px; top: 290px; font-size: 110px; line-height: 1; white-space: nowrap; }
    .col { position: absolute; top: 430px; width: 390px; opacity: 0; }
    .hd { display: inline-block; font-size: 76px; line-height: 1; padding: 6px 12px 0; margin-left: -12px; margin-bottom: 18px; color: #6fe08c; }
    .it { font-size: 58px; line-height: 70px; white-space: nowrap; opacity: 0; }`,
      `${LIGHT("overview")}
    <div class="lbl glow" style="left:170px">~/fork</div>
    <div class="lbl acc" style="right:170px">4 chapters</div>
    <div class="rule"></div>
    <div id="ov-cmd" class="tline glow">&gt; ls ~/fork</div>
    ${cols.join("\n    ")}`,
      tl,
      6,
      { ...crtFx("overview", PK), strength: 0.3 },
    ),
  );
}

// ---------- roadmap ("next"), quick-fire ----------
const cards = ["See who needs to reply", "Know when colleagues see your draft", "Group parents wake when work finishes", "One colleague, every machine."];
const nextTl = [];
cards.forEach((c, i) => {
  const t0 = i * 2 + 0.06;
  const step = Math.min(0.022, 0.55 / c.length);
  nextTl.push(`tl.set("#nx-count", { textContent: "${i + 1}/4" }, ${r(i * 2)});`, `tl.set("#nx-c${i}", { opacity: 1 }, ${r(i * 2)});`);
  [...c].forEach((_, j) => nextTl.push(`tl.set("#nx-c${i}-${j}", { display: "inline" }, ${r(t0 + j * step)});`));
  if (i < 3) {
    nextTl.push(`tl.set("#nx-cur${i}", { opacity: 0 }, ${r(i * 2 + 1.0)});`, `tl.set("#nx-cur${i}", { opacity: 1 }, ${r(i * 2 + 1.25)});`);
    nextTl.push(`tl.set("#nx-c${i}", { opacity: 0 }, ${r(i * 2 + 1.94)});`);
  }
});
nextTl.push(`tl.fromTo("#nx-tag", { opacity: 0, scale: 1.35 }, { opacity: 1, scale: 1, duration: 0.18, ease: "back.out(2)" }, 6.9);`);
write(
  "next",
  comp(
    "next",
    `${CRT_CSS}
    #root { --accent: ${PK}; }
    .nx-card { position: absolute; opacity: 0; left: 170px; right: 170px; top: 330px; font-size: 150px; line-height: 1.0; }
    #nx-tag { position: absolute; left: 170px; top: 760px; font-size: 76px; letter-spacing: .08em; padding: 4px 26px 0; background: #4bb868; color: #020403; opacity: 0; transform-origin: 0 50%; }`,
    `${LIGHT("next")}
    <div class="lbl glow" style="left:170px">~/fork/next</div>
    <div class="lbl acc" id="nx-count" style="right:170px">1/4</div>
    <div class="rule"></div>
    ${cards.map((c, i) => `<div class="nx-card tline glow" id="nx-c${i}">${typed(`nx-c${i}`, c)}<i class="cur" id="nx-cur${i}"></i></div>`).join("\n    ")}
    <div id="nx-tag">JUST SHIPPED</div>`,
    nextTl,
    8,
    crtFx("next", PK, [[0, 1, 0.3]]),
  ),
);
// ---------- end card ----------
const name = "t3code-rsi";
write(
  "endcard",
  comp(
    "endcard",
    `    #root { background: #121110; font-family: "Onest Variable", sans-serif; color: #f3f2ef; }
    #end-row { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 72px; }
    #end-mark { display: block; height: 132px; width: auto; color: #4bb868; }
    #end-rule { width: 3px; height: 150px; background: rgba(243,242,239,.28); }
    #end-name { font-size: 150px; font-weight: 620; letter-spacing: -0.04em; line-height: 1; padding-bottom: 12px; }
    #end-name span { display: inline-block; }
    #end-attr { position: absolute; left: 0; right: 0; bottom: 96px; text-align: center; font-size: 40px; font-weight: 420; color: #a9a7a3; }`,
    `    <div id="end-row">
      <svg id="end-mark" viewBox="0 0 1307 338" role="img" aria-label="RSI">${MARK.replace('id="rsi-mark" ', "")}</svg>
      <span id="end-rule"></span>
      <span id="end-name">${[...name].map((c, i) => `<span id="end-c${i}">${c}</span>`).join("")}</span>
    </div>
    <p id="end-attr">An unofficial fork based on the T3 Code source code.</p>`,
    [
      `tl.fromTo("#end-mark", { clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)", duration: 0.8, ease: "expo.out" }, 0.02);`,
      `tl.fromTo("#end-rule", { scaleY: 0 }, { scaleY: 1, duration: 0.45, ease: "expo.out" }, 0.35);`,
      ...[...name].map((_, i) => `tl.fromTo("#end-c${i}", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power2.out" }, ${r(0.5 + i * 0.05)});`),
      `tl.fromTo("#end-attr", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power2.out" }, 0.7);`,
    ],
    r(TOTAL - END),
  ),
);


// ---------- root timeline ----------
const hosts = [];
const host = (id, start, dur, vars) => hosts.push({ id, start: r(start), dur: r(dur), vars });
host("hero-intro", 0, 8, { title: "What we changed in T3 Code", hint: "" });
host("tc-ls", 8, 3, { command: "ls ~/fork", camera: "straight", picture: "assets/pictures/overview.png", fit: "cover" });
host("overview", OVER, 6);
host("op1", OP1, 1.5);
col.forEach((s) => host(s.id, s.start, s.dur));
host("op2", OP2, 1.5);
montage.forEach((m, i) => {
  host(`ty${i + 1}`, MONT + i * 3, 0.75);
  host(m.id, m.start, m.dur);
});
host("op3", OP3, 3);
host("fork-sync", SYNC, SY_DUR);
if (SYNC + SY_DUR !== NEXT) throw new Error(`sync ends ${SYNC + SY_DUR}`);
host("next", NEXT, CLOSE - NEXT);
host("monitor-close", CLOSE, r(END - CLOSE), { picture: "assets/pictures/close.png", fit: "cover" });
host("endcard", END, r(TOTAL - END));

// ---------- sound ----------
const SFX = "assets/audio/sfx/", WEB = "assets/audio/web/", MON = "assets/monitor/";
const F = {
  key: [MON + "key-tick.wav", 0.011, 0.117],
  input: [MON + "tube-input.mp3", 0.056, 0.3],
  hover: [WEB + "tile-hover.mp3", 0.048, 0.09],
  click: [SFX + "ui-click-01-kenney.wav", 0, 0.097],
  land: [SFX + "land.mp3", 0, 0.7],
  bass: [SFX + "impact-bass-2.mp3", 0.722, 2.592],
  typing: [SFX + "typing.mp3", 0, 1.5],
};
const sfx = [];
const add = (k, at, vol, dur) => sfx.push([F[k][0], r(Math.max(0, at + 0.033 - F[k][1])), vol, dur || F[k][2]]);
const keys = (t0, span, n, vol = 0.5) => { for (let j = 0; j < n; j++) add("key", t0 + (j * span) / n, j % 2 ? vol - 0.05 : vol); };
// overview
tree.forEach(([, items], i) => {
  add("hover", OVER + OV_COL(i), 1.4);
  items.forEach((_, j) => add("key", OVER + OV_ITEM(i, j), 0.28));
});
add("land", OVER + OV_PICK, 0.45);
// chapter openers: keys while typing, Enter on the cut
const typeKeys = (at, text, vol) => keys(at, text.length * KEY, Math.max(3, Math.round(text.length / 2.5)), vol);
typeKeys(OP1 + 0.06, OP_KEYS.op1);
add("input", OP1 + 1.5, 0.9);
typeKeys(OP2 + 0.06, OP_KEYS.op2);
add("input", OP2 + 1.5, 0.9);
typeKeys(OP3 + 0.1, "cd sync");
typeKeys(OP3 + 1.5, "git rebase upstream");
add("input", SYNC, 0.9);
// colleagues and tools close-ups: sounds follow the scene's own beats
for (const s of scenes) {
  for (const l of s.lifts || []) add(l.kind === "click" ? "click" : l.kind === "hover" ? "hover" : "land", s.start + l.at, l.kind === "click" ? 1.0 : l.kind === "hover" ? 1.6 : 0.5);
  if (s.type && s.type.t1 - s.type.t0 >= 0.8) sfx.push([F.typing[0], r(s.start + s.type.t0), 0.5, r(s.type.t1 - s.type.t0)]);
  else if (s.type) keys(s.start + s.type.t0, s.type.t1 - s.type.t0, s.type.chars);
  for (const c of s.covers || []) sfx.push([F.typing[0], r(s.start + c.at), 0.4, c.dur]);
}
montage.forEach((m, i) => {
  typeKeys(MONT + i * 3 + 0.06, m.line);
  add("input", m.start, 0.9);
});
// sync (kit cues.md, re-timed to the 29 s scene: catch-up 5.5, PRs 11, replay 15.5, lag 21.5, stock 24.5)
// glitch: the lamp sputter's loud crackle (0.7 s in) lands just after each screen cut.
const SX = { glitch: [MON + "lamp-sputter.mp3", 0.5, 1.2], riser: [SFX + "riser-02-rsi.wav", 0.013, 2.5],
  ok: [SFX + "confirm-01-kenney.wav", 0, 0.29], tick: [MON + "key-tick.wav", 0.071, 0.117], wh: [SFX + "whoosh-soft.wav", 0.028, 1.2] };
Object.assign(F, SX);
add("wh", SYNC + 0.4, 0.25);
keys(SYNC + 0.5, 1.6, 8, 0.3);
add("land", SYNC + 2.1, 0.5);
add("land", SYNC + 2.7, 0.45);
add("glitch", SYNC + 5.5, 0.42);
add("riser", SYNC + 5.9, 0.35);
add("ok", SYNC + 8.4, 0.6);
add("glitch", SYNC + 11, 0.42);
add("land", SYNC + 12.25, 0.5);
add("wh", SYNC + 15.75, 0.25);
add("click", SYNC + 16.75, 0.9);
for (let k = 0; k < 5; k++) add(k < 4 ? "click" : "ok", SYNC + 17.65 + k * 0.58, k < 4 ? 0.9 : 0.6);
add("glitch", SYNC + 21.5, 0.42);
add("wh", SYNC + 25.2, 0.25);
add("ok", SYNC + 25.45, 0.6);
for (let k = 0; k < 3; k++) add("tick", SYNC + 25.8 + k * 0.1, 0.5);
// roadmap
[0, 2, 4, 6].forEach((c) => keys(NEXT + c + 0.06, 0.56, 4));
add("land", NEXT + 6.9, 0.7);
// end card
add("bass", END + 0.05, 0.45);

// [id, film start, length]; each line states a fact. Sync lines sit on their fork-sync screens.
const vo = [
  ["i1", 5.25, 2.72],
  ["vo1", r(COL + 0.25), 1.92],
  ["s0", r(SYNC + 0.3), 4.0],
  ["s1", r(SYNC + 11.2), 3.92],
  ["s2", r(SYNC + 15.8), 2.72],
  ["s3", r(SYNC + 21.7), 2.08],
  ["s5", r(SYNC + 24.8), 3.52],
];
// Bed gain: x0.15 under VO, x0.33 under tube Enters; 0.15 s attack, 0.4 s release.
const ducks = [
  ...vo.map(([, a, d]) => [a, a + d, 0.15]),
  ...[6.94, 9.44, OP1 + 1.5, OP2 + 1.5].map((a) => [a, a + 0.25, 0.33]),
  ...montage.map((m) => [m.start, m.start + 0.25, 0.33]),
];
const env = (x) => ducks.reduce((v, [a, b, lv]) => {
  let g = 1;
  if (x >= a && x <= b) g = lv;
  else if (x > a - 0.15 && x < a) g = 1 - ((x - (a - 0.15)) / 0.15) * (1 - lv);
  else if (x > b && x < b + 0.4) g = lv + ((x - b) / 0.4) * (1 - lv);
  return Math.min(v, g);
}, 1);
const lane = (a, b) => {
  const ts = new Set([a, b]);
  for (const [s, e] of ducks) for (const x of [s - 0.15, s, e, e + 0.4]) if (x > a && x < b) ts.add(r(x));
  const pts = [...ts].sort((p, q) => p - q).map((x) => ({ t: r(x - a), v: r(env(x)) }));
  return JSON.stringify({ version: 1, lanes: [{ target: "volume", points: pts }] });
};
const VAP = "assets/audio/music/music-vaporwave.mp3", SYN = "assets/audio/music/terminal-synthwave.mp3";
// Vaporwave loops on bar seams (file 14.835 -> 2.835 twice, then 26.835 -> 20.835) and ends on its
// strongest bar (file 38.86) at the synth drop. [id, src, start, mediaStart, dur, vol, fadeIn, fadeOut, track]
const beds = [
  ["bed-a", VAP, 2.14, 0, 14.865, 0.75, 0, 0.03, 10],
  ["bed-b", VAP, 16.975, 2.835, 12.03, 0.75, 0.03, 0.03, 11],
  ["bed-c", VAP, 28.975, 2.835, 24.03, 0.75, 0.03, 0.03, 10],
  ["bed-d", VAP, 52.975, 20.835, 18.025, 0.75, 0.03, 1.4, 11],
  ["bed-e", SYN, r(SYNC - 0.05), 16.0, r(58.04 - 16.0), 0.8, 0, 0.8, 12],
];
const attrs = (o) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}='${v}'`).join(" ");
const ends = [];
const sfxTracks = sfx
  .sort((a, b) => a[1] - b[1])
  .map(([f, at, v, d]) => {
    let k = ends.findIndex((e) => e <= at);
    if (k < 0) k = ends.push(0) - 1;
    ends[k] = at + d + 0.01;
    return [f, at, v, d, 20 + k];
  });
const root = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1920, height=1080" />
    <script src="assets/vendor/gsap.min.js"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: #000; }
      #root { position: relative; width: 1920px; height: 1080px; background: #000; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${TOTAL}" data-width="1920" data-height="1080">
${hosts.map((h) => `      <div id="${h.id}" data-composition-id="${h.id}" data-composition-src="compositions/${h.id}.html"${h.vars ? ` data-variable-values='${JSON.stringify(h.vars)}'` : ""} data-start="${h.start}" data-duration="${h.dur}" data-track-index="1" data-track-kind="graphics" data-width="1920" data-height="1080"></div>`).join("\n")}
${beds.map(([id, src, st, ms, d, v, fi, fo, trk]) => `      <audio ${attrs({ id, class: "clip", src, "data-start": st, "data-media-start": ms, "data-duration": d, "data-track-index": trk, "data-volume": v, "data-fade-in": fi || undefined, "data-fade-out": fo || undefined, "data-automation": lane(st, st + d) })}></audio>`).join("\n")}
${vo.map(([id, a, d]) => `      <audio id="${id}" class="clip" src="assets/audio/vo/${id}.wav" data-start="${a}" data-duration="${d}" data-track-index="14" data-volume="1"></audio>`).join("\n")}
${sfxTracks.map(([f, at, v, d, trk], i) => `      <audio id="sfx${i + 1}" class="clip" src="${f}" data-start="${at}" data-duration="${d}" data-track-index="${trk}" data-volume="${v}"></audio>`).join("\n")}
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      tl.set({}, {}, ${TOTAL});
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
`;
writeFileSync(`${P}/index.html`, root);
console.log("hosts", hosts.length, "sfx", sfx.length, "vo", vo.length);
console.log(hosts.map((h) => `${h.id}@${h.start}+${h.dur}`).join(" "));
console.log(vo.map(([id, a, d]) => `${id}@${a}-${r(a + d)}`).join(" "));
