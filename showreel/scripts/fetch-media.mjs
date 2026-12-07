// Restores the gitignored files listed in media.json: music, sound effects, and glass.js (Canvas UI's VHS
// shader in our template). Each is written only when its sha256 matches.
// Needs RSI access: `rsi` signed in for the sounds library, `gh` for RSI-Software/rsi.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { rsiRef, files } = JSON.parse(readFileSync(join(root, "media.json"), "utf8"));
const cache = join(root, ".media");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
let pulled = false;
const sound = (id) => {
  if (!pulled) execFileSync("rsi", ["media", "pull", cache], { stdio: ["ignore", "ignore", "inherit"] });
  pulled = true;
  const file = readdirSync(cache).find((f) => f.startsWith(`${id}.`));
  if (!file) throw new Error(`sound ${id} is not in the RSI library`);
  return join(cache, file);
};
const rsi = (path) =>
  execFileSync("gh", ["api", "-H", "Accept: application/vnd.github.raw", `repos/RSI-Software/rsi/contents/${path}?ref=${rsiRef}`], { maxBuffer: 64 << 20 });

// VHS.tsx's VERT and FRAG, and its CPU noise with the TypeScript types dropped, into the template's marker line.
const glass = (template) => {
  const vhs = rsi("apps/rsi-website/src/components/canvasui/VHS.tsx").toString("utf8");
  const shader = (name) => vhs.match(new RegExp(`^const ${name} = \`[\\s\\S]*?\`;$`, "m"))[0];
  const start = vhs.indexOf("  const fract = ");
  const end = vhs.indexOf("\n  }\n", vhs.indexOf("function noiseCpu")) + 4;
  const noise = vhs.slice(start, end).replaceAll(": number", "");
  const body = [shader("VERT"), shader("FRAG"), noise].join("\n");
  return Buffer.from(readFileSync(join(root, template), "utf8").replace("// CANVAS_UI_VHS", body));
};

const make = (out, src) => {
  if (src.template) return glass(src.template);
  if (src.rsi) return rsi(src.rsi);
  if (!src.ffmpeg) return readFileSync(sound(src.sound));
  // Trims and levels a library sound the way the audio kit did; -bitexact keeps the header stable.
  const part = `${out}.part`;
  try {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", sound(src.sound), "-af", src.ffmpeg, "-c:a", "pcm_s24le", "-bitexact", "-f", "wav", part]);
    return readFileSync(part);
  } finally {
    rmSync(part, { force: true });
  }
};

let failed = 0;
for (const [path, src] of Object.entries(files)) {
  const out = join(root, path);
  if (existsSync(out) && sha(readFileSync(out)) === src.sha256) continue;
  mkdirSync(dirname(out), { recursive: true });
  const bytes = make(out, src);
  if (sha(bytes) !== src.sha256) {
    console.error(`FAIL ${path}: sha256 mismatch${src.ffmpeg ? "; another ffmpeg build may decode differently" : ""}`);
    failed++;
    continue;
  }
  writeFileSync(out, bytes);
  console.log(`ok   ${path}`);
}
process.exit(failed ? 1 : 0);
