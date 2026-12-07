// RsiGlass: the rsi website's VHS / curved-glass pass over a live HyperFrames section, through HTML-in-canvas.
// Template for glass.js: scripts/fetch-media.mjs swaps the CANVAS_UI_VHS line for the VHS shader and CPU noise
// from RSI-Software/rsi apps/rsi-website/src/components/canvasui/VHS.tsx. That code is Canvas UI's
// (https://github.com/DavidHDev/canvas-ui, Copyright (c) 2026 David Haz, MIT + Commons Clause), so git keeps
// only this template. Film changes:
// - Capture: Chrome 158's form (`content="drawable"` canvas, `drawable` child), as the HyperFrames runtime uses;
//   the site's `layoutsubtree` form throws there. One capture per hf-seek, so each frame is the seeked DOM.
// - Clock: tape time = scene seconds x 0.5, not a running clock, so renders are deterministic.
// - One `strength` 0..1 drives every VHS option (subtle ~0.2 keeps UI text readable; 1 for hits), plus `hits`.
// - Light: the studio's rim forms (scene.ts leftForm #ffaedb, rightForm #a9c8ff) glow in from the edges and
//   light the bezel the barrel reveals; set `accent` to tint one side per chapter.
(() => {
  const { VERT, FRAG: VHS_FRAG, noiseCpu } = (() => {
// CANVAS_UI_VHS
    return { VERT, FRAG, noiseCpu };
  })();

  // The studio light: rim uniforms, `lit`, and both outColor writes lit.
  const LIT = `
// rsi-film: the rim forms' light falling in from the frame's sides.
vec3 lit (vec3 col, vec2 q, float onBezel) {
  float k = mix(6.0, 2.5, onBezel);
  float l = pow(1.0 - q.x, k) * (0.6 + 0.4 * q.y);
  float r = pow(q.x, k) * (0.6 + 0.4 * (1.0 - q.y));
  return col + uRim * (uRimL * l + uRimR * r) * mix(0.16, 0.3, onBezel);
}
`;
  const edit = (text, from, to) => {
    if (!text.includes(from)) throw new Error(`glass: VHS shader lacks ${from}`);
    return text.replace(from, to);
  };
  const FRAG = [
    ["uniform float uMaxX;", "uniform float uMaxX;\n// rsi-film: studio light\nuniform vec3 uRimL;\nuniform vec3 uRimR;\nuniform float uRim;"],
    ["void main () {", `${LIT}\nvoid main () {`],
    ["outColor = vec4(uBezel, 1.0);", "outColor = vec4(lit(uBezel, vUv, 1.0), 1.0);"],
    ["outColor = vec4(col, alpha);", "outColor = vec4(lit(col, vUv, 1.0 - edgeMask), alpha);"],
  ].reduce((text, [from, to]) => edit(text, from, to), VHS_FRAG);

  /** Every VHS option at strength s (0..1). 0.2: the site's own barrel, faint scanlines and glow, text crisp.
   *  1: the canvasui tape at full tilt, for transitions and chapter hits. Tape damage grows as s^2. */
  const options = (s) => {
    const s2 = s * s;
    return {
      barrel: 0.15 + 0.35 * s,
      scanlines: 0.06 + 0.5 * s,
      bloom: 0.12 + 0.68 * s,
      aberration: 0.6 + 5.4 * s,
      grain: 0.012 + 0.09 * s,
      vignette: 0.3 + 0.4 * s,
      acBeat: s,
      wave: 1.6 * s2,
      jitter: 0.7 * s2,
      crease: 1.2 * s2,
      switching: 0.5 * s2,
      switchingHeight: 0.02 + 0.05 * s2,
      saturation: 1 + 0.12 * s,
      exposure: 1 + 0.04 * s,
      rim: 0.35 + 0.65 * s,
    };
  };

  const rgb = (css) => {
    const c = document.createElement("canvas").getContext("2d");
    c.fillStyle = css;
    c.fillRect(0, 0, 1, 1);
    const d = c.getImageData(0, 0, 1, 1).data;
    return [d[0] / 255, d[1] / 255, d[2] / 255];
  };

  /**
   * Wraps a section's root: its children move into a drawable canvas, and a WebGL canvas shows them through
   * the glass. Call once, from the section's own script, before its timeline is built (ids are kept).
   * - root: the section root.
   * - strength: 0..1.
   * - hits: [[second, peak, seconds to decay]]: strength jumps to peak and eases back (cuts, chapter hits).
   * - accent: CSS colour of the left rim light; the right is the studio's #a9c8ff. The barrel reveals the site's
   *   stage #030503 at the corners.
   */
  let shared;
  const sharedGl = () => {
    if (shared) return shared;
    const glCanvas = document.createElement("canvas");
    [glCanvas.width, glCanvas.height] = [1920, 1080];
    const gl = glCanvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true });
    const shader = (type, text) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    const cache = new Map();
    const u = (name) => (cache.has(name) ? cache.get(name) : cache.set(name, gl.getUniformLocation(program, name)).get(name));
    return (shared = { gl, u, glCanvas });
  };

  function wrap({ root, strength, hits, accent }) {
    let begin = 0;
    for (let at = root; at; at = at.parentElement) begin += Number(at.dataset?.start ?? 0) || 0;
    const box = "position:absolute;left:0;top:0;width:1920px;height:1080px;";
    // A static <canvas content="drawable"> in the markup tells the renderer to pin one worker:
    // Chrome cannot run drawElementImage across workers.
    // The render's runtime can drop the static canvas; make one then.
    const source = root.querySelector(":scope > canvas[content=drawable]") ?? document.createElement("canvas");
    source.setAttribute("content", "drawable");
    [source.width, source.height] = [1920, 1080];
    // Paint while the clip is still hidden, so the first visible frame has a paint record.
    source.style.cssText = box;
    source.style.setProperty("visibility", "visible", "important");
    const content = document.createElement("div");
    content.setAttribute("drawable", "");
    // v5: the shader output covers its own source by design; tell the layout check.
    content.setAttribute("data-layout-allow-occlusion", "");
    const bg = getComputedStyle(root).backgroundColor;
    content.style.cssText = `position:relative;width:1920px;height:1080px;overflow:hidden;background:${bg === "rgba(0, 0, 0, 0)" ? "#000" : bg};`;
    for (const child of [...root.children])
      if (child !== source && !/^(SCRIPT|STYLE|AUDIO)$/.test(child.tagName)) content.appendChild(child);
    // The runtime sets display:none on images in hidden clips; keep them decoded for the first frame.
    for (const img of content.querySelectorAll("img")) img.style.setProperty("display", img.style.display || "block", "important");
    source.appendChild(content);
    const output = document.createElement("canvas");
    [output.width, output.height] = [1920, 1080];
    output.style.cssText = box + "pointer-events:none;background:#000;";
    output.setAttribute("data-layout-allow-occlusion", "");
    root.append(source, output);

    // v5: one shared WebGL context for every wrapped section (Chrome keeps ~16 live contexts; the film wraps ~30).
    // Each section blits the shared result into its own 2D output canvas.
    const { gl, u, glCanvas } = sharedGl();
    const outContext = output.getContext("2d");
    const [rimL, rimR, bezelRgb] = [rgb(accent), rgb("#a9c8ff"), rgb("#030503")];
    const context = source.getContext("2d");

    const strengthAt = (t) => {
      let s = strength;
      for (const [at, peak, decay] of hits) {
        if (t < at) continue;
        const k = Math.max(0, 1 - (t - at) / decay);
        s = Math.max(s, s + (peak - s) * k * k);
      }
      return Math.min(1, Math.max(0, s));
    };
    let now = 0;
    source.onpaint = () => {
      context.reset();
      try {
        context.drawElementImage(content, 0, 0);
      } catch {
        return;
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      context.reset();
      const o = options(strengthAt(now));
      const time = now * 0.5;
      gl.viewport(0, 0, 1920, 1080);
      gl.uniform2f(u("uResolution"), 1920, 1080);
      gl.uniform1f(u("uTime"), time);
      for (const [name, key] of [
        ["uWave", "wave"], ["uJitter", "jitter"], ["uCrease", "crease"], ["uSwitching", "switching"],
        ["uSwitchHeight", "switchingHeight"], ["uBloom", "bloom"], ["uAberration", "aberration"], ["uAcBeat", "acBeat"],
        ["uGrain", "grain"], ["uScanlines", "scanlines"], ["uVignette", "vignette"], ["uSaturation", "saturation"],
        ["uExposure", "exposure"], ["uBarrel", "barrel"], ["uRim", "rim"],
      ])
        gl.uniform1f(u(name), o[key]);
      gl.uniform1f(u("uCreaseNoise"), noiseCpu(time, time));
      gl.uniform1f(u("uMaxX"), 1);
      gl.uniform3f(u("uBezel"), ...bezelRgb);
      gl.uniform3f(u("uRimL"), ...rimL);
      gl.uniform3f(u("uRimR"), ...rimR);
      gl.uniform1i(u("uContent"), 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      outContext.drawImage(glCanvas, 0, 0);
    };
    // v5: only sections near their own window repaint, so ~30 wraps do not all paint every frame.
    const length = Number(root.closest("[data-duration]")?.dataset.duration) || Infinity;
    window.addEventListener("hf-seek", (event) => {
      now = event.detail.time - begin;
      if (now < -1 || now > length + 0.5) return;
      source.requestPaint();
    });
    source.requestPaint();
  }

  window.RsiGlass = { wrap };
})();
