/* World Pulse: a live 3D globe of the world's networks, drawn in fine particles (plain WebGL2, no libraries).
   Under it all, the Earth painted in natural colour (a layer, on at first: earth-paint-*.jpg, tools/globe-paint.py).
   Around the globe: a layer list with a freshness word per layer and a colour key, tap or click to select a point
   (a ring follows it), one rotating headline figure, a guided tour, "above me" (what is over the visitor's own spot),
   a replay of the last 24 hours, share links that reopen a view, and a render scale that drops if frames do.
   Mars and the Moon: other worlds to switch to, each a sharp textured sphere with its real face, lighting, labelled
   places and landing sites, and its own tour (mars-4k.jpg, moon-4k.jpg).
   The sky: real stars and constellations (sky.json) and the Moon at its true place and phase (moon.json).
   The sea (ocean.json): currents, swell, a surf report for well-known breaks, wave buoys and tide stations.
   Static layers come from data/globe/world.json (tools/globe-data.mjs), markets from data/globe/markets.json
   (tools/globe-markets.mjs); aircraft, ships, trains and road counts are fetched live in the visitor's browser. */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const EMBED = /[?&]embed/.test(location.search), QS = new URLSearchParams(location.search);
  if (EMBED) { document.body.classList.add("embed"); $("#panel").open = false; }
  const DCMODE = QS.has("dc");                                       // ?dc: the data centre globe for odcmatrix.com (ODC Matrix, once Only Data Centers)
  if (DCMODE) document.body.classList.add("dcmode");
  // The page around the data centre globe says where its own column starts, so the info panel lines up with it.
  if (DCMODE) addEventListener("message", (e) => {
    if (e.source !== parent || !e.data || e.data.type !== "odc-align") return;
    const x = Number(e.data.left);
    if (x >= 0 && x < innerWidth / 2) document.body.style.setProperty("--dock-left", x + "px");
  });
  const SMALL = Math.min(innerWidth, innerHeight) < 620;
  if (SMALL) $("#panel").open = false;
  // Fewer particles on phones and on machines with little memory or few cores, so the frame rate holds.
  const LITE = SMALL || (navigator.deviceMemory || 8) <= 4 || (navigator.hardwareConcurrency || 8) <= 4;
  let PLANET = "earth";                                             // "earth" or "mars": which globe is in the middle (setPlanet)
  const canvas = $("#gl");
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
  if (!gl) { const m = $("#msg"); m.style.display = "grid"; m.textContent = "This visualization needs WebGL 2, which this browser doesn't offer."; return; }

  /* ---------- maths ---------- */
  const DEG = Math.PI / 180, EARTH = 6371000;
  const ll = (lon, lat, r = 1) => { const a = lat * DEG, b = lon * DEG, c = Math.cos(a); return [r * c * Math.sin(b), r * Math.sin(a), r * c * Math.cos(b)]; };
  const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const persp = (fovy, asp, n, f) => { const t = 1 / Math.tan(fovy / 2); return [t / asp, 0, 0, 0, 0, t, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, (2 * f * n) / (n - f), 0]; };
  const lookAt = (eye) => { const z = norm(eye), x = norm(cross([0, 1, 0], z)), y = cross(z, x); return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]; };
  const mul = (a, b) => { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };
  // East and north unit vectors at a place, to turn a compass heading into a direction on the sphere.
  const heading = (lon, lat, trk) => { const a = lat * DEG, b = lon * DEG, t = trk * DEG, e = [Math.cos(b), 0, -Math.sin(b)], n = [-Math.sin(a) * Math.sin(b), Math.cos(a), -Math.sin(a) * Math.cos(b)]; return [n[0] * Math.cos(t) + e[0] * Math.sin(t), n[1] * Math.cos(t) + e[1] * Math.sin(t), n[2] * Math.cos(t) + e[2] * Math.sin(t)]; };
  const rnd = Math.random;

  /* ---------- WebGL helpers ---------- */
  // ?dc: the data centre globe wears Only Data Centers' electric blue: the violet limb, halo and night sea turn blue
  function blueSky(src) {
    return src.replace("vec3(0.55, 0.2, 1.0)", "vec3(0.1, 0.45, 1.0)").replace("vec3(1.0, 0.25, 0.8), vec3(0.5, 0.3, 1.0)", "vec3(0.15, 0.5, 1.0), vec3(0.1, 0.42, 1.0)")
      .replace("vec3(0.012, 0.008, 0.04)", "vec3(0.006, 0.012, 0.04)");
  }
  function program(vs, fs) {
    const mk = (type, src) => { const s = gl.createShader(type); if (DCMODE) src = blueSky(src); gl.shaderSource(s, "#version 300 es\nprecision highp float;\n" + src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error("shader:", gl.getShaderInfoLog(s), src); return s; };
    const p = gl.createProgram(); gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) console.error("link:", gl.getProgramInfoLog(p));
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }
  // A drawable: one interleaved float buffer; layout = [[attribute name, floats], ...].
  function mesh(prog, layout, data, mode, dynamic) {
    const vao = gl.createVertexArray(), buf = gl.createBuffer(), stride = layout.reduce((n, l) => n + l[1], 0);
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    let off = 0;
    for (const [name, size] of layout) { const loc = gl.getAttribLocation(prog.p, name); if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, off * 4); } off += size; }
    const m = { vao, buf, stride, mode, count: 0, prog,
      set(arr) { const f = arr instanceof Float32Array ? arr : new Float32Array(arr); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, f, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW); m.count = f.length / stride; } };
    if (data) m.set(data);
    gl.bindVertexArray(null);
    return m;
  }

  // Shared: how visible a place on the globe is from the camera. The far side is hidden completely (since 2026-12-12):
  // at even 5% the hundreds of thousands of dots and streaks back there added up to a haze across the near side.
  const VIS = `uniform vec3 uCam; float vis(vec3 n){ return smoothstep(-0.03, 0.05, dot(n, uCam) - 1.0); }`;
  const DOT_FS = `in vec4 vColor; out vec4 o; void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.12, d); o = vec4(vColor.rgb, vColor.a * a); }`;

  const P_POINT = program(`in vec3 aPos; in vec4 aColor; in float aSize; in float aSeed;
    uniform mat4 uMVP; uniform float uTime, uPx, uLift, uReveal, uSunMix, uTwinkle, uWave, uAlpha, uKeep, uBig; uniform vec3 uSun; ${VIS}
    out vec4 vColor;
    void main(){ vec3 n = normalize(aPos); gl_Position = uMVP * vec4(aPos * (1.0 + uLift), 1.0);
      float tw = 1.0 - uTwinkle * (0.5 + 0.5 * sin(uTime * (1.0 + aSeed * 2.0) + aSeed * 60.0));
      float day = smoothstep(-0.12, 0.2, dot(n, uSun));
      vec3 c = uSunMix > 1.5 ? aColor.rgb : mix(aColor.rgb, mix(aColor.rgb * vec3(0.3, 0.27, 0.62), aColor.rgb * 1.2 + vec3(0.05, 0.08, 0.1), day), uSunMix);
      float dusk = exp(-pow(dot(n, uSun) * 7.0, 2.0)) * min(uSunMix, 1.0);            // a warm band along the terminator
      c += vec3(1.0, 0.45, 0.25) * dusk * 0.35;
      float nightOnly = uSunMix > 1.5 ? 1.0 - smoothstep(-0.18, 0.06, dot(n, uSun)) : 1.0;
      float wv = pow(0.5 + 0.5 * sin(dot(n, vec3(0.6, 0.3, 0.74)) * 16.0 - uTime * 1.3 + aSeed * 0.8), 10.0) * uWave;   // light sweeping across the surface
      float show = step(aSeed, uReveal * 1.02) * max(step(aSeed, uKeep), step(uBig, aSize));   // zoomed out, the small ones thin out
      vColor = vec4(c + wv * 0.25, aColor.a * vis(n) * tw * show * nightOnly * (1.0 + wv * 2.2) * uAlpha); gl_PointSize = max(1.0, aSize * uPx); }`, DOT_FS);

  // Data centres: unlike any other dot, a small diamond with a heartbeat (two quick flashes, then rest) and a ring of
  // light spreading out from it on each beat, every centre on its own moment. Reduced motion: still, no ring.
  const P_DC = program(`in vec3 aPos; in vec4 aColor; in float aSize; in float aSeed;
    uniform mat4 uMVP; uniform float uTime, uPx, uLift, uMotion, uKeep; ${VIS}
    out vec4 vColor; out float vPh, vBeat;
    void main(){ vec3 n = normalize(aPos); gl_Position = uMVP * vec4(aPos * (1.0 + uLift), 1.0);
      float ph = fract(uTime * 0.45 + aSeed);                                          // one beat every ~2.2 s
      float beat = (exp(-pow(ph * 20.0, 2.0)) + exp(-pow((1.0 - ph) * 20.0, 2.0)) + 0.75 * exp(-pow((ph - 0.17) * 20.0, 2.0))) * uMotion;
      vPh = ph; vBeat = beat; vColor = vec4(mix(aColor.rgb, vec3(1.0), clamp(beat, 0.0, 1.0) * 0.65), aColor.a * vis(n) * step(aSeed, uKeep));
      gl_PointSize = max(9.0, aSize * uPx * 6.5); }`,
    `in vec4 vColor; in float vPh, vBeat; uniform float uMotion; out vec4 o;
    void main(){ vec2 q = (gl_PointCoord - 0.5) * 2.0; float d = length(q), dm = abs(q.x) + abs(q.y);
      float core = smoothstep(0.24, 0.14, dm) * (0.75 + 0.9 * vBeat);                  // the diamond
      float glow = exp(-d * d * 18.0) * 0.35 * (0.4 + vBeat);                          // a soft halo that swells on the beat
      float r = 0.18 + vPh * 0.8, ring = smoothstep(0.075, 0.0, abs(d - r)) * pow(1.0 - vPh, 1.3) * uMotion;   // the ring spreading out
      float a = max(max(core, glow), ring); if (a < 0.01) discard;
      vec3 c = mix(vColor.rgb, vec3(0.45, 0.95, 1.0), ring / max(a, 1e-3) * 0.85);   // the ring in cyan, the diamond in its own pink
      o = vec4(c, vColor.a * a); }`);

  const P_LINE = program(`in vec3 aPos; in vec4 aColor; in float aDist;
    uniform mat4 uMVP; uniform float uLift; ${VIS}
    out vec4 vColor; out float vDist;
    void main(){ vec3 n = normalize(aPos); gl_Position = uMVP * vec4(aPos * (1.0 + uLift), 1.0); vColor = vec4(aColor.rgb, aColor.a * vis(n)); vDist = aDist; }`,
    `in vec4 vColor; in float vDist; uniform float uTime, uPulse, uFreq, uSpeed, uGradF, uGradMix; uniform vec3 uHot, uTint; out vec4 o;
    void main(){ float w = pow(fract(vDist * uFreq - uTime * uSpeed), 7.0) * uPulse;                 // a bright head with a fading tail
      vec3 base = mix(vColor.rgb, uTint, uGradMix * (0.5 + 0.5 * sin(vDist * uGradF + uTime * 0.15)));
      o = vec4(mix(base, uHot, clamp(w, 0.0, 1.0)), vColor.a * (1.0 + w * 7.0)); }`);

  // Particles that travel along a great-circle arc from A to B (airline routes).
  const P_FLOW = program(`in vec3 aA; in vec3 aB; in float aPhase; in float aSpeed; in vec4 aColor; in float aSize;
    uniform mat4 uMVP; uniform float uTime, uPx; ${VIS}
    out vec4 vColor;
    void main(){ float t = fract(aPhase + uTime * aSpeed); float w = acos(clamp(dot(aA, aB), -1.0, 1.0)); float s = max(sin(w), 1e-4);
      vec3 p = (sin((1.0 - t) * w) * aA + sin(t * w) * aB) / s; float lift = 1.0 + (0.012 + w * 0.07) * sin(3.14159 * t);
      gl_Position = uMVP * vec4(p * lift, 1.0); vColor = vec4(aColor.rgb, aColor.a * vis(p) * sin(3.14159 * t)); gl_PointSize = max(1.0, aSize * uPx); }`, DOT_FS);

  // The same packets at a fixed small height, for the ?dc internet's fibre links (which follow the ground, not flight arcs).
  const P_FLOWLOW = program(`in vec3 aA; in vec3 aB; in float aPhase; in float aSpeed; in vec4 aColor; in float aSize;
    uniform mat4 uMVP; uniform float uTime, uPx; ${VIS}
    out vec4 vColor;
    void main(){ float t = fract(aPhase + uTime * aSpeed); float w = acos(clamp(dot(aA, aB), -1.0, 1.0)); float s = max(sin(w), 1e-4);
      vec3 p = (sin((1.0 - t) * w) * aA + sin(t * w) * aB) / s;
      gl_Position = uMVP * vec4(p * 1.0026, 1.0); vColor = vec4(aColor.rgb, aColor.a * vis(p) * smoothstep(0.0, 0.08, t) * smoothstep(1.0, 0.92, t)); gl_PointSize = max(1.0, aSize * uPx); }`, DOT_FS);

  // Packets along a multi-segment route (?dc: railways, roads, cables). Each vertex is one segment's copy of a packet: aS and
  // aL are where the segment starts and how long it is, as fractions of the route; the copy shows only while the packet's
  // position along the whole route (one clock, aPhase + time * aSpeed) is inside its segment.
  const P_PATHFLOW = program(`in vec3 aA; in vec3 aB; in float aS; in float aL; in float aPhase; in float aSpeed; in vec4 aColor; in float aSize;
    uniform mat4 uMVP; uniform float uTime, uPx; ${VIS}
    out vec4 vColor;
    void main(){ float g = fract(aPhase + uTime * aSpeed); float u = (g - aS) / max(aL, 1e-6);
      float on = step(0.0, u) * step(u, 1.0); u = clamp(u, 0.0, 1.0);
      float w = acos(clamp(dot(aA, aB), -1.0, 1.0)); float s = max(sin(w), 1e-4);
      vec3 p = w < 1e-4 ? aA : (sin((1.0 - u) * w) * aA + sin(u * w) * aB) / s;
      gl_Position = uMVP * vec4(p * 1.0026, 1.0);
      vColor = vec4(aColor.rgb, aColor.a * on * vis(p) * smoothstep(0.0, 0.02, g) * smoothstep(1.0, 0.98, g)); gl_PointSize = on > 0.5 ? max(1.0, aSize * uPx) : 0.0; }`, DOT_FS);

  // Things that move (aircraft, ships, trains): last known place + velocity, carried forward in the shader, with a fading trail.
  const P_MOVER = program(`in vec3 aPos; in vec3 aVel; in float aT0; in float aLag; in vec4 aColor; in float aSize; in float aAlt;
    uniform mat4 uMVP; uniform float uNow, uPx; ${VIS}
    out vec4 vColor;
    void main(){ float dt = clamp(uNow - aT0, 0.0, 600.0) - aLag; vec3 p = normalize(aPos + aVel * dt);
      gl_Position = uMVP * vec4(p * (1.0 + aAlt), 1.0); vColor = vec4(aColor.rgb, aColor.a * vis(p) * (0.65 + 0.35 * sin(uNow * 5.0 - aLag * 0.08))); gl_PointSize = max(1.0, aSize * uPx); }`, DOT_FS);

  // Satellites: each one is carried round its real orbit in the shader (Kepler's equation), then turned with the Earth.
  const P_SAT = program(`in vec4 aEl1; in vec4 aEl2; in float aLag;
    uniform mat4 uMVP; uniform float uNow, uPx, uGmst, uSz; uniform vec4 uTint; ${VIS}
    out vec4 vColor;
    void main(){ float t = uNow - aLag, e = aEl1.y, M = aEl2.y + aEl2.z * t, E = M;
      for (int k = 0; k < 4; k++) E -= (E - e * sin(E) - M) / (1.0 - e * cos(E));
      float xv = aEl1.x * (cos(E) - e), yv = aEl1.x * sqrt(1.0 - e * e) * sin(E), cw = cos(aEl2.x), sw = sin(aEl2.x);
      float xp = cw * xv - sw * yv, yp = sw * xv + cw * yv, ci = cos(aEl1.z), si = sin(aEl1.z), O = aEl1.w - uGmst;
      vec3 p = vec3(sin(O) * xp + cos(O) * ci * yp, si * yp, cos(O) * xp - sin(O) * ci * yp);
      gl_Position = uMVP * vec4(p, 1.0); float h = aEl1.x - 1.0;
      vec3 c = uTint.w > 0.5 ? uTint.rgb * (0.8 + 0.4 * aEl2.w) : mix(vec3(0.25, 1.0, 0.4), vec3(0.55, 1.0, 0.6), aEl2.w);   // every satellite a green dot (debris: its tint)
      float fade = 1.0 - aLag / 30.0;
      vColor = vec4(c, (aLag > 0.0 ? 0.4 : 0.95) * fade * smoothstep(-0.05, 0.05, dot(normalize(p), uCam) - 1.0 / length(p))); gl_PointSize = max(1.0, (aLag > 0.0 ? 0.9 : 1.25) * uPx * uSz); }`, DOT_FS);

  // The Moon: points on a sphere, lit by the real sun direction; the half turned away from the camera is not drawn.
  const P_MOON = program(`in vec3 aPos; in float aAlb; in float aSeed;
    uniform mat4 uMVP; uniform vec3 uSunL, uEyeL; uniform float uPx, uTime;
    out vec4 vColor;
    void main(){ gl_Position = uMVP * vec4(aPos, 1.0);
      float lit = smoothstep(-0.04, 0.2, dot(aPos, uSunL)), face = smoothstep(0.0, 0.14, dot(aPos, normalize(uEyeL - aPos)));
      vec3 c = mix(vec3(0.62, 0.68, 0.95), vec3(1.0, 0.97, 0.9), aAlb) * (0.22 + 1.05 * aAlb);
      vColor = vec4(c * (0.035 + lit), face * (0.55 + 0.45 * aAlb) * (0.9 + 0.1 * sin(uTime * 1.3 + aSeed * 40.0))); gl_PointSize = max(1.0, (1.05 + aSeed * 0.5) * uPx); }`, DOT_FS);

  // A planet or moon as a real sphere with its map wrapped round it: every pixel casts a ray from the camera, finds where
  // it meets the sphere, and looks that spot up in the map, so the picture stays sharp however far you zoom in.
  // uKind 1: Mars (dusty air at the edge, warm dusk); 0: the Moon (airless, hard light).
  const P_BODY = program(`in vec2 aUV; out vec2 vN; void main(){ vN = aUV; gl_Position = vec4(aUV, 0.0, 1.0); }`,
    `in vec2 vN; uniform sampler2D uTex; uniform vec3 uEye, uC, uSun; uniform mat3 uCamRot, uBody; uniform float uR, uKind, uNight, uFade, uDetA; uniform vec2 uTan; uniform sampler2D uDet; uniform vec4 uBox; out vec4 o;
    void main(){
      vec3 d = uCamRot * normalize(vec3(vN * uTan, -1.0)), oc = uEye - uC;
      float b = dot(oc, d), h = b * b - (dot(oc, oc) - uR * uR);
      if (h < 0.0 || b > 0.0) discard;
      vec3 n = (oc + d * (-b - sqrt(h))) / uR, l = uBody * n;
      float u = atan(l.x, l.z) / 6.2831853 + 0.5, v = 0.5 - asin(clamp(l.y, -1.0, 1.0)) / 3.14159265;
      vec2 uv = vec2(u, v), ua = vec2(fract(u + 0.5) - 0.5, v), gx = dFdx(uv), gy = dFdy(uv), ax = dFdx(ua), ay = dFdy(ua);
      if (dot(ax, ax) + dot(ay, ay) < dot(gx, gx) + dot(gy, gy)) { gx = ax; gy = ay; }       // no blurred seam where the map's two ends meet
      vec3 c = textureGrad(uTex, uv, gx, gy).rgb;
      if (uDetA > 0.0) {                                                            // zoomed in: NASA's sharp picture of the area in view
        float lo = atan(l.x, l.z) * 57.2957795, la = asin(clamp(l.y, -1.0, 1.0)) * 57.2957795; if (lo < uBox.x - 1.0) lo += 360.0;
        vec2 q = vec2((lo - uBox.x) / (uBox.z - uBox.x), (uBox.w - la) / (uBox.w - uBox.y));
        if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0) {
          vec3 dc = texture(uDet, q).rgb; float gr = (dc.r + dc.g + dc.b) / 3.0; dc = clamp((vec3(gr) + (dc - gr) * 1.18) * 1.06 + 0.015, 0.0, 1.0);   // the painted map's colour lift
          float e = min(min(q.x, 1.0 - q.x), min(q.y, 1.0 - q.y)); c = mix(c, dc, uDetA * smoothstep(0.0, 0.07, e)); } }
      float lit = dot(n, uSun), face = max(dot(n, -d), 0.0), rim = pow(1.0 - face, 3.0);
      if (uKind > 1.5) {                                                            // the painted Earth: night side, dusk, sun glint on the sea, blue air at the edge
        float day = smoothstep(-0.1, 0.22, lit), wet = smoothstep(0.04, 0.16, c.b - max(c.r, c.g));
        c *= mix(uNight * vec3(0.55, 0.62, 1.0), vec3(1.0), day) * (0.85 + 0.3 * max(lit, 0.0));
        c += vec3(1.0, 0.45, 0.22) * smoothstep(-0.06, 0.08, lit) * (1.0 - smoothstep(0.08, 0.3, lit)) * 0.06;
        c += vec3(0.75, 0.85, 1.0) * pow(max(dot(reflect(-uSun, n), -d), 0.0), 36.0) * wet * day * 0.35;
        c = mix(c, vec3(0.35, 0.62, 1.0) * (0.25 + 0.75 * day), rim * 0.6);
      } else if (uKind > 0.5) { float day = smoothstep(-0.08, 0.24, lit);
        c = pow(c, vec3(0.98)) * 1.02 * mix(uNight, 1.0, day) * (0.86 + 0.26 * max(lit, 0.0));
        c += vec3(1.0, 0.42, 0.22) * smoothstep(-0.02, 0.14, lit) * (1.0 - smoothstep(0.14, 0.45, lit)) * 0.07;
        c = mix(c, c * vec3(1.32, 0.66, 0.5), 0.55);                              // the red planet: its rust pushed redder so it reads at a glance
        c = mix(c, vec3(1.0, 0.38, 0.24), rim * 0.55 * (0.2 + 0.8 * day));
      } else { c = pow(c, vec3(1.08)) * vec3(1.0, 0.98, 0.94) * 1.2 * mix(uNight, 1.0, smoothstep(-0.015, 0.09, lit)) * (0.72 + 0.42 * max(lit, 0.0)); }
      o = vec4(c, clamp(h / max(fwidth(h), 1e-7), 0.0, 1.0) * uFade);
    }`);

  // The Sun: drawn by ray, like the worlds, but made of light. A boiling surface (granules, brighter faculae, slowly
  // turning sunspots, darker towards the edge), flame-like prominences just off the limb and a streaked corona fading
  // far out. uOcc: the planet at the origin hides it (in another world's sky); uGlow scales the corona.
  const P_SUN = program(`in vec2 aUV; out vec2 vN; void main(){ vN = aUV; gl_Position = vec4(aUV, 0.0, 1.0); }`,
    `in vec2 vN; uniform vec3 uEye, uC; uniform mat3 uCamRot; uniform vec2 uTan; uniform float uR, uTime, uOcc, uGlow; out vec4 o;
    float h3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
    float vn(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y),
                 mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
    float fbm(vec3 p){ float s = 0.0, a = 0.5; for (int k = 0; k < 4; k++) { s += a * vn(p); p *= 2.03; a *= 0.5; } return s; }
    void main(){
      vec3 d = uCamRot * normalize(vec3(vN * uTan, -1.0));
      if (uOcc > 0.5) { float b0 = dot(uEye, d), h0 = b0 * b0 - (dot(uEye, uEye) - 1.0); if (h0 > 0.0 && b0 < 0.0) discard; }
      vec3 oc = uEye - uC; float b = dot(oc, d); if (b > 0.0) discard;
      float dd = max(dot(oc, oc) - b * b, 0.0), x = sqrt(dd) / uR, h = uR * uR - dd;
      vec3 v = normalize(oc - d * b), col = vec3(0.0); float a = 0.0;
      if (h > 0.0) {
        vec3 n = (oc + d * (-b - sqrt(h))) / uR; float mu = max(dot(n, -d), 0.0);
        float g = fbm(n * 16.0 + vec3(0.0, uTime * 0.12, uTime * 0.05)), g2 = fbm(n * 48.0 - vec3(uTime * 0.35)), sp = smoothstep(0.66, 0.74, fbm(n * 3.0 + vec3(7.0, uTime * 0.008, 0.0)));
        vec3 c = mix(vec3(0.9, 0.24, 0.02), vec3(1.0, 0.72, 0.3), pow(mu, 0.65)) * (0.34 + 0.4 * mu);
        c *= 0.62 + 0.55 * g + 0.2 * g2; c *= 1.0 - 0.85 * sp;
        c += vec3(1.0, 0.62, 0.2) * smoothstep(0.6, 0.8, g2) * 0.14 * mu;
        col = c; a = 1.0;
      } else {
        float streak = fbm(v * 5.0 + vec3(uTime * 0.02)), flame = smoothstep(0.55, 0.8, fbm(v * 9.0 + vec3(0.0, uTime * 0.25, 0.0))) * exp(-(x - 1.0) * 22.0);
        float glow = uGlow * (exp(-(x - 1.0) * 3.2) * 0.95 + exp(-(x - 1.0) * 0.65) * 0.28) * (0.65 + 0.7 * streak);
        col = vec3(1.0, 0.72, 0.36) * glow + vec3(1.0, 0.35, 0.18) * flame * 1.6; a = clamp(glow + flame, 0.0, 1.0);
      }
      o = vec4(col, a);
    }`);

  // Births rise as a bright spark; deaths fall away as a dim one.
  const P_EVENT = program(`in vec3 aPos; in float aT0; in float aKind;
    uniform mat4 uMVP; uniform float uNow, uPx; ${VIS}
    out vec4 vColor;
    void main(){ float age = (uNow - aT0) / 2.6; float live = step(0.0, age) * step(age, 1.0);
      float r = 1.0 + (aKind > 0.5 ? 1.0 : -0.25) * 0.035 * age + 0.003;
      gl_Position = uMVP * vec4(aPos * r, 1.0);
      vec3 c = aKind > 0.5 ? mix(vec3(1.0, 0.95, 0.7), vec3(1.0, 0.72, 0.2), age) : mix(vec3(0.75, 0.6, 1.0), vec3(0.35, 0.2, 0.6), age);
      vColor = vec4(c, live * (1.0 - age) * (aKind > 0.5 ? 1.0 : 0.8) * vis(aPos)); gl_PointSize = max(1.0, (aKind > 0.5 ? 2.6 - age : 2.0) * uPx); }`, DOT_FS);

  // Precipitation: fine streaks that fall toward the surface wherever the satellites see rain or snow.
  const P_RAIN = program(`in vec3 aPos; in vec4 aColor; in float aSeed;
    uniform mat4 uMVP; uniform float uTime, uPx; ${VIS}
    out vec4 vColor;
    void main(){ float f = fract(uTime * (0.28 + aSeed * 0.2) + aSeed * 7.0);
      gl_Position = uMVP * vec4(aPos * (1.0 + 0.034 * (1.0 - f) + 0.002), 1.0);
      vColor = vec4(aColor.rgb, aColor.a * vis(aPos) * smoothstep(0.0, 0.2, f) * (0.35 + 0.65 * f)); gl_PointSize = max(1.0, (0.9 + aSeed * 0.5) * uPx); }`, DOT_FS);

  // The globe's body and atmosphere: a softly lit ocean sphere, a coloured limb and a halo that is brighter toward the sun.
  const P_ATMO = program(`in vec2 aUV; uniform mat4 uProj; uniform float uD, uS; out vec2 vUV;
    void main(){ vUV = aUV; gl_Position = uProj * vec4(aUV * uS * 1.9, -uD, 1.0); }`,
    `in vec2 vUV; uniform vec3 uSunV; uniform float uTime, uMars; out vec4 o;
    void main(){ float q = length(vUV) * 1.9; vec2 d = vUV / max(length(vUV), 1e-4);
      float side = 0.5 + 0.5 * dot(d, uSunV.xy);                                   // 1 on the sunward limb
      if (q < 1.0) {
        vec3 n = vec3(d * q, sqrt(1.0 - q * q)); float lit = dot(n, uSunV); float day = smoothstep(-0.15, 0.35, lit);
        vec3 sea = mix(mix(vec3(0.012, 0.008, 0.04), vec3(0.02, 0.07, 0.16), day), mix(vec3(0.05, 0.02, 0.03), vec3(0.3, 0.12, 0.065), day), uMars);   // Earth's sea, or Mars's bare ground
        sea += vec3(0.25, 0.5, 0.9) * pow(max(dot(reflect(-uSunV, n), vec3(0.0, 0.0, 1.0)), 0.0), 28.0) * 0.22 * (1.0 - uMars);     // sun glint
        sea += vec3(1.0, 0.4, 0.2) * exp(-pow(lit * 6.0, 2.0)) * 0.035;                                              // dusk band
        float rim = pow(q, 10.0);
        vec3 limb = mix(mix(vec3(0.55, 0.2, 1.0), vec3(0.2, 0.85, 1.0), side), mix(vec3(0.8, 0.25, 0.45), vec3(1.0, 0.6, 0.35), side), uMars);
        o = vec4(sea + limb * rim * (0.1 + 0.3 * side), 0.95);
      } else {
        float x = q - 1.0; float g = exp(-x * 20.0) * 0.5 + exp(-x * 6.0) * 0.06;
        vec3 c = mix(mix(vec3(1.0, 0.25, 0.8), vec3(0.5, 0.3, 1.0), side), vec3(0.3, 0.9, 1.0), side * exp(-x * 9.0));
        c = mix(c, mix(vec3(1.0, 0.3, 0.5), vec3(1.0, 0.62, 0.4), side), uMars);
        o = vec4(c, g * (0.45 + 0.85 * side) * (1.0 - 0.45 * uMars));                 // Mars has a thin air: a fainter halo
      } }`);

  /* ---------- post-processing: soft bloom, tone mapping, vignette, grain ---------- */
  const TRI = `out vec2 vUV; void main(){ vUV = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(vUV * 2.0 - 1.0, 0.0, 1.0); }`;
  const P_BG = program(TRI, `in vec2 vUV; uniform vec2 uOff; uniform float uAsp; out vec4 o;
    float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
    float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * n(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
    void main(){ vec2 p = (vUV - 0.5) * vec2(uAsp, 1.0) * 2.2 + uOff; float a = fbm(p), b = fbm(p * 1.7 + 11.0), c = fbm(p * 0.6 - 4.0);
      vec3 col = vec3(0.008, 0.005, 0.022) + vec3(0.42, 0.16, 0.85) * pow(a, 3.2) * 0.2 + vec3(0.05, 0.5, 0.65) * pow(b, 4.0) * 0.14 + vec3(0.9, 0.2, 0.5) * pow(c, 5.0) * 0.12;
      o = vec4(col, 1.0); }`);
  const P_DOWN = program(TRI, `in vec2 vUV; uniform sampler2D uTex; uniform float uCut; out vec4 o; void main(){ o = vec4(max(texture(uTex, vUV).rgb - uCut, 0.0), 1.0); }`);
  const P_BLUR = program(TRI, `in vec2 vUV; uniform sampler2D uTex; uniform vec2 uDir; out vec4 o;
    void main(){ vec3 c = texture(uTex, vUV).rgb * 0.227; c += (texture(uTex, vUV + uDir * 1.385).rgb + texture(uTex, vUV - uDir * 1.385).rgb) * 0.316; c += (texture(uTex, vUV + uDir * 3.231).rgb + texture(uTex, vUV - uDir * 3.231).rgb) * 0.0703; o = vec4(c, 1.0); }`);
  const P_COMP = program(TRI, `in vec2 vUV; uniform sampler2D uScene, uB1, uB2, uB3; uniform float uTime; uniform vec2 uRes; out vec4 o;
    void main(){ vec3 c = texture(uScene, vUV).rgb;
      vec3 b = texture(uB1, vUV).rgb * 0.9 + texture(uB2, vUV).rgb * 0.85 + texture(uB3, vUV).rgb * 0.8;
      c += b * 0.4;
      c = 1.0 - exp(-c * 1.08);                                                     // filmic roll-off: bright cores stay coloured
      c = mix(vec3(dot(c, vec3(0.299, 0.587, 0.114))), c, 1.22);
      c *= 1.0 - 0.42 * pow(length(vUV - 0.5) * 1.3, 2.6);
      c += (fract(sin(dot(vUV * uRes + uTime, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.016;
      o = vec4(c, 1.0); }`);
  const triVAO = gl.createVertexArray();
  let HDR = !!gl.getExtension("EXT_color_buffer_float"), RT = null;
  function makeTargets() {
    const w = canvas.width, h = canvas.height, IF = HDR ? gl.RGBA16F : gl.RGBA8, TY = HDR ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    if (RT) { for (const t of RT.all) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); } gl.deleteRenderbuffer(RT.rb); gl.deleteFramebuffer(RT.ms); }
    const tex = (tw, th) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, IF, tw, th, 0, gl.RGBA, TY, null);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return { tex: t, fbo: f, w: tw, h: th }; };
    const half = (n) => [Math.max(2, Math.round(w / n)), Math.max(2, Math.round(h / n))];
    const scene = tex(w, h), b1 = [tex(...half(2)), tex(...half(2))], b2 = [tex(...half(4)), tex(...half(4))], b3 = [tex(...half(8)), tex(...half(8))];
    const rb = gl.createRenderbuffer(), ms = gl.createFramebuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, Math.min(4, gl.getParameter(gl.MAX_SAMPLES)), IF, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, ms); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    RT = { w, h, scene, b1, b2, b3, rb, ms, all: [scene, ...b1, ...b2, ...b3] };
    if (!ok && HDR) { HDR = false; makeTargets(); }
  }
  function pass(prog, target, set) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null); gl.viewport(0, 0, target ? target.w : canvas.width, target ? target.h : canvas.height);
    gl.useProgram(prog.p); set(prog.u); gl.bindVertexArray(triVAO); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  const bindTex = (unit, t, loc) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.uniform1i(loc, unit); };
  function blur(pair, src, cut) {
    pass(P_DOWN, pair[0], (u) => { bindTex(0, src, u.uTex); gl.uniform1f(u.uCut, cut); });
    for (let i = 0; i < 2; i++) {
      pass(P_BLUR, pair[1], (u) => { bindTex(0, pair[0], u.uTex); gl.uniform2f(u.uDir, 1 / pair[0].w, 0); });
      pass(P_BLUR, pair[0], (u) => { bindTex(0, pair[1], u.uTex); gl.uniform2f(u.uDir, 0, 1 / pair[0].h); });
    }
  }

  /* ---------- camera ---------- */
  const cam = { lon: -95, lat: 34, dist: 8.5, tLon: -30, tLat: 22, tDist: 3.9, vLon: 0, vLat: 0, idle: 0, intro: 0 };
  { const a = (QS.get("at") || "").split(",").map(Number);          // a shared view: ?at=longitude,latitude,distance
    if (a.length === 3 && a.every(Number.isFinite)) { cam.lon = cam.tLon = a[0]; cam.lat = cam.tLat = Math.max(-78, Math.min(78, a[1])); cam.dist = cam.tDist = Math.max(1.176, Math.min(7.5, a[2])); cam.intro = 1; cam.idle = -45; } }
  const COARSE = matchMedia("(max-width: 900px), (pointer: coarse)").matches;
  let MVP = null, PROJ = null, VIEW = null, EYE = [0, 0, 1], W = 1, H = 1, DPR = 1, viewD = 3.9, Q = 1, RS = 1, KEEP = 1;   // KEEP: share of small points shown, fewer when zoomed out   // Q: render scale, lowered by watchPerf(); RS = DPR * Q
  function resize() {
    // phones: 1.5x is sharp enough and draws ~45% fewer pixels than 2x
    DPR = Math.min(devicePixelRatio || 1, COARSE ? 1.5 : 2); RS = DPR * Q; W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = Math.round(W * RS); canvas.height = Math.round(H * RS); makeTargets();
  }
  addEventListener("resize", resize); resize();
  let spinPaused = false;
  window._tsFlyTo = (lon, lat) => { cam.tLon = lon; cam.tLat = Math.max(-75, Math.min(75, lat)); cam.idle = 0; };
  function updateCamera(dt) {
    if (!drag.on) {
      cam.idle += dt;
      if (!spinPaused && cam.idle > (EMBED ? 0 : 2.5)) cam.tLon += dt * 3.6;                    // drift when left alone
      cam.tLon += cam.vLon * dt; cam.tLat += cam.vLat * dt; cam.vLon *= Math.pow(0.04, dt); cam.vLat *= Math.pow(0.04, dt);
    }
    cam.tLat = Math.max(-78, Math.min(78, cam.tLat)); cam.tDist = Math.max(1.176, Math.min(7.5, cam.tDist));   // zoom: 25% closer in and further out than before
    cam.intro = Math.min(1, cam.intro + dt / 3.2);
    const k = Math.min(1, dt * (cam.intro < 1 ? 1.6 : 7));
    cam.lon += (cam.tLon - cam.lon) * k; cam.lat += (cam.tLat - cam.lat) * k; cam.dist += (cam.tDist - cam.dist) * k;
    if (!window._tsCoords) window._tsCoords = { la: $("#tsLat"), lo: $("#tsLon"), al: $("#tsAlt") };
    if (window._tsCoords.la) {
      const la = cam.lat, lo = ((cam.lon % 360) + 540) % 360 - 180;
      const altKm = Math.max(120, Math.round((cam.dist - 1) * 6371));
      window._tsCoords.la.textContent = Math.abs(la).toFixed(4).padStart(7, "0") + "\u00b0 " + (la >= 0 ? "N" : "S");
      window._tsCoords.lo.textContent = Math.abs(lo).toFixed(4).padStart(8, "0") + "\u00b0 " + (lo >= 0 ? "E" : "W");
      if (window._tsCoords.al) window._tsCoords.al.textContent = altKm.toLocaleString("en-US") + " km";
    }
    const asp = W / H; viewD = 1 + (cam.dist - 1) * (asp < 1 ? Math.min(2.9, 1.12 / asp) : 1); KEEP = Math.max(0.35, Math.min(1, 1 - (cam.dist - 1.9) * 0.36));
    EYE = ll(cam.lon, cam.lat, viewD); PROJ = persp(34 * DEG, asp, 0.05, 40); VIEW = lookAt(EYE); MVP = mul(PROJ, VIEW);
  }
  // Keep it smooth: if the page runs below about 40 frames a second, draw at a lower resolution, one step at a time.
  // If a step doesn't help (the browser caps the frame rate, e.g. battery saver), undo it and stop trying.
  const perf = { n: 0, sum: 0, wait: 7, prev: 0, prevQ: 1, tried: false, lock: false };
  let FPS = 60;
  function watchPerf(raw) {
    if (raw > 0 && raw < 0.5) FPS = FPS * 0.96 + (1 / raw) * 0.04;
    if (perf.lock || raw > 0.25) return;
    if (perf.wait > 0) { perf.wait -= raw; return; }
    perf.sum += raw; if (++perf.n < 90) return;
    const avg = perf.sum / perf.n; perf.n = 0; perf.sum = 0;
    if (perf.tried) { perf.tried = false; if (avg > perf.prev * 0.92) { Q = perf.prevQ; perf.lock = true; resize(); return; } }
    if (avg > 1 / 40 && Q > 0.56) { perf.prev = avg; perf.prevQ = Q; Q = Math.max(0.55, Q * 0.8); perf.tried = true; perf.wait = 1.5; resize(); }
  }
  // The sky is infinitely far away: it is drawn with the camera's turn but not its position, and turned by the
  // sidereal angle so each star stands over the right spot on Earth. SKYM is that matrix, skyDeg the angle in degrees.
  let SKYM = null, skyDeg = 0;
  function updateSky(ms) {
    const g = gmst(ms), c = Math.cos(-g), s = Math.sin(-g), V = VIEW.slice(); V[12] = V[13] = V[14] = 0; skyDeg = g / DEG;
    SKYM = mul(mul(PROJ, V), [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
  }
  const skyDir = (ra, dec) => ll(ra - skyDeg, dec);                 // where a star stands, as a direction from the Earth's centre
  // Screen position of a sky direction, or null when it is behind the camera or hidden by the Earth.
  function projectSky(v) {
    const V = VIEW, x = V[0] * v[0] + V[4] * v[1] + V[8] * v[2], y = V[1] * v[0] + V[5] * v[1] + V[9] * v[2], z = V[2] * v[0] + V[6] * v[1] + V[10] * v[2];
    if (z > -0.05) return null;
    const b = dot(EYE, v); if (b < 0 && dot(EYE, EYE) - b * b < 1.02) return null;
    return [(PROJ[0] * x / -z * 0.5 + 0.5) * W, (0.5 - PROJ[5] * y / -z * 0.5) * H];
  }
  const hiddenByEarth = (p) => { const d = [p[0] - EYE[0], p[1] - EYE[1], p[2] - EYE[2]], t = -dot(EYE, d) / dot(d, d); if (t <= 0 || t >= 1) return false; const q = [EYE[0] + d[0] * t, EYE[1] + d[1] * t, EYE[2] + d[2] * t]; return dot(q, q) < 1; };
  const project = (p) => { const x = MVP[0] * p[0] + MVP[4] * p[1] + MVP[8] * p[2] + MVP[12], y = MVP[1] * p[0] + MVP[5] * p[1] + MVP[9] * p[2] + MVP[13], w = MVP[3] * p[0] + MVP[7] * p[1] + MVP[11] * p[2] + MVP[15]; return [(x / w * 0.5 + 0.5) * W, (0.5 - y / w * 0.5) * H]; };
  const facing = (p) => dot(norm(p), EYE) > 1.02;

  const drag = { on: false, x: 0, y: 0, moved: 0, pts: new Map(), pinch: 0 };
  let engaged = !EMBED;                                              // embedded (?dc), the wheel scrolls the host page until the globe is touched
  if (!EMBED || DCMODE) {
    canvas.addEventListener("pointerdown", (e) => { engaged = true; canvas.setPointerCapture(e.pointerId); drag.pts.set(e.pointerId, [e.clientX, e.clientY]); drag.on = true; drag.x = e.clientX; drag.y = e.clientY; drag.moved = 0; drag.pinch = 0; cam.idle = 0; cam.vLon = cam.vLat = 0; canvas.classList.add("drag"); hideHint(); stopTour(); });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag.on) { if (e.pointerType === "mouse") hover(e.clientX, e.clientY); return; }
      drag.pts.set(e.pointerId, [e.clientX, e.clientY]); cam.idle = 0;
      if (drag.pts.size >= 2) { const [a, b] = [...drag.pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (drag.pinch) cam.tDist = 1 + (cam.tDist - 1) * (drag.pinch / d); drag.pinch = d; return; }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y, s = 0.3 * (cam.dist - 0.85) / 3 * (900 / Math.max(500, H));
      drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy); if (drag.moved > 8 && follow.o) stopFollow();
      cam.tLon -= dx * s; cam.tLat += dy * s; cam.vLon = -dx * s * 30; cam.vLat = dy * s * 30;
    });
    const up = (e) => { drag.pts.delete(e.pointerId); drag.pinch = 0; if (!drag.pts.size) { drag.on = false; canvas.classList.remove("drag"); if (drag.moved < 6) tap(e.clientX, e.clientY, e.pointerType); } else { const [p] = [...drag.pts.values()]; drag.x = p[0]; drag.y = p[1]; } };
    canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("pointerleave", () => { if (!drag.on && !sel) tip.style.display = "none"; });
    canvas.addEventListener("wheel", (e) => { if (!engaged) return; e.preventDefault(); cam.tDist = 1 + (cam.tDist - 1) * Math.exp(e.deltaY * 0.0012); cam.idle = 0; hideHint(); stopTour(); }, { passive: false });
  }
  const hideHint = () => { $("#hint").style.opacity = "0"; };
  if (matchMedia("(pointer: coarse)").matches) $("#hint").textContent = Math.min(innerWidth, innerHeight) < 600 ? "Drag to spin · pinch to zoom" : "Drag to spin · pinch to zoom · tap a point for details";
  setTimeout(hideHint, 9000);

  /* ---------- layers ---------- */
  const C = { land: [0.56, 0.5, 1.0], coast: [0.62, 0.48, 1.0], cable: [0.25, 0.85, 1.0], dc: [1.0, 0.31, 0.85], air: [1.0, 0.86, 0.45], route: [0.72, 0.56, 1.0], ship: [0.37, 0.92, 0.83], rail: [0.64, 0.9, 0.3], road: [1.0, 0.6, 0.25], up: [0.29, 0.87, 0.5], down: [0.98, 0.44, 0.52] };
  if (DCMODE) Object.assign(C, { land: [0.25, 0.55, 1.0], coast: [0.3, 0.65, 1.0], dc: [0.1, 0.45, 1.0], route: [0.35, 0.6, 1.0] });   // ?dc: no violet
  const css = (c) => `rgb(${c.map((x) => Math.round(x * 255)).join(",")})`;
  const LAYERS = [
    { id: "paint", name: "Natural colour (painted)", color: [0.45, 0.82, 0.5], unit: "" },    // the painted Earth under every other layer
    { id: "markets", name: "Markets & commodities", color: C.up, unit: "prices" },
    { id: "planes", name: "Air traffic", color: C.air, unit: "aircraft" },
    { id: "routes", name: "Air routes & airports", color: C.route, unit: "airports" },
    { id: "ships", name: "Shipping", color: C.ship, unit: "ports" },
    { id: "rail", name: "Rail", color: C.rail, unit: "lines" },
    { id: "roads", name: "Road traffic", color: C.road, unit: "roads" },
    { id: "net", name: "Internet: cables & data centres", color: C.cable, unit: "data centres" },
    { id: "power", name: "Energy: power stations", color: [1, 0.85, 0.3], unit: "" },
    { id: "mil", name: "Military bases", color: [0.82, 0.92, 0.42], unit: "" },
    { id: "quakes", name: "Earthquakes (24 h)", color: [1, 0.35, 0.3], unit: "" },
    { id: "events", name: "Wildfires, storms & volcanoes", color: [1, 0.55, 0.15], unit: "" },
    { id: "fires", name: "Wildfire hotspots (satellite)", color: [1, 0.45, 0.15], unit: "" },
    { id: "balloons", name: "Weather balloons", color: [0.92, 0.95, 1], unit: "" },
    { id: "buoys", name: "Ocean buoys", color: [0.35, 0.85, 1], unit: "" },
    { id: "rad", name: "Radiation (Safecast)", color: [0.55, 1, 0.4], unit: "sensors" },
    { id: "aurora", name: "Aurora", color: [0.4, 1, 0.6], unit: "" },
    { id: "sats", name: "Satellites in orbit", color: [0.3, 1, 0.45], unit: "" },
    { id: "space", name: "Space station", color: [1, 1, 1], unit: "" },
    { id: "debris", name: "Space debris", color: [0.72, 0.72, 0.8], unit: "pieces" },
    { id: "neo", name: "Asteroids passing Earth", color: [1, 0.8, 0.5], unit: "" },
    { id: "moon", name: "The Moon", color: [0.92, 0.93, 1], unit: "" },
    { id: "sky", name: "Constellations", color: [0.6, 0.66, 1], unit: "" },
    { id: "rain", name: "Weather: precipitation", color: [0.45, 0.75, 1], unit: "" },
    { id: "clouds", name: "Weather: clouds", color: [0.85, 0.92, 1], unit: "", off: true },          // off: starts switched off
    { id: "cur", name: "Ocean currents", color: [0.25, 0.7, 1], unit: "" },
    { id: "surf", name: "Waves & surf", color: [0.3, 0.95, 0.8], unit: "" },
    { id: "tide", name: "Tides", color: [0.55, 1, 0.9], unit: "" },
    { id: "wind", name: "Wind & jet stream", color: [0.5, 0.92, 1], unit: "" },
    { id: "temp", name: "Temperature", color: [1, 0.62, 0.25], unit: "", off: true },
    { id: "pop", name: "Population", color: [1, 0.45, 0.75], unit: "people" },
    { id: "vital", name: "Births & deaths", color: [1, 0.85, 0.5], unit: "today" },
  ];
  // How fresh each layer is, in a word next to its dot. "part": a worldwide static map with live data for one region.
  const WORD = { live: "Live", part: "Part live", delay: "Delayed", static: "Static", model: "Modelled", off: "" };
  const TRAMP = [[-40, [0.7, 0.3, 1]], [-20, [0.3, 0.4, 1]], [-5, [0.2, 0.8, 1]], [5, [0.3, 1, 0.7]], [15, [0.9, 1, 0.3]], [25, [1, 0.65, 0.15]], [35, [1, 0.25, 0.2]], [45, [1, 0.4, 0.8]]];   // temperature colours, °C
  const MIL = [["Military base", [0.85, 0.95, 0.4]], ["Military airfield", [0.6, 0.88, 1]], ["Naval base", [0.35, 0.6, 1]], ["Barracks", [0.75, 0.8, 0.5]], ["Range or training area", [1, 0.62, 0.35]]];
  const FUEL = [["Solar", [1, 0.85, 0.25]], ["Wind", [0.6, 1, 0.95]], ["Hydro", [0.25, 0.55, 1]], ["Nuclear", [0.6, 1, 0.4]], ["Gas", [1, 0.55, 0.2]], ["Coal", [0.95, 0.3, 0.3]], ["Oil", [0.8, 0.45, 0.25]], ["Biomass", [0.55, 0.85, 0.35]], ["Geothermal", [1, 0.4, 0.7]], ["Other", [0.7, 0.6, 1]]];
  const L = {}, QON = new Set((QS.get("on") || "").split(",")), QOFF = new Set((QS.get("off") || "").split(","));   // ?on=a,b&off=c from a shared link
  for (const l of LAYERS) {
    const start = QON.has(l.id) ? true : QOFF.has(l.id) ? false : DCMODE ? ["paint", "net"].includes(l.id) : !l.off;
    const b = document.createElement("button"); b.className = "layer"; b.type = "button"; b.style.color = css(l.color); b.setAttribute("aria-pressed", start);
    b.innerHTML = `<span class="sw"></span><span class="nm">${l.name}</span><span class="ct mono">&ndash;</span><span class="st"><span class="dot off"></span><b class="bd"></b><span class="tx">waiting for data</span></span>`;
    b.onclick = () => { l.on = !l.on; b.setAttribute("aria-pressed", l.on); };
    $("#layers").appendChild(b);
    L[l.id] = Object.assign(l, { on: start, el: b, count(n) { b.querySelector(".ct").textContent = typeof n === "number" ? n.toLocaleString("en-US") : n; }, status(kind, text) { l.kind = kind; b.querySelector(".dot").className = "dot " + (kind === "part" ? "live" : kind); const w = b.querySelector(".bd"); w.className = "bd " + kind; w.textContent = WORD[kind] || ""; b.querySelector(".tx").textContent = text; } });
  }

  // The key: what each colour and shape on the globe stands for.
  { const sw = (c) => `<i class="ks" style="background:${css(c)}"></i>`;
    const KEY = {
      paint: `${sw([0.2, 0.42, 0.75])} sea, darker where it is deep · ${sw([0.3, 0.5, 0.25])} forest · ${sw([0.82, 0.68, 0.48])} desert · ${sw([0.95, 0.96, 1])} ice. The Earth painted in its natural colours from NASA's Blue Marble, with night falling across it where the sun has really set. While it is on, the land and sea dots fade back.`,
      markets: `${sw(C.up)} spike: up on the day · ${sw(C.down)} spike: down. Taller means a bigger move. The fine bars around each exchange are single companies.`,
      planes: `${sw(C.air)} each point with a fading trail is one real aircraft, carried forward between updates.`,
      routes: `${sw(C.route)} arcs: scheduled routes (a 2014 snapshot) · ${sw([1, 1, 1])} airports. The sparks riding the arcs show direction only; they are not real flights.`,
      ships: `${sw(C.ship)} still points: ports worldwide · moving points with a trail: real ships, Baltic only.`,
      rail: `${sw(C.rail)} lines: railways worldwide · moving points: real trains, Finland only. The pulses on the lines are decoration.`,
      roads: `${sw([1, 0.32, 0.18])} peak rush hour ?? ${sw([1, 0.78, 0.28])} daytime flow ?? ${sw([0.62, 0.88, 1])} overnight ?? ${sw(C.road)} highways · bright points: live traffic counters in Finland, brighter and larger with more vehicles.`,
      net: `${sw(C.cable)} lines: communication cables · ${sw(C.dc)} diamonds: data centres, each beating with a double flash and a cyan ring of light.`,
      power: FUEL.map((f) => `${sw(f[1])} ${f[0]}`).join(" · ") + `. Larger points are bigger stations.`,
      mil: MIL.map((k) => `${sw(k[1])} ${k[0].toLowerCase()}`).join(" · ") + `. Only the sites volunteers have mapped in OpenStreetMap, so it is not a complete list.`,
      quakes: `${sw([1, 0.85, 0.4])} small → ${sw([1, 0.5, 0.2])} → ${sw([1, 0.2, 0.25])} → ${sw([1, 0.3, 0.8])} strong. Rings mark magnitude 2.5 and up.`,
      events: `${sw([1, 0.5, 0.12])} wildfire · ${sw([0.6, 0.95, 1])} severe storm (rings) · ${sw([1, 0.2, 0.2])} volcano · ${sw([0.8, 0.9, 1])} iceberg or sea ice.`,
      aurora: `${sw([0.25, 1, 0.5])} to ${sw([0.85, 0.35, 1])} curtains: the denser, the higher the chance of aurora overhead.`,
      debris: `${sw([0.72, 0.72, 0.8])} pieces of four great debris clouds (Fengyun-1C, Cosmos 2251, Iridium 33, Cosmos 1408) on their real orbits.`,
      neo: `${sw([1, 0.8, 0.5])} asteroids passing Earth this week, along their paths. Nearer ones are drawn nearer, on a squeezed scale (one lunar distance is about three Earth-radii out here); the real distance is on each card, and the direction each comes from is illustrative.`,
      fires: `${sw([1, 0.75, 0.25])} smaller ${sw([1, 0.25, 0.1])} hotter: each point a fire seen by the VIIRS instrument on NOAA-21 today or yesterday (NASA FIRMS).`,
      balloons: `${sw([0.95, 0.97, 1])} weather balloons in the air, drawn six times higher than they really fly so they stand off the surface; ${sw([0.6, 0.7, 0.85])} heard in the last 6 hours.`,
      buoys: `ocean buoys coloured by water temperature, like the Temperature layer: ${sw([0.3, 0.4, 1])} cold to ${sw([1, 0.25, 0.2])} warm.`,
      rad: `${sw([0.35, 1, 0.45])} normal background ${sw([1, 0.85, 0.25])} raised ${sw([1, 0.2, 0.25])} high: radiation dose rate at Safecast's fixed sensors.`,
      sats: `${sw([0.3, 1, 0.45])} every satellite in orbit, a green dot moving on its real orbit: low ones race round close in, the geostationary ring hangs still far out.`,
      space: `${sw([1, 1, 1])} the International Space Station, live, with its name tag · ${sw([1, 0.9, 0.6])} where its orbit takes it over the next 90 minutes (one lap) · ${sw([0.75, 0.85, 1])} the last half hour behind it.`,
      moon: `${sw([0.92, 0.93, 1])} the Moon in fine particles: where it stands, how much of it is lit and the face it shows are real, from the Lunar Reconnaissance Orbiter's pictures. It is drawn about 15 times too big and too close, so that you can see it. The ring on the Earth marks the spot where it is straight overhead.`,
      sky: `${sw([0.6, 0.66, 1])} every star in the Hipparcos catalogue, about 118,000, coloured as they are, with the Milky Way's glow and the 88 constellation figures. The galaxy holds a few hundred billion more that no map this size can show. The sky turns once a day, as it does overhead.`,
      rain: `${sw([0.45, 0.75, 1])} falling streaks where satellites see rain or snow; colour follows NASA's rate scale.`,
      clouds: `${sw([0.85, 0.92, 1])} a fine white haze where yesterday's satellite picture shows bright cloud tops. Snow and ice can read as cloud.`,
      cur: `${sw([0.15, 0.35, 1])} to ${sw([1, 1, 1])} dashed lines that creep the way the surface water flows, whiter where it runs faster. Blank along the equator, where this satellite method does not work. Slow dashes, so they read apart from the wind.`,
      surf: `${sw([0.2, 0.9, 0.75])} to ${sw([1, 0.3, 0.75])} lines running the way the swell travels, drawn where waves top 2 m, redder when taller · ${sw([1, 0.55, 0.45])} ringed points: surf breaks · ${sw([1, 0.95, 0.6])} points: wave buoys.`,
      tide: `${sw([0.3, 1, 0.9])} rising · ${sw([1, 0.45, 0.8])} falling. Each station is a short filament, taller the nearer it is to high water.`,
      wind: `${sw([0.3, 0.8, 1])} to ${sw([1, 0.6, 0.9])} low streaks: wind near the ground, running the way it blows, pinker when stronger · ${sw([1, 0.85, 0.4])} to ${sw([1, 0.3, 0.6])} high streaks: the jet stream, about 10 km up, where it tops 108 km/h.`,
      temp: TRAMP.map((s) => `${sw(s[1])} ${s[0]}°`).join(" · ") + ` C, air temperature 2 m above the ground. While this layer is on, the land and sea dots take these colours.`,
      pop: `${sw([0.75, 0.25, 1])} to ${sw([1, 1, 1])} filaments: taller and whiter means more people · ${sw([1, 0.75, 0.45])} warm points on the night side: city lights.`,
      vital: `${sw([1, 0.9, 0.5])} rising sparks: births · ${sw([0.6, 0.45, 0.9])} sinking sparks: deaths. Modelled from country rates, not records of people.`,
    };
    const box = $("#keyBody");
    if (box) box.innerHTML = `<p class="kd"><span><span class="dot live"></span>Live: updates as it happens</span><span><span class="dot delay"></span>Delayed: minutes to hours behind</span><span><span class="dot static"></span>Static: a mapped snapshot</span><span><span class="dot model"></span>Modelled: calculated from real measurements</span></p>` + LAYERS.map((l) => `<p><b style="color:${css(l.color)}">${l.name}</b><br>${KEY[l.id] || ""}</p>`).join(""); }

  const S = {};           // figures the feeds leave behind for the headline number and the tour
  const M = {};           // meshes
  const picks = [];       // things a visitor can point at: { p, kind, title, sub }
  const quad = mesh(P_ATMO, [["aUV", 2]], [-1, -1, 1, -1, -1, 1, 1, 1], gl.TRIANGLE_STRIP);
  const bodyQuad = mesh(P_BODY, [["aUV", 2]], [-1, -1, 1, -1, -1, 1, 1, 1], gl.TRIANGLE_STRIP);
  // A map for a sphere. loadInto() can be called again with a sharper picture; the old one shows until it arrives.
  const newTex = () => ({ tex: gl.createTexture(), ready: false, width: 0 });
  function loadInto(T, url, then) {
    const img = new Image();
    img.onload = () => {
      let src = img; const max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 4096);
      if (img.width > max) { src = document.createElement("canvas"); src.width = max; src.height = max / 2; src.getContext("2d").drawImage(img, 0, 0, max, max / 2); }
      gl.bindTexture(gl.TEXTURE_2D, T.tex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, src); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const ext = gl.getExtension("EXT_texture_filter_anisotropic"); if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
      T.ready = true; T.width = img.width; if (then) then(true);
    };
    img.onerror = () => { if (then) then(false); };
    img.src = url;
  }
  const IDENT = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  // Zoomed in, the one-picture painted Earth (about 10 km a pixel) goes soft, so the area in view is fetched sharp from
  // NASA GIBS (Blue Marble with shaded relief and sea-floor bathymetry, about 0.5 km a pixel) and blended in, with the
  // painted map's colour lift. A new picture is asked for only when the view moves well away or zooms a lot; two
  // textures take turns, so the old one stays until the new one is ready.
  const DET = { a: null, b: null, tex: null, box: null, loading: false, alpha: 0, at: 0 };
  function detTex() { const t = gl.createTexture(); return { tex: t, ready: false }; }
  function loadCross(T, url, then) {
    const img = new Image(); img.crossOrigin = "anonymous";
    img.onload = () => { gl.bindTexture(gl.TEXTURE_2D, T.tex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const ext = gl.getExtension("EXT_texture_filter_anisotropic"); if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
      T.ready = true; then(true); };
    img.onerror = () => then(false); img.src = url;
  }
  function wantDetail(dt) {
    const near = PLANET === "earth" && L.paint && L.paint.on && !replay.on && cam.dist < 1.95;
    DET.alpha = DET.tex ? Math.max(0, Math.min(1, DET.alpha + (near ? dt * 1.8 : -dt * 2.5))) : 0;
    if (!near || DET.loading || now() - DET.at < 0.6) return; DET.at = now();
    const span = Math.max(5, Math.min(34, (cam.dist - 1) * 40)), lat = Math.max(-80, Math.min(80, cam.lat)), lon = wrapLon(cam.lon), b = DET.box;
    if (b && Math.abs(wrapLon(lon - (b[0] + b[2]) / 2)) < (b[2] - b[0]) * 0.22 && Math.abs(lat - (b[1] + b[3]) / 2) < (b[3] - b[1]) * 0.22 && Math.abs(span / (b[3] - b[1]) - 1) < 0.45) return;
    const hl = span / 2, wl = Math.min(90, hl / Math.max(0.25, Math.cos(lat * DEG)) * 1.6);   // a little wider than tall: the screen is
    let lo0 = lon - wl, lo1 = lon + wl; if (lo0 < -180) { lo1 += -180 - lo0; lo0 = -180; } if (lo1 > 180) { lo0 -= lo1 - 180; lo1 = 180; }
    const la0 = Math.max(-90, lat - hl), la1 = Math.min(90, lat + hl), PW = 2048, PH = Math.max(256, Math.min(2048, Math.round(PW * (la1 - la0) / (lo1 - lo0) / Math.max(0.25, Math.cos(lat * DEG)))));
    const url = `https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=BlueMarble_ShadedRelief_Bathymetry&STYLES=&CRS=EPSG:4326&BBOX=${la0.toFixed(3)},${lo0.toFixed(3)},${la1.toFixed(3)},${lo1.toFixed(3)}&WIDTH=${PW}&HEIGHT=${PH}&FORMAT=image/jpeg`;
    if (!DET.a) { DET.a = detTex(); DET.b = detTex(); }
    const T = DET.tex === DET.a ? DET.b : DET.a; DET.loading = true; const box = [lo0, la0, lo1, la1];
    const give = setTimeout(() => { DET.loading = false; }, 20000);
    loadCross(T, url, (ok) => { clearTimeout(give); DET.loading = false; if (ok) { DET.tex = T; DET.box = box; } });
  }
  // The painted Earth (tools/globe-paint.py): fetched only once its layer is on; phones keep the 2k map.
  const PAINT = { tex: newTex(), asked: false };
  function wantPaint() {
    if (PAINT.asked) return; PAINT.asked = true; L.paint.status("static", "loading the painted map");
    loadInto(PAINT.tex, "../data/globe/earth-paint-2k.jpg", (ok) => {
      if (!ok) return L.paint.status("off", "the painted map could not be loaded");
      L.paint.status("static", "NASA Blue Marble, painted · night from the real sun");
      if (!LITE) loadInto(PAINT.tex, "../data/globe/earth-paint-4k.jpg");
    });
  }
  // Draws the sphere: centre c, radius r, axes [east, north, toward longitude 0] in the scene's coordinates, lit from sun.
  function drawSphere(T, c, r, ax, sun, kind, night, fade = 1, det = null) {
    const u = P_BODY.u; gl.useProgram(P_BODY.p); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.tex); gl.uniform1i(u.uTex, 0);
    gl.uniform3fv(u.uEye, EYE); gl.uniform3fv(u.uC, c); gl.uniform3fv(u.uSun, sun); gl.uniform1f(u.uR, r); gl.uniform1f(u.uKind, kind); gl.uniform1f(u.uNight, night); gl.uniform1f(u.uFade, fade);
    if (det && det.tex && det.alpha > 0) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, det.tex.tex); gl.uniform1i(u.uDet, 1); gl.uniform4f(u.uBox, det.box[0], det.box[1], det.box[2], det.box[3]); gl.uniform1f(u.uDetA, det.alpha); gl.activeTexture(gl.TEXTURE0); }
    else gl.uniform1f(u.uDetA, 0);
    gl.uniform2f(u.uTan, Math.tan(17 * DEG) * W / H, Math.tan(17 * DEG));
    gl.uniformMatrix3fv(u.uCamRot, false, [VIEW[0], VIEW[4], VIEW[8], VIEW[1], VIEW[5], VIEW[9], VIEW[2], VIEW[6], VIEW[10]]);
    gl.uniformMatrix3fv(u.uBody, false, [ax[0][0], ax[1][0], ax[2][0], ax[0][1], ax[1][1], ax[2][1], ax[0][2], ax[1][2], ax[2][2]]);
    gl.bindVertexArray(bodyQuad.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  }

  // Stars and the graticule need no data.
  const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const ramp = (stops, t) => { const x = Math.max(0, Math.min(0.9999, t)) * (stops.length - 1), i = Math.floor(x); return mix3(stops[i], stops[i + 1], x - i); };
  const STAR = [[0.6, 0.72, 1], [0.85, 0.88, 1], [1, 1, 1], [1, 0.9, 0.75], [1, 0.72, 0.6], [0.8, 0.6, 1]];
  { const a = []; for (let i = 0; i < 5200; i++) { const p = norm([rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1]), r = 14, c = STAR[(rnd() * STAR.length) | 0], big = rnd() < 0.04;
      a.push(p[0] * r, p[1] * r, p[2] * r, c[0], c[1], c[2], (big ? 0.9 : 0.12 + rnd() * rnd() * 0.6) * 20, big ? 1.9 : 0.9 + rnd() * 0.7, rnd()); }   
    M.stars = mesh(P_POINT, [["aPos", 3], ["aColor", 4], ["aSize", 1], ["aSeed", 1]], a, gl.POINTS); }
  { const a = [], put = (lon, lat) => a.push(...ll(lon, lat), 0.45, 0.36, 0.9, 0.11, 0);
    for (let lon = -180; lon < 180; lon += 30) for (let lat = -88; lat < 88; lat += 2) { put(lon, lat); put(lon, lat + 2); }
    for (let lat = -60; lat <= 60; lat += 30) for (let lon = -180; lon < 180; lon += 2) { put(lon, lat); put(lon + 2, lat); }
    M.grid = mesh(P_LINE, [["aPos", 3], ["aColor", 4], ["aDist", 1]], a, gl.LINES); }

  // Polylines stored as [lon*100, lat*100, ...] -> GL_LINES on the sphere, split so long hops follow the curve.
  function lineVerts(list, color, alpha, out = []) {
    for (const flat of list) {
      let d = 0, prev = null;
      for (let i = 0; i + 1 < flat.length; i += 2) {
        const p = ll(flat[i] / 100, flat[i + 1] / 100);
        if (prev) {
          const w = Math.acos(Math.max(-1, Math.min(1, dot(prev, p)))), n = Math.max(1, Math.ceil(w / (2.5 * DEG)));
          let a = prev;
          for (let k = 1; k <= n; k++) { const b = k === n ? p : norm([prev[0] + (p[0] - prev[0]) * k / n, prev[1] + (p[1] - prev[1]) * k / n, prev[2] + (p[2] - prev[2]) * k / n]);
            out.push(a[0], a[1], a[2], color[0], color[1], color[2], alpha, d, b[0], b[1], b[2], color[0], color[1], color[2], alpha, d + w / n); d += w / n; a = b; }
        }
        prev = p;
      }
    }
    return out;
  }
  const LINE = [["aPos", 3], ["aColor", 4], ["aDist", 1]], POINT = [["aPos", 3], ["aColor", 4], ["aSize", 1], ["aSeed", 1]];
  const pts = (rows, color, alpha, size, jitter = 0.4) => { const a = []; for (const r of rows) { const p = ll(r[0], r[1]); a.push(p[0], p[1], p[2], color[0], color[1], color[2], alpha, size * (1 - jitter / 2 + rnd() * jitter), rnd()); } return a; };

  // The data centres: [lon, lat, name, operator, page, MW, AI campus]. Normally OpenStreetMap's from world.json; with ?dc
  // (the Only Data Centers homepage) its full catalogue, AI campuses larger and violet, each card linking to the site's page.
  function setDCs(list) {
    const a = [];
    for (const d of list) {
      const p = ll(d[0], d[1]), ai = !!d[6], c = ai ? (DCMODE ? [0.1, 0.45, 1] : [0.66, 0.45, 1]) : DCMODE ? [0.5, 0.82, 1] : ramp([[1, 0.2, 0.75], [1, 0.4, 0.95], [1, 0.75, 0.95], [0.75, 0.6, 1]], rnd()), sd = rnd();
      d.sd = sd; a.push(p[0], p[1], p[2], c[0], c[1], c[2], 0.9, ai ? 2.4 + Math.min(3.2, Math.sqrt(d[5] || 100) / 13) : 1.4 + rnd() * 0.7, sd);
    }
    M.dcs = mesh(P_DC, POINT, a, gl.POINTS); L.net.count(list.length);
    for (let i = picks.length - 1; i >= 0; i--) if (picks[i].dc) picks.splice(i, 1);
    for (const d of list) picks.push({ dc: true, p: ll(d[0], d[1]), layer: "net", seed: d.sd, op: d[3] || "", kind: d[6] ? "AI campus" : "Data centre", title: d[2] || d[3] || "Data centre",
      sub: d[3] || "OpenStreetMap", odc: d[4] ? ODC_BASE + d[4] : "", mw: d[5] || 0 });
    const g = new Map(); let top = null;                               // the densest 4-degree cluster of data centres, for the tour
    for (const d of list) { const k = Math.floor(d[0] / 4) + "," + Math.floor(d[1] / 4), c = g.get(k) || g.set(k, { n: 0, lon: 0, lat: 0 }).get(k); c.n++; c.lon += d[0]; c.lat += d[1]; if (!top || c.n > top.n) top = c; }
    if (top) S.dc = { n: top.n, lon: top.lon / top.n, lat: top.lat / top.n };
    if (DCMODE) buildDcNet(list);
  }
  // ?dc: a simulated internet, shaped like the real one. Traffic doesn't run data centre to data centre: it meets at internet
  // exchanges in a few dozen hub cities (IX below, tier 3 = the world's biggest exchange markets), travels between them on
  // long-haul fibre that follows the land (ground-hugging links between neighbouring hubs on the same landmass; between
  // continents it rides the undersea cables, drawn by the net layer in violet), reaches data centres over short metro links
  // to their nearest exchange, and reaches people over access links from the biggest population centres. How busy a link is
  // follows a gravity model: big hubs near many data centres and many people trade the most. Illustrative, not measured.
  const IX = [ // [name, lat, lon, tier, landmass]  AM the Americas, OW Europe, Asia and Africa, OC Australia, NZ New Zealand
    ["Ashburn", 39.04, -77.49, 3, "AM"], ["New York", 40.71, -74.0, 3, "AM"], ["Chicago", 41.88, -87.63, 3, "AM"], ["Dallas", 32.78, -96.8, 3, "AM"],
    ["San Jose", 37.34, -121.89, 3, "AM"], ["Los Angeles", 34.05, -118.24, 2, "AM"], ["Seattle", 47.61, -122.33, 2, "AM"], ["Atlanta", 33.75, -84.39, 2, "AM"],
    ["Miami", 25.76, -80.19, 2, "AM"], ["Denver", 39.74, -104.99, 2, "AM"], ["Phoenix", 33.45, -112.07, 2, "AM"], ["Houston", 29.76, -95.37, 1, "AM"],
    ["Kansas City", 39.1, -94.58, 1, "AM"], ["Salt Lake City", 40.76, -111.89, 1, "AM"], ["Boston", 42.36, -71.06, 1, "AM"], ["Toronto", 43.65, -79.38, 2, "AM"],
    ["Montreal", 45.5, -73.57, 1, "AM"], ["Vancouver", 49.28, -123.12, 1, "AM"], ["Mexico City", 19.43, -99.13, 2, "AM"], ["Querétaro", 20.59, -100.39, 1, "AM"],
    ["Panama City", 8.98, -79.52, 1, "AM"], ["Bogotá", 4.71, -74.07, 1, "AM"], ["Lima", -12.05, -77.04, 1, "AM"], ["Santiago", -33.45, -70.67, 2, "AM"],
    ["Buenos Aires", -34.6, -58.38, 2, "AM"], ["São Paulo", -23.55, -46.63, 3, "AM"], ["Rio de Janeiro", -22.91, -43.17, 1, "AM"], ["Fortaleza", -3.73, -38.53, 2, "AM"],
    ["London", 51.51, -0.13, 3, "OW"], ["Amsterdam", 52.37, 4.9, 3, "OW"], ["Frankfurt", 50.11, 8.68, 3, "OW"], ["Paris", 48.86, 2.35, 3, "OW"],
    ["Marseille", 43.3, 5.37, 2, "OW"], ["Madrid", 40.42, -3.7, 2, "OW"], ["Lisbon", 38.72, -9.14, 1, "OW"], ["Milan", 45.46, 9.19, 2, "OW"],
    ["Zurich", 47.38, 8.54, 1, "OW"], ["Vienna", 48.21, 16.37, 1, "OW"], ["Warsaw", 52.23, 21.01, 2, "OW"], ["Stockholm", 59.33, 18.07, 2, "OW"],
    ["Copenhagen", 55.68, 12.57, 1, "OW"], ["Oslo", 59.91, 10.75, 1, "OW"], ["Helsinki", 60.17, 24.94, 1, "OW"], ["Dublin", 53.35, -6.26, 2, "OW"],
    ["Brussels", 50.85, 4.35, 1, "OW"], ["Prague", 50.08, 14.44, 1, "OW"], ["Bucharest", 44.43, 26.1, 1, "OW"], ["Sofia", 42.7, 23.32, 1, "OW"],
    ["Athens", 37.98, 23.73, 1, "OW"], ["Istanbul", 41.01, 28.98, 2, "OW"], ["Kyiv", 50.45, 30.52, 1, "OW"], ["Moscow", 55.76, 37.62, 2, "OW"],
    ["Novosibirsk", 55.01, 82.93, 1, "OW"], ["Almaty", 43.24, 76.95, 1, "OW"], ["Tel Aviv", 32.09, 34.78, 1, "OW"], ["Tehran", 35.69, 51.39, 1, "OW"],
    ["Riyadh", 24.71, 46.68, 1, "OW"], ["Dubai", 25.2, 55.27, 2, "OW"], ["Cairo", 30.04, 31.24, 1, "OW"], ["Djibouti", 11.59, 43.15, 1, "OW"],
    ["Nairobi", -1.29, 36.82, 1, "OW"], ["Johannesburg", -26.2, 28.05, 2, "OW"], ["Cape Town", -33.92, 18.42, 1, "OW"], ["Lagos", 6.52, 3.38, 1, "OW"],
    ["Accra", 5.6, -0.19, 1, "OW"], ["Casablanca", 33.57, -7.59, 1, "OW"], ["Mumbai", 19.08, 72.88, 3, "OW"], ["Delhi", 28.61, 77.21, 2, "OW"],
    ["Chennai", 13.08, 80.27, 2, "OW"], ["Bangalore", 12.97, 77.59, 1, "OW"], ["Singapore", 1.35, 103.82, 3, "OW"], ["Kuala Lumpur", 3.14, 101.69, 1, "OW"],
    ["Jakarta", -6.21, 106.85, 2, "OW"], ["Bangkok", 13.76, 100.5, 1, "OW"], ["Hanoi", 21.03, 105.85, 1, "OW"], ["Hong Kong", 22.32, 114.17, 3, "OW"],
    ["Guangzhou", 23.13, 113.26, 1, "OW"], ["Shanghai", 31.23, 121.47, 2, "OW"], ["Beijing", 39.9, 116.41, 2, "OW"], ["Taipei", 25.03, 121.57, 2, "OW"],
    ["Manila", 14.6, 120.98, 1, "OW"], ["Seoul", 37.57, 126.98, 2, "OW"], ["Tokyo", 35.68, 139.69, 3, "OW"], ["Osaka", 34.69, 135.5, 2, "OW"],
    ["Sydney", -33.87, 151.21, 3, "OC"], ["Melbourne", -37.81, 144.96, 2, "OC"], ["Brisbane", -27.47, 153.03, 1, "OC"], ["Perth", -31.95, 115.86, 1, "OC"],
    ["Auckland", -36.85, 174.76, 1, "NZ"]];
  function buildDcNet(list) {
    const R = 6371, km = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * R;
    const hubs = IX.map(([name, lat, lon, tier, land]) => ({ name, tier, land, p: ll(lon, lat), lon, lat, dc: 0, pop: 0 }));
    const nearest = (p, maxKm) => { let best = -1, bd = maxKm; hubs.forEach((h, i) => { const d = km(p, h.p); if (d < bd) { bd = d; best = i; } }); return [best, bd]; };
    // data centres, in 2-degree clusters, each to its nearest exchange (metro / regional links)
    const cells = new Map();
    for (const d of list) {
      const k = Math.floor(d[0] / 2) + "," + Math.floor(d[1] / 2), c = cells.get(k) || cells.set(k, { n: 0, w: 0, lon: 0, lat: 0 }).get(k);
      c.n++; c.w += 1 + (d[6] ? 4 : 0) + Math.min(6, (d[5] || 0) / 150); c.lon += d[0]; c.lat += d[1];
    }
    const metro = [];
    for (const c of cells.values()) {
      const p = ll(c.lon / c.n, c.lat / c.n), [h, d] = nearest(p, 1600); if (h < 0) continue;
      hubs[h].dc += c.w; if (d > 40) metro.push([p, hubs[h].p, c.w]);
    }
    // people: the 420 most populous half-degree cells, each to its nearest exchange (access links)
    const access = [];
    const pop = ((world && world.pop) || []).slice().sort((a, b) => b[2] - a[2]).slice(0, 420);
    for (const [x, y, k] of pop) {
      const p = ll(x / 100, y / 100), [h, d] = nearest(p, 1400); if (h < 0) continue;
      hubs[h].pop += k; if (d > 30) access.push([p, hubs[h].p, k]);
    }
    const maxPop = Math.max(1, ...hubs.map((h) => h.pop));
    hubs.forEach((h) => (h.W = h.tier * h.tier + h.dc / 25 + 6 * h.pop / maxPop));
    // the backbone: each exchange to its 3 nearest on the same landmass (within 2,600 km), and every tier-3 exchange to its
    // 2 nearest tier-2+ exchanges (within 4,500 km): the meshed long-haul routes real backbones run
    const edges = new Map(), link = (i, j) => { if (i !== j) edges.set(Math.min(i, j) + "-" + Math.max(i, j), [Math.min(i, j), Math.max(i, j)]); };
    const near = (i, ok, k, maxKm) => hubs.map((h, j) => [km(hubs[i].p, h.p), j]).filter(([d, j]) => j !== i && d < maxKm && hubs[j].land === hubs[i].land && ok(hubs[j])).sort((a, b) => a[0] - b[0]).slice(0, k);
    hubs.forEach((_, i) => near(i, () => true, 3, 2600).forEach(([, j]) => link(i, j)));
    hubs.forEach((h, i) => { if (h.tier === 3) near(i, (g) => g.tier >= 2, 2, 4500).forEach(([, j]) => link(i, j)); });
    const maxW = Math.max(...hubs.map((h) => h.W));
    // ground-hugging geometry: segments along the great circle at a fixed small height (fibre, not flight paths)
    const LIFT = 1.0022, lines = [], flow = [], TRAIL = LITE ? 5 : 8;
    const seg = (A, B, col, al) => {
      const om = Math.acos(Math.max(-1, Math.min(1, dot(A, B)))); if (om < 0.002) return 0;
      const so = Math.sin(om), n = Math.max(2, Math.ceil(om / (2 * DEG))); let prev = null;
      for (let k = 0; k <= n; k++) { const t = k / n, s1 = Math.sin((1 - t) * om) / so, s2 = Math.sin(t * om) / so;
        const p = [(A[0] * s1 + B[0] * s2) * LIFT, (A[1] * s1 + B[1] * s2) * LIFT, (A[2] * s1 + B[2] * s2) * LIFT];
        if (prev) lines.push(prev[0], prev[1], prev[2], col[0], col[1], col[2], al, (k - 1) / n, p[0], p[1], p[2], col[0], col[1], col[2], al, t); prev = p; }
      return om;
    };
    const packets = (A, B, om, count, speed, cols, head, alpha) => {
      for (let k = 0; k < count; k++) {
        const fwd = rnd() < 0.5, a = fwd ? A : B, b = fwd ? B : A, ph = rnd(), sp = speed * (0.8 + rnd() * 0.5) / Math.max(om, 0.02), fc = ramp(cols, rnd());
        for (let g2 = 0; g2 < TRAIL; g2++) flow.push(a[0], a[1], a[2], b[0], b[1], b[2], ph - g2 * Math.min(0.08, 0.0045 / Math.max(om, 0.01)), sp, fc[0], fc[1], fc[2], alpha * (1 - g2 / TRAIL), g2 ? head * 0.6 : head);
      }
    };
    // packets that run a whole multi-segment route on one clock (P_PATHFLOW): each segment of the path gets a copy that only
    // shows while the packet is on it, so the light flows continuously round the bends of a railway or a cable
    const pflow = [];
    const pathPackets = (P, count, speed, cols, head, alpha) => {
      const segs = []; let tot = 0;
      for (let k = 0; k < P.length - 1; k++) { const om = Math.acos(Math.max(-1, Math.min(1, dot(P[k], P[k + 1])))); if (om < 1e-5) continue; segs.push([P[k], P[k + 1], tot, om]); tot += om; }
      if (tot < 0.002) return;
      const trailStep = Math.min(0.05, 0.0045 / tot);
      for (let k = 0; k < count; k++) {
        const fwd = rnd() < 0.5, ph = rnd(), sp = speed * (0.8 + rnd() * 0.5) / tot, fc = ramp(cols, rnd());
        for (let g2 = 0; g2 < TRAIL; g2++) for (const [a, b, s0, om] of segs) {
          const A = fwd ? a : b, B = fwd ? b : a, s = fwd ? s0 / tot : (tot - s0 - om) / tot;
          pflow.push(A[0], A[1], A[2], B[0], B[1], B[2], s, om / tot, ph - g2 * trailStep, sp, fc[0], fc[1], fc[2], alpha * (1 - g2 / TRAIL), g2 ? head * 0.6 : head);
        }
      }
    };
    const pathLine = (P, col, al) => { for (let k = 0; k < P.length - 1; k++) seg(P[k], P[k + 1], col, al); };
    if (DCBB) {
      // the backbone along the real rail and road network (tools/dc_backbone.py); sea crossings ride the cables below
      for (const [i, j, , path] of DCBB.links) {
        const P = path.map(([lon, lat]) => ll(lon, lat)), g = Math.sqrt(hubs[i].W * hubs[j].W) / maxW, om = Math.acos(Math.max(-1, Math.min(1, dot(hubs[i].p, hubs[j].p))));
        pathLine(P, [0.25, 0.6, 1], 0.22 + g * 0.35);
        pathPackets(P, 2 + Math.round(g * 9 + om * 5), 0.06, [[0.45, 0.8, 1], [0.8, 0.95, 1], [1, 1, 1]], 2.4, 1);
      }
      // undersea: packets along every stitched OpenStreetMap cable (drawn violet by the net layer) and along the major
      // systems it lacks (drawn here, violet, approximate paths from their landing points)
      for (const path of DCBB.cables) pathPackets(path.map(([lon, lat]) => ll(lon, lat)), 1 + Math.min(3, Math.round(path.length / 8)), 0.07, [[0.75, 0.45, 1], [0.95, 0.8, 1]], 2.1, 0.95);
      for (const [, path] of DCBB.major) {
        const P = path.map(([lon, lat]) => ll(lon, lat));
        pathLine(P, [0.75, 0.35, 1], 0.3);
        let tot = 0; for (let k = 0; k < P.length - 1; k++) tot += Math.acos(Math.max(-1, Math.min(1, dot(P[k], P[k + 1]))));
        pathPackets(P, 2 + Math.round(tot * 3), 0.07, [[0.75, 0.45, 1], [0.95, 0.8, 1], [1, 1, 1]], 2.3, 1);
      }
    } else for (const [i, j] of edges.values()) {   // (until the routes load) straight backbone links
      const A = hubs[i].p, B = hubs[j].p, g = Math.sqrt(hubs[i].W * hubs[j].W) / maxW;
      const om = seg(A, B, [0.25, 0.6, 1], 0.2 + g * 0.35); if (!om) continue;
      packets(A, B, om, 2 + Math.round(g * 10 + om * 6), 0.06, [[0.45, 0.8, 1], [0.8, 0.95, 1], [1, 1, 1]], 2.4, 1);
    }
    for (const [A, B, w] of metro) {          // metro: data centres to their exchange
      const om = seg(A, B, [0.35, 0.72, 1], 0.12 + Math.min(0.2, w / 120)); if (!om) continue;
      packets(A, B, om, 1 + Math.min(4, Math.round(w / 12)), 0.035, [[0.5, 0.85, 1], [0.85, 0.97, 1]], 1.8, 0.9);
    }
    for (const [A, B, k] of access) {         // access: people to their exchange, faint and many
      const om = seg(A, B, [0.85, 0.9, 1], 0.05); if (!om) continue;
      packets(A, B, om, 1 + Math.min(3, Math.round(k / 1.5e6)), 0.03, [[1, 0.93, 0.75], [1, 1, 1]], 1.3, 0.75);
    }
    M.dcLinks = mesh(P_LINE, LINE, lines, gl.LINES);
    M.dcFlow = mesh(P_FLOWLOW, [["aA", 3], ["aB", 3], ["aPhase", 1], ["aSpeed", 1], ["aColor", 4], ["aSize", 1]], flow, gl.POINTS);
    M.dcPath = mesh(P_PATHFLOW, [["aA", 3], ["aB", 3], ["aS", 1], ["aL", 1], ["aPhase", 1], ["aSpeed", 1], ["aColor", 4], ["aSize", 1]], pflow, gl.POINTS);
    const ix = []; for (const h of hubs) ix.push(h.p[0], h.p[1], h.p[2], 0.85, 0.95, 1, 0.95, 1.6 + h.tier * 0.9, rnd());
    M.dcRouters = mesh(P_POINT, POINT, ix, gl.POINTS);
  }
  const ODC_BASE = "https://odcmatrix.com/", ODC_RAW = "https://raw.githubusercontent.com/jcali0351/onlydatacenters/main/data/site/";
  let ODC = null, DCBB = null;
  // ?dc: the backbone routed along real railways and roads, and the undersea cable routes (tools/dc_backbone.py)
  if (DCMODE) fetch("../data/globe/dc-backbone.json").then((r) => (r.ok ? r.json() : Promise.reject())).then((b) => { DCBB = b; if (ODC) setDCs(ODC); }).catch(() => {});
  if (DCMODE) Promise.all([fetch(ODC_RAW + "points.json").then((r) => r.json()), fetch(ODC_RAW + "pages.json").then((r) => r.json()).catch(() => ({ site: {} }))]).then(([p, pg]) => {
    const c = {}; p.cols.forEach((k, i) => (c[k] = i));
    ODC = p.rows.map((r) => [r[c.lon], r[c.lat], r[c.name], r[c.operator], pg.site[r[c.id]] || "site.html?id=" + encodeURIComponent(r[c.id]), r[c.power_mw] || 0, r[c.flags].includes("a")]);
    setDCs(ODC);
    L.net.status("static", `${ODC.length.toLocaleString("en-US")} data centres · ODC Matrix (OpenStreetMap, Epoch AI)`);
  }).catch(() => {});

  let reveal = 0, world = null;
  // (The land and sea dots were removed on 2026-12-11: decoration, not data. The painted Earth shows the planet.)
  function buildWorld(w) {
    world = w;
    if (w.coast) M.coast = mesh(P_LINE, LINE, lineVerts(w.coast, C.coast, 0.42), gl.LINES);
    if (w.rails) { M.rails = mesh(P_LINE, LINE, lineVerts(w.rails, C.rail, 0.2), gl.LINES); L.rail.count(w.rails.length); L.rail.status("static", "network: Natural Earth · live trains: connecting"); }
    if (w.roads) {
      M.roads = mesh(P_LINE, LINE, lineVerts(w.roads, C.road, 0.16), gl.LINES);
      initRoadFlow(w.roads);
      L.roads.count(w.roads.length);
      L.roads.status("part", "global rush-hour flow model (local time) + live counters (Finland)");
    }
    if (w.cables) { M.cables = mesh(P_LINE, LINE, lineVerts(w.cables.map((c) => c.p), C.cable, 0.34), gl.LINES); }
    if (DCMODE) { if (ODC) setDCs(ODC); }                            // ?dc: Only Data Centers' own catalogue instead (it may still be loading)
    else if (w.dcs) setDCs(w.dcs);
    if (w.dcs || w.cables) L.net.status("static", `${(w.cables || []).length.toLocaleString("en-US")} cables · OpenStreetMap, weekly`);
    if (w.ports) { M.ports = mesh(P_POINT, POINT, pts(w.ports.map((p) => [p[0] / 100, p[1] / 100]), C.ship, 0.7, 1.5), gl.POINTS); L.ships.count(w.ports.length); L.ships.status("static", "ports: Natural Earth · live ships: connecting");
      for (const p of w.ports) picks.push({ p: ll(p[0] / 100, p[1] / 100), layer: "ships", kind: "Port", title: p[2], sub: "" }); }
    if (w.airports) {
      const ap = w.airports.map((a) => ll(a[0] / 100, a[1] / 100));
      M.airports = mesh(P_POINT, POINT, pts(w.airports.map((a) => [a[0] / 100, a[1] / 100]), [1, 1, 1], 0.9, 1.9, 0.2), gl.POINTS); L.routes.count(w.airports.length);
      w.airports.forEach((a, i) => picks.push({ p: ap[i], layer: "routes", kind: "Airport · " + a[2], title: a[3], sub: a[4] }));
      const arcs = [], flow = [], TRAIL = LITE ? 5 : 7;
      for (const [i, j, wt] of w.routes || []) {
        const A = ap[i], B = ap[j]; if (!A || !B) continue;
        const om = Math.acos(Math.max(-1, Math.min(1, dot(A, B)))); if (om < 0.02) continue;
        const so = Math.sin(om), n = Math.max(6, Math.ceil(om / (4 * DEG))), al = 0.035 + Math.min(wt, 8) * 0.006; let prev = null;
        for (let k = 0; k <= n; k++) { const t = k / n, s1 = Math.sin((1 - t) * om) / so, s2 = Math.sin(t * om) / so, r = 1 + (0.012 + om * 0.07) * Math.sin(Math.PI * t);
          const p = [(A[0] * s1 + B[0] * s2) * r, (A[1] * s1 + B[1] * s2) * r, (A[2] * s1 + B[2] * s2) * r];
          if (prev) arcs.push(prev[0], prev[1], prev[2], C.route[0], C.route[1], C.route[2], al, (k - 1) / n, p[0], p[1], p[2], C.route[0], C.route[1], C.route[2], al, t); prev = p; }
        const count = Math.min(5, 1 + Math.floor(wt / 2));
        for (let k = 0; k < count; k++) { const fwd = rnd() < 0.5, a = fwd ? A : B, b = fwd ? B : A, ph = rnd(), sp = (0.03 + rnd() * 0.02) / om; const fc = ramp([[0.7, 0.6, 1], [1, 0.7, 0.95], [1, 0.9, 0.7], [0.7, 0.95, 1]], rnd()); for (let g2 = 0; g2 < TRAIL; g2++) flow.push(a[0], a[1], a[2], b[0], b[1], b[2], ph - g2 * sp * 0.55, sp, fc[0], fc[1], fc[2], 0.95 * (1 - g2 / TRAIL), g2 ? 1.0 : 1.7); }
      }
      M.arcs = mesh(P_LINE, LINE, arcs, gl.LINES);
      M.flow = mesh(P_FLOW, [["aA", 3], ["aB", 3], ["aPhase", 1], ["aSpeed", 1], ["aColor", 4], ["aSize", 1]], flow, gl.POINTS);
      L.routes.status("static", `${(w.routes || []).length.toLocaleString("en-US")} routes · OurAirports, OpenFlights (2014)`);
    }
    if (w.pop) {   // a fine vertical filament per half-degree cell: the taller and whiter, the more people live there
      const ln = [], hd = []; let total = 0;
      for (const [x, y, k] of w.pop) {
        total += k; const q = Math.min(1, Math.sqrt(k / 22000)), h = 0.003 + q * 0.17, a = ll(x / 100, y / 100), b = ll(x / 100, y / 100, 1 + h);
        const c = ramp([[0.75, 0.25, 1], [1, 0.3, 0.75], [1, 0.6, 0.35], [1, 0.9, 0.6], [1, 1, 1]], q);
        const off = rnd(); ln.push(a[0], a[1], a[2], 0.6, 0.2, 1, 0.1 + q * 0.2, off, b[0], b[1], b[2], c[0], c[1], c[2], 0.35 + q * 0.65, off + 1);
        const n = 1 + Math.floor(q * 9);
        for (let i = 1; i <= n; i++) { const t = i / n, p = ll(x / 100, y / 100, 1 + h * t); hd.push(p[0], p[1], p[2], c[0], c[1], c[2], 0.3 + t * 0.6, i === n ? 1.5 : 1.05, rnd()); }
        if (k >= 1500) picks.push({ p: b, layer: "pop", kind: "Population", title: `${(k / 1000).toFixed(1)} million people`, sub: "in towns and cities of 15,000+ within this half-degree cell" });
      }
      { let top = null; for (const r of w.pop) if (!top || r[2] > top[2]) top = r; if (top) S.pop = { lon: top[0] / 100, lat: top[1] / 100, k: top[2] }; }
      const lights = [];                                          // city lights on the night side, scattered around each populated cell
      for (const [x, y, k] of w.pop) { const n = Math.min(26, 1 + Math.round(Math.sqrt(k / 40)));
        for (let i = 0; i < n; i++) { const r = Math.sqrt(rnd()) * 0.42, th = rnd() * 6.283, p = ll(x / 100 + Math.cos(th) * r / Math.max(0.2, Math.cos(y / 100 * DEG)), y / 100 + Math.sin(th) * r), wm = rnd();
          lights.push(p[0], p[1], p[2], 1, 0.62 + wm * 0.3, 0.25 + wm * 0.45, 0.22 + rnd() * 0.3, 0.95 + rnd() * 0.5, rnd()); } }
      M.lights = mesh(P_POINT, POINT, lights, gl.POINTS);
      M.popLines = mesh(P_LINE, LINE, ln, gl.LINES); M.popDots = mesh(P_POINT, POINT, hd, gl.POINTS);
      L.pop.count(`${(total / 1e6).toFixed(2)} bn`); L.pop.status("static", "people in towns and cities of 15,000+ · GeoNames");
    }
    if (w.power) {
      const a = []; let gw = 0;
      for (const [x, y, mw, f, name] of w.power) { const p = ll(x / 100, y / 100), c = FUEL[f][1], q = Math.min(1, Math.sqrt(mw / 6000)); gw += mw / 1000;
        const sz = 1.0 + q * 1.5, sd = rnd(); a.push(p[0], p[1], p[2], c[0], c[1], c[2], 0.5 + q * 0.5, sz, sd);
        picks.push({ p, layer: "power", fuel: f, seed: sd, big: sz > 2.0, kind: FUEL[f][0] + " power station", title: name || "Power station", sub: `${mw.toLocaleString("en-US")} MW` }); }
      M.power = mesh(P_POINT, POINT, a, gl.POINTS); L.power.count(w.power.length);
      L.power.status("static", `${Math.round(gw).toLocaleString("en-US")} GW mapped, coloured by fuel · WRI database`);
    }
    if (w.bases) { const a = [], n = [0, 0, 0, 0, 0];
      for (const [x, y, k, name] of w.bases) { const p = ll(x / 100, y / 100), c = MIL[k][1], big = k < 3; n[k]++;
        const sz = big ? 1.5 + rnd() * 0.5 : 1.1 + rnd() * 0.3, sd = rnd(); a.push(p[0], p[1], p[2], c[0], c[1], c[2], big ? 0.9 : 0.6, sz, sd);
        picks.push({ p, layer: "mil", mil: k, seed: sd, big: sz > 1.45, kind: MIL[k][0], title: name || "Name not mapped", sub: "OpenStreetMap" }); }
      M.mil = mesh(P_POINT, POINT, a, gl.POINTS); L.mil.count(w.bases.length);
      L.mil.status("static", `${num(n[0])} bases, ${num(n[1])} airfields, ${num(n[2])} naval bases, ${num(n[3])} barracks, ${num(n[4])} ranges · as mapped in OpenStreetMap, weekly · not a complete list`);
    } else L.mil.status("off", "first data sync in progress, check back in a few minutes");
    if (w.vital) setupVital(w.vital);
    if (MK) buildMarkets(MK);
    buildTemp();
  }

  /* ---------- births and deaths (modelled from real country rates) ---------- */
  const EV_N = 3600, evData = new Float32Array(EV_N * 5).fill(-99); let evI = 0, vital = null, evDirty = false;
  M.events = mesh(P_EVENT, [["aPos", 3], ["aT0", 1], ["aKind", 1]], evData, gl.POINTS, true);
  function setupVital(rows) {
    const cum = (k) => { let s = 0; const c = new Float64Array(rows.length); rows.forEach((r, i) => { s += r[k]; c[i] = s; }); return { c, total: s }; };
    vital = { rows, pos: rows.map((r) => ll(r[0] / 100, r[1] / 100)), b: cum(2), d: cum(3) };
    L.vital.status("model", "born / died today (UTC) · each spark is an expected event, from World Bank rates");
  }
  const poisson = (m) => { let k = 0, p = Math.exp(-m), s = p; const u = rnd(); while (u > s && k < 40) { k++; p *= m / k; s += p; } return k; };
  function spawnVital(dt, now) {
    if (!vital || !L.vital.on) return;
    for (const [set, kind] of [[vital.b, 1], [vital.d, 0]]) {
      for (let n = poisson(set.total / 86400 * dt); n > 0; n--) {
        const x = rnd() * set.total; let lo = 0, hi = set.c.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (set.c[m] < x) lo = m + 1; else hi = m; }
        const p = norm([vital.pos[lo][0] + (rnd() - 0.5) * 0.02, vital.pos[lo][1] + (rnd() - 0.5) * 0.02, vital.pos[lo][2] + (rnd() - 0.5) * 0.02]);
        for (let s2 = kind ? 4 : 2; s2 > 0; s2--) { const q = norm([p[0] + (rnd() - 0.5) * 0.012, p[1] + (rnd() - 0.5) * 0.012, p[2] + (rnd() - 0.5) * 0.012]); evData.set([q[0], q[1], q[2], now + rnd() * 0.5, kind], evI * 5); evI = (evI + 1) % EV_N; } evDirty = true;
      }
    }
    const day = (Date.now() % 86400000) / 86400000;   // since midnight UTC
    L.vital.count(`${Math.round(vital.b.total * day).toLocaleString("en-US")} / ${Math.round(vital.d.total * day).toLocaleString("en-US")}`);
  }

  /* ---------- markets ---------- */
  const PIN = { "^GSPC": [-74.01, 40.71, "S&P 500"], "^NDX": [-74.01, 40.71, "Nasdaq-100"], "^DJI": [-74.01, 40.71, "Dow"], "^GSPTSE": [-79.38, 43.65, "TSX"], "^BVSP": [-46.63, -23.55, "Bovespa"], "^MXX": [-99.13, 19.43, "IPC"],
    "^FTSE": [-0.1, 51.51, "FTSE 100"], "^GDAXI": [8.68, 50.11, "DAX"], "^FCHI": [2.35, 48.86, "CAC 40"], "^STOXX50E": [8.54, 47.37, "Euro Stoxx 50"], "^N225": [139.77, 35.68, "Nikkei 225"], "^HSI": [114.16, 22.28, "Hang Seng"],
    "000001.SS": [121.47, 31.23, "Shanghai"], "^BSESN": [72.83, 18.93, "Sensex"], "^AXJO": [151.21, -33.87, "ASX 200"], "^KS11": [126.98, 37.57, "KOSPI"], "^TWII": [121.56, 25.03, "Taiex"], "^STI": [103.85, 1.28, "Straits Times"],
    "CL=F": [-96.77, 35.98, "WTI crude"], "BZ=F": [-1.3, 60.45, "Brent crude"], "NG=F": [-92.03, 29.9, "Natural gas"], "GC=F": [-74.01, 40.71, "Gold"], "SI=F": [-74.01, 40.71, "Silver"], "HG=F": [-74.01, 40.71, "Copper"], "PL=F": [-74.01, 40.71, "Platinum"],
    "ZW=F": [-87.63, 41.88, "Wheat"], "ZC=F": [-87.63, 41.88, "Corn"], "ZS=F": [-87.63, 41.88, "Soybeans"] };
  const NAMES = { "^TNX": "US 10Y yield", "^VIX": "VIX", "DX-Y.NYB": "Dollar index", "EURUSD=X": "EUR/USD", "GBPUSD=X": "GBP/USD", "JPY=X": "USD/JPY", "CNY=X": "USD/CNY", "BTC-USD": "Bitcoin", "ETH-USD": "Ethereum", "SOL-USD": "Solana" };
  const fmt = (n) => n == null ? "–" : Math.abs(n) >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : n.toLocaleString("en-US", { maximumFractionDigits: Math.abs(n) < 20 ? 4 : 2 });
  const pct = (p) => p == null ? "" : `${p >= 0 ? "+" : ""}${p.toFixed(2)}%`;
  let MK = null, marketLabels = [];
  function buildMarkets(mk) {
    MK = mk;
    const lines = [], heads = [], groups = {};
    for (const k of picks.keys()) if (picks[k].layer === "markets") picks[k] = null;
    for (let i = picks.length - 1; i >= 0; i--) if (!picks[i]) picks.splice(i, 1);
    for (const el of marketLabels) el.el.remove(); marketLabels = [];
    for (const q of mk.quotes) { const pin = PIN[q.sym]; if (pin) (groups[pin[0] + "," + pin[1]] ||= []).push([q, pin]); }
    for (const g of Object.values(groups)) g.forEach(([q, pin], i) => {
      const fan = g.length > 1 ? 1.5 : 0, ang = (i / g.length) * Math.PI * 2, lon = pin[0] + Math.cos(ang) * fan / Math.cos(pin[1] * DEG), lat = pin[1] + Math.sin(ang) * fan;
      const up = (q.pct ?? 0) >= 0, c = up ? C.up : C.down, h = 0.025 + Math.min(Math.abs(q.pct ?? 0), 4) / 4 * 0.13, a = ll(lon, lat), b = ll(lon, lat, 1 + h);
      lines.push(a[0], a[1], a[2], c[0], c[1], c[2], 0.3, up ? 0 : 1, b[0], b[1], b[2], c[0], c[1], c[2], 1, up ? 1 : 0);   // the pulse climbs on a gain and sinks on a loss
      for (let k = 0; k < 9; k++) { const t = k / 8, p = ll(lon, lat, 1 + h * t); heads.push(p[0], p[1], p[2], c[0], c[1], c[2], 0.35 + t * 0.65, k === 8 ? 3.4 : 1.3, rnd()); }
      picks.push({ p: b, layer: "markets", kind: q.sym.endsWith("=F") ? "Commodity" : "Stock index", title: pin[2], sub: `${fmt(q.price)} ${q.currency || ""} · ${pct(q.pct)}${q.stale ? " · last known" : ""}` });
      const el = document.createElement("div"); el.className = "lab mono"; el.innerHTML = `${pin[2]}<b class="${up ? "up" : "down"}">${pct(q.pct)}</b>`; $("#labels").appendChild(el);
      marketLabels.push({ el, p: b, w: Math.abs(q.pct ?? 0) });
    });
    marketLabels.sort((x, y) => y.w - x.w);
    M.spikes = mesh(P_LINE, LINE, lines, gl.LINES); M.heads = mesh(P_POINT, POINT, heads, gl.POINTS);
    L.markets.count(mk.quotes.length); marketStatus();
    const tape = mk.quotes.map((q) => `<span><i>${(PIN[q.sym] || [])[2] || NAMES[q.sym] || q.sym}</i>${fmt(q.price)} <b class="${(q.pct ?? 0) >= 0 ? "up" : "down"}">${pct(q.pct)}</b></span>`).join("");
    $("#tape").innerHTML = tape + tape;
  }
  /* ---------- Markets today: the day's winners and losers on every major exchange ---------- */
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let STOCKS = null, boardOpen = null, boardMode = "markets";      // the bottom-left board shows the markets or the surf report
  // Regular trading hours in each exchange's own time (minutes after midnight), Monday to Friday. Public holidays and
  // half-days are not in here, so the labels say "regular hours".
  const HOURS = { nyse: ["America/New_York", [570, 960]], nasdaq: ["America/New_York", [570, 960]], tsx: ["America/Toronto", [570, 960]], b3: ["America/Sao_Paulo", [600, 1020]], bmv: ["America/Mexico_City", [510, 900]],
    lse: ["Europe/London", [480, 990]], xetra: ["Europe/Berlin", [540, 1050]], paris: ["Europe/Paris", [540, 1050]], six: ["Europe/Zurich", [540, 1050]], ams: ["Europe/Amsterdam", [540, 1050]],
    tse: ["Asia/Tokyo", [540, 690], [750, 930]], hkex: ["Asia/Hong_Kong", [570, 720], [780, 960]], sse: ["Asia/Shanghai", [570, 690], [780, 900]], szse: ["Asia/Shanghai", [570, 690], [780, 900]], nse: ["Asia/Kolkata", [555, 930]],
    krx: ["Asia/Seoul", [540, 930]], twse: ["Asia/Taipei", [540, 810]], sgx: ["Asia/Singapore", [540, 720], [780, 1020]], asx: ["Australia/Sydney", [600, 960]], jse: ["Africa/Johannesburg", [540, 1020]] };
  const zoneFmt = {};
  function isOpen(id, ms = Date.now()) {
    const h = HOURS[id]; if (!h) return false;
    try {
      const f = zoneFmt[h[0]] || (zoneFmt[h[0]] = new Intl.DateTimeFormat("en-US", { timeZone: h[0], weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })), o = {};
      for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
      if (o.weekday === "Sat" || o.weekday === "Sun") return false;
      const m = +o.hour * 60 + +o.minute; return h.slice(1).some(([a, b]) => m >= a && m < b);
    } catch (e) { return false; }
  }
  function marketStatus() {
    if (!MK) return;
    const age = Math.round((Date.now() - Date.parse(MK.updatedAt)) / 60000);
    L.markets.status("delay", `${STOCKS ? `${S.open} of ${STOCKS.exchanges.length} exchanges open now (regular hours, holidays not counted) · ` : ""}prices updated ${age < 90 ? age + " min" : Math.round(age / 60) + " h"} ago · Yahoo Finance`);
  }
  function buildStocks(j) {
    STOCKS = j;
    for (const x of j.exchanges) { x.stocks.sort((a, b) => b[3] - a[3]); x.up = x.stocks.filter((q) => q[3] > 0).length; x.down = x.stocks.filter((q) => q[3] < 0).length; x.avg = x.stocks.reduce((n, q) => n + q[3], 0) / x.stocks.length; }
    drawStocks(); if ($("#boardBtn")) $("#boardBtn").hidden = false; renderBoard();
  }
  // An exchange that is trading now gets a bright ring and full-strength bars; a closed one is dimmed.
  function drawStocks() {
    const ln = [], hd = [], rg = [];
    for (let i = picks.length - 1; i >= 0; i--) if (picks[i].live === "stock") picks.splice(i, 1);
    for (const x of STOCKS.exchanges) {
      x.open = isOpen(x.id); const dim = x.open ? 1 : 0.32;
      if (x.open) { ring(rg, x.lon, x.lat, 2.95, 110, [0.45, 1, 0.75], 0.9, 1.15); ring(rg, x.lon, x.lat, 3.3, 80, [0.45, 1, 0.75], 0.4, 0.95); }
      // a spiral skyline around the exchange: one hair-thin bar per company, best performers in the middle
      x.stocks.forEach((q, i) => {
        const r = 0.3 + 2.3 * Math.sqrt((i + 0.5) / x.stocks.length), th = i * 2.39996, lat = x.lat + Math.sin(th) * r, lon = x.lon + Math.cos(th) * r / Math.max(0.2, Math.cos(x.lat * DEG));
        const m = Math.min(1, Math.abs(q[3]) / 6), h = 0.006 + m * 0.1, up = q[3] >= 0, c = up ? ramp([[0.1, 0.75, 0.55], [0.3, 1, 0.5], [0.85, 1, 0.6]], m) : ramp([[0.8, 0.25, 0.5], [1, 0.3, 0.4], [1, 0.6, 0.35]], m), a = ll(lon, lat), b = ll(lon, lat, 1 + h), off = rnd();
        ln.push(a[0], a[1], a[2], c[0], c[1], c[2], 0.3 * dim, up ? off : off + 1, b[0], b[1], b[2], c[0], c[1], c[2], dim, up ? off + 1 : off);
        hd.push(b[0], b[1], b[2], c[0], c[1], c[2], dim, 1.5 + m, rnd());
        picks.push({ p: b, layer: "markets", live: "stock", kind: x.name, title: q[1], sub: `${q[0]} · ${fmt(q[2])} ${q[4]} · ${pct(q[3])} · market ${x.open ? "open now" : "closed"}` });
      });
    }
    M.stockLines = mesh(P_LINE, LINE, ln, gl.LINES); M.stockHeads = mesh(P_POINT, POINT, hd, gl.POINTS); M.xRings = mesh(P_POINT, POINT, rg, gl.POINTS);
    S.open = STOCKS.exchanges.filter((x) => x.open).length; marketStatus();
  }
  setInterval(() => { if (STOCKS && STOCKS.exchanges.some((x) => x.open !== isOpen(x.id))) { drawStocks(); renderBoard(); } else marketStatus(); }, 30000);
  function renderBoard() {
    const box = $("#board"); if (box.hidden) return;
    if (boardMode === "surf") { if (OC && OC.spots && OC.spots.length) renderSurf(box); return; }
    if (!STOCKS) return; box.textContent = "";
    const head = el("div", "bh"); const back = el("button", "bx", boardOpen ? "← All exchanges" : "Markets today"); back.type = "button"; back.disabled = !boardOpen; back.onclick = () => { boardOpen = null; renderBoard(); };
    const close = el("button", "bx", "×"); close.type = "button"; close.setAttribute("aria-label", "Close"); close.onclick = () => { box.hidden = true; };
    head.append(back, close); box.append(head);
    const body = el("div", "bb"); box.append(body);
    const split = (up, down, flat) => { const w = el("div", "split"), a = el("i", "u"), b = el("i", "d"), t = up + down + flat || 1; w.append(a, b); requestAnimationFrame(() => requestAnimationFrame(() => { a.style.width = (up / t * 100) + "%"; b.style.width = (down / t * 100) + "%"; })); return w; };
    if (!boardOpen) {
      const all = STOCKS.exchanges.flatMap((x) => x.stocks), up = all.filter((q) => q[3] > 0).length, down = all.filter((q) => q[3] < 0).length;
      const g = el("div", "glob"); g.append(el("div", "big mono", `${up} up · ${down} down`), el("div", "sm", `${all.length} companies on ${STOCKS.exchanges.length} exchanges · ${S.open} open now · latest session · delayed`), split(up, down, all.length - up - down)); body.append(g);
      for (const x of [...STOCKS.exchanges].sort((a, b) => b.avg - a.avg)) {
        const row = el("button", "xr"); row.type = "button";
        const top = el("div", "xt"); top.append(el("b", null, x.name), el("span", "mono " + (x.avg >= 0 ? "up" : "down"), pct(x.avg)));
        row.append(top, el("div", "sm", `${x.city} · ${x.open ? "open now" : "closed"} · ${x.up} up, ${x.down} down${x.stale ? " · last known" : ""}`), split(x.up, x.down, x.stocks.length - x.up - x.down));
        row.onclick = () => { boardOpen = x.id; stopTour(); flyTo(x.lon, x.lat - (SMALL ? 8 : 0), 2.1); cam.idle = -45; renderBoard(); };
        body.append(row);
      }
    } else {
      const x = STOCKS.exchanges.find((e) => e.id === boardOpen), max = Math.max(1, ...x.stocks.map((q) => Math.abs(q[3])));
      const g = el("div", "glob"); g.append(el("div", "big", x.name), el("div", "sm mono", `${x.up} up · ${x.down} down · average ${pct(x.avg)}`), split(x.up, x.down, x.stocks.length - x.up - x.down)); body.append(g);
      x.stocks.forEach((q, i) => {
        const r = el("div", "sr"), bar = el("div", "bar"), fill = el("i", q[3] >= 0 ? "u" : "d"); bar.append(fill);
        r.append(el("span", "sy mono", q[0].replace(/\.[A-Z]+$/, "")), el("span", "nm", q[1]), bar, el("span", "pc mono " + (q[3] >= 0 ? "up" : "down"), pct(q[3])));
        body.append(r); setTimeout(() => { fill.style.width = (Math.abs(q[3]) / max * 50) + "%"; }, 30 + i * 14);
      });
    }
  }
  const openBoard = (mode) => { const b = $("#board"); b.hidden = !b.hidden && boardMode === mode; boardMode = mode; if (!b.hidden) { $("#panel").open = false; stopTour(); stopReplay(); closeMe(); select(null); renderBoard(); } };
  if ($("#boardBtn")) $("#boardBtn").onclick = () => openBoard("markets");   // the ticker's Markets button (taken off the homepage)
  $("#surfBtn").onclick = () => openBoard("surf");
  const loadStocks = () => getJson("../data/globe/stocks.json").then(buildStocks).catch(() => {});

  function layoutLabels() {
    const used = [], show = L.markets.on && PLANET === "earth";
    for (const m of marketLabels) {
      let ok = show && facing(m.p), x = 0, y = 0;
      if (ok) { [x, y] = project(m.p); ok = x > 40 && x < W - 40 && y > 30 && y < H - 50 && !used.some((u) => Math.abs(u[0] - x) < 84 && Math.abs(u[1] - y) < 17); }
      if (ok) { used.push([x, y]); m.el.style.display = "block"; m.el.style.left = x.toFixed(1) + "px"; m.el.style.top = (y - 5).toFixed(1) + "px"; } else m.el.style.display = "none";
    }
  }

  /* ---------- live movers ---------- */
  const MOVER = [["aPos", 3], ["aVel", 3], ["aT0", 1], ["aLag", 1], ["aColor", 4], ["aSize", 1], ["aAlt", 1]];
  const now = () => performance.now() / 1000;
  function moverSet(color, lags, lagStep, size) {
    const s = { map: new Map(), mesh: mesh(P_MOVER, MOVER, null, gl.POINTS, true), dirty: false,
      rebuild() { const a = []; for (const m of s.map.values()) for (let k = 0; k < lags; k++) a.push(m.p[0], m.p[1], m.p[2], m.v[0], m.v[1], m.v[2], m.t0, k * lagStep, color[0], color[1], color[2], (k ? 0.5 : 1) * (1 - k / lags), k ? size * 0.62 : size, m.alt || 0.002); s.mesh.set(a); s.dirty = false; } };
    return s;
  }
  const planes = moverSet(C.air, LITE ? 12 : 18, 40, 2.1), ships = moverSet(C.ship, 10, 240, 1.9), trains = moverSet(C.rail, 6, 20, 2.1);
  const moverPos = (m, t) => { const dt = Math.max(0, Math.min(600, t - m.t0)); const p = norm([m.p[0] + m.v[0] * dt, m.p[1] + m.v[1] * dt, m.p[2] + m.v[2] * dt]), r = 1 + (m.alt || 0); return [p[0] * r, p[1] * r, p[2] * r]; };

  // Where the aircraft sweep looks, in turn (each request covers about 460 km around the point).
  const HUBS = [[40.7, -74, "New York"], [41.9, -87.6, "Chicago"], [33.7, -84.4, "Atlanta"], [32.9, -97, "Dallas"], [39.8, -104.7, "Denver"], [34, -118.3, "Los Angeles"], [37.6, -122.3, "San Francisco"], [47.5, -122.3, "Seattle"], [25.8, -80.3, "Miami"], [43.7, -79.6, "Toronto"], [19.4, -99.1, "Mexico City"], [-23.5, -46.6, "São Paulo"], [4.7, -74.1, "Bogotá"], [51.5, -0.3, "London"], [49, 2.5, "Paris"], [50, 8.6, "Frankfurt"], [40.5, -3.6, "Madrid"], [41.8, 12.3, "Rome"], [41.2, 28.8, "Istanbul"], [25.2, 55.4, "Dubai"], [25.3, 51.6, "Doha"], [28.6, 77.1, "Delhi"], [19.1, 72.9, "Mumbai"], [1.4, 104, "Singapore"], [13.7, 100.7, "Bangkok"], [22.3, 113.9, "Hong Kong"], [31.1, 121.8, "Shanghai"], [40.1, 116.6, "Beijing"], [35.6, 139.8, "Tokyo"], [37.5, 126.4, "Seoul"], [-33.9, 151.2, "Sydney"], [-26.1, 28.2, "Johannesburg"], [30.1, 31.4, "Cairo"], [52.3, 4.8, "Amsterdam"], [55.6, 12.6, "Copenhagen"], [59.6, 17.9, "Stockholm"],
    [29.9, -95.3, "Houston"], [33.4, -112, "Phoenix"], [44.9, -93.2, "Minneapolis"], [45.5, -73.7, "Montreal"], [49.2, -123.2, "Vancouver"], [61.2, -150, "Anchorage"], [21.3, -157.9, "Honolulu"], [9, -79.4, "Panama City"], [-12, -77.1, "Lima"], [-33.4, -70.8, "Santiago"], [-34.8, -58.5, "Buenos Aires"], [53.4, -6.3, "Dublin"], [38.8, -9.1, "Lisbon"], [48.1, 16.6, "Vienna"], [52.2, 21, "Warsaw"], [37.9, 23.9, "Athens"], [24.9, 46.7, "Riyadh"], [6.6, 3.3, "Lagos"], [-1.3, 36.9, "Nairobi"], [9, 38.8, "Addis Ababa"], [13, 80.2, "Chennai"], [3.1, 101.6, "Kuala Lumpur"], [-6.1, 106.7, "Jakarta"], [14.5, 121, "Manila"], [25.1, 121.2, "Taipei"], [-37.7, 144.8, "Melbourne"], [-37, 174.8, "Auckland"]];
  const HUBV = HUBS.map((h) => ll(h[1], h[0]));
  let hubI = 0, planeFails = 0, flip = false, planeSnap = false, snapAt = "", snapPts = 0, liveAt = -1e9;
  // Planes come two ways. The server builds a world snapshot every four minutes (tools/server/globe_planes.py writes
  // /data/live/planes.json; the GitHub Actions copy is the fallback) and the page carries each aircraft forward along its
  // course from the moment it was seen. On top of that, the part of the world in view is asked for live through this
  // site's /api/adsb proxy every few seconds, backing off when the feed says slow down (every visitor's request leaves
  // from the same server, so it must stay gentle). What you look at is live; the rest is a few minutes old, and says so.
  const SNAPS = ["/data/live/planes.json", "https://raw.githubusercontent.com/jcali0351/tenshisystemsengineering/globe-live/planes.json"];
  async function getSnapshot() {
    for (const u of SNAPS) {
      try { const r = await fetch(u + "?_=" + Math.floor(Date.now() / 60000), { signal: AbortSignal.timeout(25000) }); if (!r.ok) continue;
        const j = await r.json(); if ((Date.now() - Date.parse(j.at)) / 1000 < 1800) return j; } catch (e) {}
    }
    return null;
  }
  function planeStatus() {
    const live = now() - liveAt < 40, at = snapAt.slice(11, 16);
    if (snapAt) L.planes.status(live ? "live" : "delay", live ? `live around your view, the rest seen at ${at} UTC and carried forward along each course · adsb.lol · a large sample, not every flight`
      : `seen at ${at} UTC and carried forward along each course · adsb.lol · ${snapPts} busy airspaces, so a large sample, not every flight`);
    else if (live) L.planes.status("live", `adsb.lol · around your view and the busiest air hubs in turn, so a sample, not every flight`);
  }
  async function pollSnapshot() {
    if (!L.planes.on || document.hidden) return setTimeout(pollSnapshot, 3000);
    const j = await getSnapshot();
    if (j) {
      const t = now(), age0 = (Date.now() - Date.parse(j.at)) / 1000; let n = 0;
      for (const [lon, lat, trk, gs, alt, flight, type, dt, hex, reg] of j.ac) {
        const age = age0 + dt; if (alt < 6000 && age > 240) continue;            // a low aircraft has probably landed or turned by now
        const key = hex || "s" + n++, cur = planes.map.get(key); if (cur && !cur.snap && t - cur.seen < 60) continue;   // seen live just now: keep that
        const sp = gs * 0.5144 / EARTH, d = heading(lon, lat, trk), p0 = ll(lon, lat), p = norm([p0[0] + d[0] * sp * age, p0[1] + d[1] * sp * age, p0[2] + d[2] * sp * age]);
        planes.map.set(key, { p, v: [d[0] * sp, d[1] * sp, d[2] * sp], t0: t, alt: 0.003 + Math.min(alt, 45000) / 45000 * 0.011, seen: t, snap: true, title: flight || "Aircraft", sub: `${type || "Aircraft"} · ${alt.toLocaleString("en-US")} ft · ${gs} kt`, info: { hex, reg, type } });
      }
      for (const [k, m] of planes.map) if (m.snap && m.seen < t) planes.map.delete(k);   // gone from the newer snapshot
      planeSnap = true; snapAt = j.at; snapPts = j.points; planes.dirty = true; L.planes.count(planes.map.size); planeStatus();
    } else if (!planes.map.size) L.planes.status("off", "the aircraft snapshot is not reachable right now, or is more than 30 minutes old");
    setTimeout(pollSnapshot, j ? 60000 : 30000);
  }
  function takePlanes(j, t) {
    for (const a of j.ac || j.aircraft || []) {
      if (a.lat == null || a.lon == null || typeof a.alt_baro !== "number") continue;
      const sp = (a.gs || 0) * 0.5144 / EARTH, d = heading(a.lon, a.lat, a.track || 0);
      planes.map.set(a.hex, { p: ll(a.lon, a.lat), v: [d[0] * sp, d[1] * sp, d[2] * sp], t0: t - Math.min(a.seen_pos || 0, 60), alt: 0.003 + Math.min(a.alt_baro, 45000) / 45000 * 0.011, seen: t,
        title: (a.flight || "").trim() || a.r || a.hex, sub: `${a.t || "Aircraft"} · ${Math.round(a.alt_baro).toLocaleString("en-US")} ft · ${Math.round(a.gs || 0)} kt`,
        info: { hex: a.hex, reg: (a.r || "").trim(), type: a.t, desc: a.desc, op: a.ownOp, year: a.year } });
    }
  }
  async function pollPlanes() {
    if (!L.planes.on || document.hidden) return setTimeout(pollPlanes, 3000);
    if (planeSnap && me.on) return setTimeout(pollPlanes, 6000);   // "Above me" centres the view on the visitor: ask nothing then, the snapshot has it
    // the view first; while there is no snapshot, the busiest hubs in turn too
    flip = !flip; const [lat, lon] = (flip || planeSnap) && !EMBED ? [cam.lat, ((cam.lon + 540) % 360) - 180] : HUBS[hubI++ % HUBS.length];
    try {
      const r = await fetch(`/api/adsb/v2/lat/${lat.toFixed(2)}/lon/${lon.toFixed(2)}/dist/250`, { signal: AbortSignal.timeout(12000) });
      if (!r.ok) throw new Error(r.status);
      const j = await r.json(), t = now();
      takePlanes(j, t); liveAt = t; planeFails = 0; planes.dirty = true;
    } catch (e) { planeFails++; }
    const t = now(); for (const [k, m] of planes.map) if (!m.snap && t - m.seen > 330) { planes.map.delete(k); planes.dirty = true; }
    L.planes.count(planes.map.size); planeStatus();
    setTimeout(pollPlanes, planeFails ? Math.min(120000, 6000 * 2 ** planeFails) : planeSnap ? 6000 : EMBED ? 5000 : 3000);
  }


  // Global maritime corridors for Open Waters AIS (bbox = minLat,minLon,maxLat,maxLon, each <= 96 sq deg)
  const SEA_ZONES = [
    ["48,-6,56,6", "English Channel & North Sea"],
    ["36,-78,44,-68", "US East Coast"],
    ["32,-125,40,-116", "US West Coast"],
    ["24,-96,31,-82", "Gulf of Mexico"],
    ["-2,99,6,108", "Singapore & Malacca"],
    ["19,110,26,122", "South China Sea"],
    ["30,130,38,141", "Japan & East China Sea"],
    ["54,10,62,22", "Baltic Sea"],
    ["34,-7,40,3", "Gibraltar & W. Med"],
    ["24,31,33,38", "Suez & Red Sea"],
    ["22,50,29,59", "Persian Gulf"],
    ["6,-83,12,-76", "Panama Canal"],
    ["-37,145,-28,155", "SE Australia"],
    ["-36,15,-28,26", "Cape of Good Hope"]
  ];
  let seaI = 0, seaOk = false;

  async function pollShips() {
    if (!L.ships.on || document.hidden) return setTimeout(pollShips, 3000);
    const [bb] = SEA_ZONES[seaI++ % SEA_ZONES.length];
    try {
      const r = await fetch("https://ais.openwaters.io/v1/vessels?bbox=" + bb, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(r.status);
      const j = await r.json(), t = now();
      for (const f of j.features || []) {
        const pr = f.properties || {}, c = f.geometry?.coordinates;
        if (!c || !(pr.sog > 0.5) || pr.sog > 60) continue;
        const mmsi = pr.mmsi || f.id;
        if (!mmsi) continue;
        const sp = pr.sog * 0.5144 / EARTH, d = heading(c[0], c[1], pr.cog || pr.heading || 0);
        const nm = (pr.name || "").trim();
        const flag = pr.flag ? ` (${pr.flag})` : "";
        const dest = (pr.destination || "").trim();
        const title = nm ? `${nm}${flag}` : `Vessel MMSI ${mmsi}${flag}`;
        const subParts = [`${Number(pr.sog).toFixed(1)} kt`, `course ${Math.round(pr.cog || pr.heading || 0)}\u00b0`];
        if (dest) subParts.push(`\u2192 ${dest}`);
        if (pr.length) subParts.push(`${pr.length}m`);
        ships.map.set(mmsi, { p: ll(c[0], c[1]), v: [d[0] * sp, d[1] * sp, d[2] * sp], t0: t, seen: t, alt: 0.0015, title, sub: subParts.join(" \u00b7 ") ,
          info: { type: pr.type, len: pr.length, beam: pr.beam, draught: pr.draught, dest, eta: pr.eta, flag: pr.flag, imo: pr.imo, mmsi, call: pr.callsign } });
      }
      // Prune stale vessels older than 12 minutes
      for (const [k, m] of ships.map) if (m.seen && t - m.seen > 720) ships.map.delete(k);
      ships.dirty = true;
      seaOk = true;
      L.ships.count(ships.map.size);
      L.ships.status("live", `${ships.map.size.toLocaleString("en-US")} vessels under way, live (Open Waters AIS \u00b7 sweeping ${SEA_ZONES.length} global sea lanes)`);
    } catch (e) {
      if (!seaOk && !ships.map.size) L.ships.status("static", "ports: Natural Earth \u00b7 live vessels temporarily unreachable");
    }
    setTimeout(pollShips, seaI < SEA_ZONES.length ? 1600 : 4500);
  }

  async function pollTrains() {
    if (!L.rail.on || document.hidden) return setTimeout(pollTrains, 3000);
    try {
      const j = await (await fetch("https://rata.digitraffic.fi/api/v1/train-locations/latest", { signal: AbortSignal.timeout(20000) })).json(), t = now(), seen = new Set();
      for (const tr of j) {
        const c = tr.location?.coordinates; if (!c) continue;
        const p = ll(c[0], c[1]), old = trains.map.get(tr.trainNumber); let v = [0, 0, 0];
        if (old && t - old.seen > 3 && t - old.seen < 90) { const dt = t - old.seen; v = [(p[0] - old.p0[0]) / dt, (p[1] - old.p0[1]) / dt, (p[2] - old.p0[2]) / dt]; if (Math.hypot(...v) * EARTH > 90) v = [0, 0, 0]; }
        trains.map.set(tr.trainNumber, { p, p0: p, v, t0: t, seen: t, alt: 0.0015, title: "Train " + tr.trainNumber, sub: `${tr.speed ?? 0} km/h · Finland` }); seen.add(tr.trainNumber);
      }
      for (const k of trains.map.keys()) if (!seen.has(k)) trains.map.delete(k);
      trains.dirty = true;
      L.rail.status("part", `${trains.map.size.toLocaleString("en-US")} trains live (Finland · Fintraffic) · network worldwide`);
    } catch (e) { if (!trains.map.size && world?.rails) L.rail.status("static", "network: Natural Earth · live trains not reachable right now"); }
    setTimeout(pollTrains, 15000);
  }

  // Road traffic: live counting stations where an open feed exists (Finland): brighter and larger = more vehicles per hour.
  // Global local-time rush-hour road traffic simulator along Natural Earth's world highway network
  const roadAgents = [];
  let roadFlowBuf = null, roadFlowLast = 0;
  function rushLoad(lon, utcHr, isWknd) {
    const h = ((utcHr + lon / 15) % 24 + 24) % 24;
    const am = Math.exp(-Math.pow((h - 8.2) / 1.45, 2)) * (isWknd ? 0.35 : 0.92);
    const pm = Math.exp(-Math.pow((h - 17.5) / 1.85, 2)) * (isWknd ? 0.62 : 1.0);
    const mid = Math.exp(-Math.pow((h - 13.0) / 3.8, 2)) * 0.45;
    return Math.min(1, 0.12 + Math.max(am, pm, mid));
  }
  function initRoadFlow(roads) {
    roadAgents.length = 0;
    const segs = [];
    for (const line of roads || []) {
      if (!Array.isArray(line) || line.length < 2) continue;
      for (let i = 0; i < line.length - 1; i++) {
        const a = line[i], b = line[i + 1];
        const dl = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (dl > 0.08 && dl < 25) segs.push([a[0], a[1], b[0], b[1], dl]);
      }
    }
    if (!segs.length) return;
    const TARGET = Math.min(3600, Math.max(1200, segs.length));
    for (let i = 0; i < TARGET; i++) {
      const s = segs[(i * 7919) % segs.length];
      const dir = (i & 1) ? 1 : -1;
      const u = ((i * 0.6180339887) % 1);
      const spd = (0.045 + ((i * 17) % 10) * 0.004) / Math.max(0.35, s[4]);
      roadAgents.push({ x0: s[0], y0: s[1], x1: s[2], y1: s[3], lon: (s[0] + s[2]) * 0.5, u, dir, spd, phase: (i * 0.37) % 1 });
    }
    roadFlowBuf = new Float32Array(roadAgents.length * 9);
    M.roadFlow = mesh(P_POINT, POINT, null, gl.POINTS, true);
    // Add 16 global metro traffic hubs to clickable/hoverable picks
    const METROS = [
      [-74.0, 40.7, "New York Metro"], [-118.2, 34.05, "Los Angeles"], [-87.6, 41.88, "Chicago"], [-95.37, 29.76, "Houston"],
      [-0.12, 51.51, "London M25"], [2.35, 48.86, "Paris Peripherique"], [13.4, 52.52, "Berlin"], [139.69, 35.69, "Tokyo Expressways"],
      [126.98, 37.57, "Seoul"], [121.47, 31.23, "Shanghai"], [72.88, 19.08, "Mumbai"], [151.21, -33.87, "Sydney"],
      [-46.63, -23.55, "Sao Paulo"], [-99.13, 19.43, "Mexico City"], [31.24, 30.04, "Cairo"], [55.27, 25.2, "Dubai"]
    ];
    const d0 = new Date(), uh = d0.getUTCHours() + d0.getUTCMinutes() / 60, wk = (d0.getUTCDay() === 0 || d0.getUTCDay() === 6);
    for (const [lon, lat, nm] of METROS) {
      const ld = rushLoad(lon, uh, wk);
      const lh = Math.floor(((uh + lon / 15) % 24 + 24) % 24);
      const state = ld > 0.78 ? "Peak rush hour" : ld > 0.48 ? "Active daytime flow" : "Light overnight flow";
      picks.push({ p: ll(lon, lat), layer: "roads", kind: "Road traffic", title: nm, sub: `${state} (${Math.round(ld * 100)}% load) \u00b7 ~${String(lh).padStart(2, "0")}:00 local` });
    }
  }
  function stepRoadFlow(t) {
    if (!M.roadFlow || !roadAgents.length) return;
    if (t - roadFlowLast < 0.05) return;
    const dt = Math.min(0.15, roadFlowLast ? (t - roadFlowLast) : 0.05);
    roadFlowLast = t;
    const d = new Date();
    const utcHr = d.getUTCHours() + d.getUTCMinutes() / 60;
    const isWknd = d.getUTCDay() === 0 || d.getUTCDay() === 6;
    const buf = roadFlowBuf;
    let k = 0;
    for (let i = 0; i < roadAgents.length; i++) {
      const a = roadAgents[i];
      const ld = rushLoad(a.lon, utcHr, isWknd);
      // Heavy rush hour moves slower & denser; free-flow moves faster
      const vMult = 1.25 - ld * 0.65;
      a.u = (a.u + a.dir * a.spd * vMult * dt + 1) % 1;
      const lon = a.x0 + (a.x1 - a.x0) * a.u;
      const lat = a.y0 + (a.y1 - a.y0) * a.u;
      const p = ll(lon, lat);
      // Colour ramp: overnight cool white-cyan -> daytime warm gold -> rush hour vivid red-orange
      let r, g, b, sz, al;
      if (ld > 0.72) { r = 1.0; g = 0.28 + (1 - ld) * 1.1; b = 0.16; sz = 2.4; al = 0.88; }
      else if (ld > 0.42) { r = 1.0; g = 0.78; b = 0.28; sz = 1.9; al = 0.72; }
      else { r = 0.62; g = 0.88; b = 1.0; sz = 1.4; al = 0.42; }
      buf[k++] = p[0]; buf[k++] = p[1]; buf[k++] = p[2];
      buf[k++] = r; buf[k++] = g; buf[k++] = b;
      buf[k++] = al; buf[k++] = sz; buf[k++] = a.phase;
    }
    M.roadFlow.set(buf);
  }

  let roadStations = null;
  async function pollRoads() {
    if (!L.roads.on || document.hidden) return setTimeout(pollRoads, 3000);
    try {
      if (!roadStations) { const g = await (await fetch("https://tie.digitraffic.fi/api/tms/v1/stations", { signal: AbortSignal.timeout(30000) })).json(); roadStations = new Map(g.features.map((f) => [f.id ?? f.properties.id, { c: f.geometry.coordinates, name: f.properties.name }])); }
      const j = await (await fetch("https://tie.digitraffic.fi/api/tms/v1/stations/data", { signal: AbortSignal.timeout(30000) })).json(), a = [];
      for (let i = picks.length - 1; i >= 0; i--) if (picks[i].live === "road") picks.splice(i, 1);
      let total = 0;
      for (const s of j.stations || []) {
        const st = roadStations.get(s.id); if (!st) continue;
        let flow = 0, speed = 0, n = 0;
        for (const v of s.sensorValues || []) { if (/^OHITUKSET_60MIN_KIINTEA_SUUNTA[12]$/.test(v.name)) flow += v.value; if (/^KESKINOPEUS_5MIN_LIUKUVA_SUUNTA[12]$/.test(v.name) && v.value > 0) { speed += v.value; n++; } }
        if (!flow) continue; total += flow;
        const p = ll(st.c[0], st.c[1]), k = Math.min(1, flow / 3000);
        a.push(p[0], p[1], p[2], 1, 0.62 + 0.3 * k, 0.25 + 0.5 * k, 0.55 + 0.45 * k, 1.3 + k * 2.2, rnd());
        picks.push({ p, layer: "roads", live: "road", kind: "Traffic counter", title: (st.name || "Station").replace(/_/g, " "), sub: `${Math.round(flow).toLocaleString("en-US")} vehicles/h${n ? ` · ${Math.round(speed / n)} km/h` : ""}` });
      }
      M.roadLive = M.roadLive || mesh(P_POINT, POINT, null, gl.POINTS, true); M.roadLive.set(a);
      L.roads.status("part", `${(a.length / 9).toLocaleString("en-US")} live counters (Finland): ${Math.round(total).toLocaleString("en-US")} vehicles/h · highways worldwide`);
    } catch (e) { if (!M.roadLive && world?.roads) L.roads.status("static", "major highways: Natural Earth · live counts not reachable right now"); }
    setTimeout(pollRoads, 120000);
  }

  /* ---------- weather: precipitation from NASA's GPM IMERG satellites (one world image, read pixel by pixel) ---------- */
  function pollRain() {
    if (!L.rain.on || document.hidden) return setTimeout(pollRain, 3000);
    const img = new Image(); img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const RW = 1440, RH = 720, cv = document.createElement("canvas"); cv.width = RW; cv.height = RH;
        const cx = cv.getContext("2d", { willReadFrequently: true }); cx.drawImage(img, 0, 0, RW, RH);
        const px = cx.getImageData(0, 0, RW, RH).data, wet = [];
        let area = 0, all = 0;
        for (let j = 0; j < RH; j++) { const wgt = Math.cos((90 - (j + 0.5) / 4) * DEG); for (let i = 0; i < RW; i++) { all += wgt; if (px[(j * RW + i) * 4 + 3] > 60) { wet.push(j * RW + i); area += wgt; } } }
        if (!wet.length) throw new Error("empty image");
        const N = Math.min(LITE ? 45000 : 110000, wet.length * 2), a = [];
        for (let k = 0; k < N; k++) {
          const n = wet[(rnd() * wet.length) | 0], i = n % RW, j = (n / RW) | 0, p = ll(-180 + (i + rnd()) / 4, 90 - (j + rnd()) / 4);
          const r = px[n * 4] / 255, g = px[n * 4 + 1] / 255, b = px[n * 4 + 2] / 255, m = Math.max(r, g, b, 0.01);
          a.push(p[0], p[1], p[2], 0.35 + 0.65 * r / m, 0.35 + 0.65 * g / m, 0.35 + 0.65 * b / m, 0.5, rnd());
        }
        M.rain = M.rain || mesh(P_RAIN, [["aPos", 3], ["aColor", 4], ["aSeed", 1]], null, gl.POINTS, true); M.rain.set(a);
        S.rain = (area / all * 100).toFixed(1); L.rain.count(`${S.rain}%`);
        L.rain.status("delay", "of the globe has rain or snow · satellite estimate, a few hours behind · NASA GPM IMERG");
      } catch (e) { if (!M.rain) L.rain.status("off", "satellite image could not be read in this browser"); }
    };
    img.onerror = () => { if (!M.rain) L.rain.status("off", "satellite feed not reachable right now"); };
    img.src = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=IMERG_Precipitation_Rate&STYLES=&FORMAT=image/png&TRANSPARENT=true&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=1440&HEIGHT=720&_=" + Math.floor(Date.now() / 1800000);
    setTimeout(pollRain, 30 * 60000);
  }

  /* ---------- weather: clouds (data/globe/clouds.png + clouds.json, tools/globe-clouds.py) ----------
     The data workflow reads yesterday's true-colour satellite picture of the whole Earth (NASA GIBS) and keeps the
     bright, colourless pixels as cloud; the page scatters fine points over them. Doing it there, not here, means the
     log shows which satellite answered. Snow and ice look like cloud from above, so the poles are left out. */
  function pollClouds() {
    if (!L.clouds.on || document.hidden) return setTimeout(pollClouds, 3000);
    getJson("../data/globe/clouds.json").then((meta) => { const img = new Image();
      img.onload = () => {
        const RW = 720, RH = 360, cv = document.createElement("canvas"); cv.width = RW; cv.height = RH;
        const cx = cv.getContext("2d", { willReadFrequently: true }); cx.drawImage(img, 0, 0, RW, RH);
        const px = cx.getImageData(0, 0, RW, RH).data, cells = [];
        for (let n = 0; n < RW * RH; n++) if (px[n * 4] > 40) cells.push(n);
        if (cells.length < 200) return L.clouds.status("off", "no cloud picture for yesterday");
        const N = Math.min(LITE ? 170000 : 340000, cells.length * 4), a = [];
        for (let k = 0, tries = 0; k < N && tries < N * 6; tries++) {
          const n = cells[(rnd() * cells.length) | 0], i = n % RW, j = (n / RW) | 0, lat = 90 - (j + rnd()) / 2; if (rnd() > Math.cos(lat * DEG)) continue;   // even cover per square kilometre
          const p = ll(-180 + (i + rnd()) / 2, lat, 1.006 + rnd() * 0.006), w = (px[n * 4] - 60) / 195;
          a.push(p[0], p[1], p[2], 0.82 + 0.18 * w, 0.88 + 0.12 * w, 1, 0.22 + 0.3 * w, 1.5 + rnd() * 1.1 + w * 0.6, rnd()); k++;
        }
        dyn("clouds").set(a); L.clouds.count(`${meta.pct}%`);
        L.clouds.status("delay", `bright cloud between 60°S and 66°N on ${meta.day} · NASA ${meta.satellite} · snow and ice can read as cloud`);
      };
      img.onerror = () => L.clouds.status("off", "cloud picture could not be loaded");
      img.src = "../data/globe/clouds.png?d=" + meta.day;
    }).catch(() => { if (!M.clouds) L.clouds.status("off", "first data sync in progress, check back in a few minutes"); });
    setTimeout(pollClouds, 3 * 3600000);
  }

  /* ---------- weather: wind, the jet stream and temperature from NOAA's GFS model (data/globe/weather.json) ----------
     The file holds 1-degree grids (tools/globe-weather.mjs). Wind is drawn as streamlines: short paths that follow the
     wind from random starting points, with a bright head running along each (the same pulse the cables use), so the
     motion costs nothing per frame. The jet stream is the same at 250 hPa, only where the wind tops 30 m/s. */
  let WX = null;
  const wxAt = (a, lon, lat) => {                                    // value of a grid at a place, blended between the four nearest points
    const x = (((lon % 360) + 360) % 360), y = Math.max(0, Math.min(179.999, 90 - lat)), i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, i2 = (i + 1) % 360;
    return (a[j * 360 + i] * (1 - fx) + a[j * 360 + i2] * fx) * (1 - fy) + (a[(j + 1) * 360 + i] * (1 - fx) + a[(j + 1) * 360 + i2] * fx) * fy;
  };
  const tempC = (lon, lat) => wxAt(WX.t, lon, lat) / 2 - 80;
  const tcol = (c) => { for (let i = 1; i < TRAMP.length; i++) if (c <= TRAMP[i][0]) return mix3(TRAMP[i - 1][1], TRAMP[i][1], Math.max(0, (c - TRAMP[i - 1][0]) / (TRAMP[i][0] - TRAMP[i - 1][0]))); return TRAMP[TRAMP.length - 1][1]; };
  // Paths that follow a flow from random starting points: n paths of up to `steps` hops over the grids U and V (k: real
  // units per grid unit), kept where the flow tops minSp; hop: degrees per hop at full speed. Appends line vertices to a.
  function streamlines(a, n, steps, U, V, k, minSp, vmax, hop, lift, RAMP, alpha) {
    for (let done = 0, tries = 0; done < n && tries < n * 40; tries++) {
      let la = Math.asin(rnd() * 2 - 1) / DEG, lo = rnd() * 360 - 180, prev = null, pc = null; const off = rnd();
      if (Math.hypot(wxAt(U, lo, la), wxAt(V, lo, la)) * k < minSp) continue; done++;
      for (let s = 0; s <= steps; s++) {
        const u = wxAt(U, lo, la) * k, v = wxAt(V, lo, la) * k, sp = Math.hypot(u, v); if (sp < minSp * 0.6 || Math.abs(la) > 86) break;
        const p = ll(lo, la, 1 + lift), c = ramp(RAMP, (sp - minSp) / (vmax - minSp));
        if (prev) a.push(prev[0], prev[1], prev[2], pc[0], pc[1], pc[2], alpha, off + (s - 1) / steps, p[0], p[1], p[2], c[0], c[1], c[2], alpha, off + s / steps);
        const d = hop * (0.35 + Math.min(1, sp / vmax)); la += (v / sp) * d; lo += (u / sp) * d / Math.max(0.2, Math.cos(la * DEG)); prev = p; pc = c;
      }
    }
  }
  const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  function buildWeather(j) {
    const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    WX = { u: new Int8Array(dec(j.w10u).buffer), v: new Int8Array(dec(j.w10v).buffer), ju: new Int8Array(dec(j.ju).buffer), jv: new Int8Array(dec(j.jv).buffer), t: dec(j.t), valid: j.valid };
    const at = new Date(j.valid).toISOString().slice(11, 16), a = [];
    // n paths of up to `steps` hops; U, V: the grids; k: metres per second per grid unit; hop: degrees per hop at full speed
    const trace = (...o) => streamlines(a, ...o);
    trace(LITE ? 2200 : 5200, 12, WX.u, WX.v, 0.5, 2, 22, 0.75, 0.0045, [[0.3, 0.8, 1], [0.6, 1, 0.9], [1, 1, 1], [1, 0.6, 0.9]], 0.085);
    M.wind = mesh(P_LINE, LINE, a, gl.LINES); a.length = 0;
    trace(LITE ? 900 : 2200, 22, WX.ju, WX.jv, 1, 30, 90, 1.5, 0.03, [[1, 0.85, 0.4], [1, 0.55, 0.25], [1, 0.3, 0.6], [1, 0.9, 1]], 0.15);
    M.jet = mesh(P_LINE, LINE, a, gl.LINES);
    let top = null, sum = 0, wsum = 0;                               // the fastest jet-stream wind, and the area-weighted average temperature
    for (let r = 0; r <= 180; r++) { const w = Math.cos((90 - r) * DEG); for (let c = 0; c < 360; c++) { const i = r * 360 + c, sp = Math.hypot(WX.ju[i], WX.jv[i]); if (!top || sp > top.sp) top = { sp, lon: c > 180 ? c - 360 : c, lat: 90 - r }; sum += (WX.t[i] / 2 - 80) * w; wsum += w; } }
    S.jet = { kmh: Math.round(top.sp * 3.6), lon: top.lon, lat: top.lat }; S.meanT = sum / wsum;
    L.wind.count(`${num(S.jet.kmh)} km/h`); L.wind.status("model", `fastest jet-stream wind · NOAA GFS weather model for ${at} UTC, refreshed every few hours`);
    buildTemp();
    L.temp.count(`${S.meanT.toFixed(1)}°C`); L.temp.status("model", `average over the whole globe · air 2 m above ground · NOAA GFS weather model for ${at} UTC`);
  }
  // Temperature takes the place of the plain land and sea dots while it is on: the same even spread of points, each
  // coloured by the air temperature there, land a little brighter than sea so the continents still read.
  function buildTemp() {
    if (!WX) return;
    const N = LITE ? 170000 : 380000, b = [], g = Math.PI * (3 - Math.sqrt(5)), ld = world && world.land, bits = ld ? Uint8Array.from(atob(ld.b64), (c) => c.charCodeAt(0)) : null;
    for (let i = 0; i < N; i++) { const y = 1 - (i + 0.5) / N * 2, r = Math.sqrt(1 - y * y), th = i * g, x = Math.sin(th) * r, z = Math.cos(th) * r, lat = Math.asin(y) / DEG, lon = Math.atan2(x, z) / DEG, c = tcol(tempC(lon, lat));
      let land = false; if (bits) { const n = Math.min(ld.h - 1, Math.floor((90 - lat) / 180 * ld.h)) * ld.w + Math.min(ld.w - 1, Math.floor((lon + 180) / 360 * ld.w)); land = !!(bits[n >> 3] & (128 >> (n & 7))); }
      b.push(x, y, z, c[0], c[1], c[2], land ? 0.75 + rnd() * 0.25 : 0.38 + rnd() * 0.2, land ? 1.7 + rnd() * 0.7 : 1.3 + rnd() * 0.5, rnd()); }
    M.temp = mesh(P_POINT, POINT, b, gl.POINTS);
  }
  const loadWeather = () => getJson("../data/globe/weather.json").then(buildWeather).catch(() => { if (!WX) for (const id of ["wind", "temp"]) L[id].status("off", "first data sync in progress, check back in a few minutes"); });

  /* ---------- the sea: currents, swell, surf breaks, wave buoys and tides (data/globe/ocean.json, tools/globe-ocean.mjs) ----------
     Currents and swell are streamlines like the wind, told apart by their pace and dashes: currents creep in three
     short dashes per line, swell runs faster in two. Tides are worked out here, minute by minute, from NOAA's predicted
     high and low waters. A "surf report" is the open-ocean swell beside each break plus the wind there: honest about
     being the model's sea state offshore, not the height of the breaking wave. */
  let OC = null;
  // Well-known surf breaks: [name, where, latitude, longitude] (positions to about a tenth of a degree).
  const BREAKS = [["Pipeline", "Oahu, Hawaii", 21.67, -158.05], ["Waimea Bay", "Oahu, Hawaii", 21.64, -158.07], ["Jaws (Pe'ahi)", "Maui, Hawaii", 20.94, -156.3], ["Mavericks", "California", 37.49, -122.51], ["Steamer Lane", "Santa Cruz, California", 36.95, -122.03], ["Rincon", "California", 34.37, -119.48], ["Malibu", "California", 34.03, -118.68], ["Huntington Beach", "California", 33.65, -118.0], ["Trestles", "California", 33.38, -117.59], ["Tofino", "British Columbia", 49.07, -125.76],
    ["Puerto Escondido", "Mexico", 15.86, -97.06], ["Chicama", "Peru", -7.7, -79.45], ["Punta de Lobos", "Chile", -34.43, -72.05], ["Joaquina", "Florianópolis, Brazil", -27.63, -48.45], ["Saquarema", "Brazil", -22.94, -42.49], ["Cape Hatteras", "Outer Banks, North Carolina", 35.25, -75.52], ["Montauk", "New York", 41.03, -71.94], ["Cocoa Beach", "Florida", 28.32, -80.6], ["Rincón", "Puerto Rico", 18.36, -67.27], ["Soup Bowl", "Barbados", 13.21, -59.52],
    ["Nazaré", "Portugal", 39.6, -9.09], ["Supertubos", "Peniche, Portugal", 39.34, -9.37], ["Ericeira", "Portugal", 38.99, -9.42], ["Hossegor", "France", 43.67, -1.45], ["Mundaka", "Spain", 43.41, -2.7], ["Fistral", "Newquay, England", 50.42, -5.1], ["Thurso East", "Scotland", 58.6, -3.51], ["Bundoran", "Ireland", 54.48, -8.28], ["Anchor Point", "Taghazout, Morocco", 30.54, -9.73], ["Skeleton Bay", "Namibia", -22.9, 14.45], ["Jeffreys Bay", "South Africa", -34.03, 24.93],
    ["Arugam Bay", "Sri Lanka", 6.84, 81.84], ["Uluwatu", "Bali", -8.82, 115.08], ["G-Land", "Java", -8.74, 114.35], ["Desert Point", "Lombok", -8.75, 115.83], ["HT's", "Mentawai Islands", -2.37, 99.86], ["Cloud 9", "Siargao, Philippines", 9.81, 126.17], ["Tsurigasaki", "Chiba, Japan", 35.37, 140.39], ["Cloudbreak", "Fiji", -17.87, 177.19], ["Teahupo'o", "Tahiti", -17.86, -149.26], ["Snapper Rocks", "Gold Coast, Australia", -28.16, 153.55], ["Bells Beach", "Victoria, Australia", -38.37, 144.28], ["Margaret River", "Western Australia", -33.98, 114.98], ["Raglan", "New Zealand", -37.82, 174.83]];
  const from8 = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
  // The swell at the sea point nearest a place (within about 2 degrees), or null inland: { m, s, from }.
  function waveAt(lon, lat) {
    if (!OC || !OC.hs) return null;
    const i0 = Math.round((((lon % 360) + 360) % 360)) % 360, j0 = Math.round(90 - lat); let best = null, bd = 9;
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) { const j = j0 + dj, i = (i0 + di + 360) % 360, d = di * di + dj * dj; if (j < 0 || j > 180 || d >= bd) continue; const n = j * 360 + i; if (OC.hs[n] < 255) { bd = d; best = n; } }
    return best == null ? null : { m: OC.hs[best] / 10, s: OC.tp[best] / 10, from: OC.dir[best] * 2 };
  }
  const swellKind = (s) => (s >= 12 ? "long-period groundswell" : s >= 8 ? "mid-period swell" : "short-period wind swell");
  // A tide station's level right now, between the predicted highs and lows on either side (a smooth cosine curve).
  function tideNow(st, min) {
    const e = st[3];
    for (let k = 0; k + 5 < e.length; k += 3) if (e[k] <= min && min < e[k + 3]) {
      const f = (min - e[k]) / (e[k + 3] - e[k]), h = e[k + 1] + (e[k + 4] - e[k + 1]) * (1 - Math.cos(Math.PI * f)) / 2, lo = Math.min(e[k + 1], e[k + 4]), hi = Math.max(e[k + 1], e[k + 4]);
      return { h: h / 100, rising: e[k + 4] > e[k + 1], frac: hi > lo ? (h - lo) / (hi - lo) : 0.5, next: { min: e[k + 3] - min, h: e[k + 4] / 100, high: !!e[k + 5] } };
    }
    return null;
  }
  const inHM = (m) => (m >= 60 ? Math.floor(m / 60) + " h " + Math.round(m % 60) + " min" : Math.max(1, Math.round(m)) + " min");
  const tideText = (t) => `${t.h.toFixed(2)} m and ${t.rising ? "rising" : "falling"} · ${t.next.high ? "high" : "low"} water (${t.next.h.toFixed(2)} m) in ${inHM(t.next.min)}`;
  function buildTides() {
    if (!OC || !OC.tides) return;
    const ln = [], hd = [], min = Date.now() / 60000; let up = 0, down = 0;
    dropPicks("tide");
    for (const st of OC.tides) {
      const t = tideNow(st, min); if (!t) continue; t.rising ? up++ : down++;
      const c = t.rising ? [0.3, 1, 0.9] : [1, 0.45, 0.8], h = 0.004 + t.frac * 0.03, a = ll(st[0], st[1]), b = ll(st[0], st[1], 1 + h);
      ln.push(a[0], a[1], a[2], c[0], c[1], c[2], 0.35, t.rising ? 0 : 1, b[0], b[1], b[2], c[0], c[1], c[2], 1, t.rising ? 1 : 0);   // the pulse climbs on a rising tide and sinks on a falling one
      hd.push(b[0], b[1], b[2], c[0], c[1], c[2], 1, 1.7, (st[0] * 0.37 + 7) % 1);
      picks.push({ p: b, layer: "tide", live: "tide", kind: "Tide station · predicted", title: st[2], sub: tideText(t) + " · NOAA" });
    }
    M.tideLines = mesh(P_LINE, LINE, ln, gl.LINES); M.tideHeads = mesh(P_POINT, POINT, hd, gl.POINTS);
    L.tide.count(up + down); L.tide.status("model", `${up} rising, ${down} falling right now · NOAA tide predictions, US coasts and islands only`);
  }
  function buildOcean(j) {
    const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), a = [];
    OC = { tides: j.tides && j.tides.stations, buoys: j.buoys && j.buoys.buoys };
    if (j.currents) {
      const U = new Int8Array(dec(j.currents.u).buffer), V = new Int8Array(dec(j.currents.v).buffer); let top = null;
      for (let r = 86; r <= 94; r++) for (let c = 0; c < 360; c++) U[r * 360 + c] = V[r * 360 + c] = 0;   // this method breaks down within 4 degrees of the equator, so that band is left empty
      streamlines(a, LITE ? 1800 : 4200, 26, U, V, 0.02, 0.12, 1.2, 0.55, 0.0012, [[0.2, 0.5, 1], [0.25, 0.8, 1], [0.55, 1, 0.95], [1, 1, 1]], 0.2);
      M.cur = mesh(P_LINE, LINE, a, gl.LINES); a.length = 0;
      for (let r = 8; r <= 172; r++) for (let c = 0; c < 360; c++) { const sp = Math.hypot(U[r * 360 + c], V[r * 360 + c]) * 0.02; if (Math.abs(90 - r) < 10 || Math.abs(U[r * 360 + c]) > 125 || Math.abs(V[r * 360 + c]) > 125) continue; if (!top || sp > top.sp) top = { sp, lon: c > 180 ? c - 360 : c, lat: 90 - r }; }
      S.cur = top; const days = Math.round((Date.now() - Date.parse(j.currents.date)) / 86400000);
      L.cur.count(`${top.sp.toFixed(1)} m/s`); L.cur.status("delay", `fastest surface current · from satellite sea-level measurements, ${days <= 1 ? "latest pass" : days + " days old"} · NOAA CoastWatch`);
    } else L.cur.status("off", "first data sync in progress, check back in a few minutes");
    if (j.waves) {
      OC.hs = dec(j.waves.hs); OC.tp = dec(j.waves.tp); OC.dir = dec(j.waves.dir);
      const U = new Float32Array(65160), V = new Float32Array(65160); let top = null;   // the way the swell travels, as long as it is tall
      for (let n = 0; n < 65160; n++) { if (OC.hs[n] === 255) continue; const m = OC.hs[n] / 10, th = OC.dir[n] * 2 * DEG; U[n] = -Math.sin(th) * m; V[n] = -Math.cos(th) * m; if (!top || m > top.m) top = { m, s: OC.tp[n] / 10, lon: (n % 360) > 180 ? (n % 360) - 360 : n % 360, lat: 90 - Math.floor(n / 360) }; }
      streamlines(a, LITE ? 1100 : 2600, 10, U, V, 1, 2, 9, 0.9, 0.0026, [[0.2, 0.9, 0.75], [0.9, 0.95, 0.4], [1, 0.5, 0.3], [1, 0.3, 0.75]], 0.1);
      M.swell = mesh(P_LINE, LINE, a, gl.LINES); S.swell = top;
    }
    { const pt = []; dropPicks("surf"); OC.spots = [];
      if (OC.hs) for (const [name, where, lat, lon] of BREAKS) { const w = waveAt(lon, lat); if (!w) continue; const p = ll(lon, lat);
        let wind = ""; if (WX) { const u = wxAt(WX.u, lon, lat) * 0.5, v = wxAt(WX.v, lon, lat) * 0.5; wind = ` · wind ${Math.round(Math.hypot(u, v) * 3.6)} km/h from the ${from8(Math.atan2(-u, -v) / DEG)}`; }
        const pick = { p, layer: "surf", live: "surf", kind: "Surf report · " + where, title: name, sub: `${w.m.toFixed(1)} m at ${Math.round(w.s)} s from the ${from8(w.from)} · ${swellKind(w.s)}${wind} · open-ocean model beside the break, not the breaking wave` };
        picks.push(pick); OC.spots.push({ name, where, lon, lat, w, wind, pick, e: w.m * w.m * w.s });
        pt.push(p[0], p[1], p[2], 1, 0.55, 0.45, 1, 2.1, rnd()); ring(pt, lon, lat, 0.55, 14, [1, 0.55, 0.45], 0.8, 1.0); }
      for (const b of OC.buoys || []) { const p = ll(b[0], b[1]); pt.push(p[0], p[1], p[2], 1, 0.95, 0.6, 0.85, 1.35, rnd());
        picks.push({ p, layer: "surf", live: "surf", kind: `Wave buoy · observed ${new Date(b[7] * 60000).toISOString().slice(11, 16)} UTC`, title: "Buoy " + b[2], sub: `${b[3].toFixed(1)} m${b[4] != null ? ` at ${Math.round(b[4])} s` : ""}${b[5] != null ? ` from the ${from8(b[5])}` : ""}${b[6] != null ? ` · water ${b[6].toFixed(1)}°C` : ""} · NOAA NDBC` }); }
      M.surfPts = mesh(P_POINT, POINT, pt, gl.POINTS); OC.spots.sort((x, y) => y.e - x.e);
      if (j.waves) { L.surf.count(`${S.swell.m.toFixed(1)} m`); L.surf.status("model", `tallest waves at sea now · NOAA wave model for ${new Date(j.waves.valid).toISOString().slice(11, 16)} UTC · ${OC.spots.length} surf breaks · ${(OC.buoys || []).length} buoys reporting`); }
      else L.surf.status(OC.buoys ? "delay" : "off", OC.buoys ? `${OC.buoys.length} wave buoys reporting · NOAA NDBC · wave model not in yet` : "first data sync in progress, check back in a few minutes");
      $("#surfBtn").hidden = !OC.spots.length; }
    if (OC.tides) buildTides(); else L.tide.status("off", "first data sync in progress, check back in a few minutes");
    renderBoard();
  }
  const loadOcean = () => getJson("../data/globe/ocean.json").then(buildOcean).catch(() => { if (!OC) for (const id of ["cur", "surf", "tide"]) L[id].status("off", "first data sync in progress, check back in a few minutes"); });
  setInterval(() => { if (L.tide.on && !document.hidden) buildTides(); }, 60000);
  // The surf report: every break, biggest swell first (wave height squared times period, a fair measure of its power).
  function renderSurf(box) {
    box.textContent = "";
    const head = el("div", "bh"), ttl = el("button", "bx", "Surf report"), close = el("button", "bx", "×"); ttl.type = "button"; ttl.disabled = true; close.type = "button"; close.setAttribute("aria-label", "Close"); close.onclick = () => { box.hidden = true; };
    head.append(ttl, close); box.append(head);
    const body = el("div", "bb"), max = Math.max(1, ...OC.spots.map((s) => s.e)), g = el("div", "glob"); box.append(body);
    g.append(el("div", "big", `${OC.spots[0].name}: ${OC.spots[0].w.m.toFixed(1)} m at ${Math.round(OC.spots[0].w.s)} s`), el("div", "sm", "Biggest swell first. Open-ocean swell beside each break from NOAA's wave model, with the wind there: a guide to what is arriving, not the height of the breaking wave.")); body.append(g);
    for (const s of OC.spots) {
      const row = el("button", "xr"), top = el("div", "xt"), bar = el("div", "split"), fill = el("i", "u"); row.type = "button";
      top.append(el("b", null, s.name), el("span", "mono", `${s.w.m.toFixed(1)} m · ${Math.round(s.w.s)} s`)); bar.append(fill);
      row.append(top, el("div", "sm", `${s.where} · from the ${from8(s.w.from)} · ${swellKind(s.w.s)}${s.wind}`), bar);
      requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = Math.max(2, s.e / max * 100) + "%"; }));
      row.onclick = () => { stopTour(); flyTo(s.lon, s.lat - (SMALL ? 6 : 0), 1.7); cam.idle = -45; if (narrow()) box.hidden = true; select(s.pick, 0, 0, true); };
      body.append(row);
    }
  }

  /* ---------- the night sky: real stars and the 88 constellations (data/globe/sky.json, tools/globe-sky.py) ---------- */
  let SKY = null; const conLabels = [];
  const BV = [[-0.3, [0.62, 0.74, 1]], [0, [0.85, 0.9, 1]], [0.6, [1, 0.96, 0.86]], [1, [1, 0.84, 0.64]], [1.7, [1, 0.62, 0.42]]];   // star colour from its colour index
  const bvCol = (b) => { for (let i = 1; i < BV.length; i++) if (b <= BV[i][0]) return mix3(BV[i - 1][1], BV[i][1], Math.max(0, (b - BV[i - 1][0]) / (BV[i][0] - BV[i - 1][0]))); return BV[BV.length - 1][1]; };
  function buildSky(j) {
    SKY = j; const a = [], s = j.stars;
    for (let i = 0; i < s.length; i += 4) { const p = ll(s[i] / 100, s[i + 1] / 100), mag = s[i + 2] / 10, c = bvCol(s[i + 3] / 100), k = Math.max(0, (6.6 - mag) / 8);    // k: 0 faint .. 1 brightest
      a.push(p[0], p[1], p[2], c[0], c[1], c[2], (0.45 + 0.55 * Math.pow(k, 1.1)) * 20, 1.35 + 4.2 * k * k, rnd()); }
    M.stars = mesh(P_POINT, POINT, a, gl.POINTS);
    M.conLines = mesh(P_LINE, LINE, lineVerts(j.cons.flatMap((c) => c[5]), [0.5, 0.58, 1], 4.4), gl.LINES);
    for (const c of j.cons) { const e = document.createElement("div"); e.className = "lab sky"; e.textContent = c[1]; $("#labels").appendChild(e); conLabels.push({ el: e, ra: c[3], dec: c[4], rank: c[2] }); }
    conLabels.sort((x, y) => x.rank - y.rank);
    L.sky.count(j.cons.length); L.sky.status("static", `${num(s.length / 4)} real stars, turning with the sky overhead · Hipparcos catalogue`);
  }
  // The rest of the sky (data/globe/stars.bin, tools/globe-stars.py): every fainter star of the Hipparcos catalogue, and
  // the Milky Way as a haze of fine points, thicker where its band is brighter. Loaded after the bright sky is up.
  function buildFaint(buf) {
    const dv = new DataView(buf), nS = dv.getUint32(0, true), nM = dv.getUint32(4, true), a = [], keep = LITE ? 9.2 : 99; let o = 8, shown = 0;
    for (let i = 0; i < nS; i++, o += 6) { const mag = dv.getUint8(o + 4) / 10; if (mag > keep) continue; shown++;
      const p = ll(dv.getUint16(o, true) / 100, dv.getInt16(o + 2, true) / 100), c = bvCol(dv.getInt8(o + 5) / 50), k = Math.max(0, (12.5 - mag) / 6);    // k: about 1 at the edge of sight, 0 at the faintest
      a.push(p[0], p[1], p[2], c[0], c[1], c[2], (0.16 + 0.34 * k) * 20, 1.0 + 0.5 * k, rnd()); }
    M.faint = mesh(P_POINT, POINT, a, gl.POINTS); a.length = 0; o = 8 + nS * 6;
    const step = LITE ? 2 : 1;
    for (let i = 0; i < nM; i += step, o += 5 * step) { const lv = dv.getUint8(o + 4), p = ll(dv.getUint16(o, true) / 100 + (rnd() - 0.5) * 0.6, dv.getInt16(o + 2, true) / 100 + (rnd() - 0.5) * 0.6), w = lv / 5;
      a.push(p[0], p[1], p[2], 0.62 + 0.3 * w, 0.68 + 0.24 * w, 1, (0.07 + 0.16 * w) * 20 * step, 2.0 + 3.0 * w * rnd(), rnd()); }
    M.mw = mesh(P_POINT, POINT, a, gl.POINTS);
    if (SKY) L.sky.status("static", `${num(SKY.stars.length / 4 + shown)} real stars, the whole Hipparcos catalogue${shown < nS ? " down to magnitude 9" : ""}, and the Milky Way · turning with the sky overhead`);
  }
  function layoutSky() {
    const used = [], max = SMALL ? 5 : 12; let n = 0;
    for (const c of conLabels) {
      let s = L.sky.on && !EMBED && n < max ? projectSky(skyDir(c.ra, c.dec)) : null;
      if (s && (s[0] < 50 || s[0] > W - 50 || s[1] < 40 || s[1] > H - 60 || used.some((u) => Math.abs(u[0] - s[0]) < 110 && Math.abs(u[1] - s[1]) < 20))) s = null;
      if (s) { used.push(s); n++; c.el.style.display = "block"; c.el.style.left = s[0].toFixed(1) + "px"; c.el.style.top = s[1].toFixed(1) + "px"; } else c.el.style.display = "none";
    }
  }
  const conName = (id) => { const c = SKY && SKY.cons.find((x) => x[0] === id || x[0].startsWith(id)); return c ? c[1] : ""; };

  /* ---------- the Moon: where it really is, how much of it is lit, and its real face (data/globe/moon.json) ----------
     Position from the standard low-precision formulas (good to about a third of a degree). The Moon keeps one face to
     the Earth, so its map is hung with longitude 0 pointing at us and its pole square to the plane of the planets.
     It is drawn MOON_R Earth-radii wide at MOON_D Earth-radii away: about 15 times too big and too close, said on the page. */
  const MOON_D = 11, MOON_R = 0.75, moon = { p: null };
  function moonAt(ms) {
    const T = (ms / 86400000 + 2440587.5 - 2451545) / 36525, sn = (d) => Math.sin(d * DEG), cs = (d) => Math.cos(d * DEG);
    const lam = 218.32 + 481267.881 * T + 6.29 * sn(135 + 477198.87 * T) - 1.27 * sn(259.3 - 413335.36 * T) + 0.66 * sn(235.7 + 890534.22 * T) + 0.21 * sn(269.9 + 954397.74 * T) - 0.19 * sn(357.5 + 35999.05 * T) - 0.11 * sn(186.5 + 966404.03 * T);
    const bet = 5.13 * sn(93.3 + 483202.02 * T) + 0.28 * sn(228.2 + 960400.89 * T) - 0.28 * sn(318.3 + 6003.15 * T) - 0.17 * sn(217.6 - 407332.21 * T);
    const par = 0.9508 + 0.0518 * cs(135 + 477198.87 * T) + 0.0095 * cs(259.3 - 413335.36 * T) + 0.0078 * cs(235.7 + 890534.22 * T) + 0.0028 * cs(269.9 + 954397.74 * T);
    const eps = 23.439 - 0.013 * T, l = cs(bet) * cs(lam), m = cs(eps) * cs(bet) * sn(lam) - sn(eps) * sn(bet), n = sn(eps) * cs(bet) * sn(lam) + cs(eps) * sn(bet);
    const g = gmst(ms) / DEG, lon = wrapLon(Math.atan2(m, l) / DEG - g), lat = Math.asin(n) / DEG, dir = ll(lon, lat);
    const gs = 357.53 + 35999.05 * T, sun = 280.46 + 36000.77 * T + 1.915 * sn(gs) + 0.02 * sn(2 * gs), age = (((lam - sun) % 360) + 360) % 360;   // 0 new, 180 full
    const Y0 = ll(270 - g, 90 - eps), d0 = dot(Y0, dir), Zm = [-dir[0], -dir[1], -dir[2]], Ym = norm([Y0[0] - d0 * dir[0], Y0[1] - d0 * dir[1], Y0[2] - d0 * dir[2]]), Xm = cross(Ym, Zm);
    const lit = (1 - Math.cos(age * DEG)) / 2, name = lit < 0.03 ? "New Moon" : lit > 0.97 ? "Full Moon" : Math.abs(lit - 0.5) < 0.06 ? (age < 180 ? "First quarter" : "Last quarter") : (age < 180 ? "Waxing " : "Waning ") + (lit < 0.5 ? "crescent" : "gibbous");
    return { lon, lat, dir, km: 6378.14 / sn(par), lit, name, X: Xm, Y: Ym, Z: Zm, c: [dir[0] * MOON_D, dir[1] * MOON_D, dir[2] * MOON_D] };
  }
  const moonPoint = (lon, lat) => { const f = ll(lon, lat), m = moon.p; return [m.c[0] + MOON_R * (f[0] * m.X[0] + f[1] * m.Y[0] + f[2] * m.Z[0]), m.c[1] + MOON_R * (f[0] * m.X[1] + f[1] * m.Y[1] + f[2] * m.Z[1]), m.c[2] + MOON_R * (f[0] * m.X[2] + f[1] * m.Y[2] + f[2] * m.Z[2])]; };
  // Places on the Moon: [name, latitude, longitude east].
  const MOONMARKS = [["Mare Imbrium", 32.8, -15.6], ["Mare Serenitatis", 28, 17.5], ["Mare Tranquillitatis", 8.5, 31.4], ["Mare Crisium", 17, 59.1], ["Mare Fecunditatis", -7.8, 51.3], ["Mare Nectaris", -15.2, 35.5], ["Mare Nubium", -21.3, -16.6], ["Mare Humorum", -24.4, -38.6], ["Oceanus Procellarum", 18.4, -57.4], ["Mare Frigoris", 56, 1.4],
    ["Tycho", -43.3, -11.4], ["Copernicus", 9.6, -20.1], ["Kepler", 8.1, -38], ["Aristarchus", 23.7, -47.4], ["Plato", 51.6, -9.4], ["Clavius", -58.4, -14.4], ["Apollo 11", 0.67, 23.47], ["Mare Orientale", -19.4, -92.8], ["Tsiolkovskiy", -20.4, 129.1], ["South Pole-Aitken basin", -53, -169], ["Mare Moscoviense", 27.3, 147.9]];
  const moonLabels = MOONMARKS.map((m) => { const e = document.createElement("div"); e.className = "lab sky moonlab"; e.textContent = m[0]; $("#labels").appendChild(e); return { el: e, lat: m[1], lon: m[2] }; });
  function buildMoon(map) {
    const N = LITE ? 45000 : 100000, a = [], g = Math.PI * (3 - Math.sqrt(5)), px = map ? Uint8Array.from(atob(map.b64), (c) => c.charCodeAt(0)) : null;
    for (let i = 0; i < N; i++) { const y = 1 - (i + 0.5) / N * 2, r = Math.sqrt(1 - y * y), th = i * g, x = Math.sin(th) * r, z = Math.cos(th) * r;
      let alb = 0.6; if (px) { const lon = Math.atan2(x, z) / DEG, lat = Math.asin(y) / DEG; alb = px[Math.min(map.h - 1, Math.floor((90 - lat) / 180 * map.h)) * map.w + Math.min(map.w - 1, Math.floor((lon + 180) / 360 * map.w))] / 255; }
      a.push(x, y, z, alb, rnd()); }
    M.moon = mesh(P_MOON, [["aPos", 3], ["aAlb", 1], ["aSeed", 1]], a, gl.POINTS); moon.map = !!map;
  }
  buildMoon(null);                                                  // a plain grey Moon until its map arrives
  function updateMoon(ms) {
    const m = moon.p = moonAt(ms);
    if (frame % 240 === 2) {
      L.moon.count(`${Math.round(m.lit * 100)}%`); L.moon.status("model", `${m.name.toLowerCase()} · ${num(m.km)} km away · position and phase calculated${moon.map ? ", face from Lunar Reconnaissance Orbiter pictures" : ""} · drawn much too big and too close`);
      const a = [], p = ll(m.lon, m.lat); a.push(p[0], p[1], p[2], 0.92, 0.93, 1, 1, 2.2, 0.5); ring(a, m.lon, m.lat, 2.4, 70, [0.92, 0.93, 1], 0.75, 1.1, 0.2); ring(a, m.lon, m.lat, 4.2, 90, [0.92, 0.93, 1], 0.3, 0.95, 0.6);
      dyn("sublunar").set(a); dropPicks("moon");
      picks.push({ p, layer: "moon", live: "moon", kind: "Under the Moon", title: "The Moon is straight overhead here", sub: "The bulge of water it raises follows this spot round the planet, which is why the tides keep the Moon's time" });
    }
  }
  const moonCard = () => { const m = moon.p; return { layer: "moon", sat: true, kind: "The Moon · " + m.name.toLowerCase(), title: `${Math.round(m.lit * 100)}% lit · ${num(m.km)} km away`, sub: "Position, phase and face are real. Drawn about 15 times too big and too close: it is really 60 Earth-radii away and a quarter of the Earth's width.", pos: () => moon.p.c }; };
  // Screen centre and radius of the Moon, or null when it is behind the camera.
  function moonOnScreen() {
    const m = moon.p; if (!m) return null; const d = [m.c[0] - EYE[0], m.c[1] - EYE[1], m.c[2] - EYE[2]], fwd = -dot(d, norm(EYE)); if (fwd < 0.5) return null;
    return { s: project(m.c), r: MOON_R / fwd / Math.tan(17 * DEG) * (H / 2), behind: fwd > Math.hypot(EYE[0], EYE[1], EYE[2]) };
  }
  function drawMoon(t) {
    if (LUNA.tex.ready) return drawSphere(LUNA.tex, moon.p.c, MOON_R, [moon.p.X, moon.p.Y, moon.p.Z], SUN, 0, 0.035);
    const m = moon.p, u = use(P_MOON, t), R = MOON_R;
    gl.uniformMatrix4fv(u.uMVP, false, mul(MVP, [m.X[0] * R, m.X[1] * R, m.X[2] * R, 0, m.Y[0] * R, m.Y[1] * R, m.Y[2] * R, 0, m.Z[0] * R, m.Z[1] * R, m.Z[2] * R, 0, m.c[0], m.c[1], m.c[2], 1]));
    const e = [(EYE[0] - m.c[0]) / R, (EYE[1] - m.c[1]) / R, (EYE[2] - m.c[2]) / R];
    gl.uniform3f(u.uSunL, dot(SUN, m.X), dot(SUN, m.Y), dot(SUN, m.Z)); gl.uniform3f(u.uEyeL, dot(e, m.X), dot(e, m.Y), dot(e, m.Z));
    gl.bindVertexArray(M.moon.vao); gl.drawArrays(gl.POINTS, 0, M.moon.count);
  }
  function layoutMoon() {
    const on = L.moon.on && !EMBED && moon.p && PLANET === "earth" ? moonOnScreen() : null, show = on && on.r > 38, used = [];
    for (const f of moonLabels) {
      let s = null;
      if (show && used.length < (on.r < 70 ? 3 : SMALL ? 5 : 9)) { const p = moonPoint(f.lon, f.lat), n = [p[0] - moon.p.c[0], p[1] - moon.p.c[1], p[2] - moon.p.c[2]];
        if (dot(n, [EYE[0] - p[0], EYE[1] - p[1], EYE[2] - p[2]]) > 0.25 * MOON_R * Math.hypot(EYE[0] - p[0], EYE[1] - p[1], EYE[2] - p[2]) && !hiddenByEarth(p)) s = project(p);
        if (s && used.some((q) => Math.abs(q[0] - s[0]) < 96 && Math.abs(q[1] - s[1]) < 16)) s = null; }
      if (s) { used.push(s); f.el.style.display = "block"; f.el.style.left = s[0].toFixed(1) + "px"; f.el.style.top = s[1].toFixed(1) + "px"; } else f.el.style.display = "none";
    }
  }

  /* ---------- Mars and the Moon: other worlds to switch to (the Moon and Mars buttons; ?planet=mars, ?planet=moon) ----------
     Each is a sharp textured sphere (P_BODY, drawSphere) wearing a real 4096 x 2048 map (tools/globe-bodies.py); a
     smaller map shows first while the big one downloads. Mars: Day and night, the season and the clock are
     worked out with the Mars24 method (Allison and McEwen, 2000); the distance from Earth from the planets' orbits.
     While Mars is up, the Earth's layers, panels and feeds are simply not drawn; nothing about them is switched off. */
  const MARS = { name: "Mars", kind: 1, night: 0.4, tex: newTex(), maps: ["../data/globe/mars.jpg", "../data/globe/mars-4k.jpg"], picks: [], labels: [], now: null };
  function marsNow(ms) {
    const jd = ms / 86400000 + 2440587.5 + 69.184 / 86400, d = jd - 2451545, sn = (x) => Math.sin(x * DEG), cs = (x) => Math.cos(x * DEG);
    const Mn = 19.3871 + 0.52402073 * d, al = 270.3871 + 0.524038496 * d; let pbs = 0;
    for (const [A, tau, phi] of [[0.0071, 2.2353, 49.409], [0.0057, 2.7543, 168.173], [0.0039, 1.1177, 191.837], [0.0037, 15.7866, 21.736], [0.0021, 2.1354, 15.704], [0.002, 2.4694, 95.528], [0.0018, 32.8493, 49.095]]) pbs += A * cs(0.985626 * d / tau + phi);
    const vm = (10.691 + 3e-7 * d) * sn(Mn) + 0.623 * sn(2 * Mn) + 0.05 * sn(3 * Mn) + 0.005 * sn(4 * Mn) + 0.0005 * sn(5 * Mn) + pbs, ls = (((al + vm) % 360) + 360) % 360;
    const eot = 2.861 * sn(2 * ls) - 0.071 * sn(4 * ls) + 0.002 * sn(6 * ls) - vm, mtc = (((24 * ((jd - 2451549.5) / 1.0274912517 + 44796 - 0.0009626)) % 24) + 24) % 24;
    // where each planet is round the sun (mean orbits: good to about a hundredth of the Earth-sun distance)
    const T = d / 36525, at = (a, e, I, Lm, w, O) => { const M = (((Lm - w) % 360) + 540) % 360 - 180; let E = M * DEG; for (let k = 0; k < 8; k++) E -= (E - e * Math.sin(E) - M * DEG) / (1 - e * Math.cos(E));
      const x = a * (Math.cos(E) - e), y = a * Math.sqrt(1 - e * e) * Math.sin(E), ww = (w - O) * DEG, oo = O * DEG, i = I * DEG;
      return [(Math.cos(ww) * Math.cos(oo) - Math.sin(ww) * Math.sin(oo) * Math.cos(i)) * x + (-Math.sin(ww) * Math.cos(oo) - Math.cos(ww) * Math.sin(oo) * Math.cos(i)) * y, (Math.cos(ww) * Math.sin(oo) + Math.sin(ww) * Math.cos(oo) * Math.cos(i)) * x + (-Math.sin(ww) * Math.sin(oo) + Math.cos(ww) * Math.cos(oo) * Math.cos(i)) * y, Math.sin(ww) * Math.sin(i) * x + Math.cos(ww) * Math.sin(i) * y]; };
    const e = at(1.00000261 + 0.00000562 * T, 0.01671123 - 0.00004392 * T, -0.00001531 - 0.01294668 * T, 100.46457166 + 35999.37244981 * T, 102.93768193 + 0.32327364 * T, 0);
    const m = at(1.52371034 + 0.00001847 * T, 0.0933941 + 0.00007882 * T, 1.84969142 - 0.00813131 * T, -4.55343205 + 19140.30268499 * T, -23.94362959 + 0.44441088 * T, 49.55953891 - 0.29257343 * T);
    const au = Math.hypot(m[0] - e[0], m[1] - e[1], m[2] - e[2]), north = ["spring", "summer", "autumn", "winter"][Math.floor(ls / 90) % 4];
    const g = [m[0] - e[0], m[1] - e[1], m[2] - e[2]], toE = [e[0] - m[0], e[1] - m[1], e[2] - m[2]], toS = [-m[0], -m[1], -m[2]];
    const elong = Math.acos(Math.max(-1, Math.min(1, dot(toE, toS) / (Math.hypot(...toE) * Math.hypot(...toS))))), side = (toS[0] * toE[1] - toS[1] * toE[0]) >= 0 ? 1 : -1;   // the Earth's angle from the sun, as seen from Mars
    return { he: e, hm: m, geo: g, elong, side, ls, mtc, sol: Math.floor((jd - 2405522.0028779) / 1.0274912517), km: au * 149597870.7, lightMin: au * 8.316746, season: north,
      sunLon: wrapLon(-(mtc * 15 + eot + 180)), sunLat: Math.asin(0.42565 * sn(ls)) / DEG + 0.25 * sn(ls) };
  }
  const hhmm = (h) => { const x = ((h % 24) + 24) % 24; return String(Math.floor(x)).padStart(2, "0") + ":" + String(Math.floor((x % 1) * 60)).padStart(2, "0"); };
  // Places on Mars: [name, latitude, longitude east, kind, a line about it]; kind 0 landform, 1 landing site.
  const MARSMARKS = [
    ["Olympus Mons", 18.65, -133.8, 0, "The tallest volcano in the solar system: about 22 km high and 600 km across"],
    ["Valles Marineris", -13.9, -59.2, 0, "A canyon system about 4,000 km long and up to 7 km deep"],
    ["Ascraeus Mons", 11.9, -104.5, 0, "The northernmost of the three Tharsis volcanoes, about 18 km high"],
    ["Pavonis Mons", 1.5, -113, 0, "The middle Tharsis volcano, sitting on the equator"],
    ["Arsia Mons", -8.35, -120.1, 0, "The southernmost Tharsis volcano, with a crater 110 km wide at its top"],
    ["Elysium Mons", 25, 147.2, 0, "A volcano standing about 13 km above the plains around it"],
    ["Hellas Planitia", -42.4, 70.5, 0, "An impact basin about 2,300 km across and 7 km deep: the lowest ground on Mars"],
    ["Argyre Planitia", -49.7, -44, 0, "An impact basin about 1,800 km across"],
    ["Syrtis Major", 8.4, 69.5, 0, "A dark volcanic plain, the first marking on Mars ever drawn, in 1659"],
    ["Utopia Planitia", 46.7, 117.5, 0, "The floor of the largest known impact basin in the solar system, about 3,300 km across"],
    ["Acidalia Planitia", 49.8, -21, 0, "A dark northern plain"], ["Arabia Terra", 21, 6, 0, "Old, heavily cratered highlands"], ["Amazonis Planitia", 24.7, -164, 0, "One of the smoothest plains on Mars"], ["Isidis Planitia", 12.9, 87, 0, "An impact basin about 1,500 km across"],
    ["Planum Boreum", 87, 0, 0, "The north polar cap: water ice about 1,000 km across"], ["Planum Australe", -84, 160, 0, "The south polar cap: water ice under frozen carbon dioxide"],
    ["Jezero crater", 18.44, 77.45, 1, "Perseverance rover and the Ingenuity helicopter landed here on 18 February 2021"],
    ["Gale crater", -5.4, 137.8, 1, "Curiosity rover landed here on 6 August 2012"],
    ["Meridiani Planum", -1.95, -5.5, 1, "Opportunity rover landed here on 25 January 2004 and worked until 2018"],
    ["Gusev crater", -14.6, 175.5, 1, "Spirit rover landed here on 4 January 2004"],
    ["Elysium Planitia", 4.5, 135.6, 1, "InSight lander touched down here on 26 November 2018 to listen for marsquakes"],
    ["Chryse Planitia", 22.3, -48, 1, "Viking 1 made the first successful American landing here on 20 July 1976"],
    ["Viking 2", 47.6, 134.3, 1, "Viking 2 landed here on 3 September 1976"], ["Ares Vallis", 19.1, -33.2, 1, "Mars Pathfinder and its rover Sojourner landed here on 4 July 1997"],
    ["Phoenix", 68.2, -125.7, 1, "Phoenix lander dug into ice-rich soil here after landing on 25 May 2008"], ["Zhurong", 25.1, 109.9, 1, "China's Zhurong rover landed here on 14 May 2021"]];
  /* ---------- the Moon as a place: its seas, craters and landing sites, the real phase, the Earth in its sky ---------- */
  const LUNA = { name: "the Moon", kind: 0, night: 0.085, tex: newTex(), maps: ["../data/globe/moon-1k.jpg", "../data/globe/moon-4k.jpg"], picks: [], labels: [] };
  // [name, latitude, longitude east, kind (0 landform, 1 landing site), a line about it]
  const LUNAMARKS = [
    ["Mare Imbrium", 32.8, -15.6, 0, "The Sea of Showers: a lava plain about 1,100 km across, filling a giant impact basin"],
    ["Mare Serenitatis", 28, 17.5, 0, "The Sea of Serenity, about 700 km across"], ["Mare Tranquillitatis", 8.5, 31.4, 0, "The Sea of Tranquillity, where people first walked on the Moon"],
    ["Mare Crisium", 17, 59.1, 0, "The Sea of Crises: a dark oval about 550 km across, easy to spot near the edge"], ["Mare Fecunditatis", -7.8, 51.3, 0, "The Sea of Fertility"], ["Mare Nectaris", -15.2, 35.5, 0, "The Sea of Nectar"],
    ["Mare Nubium", -21.3, -16.6, 0, "The Sea of Clouds"], ["Mare Humorum", -24.4, -38.6, 0, "The Sea of Moisture"], ["Oceanus Procellarum", 18.4, -57.4, 0, "The Ocean of Storms: the largest of the dark plains, over 2,500 km from north to south"], ["Mare Frigoris", 56, 1.4, 0, "The Sea of Cold, a long dark band in the north"],
    ["Tycho", -43.3, -11.4, 0, "A young crater 85 km wide whose bright rays cross much of the near side"], ["Copernicus", 9.6, -20.1, 0, "A terraced crater 93 km wide"], ["Kepler", 8.1, -38, 0, "A bright rayed crater about 30 km wide"],
    ["Aristarchus", 23.7, -47.4, 0, "The brightest large crater on the near side, 40 km wide"], ["Plato", 51.6, -9.4, 0, "A dark-floored crater about 100 km wide"], ["Clavius", -58.4, -14.4, 0, "One of the largest craters, about 230 km wide"],
    ["Mare Orientale", -19.4, -92.8, 0, "A bullseye of mountain rings about 930 km across, on the edge of the far side"], ["Tsiolkovskiy", -20.4, 129.1, 0, "A far-side crater 185 km wide with a dark lava floor"],
    ["South Pole-Aitken basin", -53, -169, 0, "One of the largest impact basins known, about 2,500 km across"], ["Mare Moscoviense", 27.3, 147.9, 0, "The Sea of Moscow, one of the few dark plains on the far side"],
    ["Apollo 11", 0.67, 23.47, 1, "The first crewed landing: Neil Armstrong and Buzz Aldrin, 20 July 1969"], ["Apollo 12", -3.01, -23.42, 1, "Landed 19 November 1969, within walking distance of the Surveyor 3 probe"], ["Apollo 14", -3.65, -17.47, 1, "Landed 5 February 1971"],
    ["Apollo 15", 26.13, 3.63, 1, "Landed 30 July 1971 with the first car driven on the Moon"], ["Apollo 16", -8.97, 15.5, 1, "Landed 21 April 1972 in the central highlands"], ["Apollo 17", 20.19, 30.77, 1, "Landed 11 December 1972: the last of the Apollo landings"],
    ["Luna 9", 7.08, -64.37, 1, "The first soft landing on the Moon, by the Soviet Union, 3 February 1966"], ["Chang'e 4", -45.5, 177.6, 1, "The first landing on the far side, by China, 3 January 2019"], ["Chandrayaan-3", -69.37, 32.32, 1, "India's lander touched down here, near the south pole, on 23 August 2023"]];
  const BODIES = { mars: MARS, moon: LUNA };   // (the Sun joins below, once it is defined)
  // The first visit to a world: its rings, tap targets and labels, and its maps (small first, then sharp).
  function initBody(B, marks, note) {
    if (B.ready) return; B.ready = true; const mk = [];
    for (const [name, lat, lon, kind, text] of marks) { const p = ll(lon, lat), c = kind ? [1, 0.45, 0.85] : [0.7, 0.95, 1];
      mk.push(p[0], p[1], p[2], c[0], c[1], c[2], 1, 2.2, rnd()); ring(mk, lon, lat, kind ? 0.9 : 1.6, kind ? 16 : 26, c, 0.75, 1.0);
      B.picks.push({ p, lon, lat, kind: (kind ? "Landing site on " : "On ") + B.name, title: name, get sub() { return text + note(lon); } });
      const e = document.createElement("div"); e.className = "lab sky moonlab" + (kind ? " site" : ""); e.textContent = name; $("#labels").appendChild(e); B.labels.push({ el: e, p, kind }); }
    B.marks = mesh(P_POINT, POINT, mk, gl.POINTS);
    loadInto(B.tex, B.maps[0], () => loadInto(B.tex, B.maps[1]));
  }
  // Phobos laps Mars in 7 h 39 min, faster than Mars turns, so it rises in the west; Deimos takes 30 h 18 min.
  const marsMoon = (name, ms) => { const d = ms / 86400000, [r, P, off] = name === "Phobos" ? [2.766, 0.31891, 1.1] : [6.922, 1.26244, 4.2], th = 6.283185 * (d / P - d / 1.02595676) + off; return [Math.sin(th) * r, 0, Math.cos(th) * r]; };
  const H1_HOME = ($("#brand h1") && $("#brand h1").textContent.trim()) || "World Pulse";   // the page's own title (TENSHI SYSTEMS on the homepage)
  function setPlanet(p, keepView) {
    PLANET = BODIES[p] ? p : "earth"; document.body.classList.toggle("away", PLANET !== "earth");
    stopTour(); stopReplay(); closeMe(); select(null); $("#board").hidden = true; tip.style.display = "none";
    const NAMES = { earth: "⊕ Earth", moon: "☾ Moon", mars: "♂ Mars" }, others = Object.keys(NAMES).filter((k) => k !== PLANET);
    for (const [id, k] of [["#plBtn", others[0]], ["#plBtn2", others[1]]]) { $(id).textContent = NAMES[k]; $(id).dataset.p = k; }
    $("#brand h1").textContent = H1_HOME + (PLANET === "mars" ? " · Mars" : PLANET === "moon" ? " · the Moon" : PLANET === "sun" ? " · the Sun" : "");
    if (PLANET === "mars") { initBody(MARS, MARSMARKS, (lon) => ` · ${hhmm(MARS.now.mtc + lon / 15)} local time there now`);
      for (const n of ["Phobos", "Deimos"]) if (!MARS.labels.some((f) => f.moon === n)) { const e = document.createElement("div"); e.className = "lab sky moonlab"; e.textContent = n; $("#labels").appendChild(e); MARS.labels.push({ el: e, moon: n }); }
      if (!keepView) { const n = marsNow(Date.now()); flyTo(n.sunLon + 25, 8, 3.9); cam.idle = 0; } }                 // open on the sunlit side
    else if (PLANET === "moon") { const first = !LUNA.ready; initBody(LUNA, LUNAMARKS, () => ""); if (first && LUNA.tex.ready) loadInto(LUNA.tex, LUNA.maps[1]);
      if (!LUNA.labels.some((f) => f.earth)) { const e = document.createElement("div"); e.className = "lab sky moonlab"; e.textContent = "Earth"; $("#labels").appendChild(e); LUNA.labels.push({ el: e, earth: true }); }
      if (!keepView) { flyTo(10, 8, 3.9); cam.idle = 0; } }
    else if (PLANET === "sun") { wantSolar(); if (!keepView) { flyTo(30, 12, 3.9); cam.idle = 0; } }
    else { SUN = sunDir(); flyTo(cam.lon, 22, 3.9); }
    head.t = 99; head.i = -1;
  }
  // Where the Earth hangs in the Moon's sky: always over the middle of the near side. Drawn 24 Moon-radii away and 1.6
  // wide (really 221 away and 3.7 wide), as a small globe of fine points coloured by land and sea and lit by the sun.
  const EARTH_AT = [0, 0, 24];
  function earthFromMoon(a, sun) {
    const m = moon.p, ld = world && world.land; if (!m || !ld) return;
    if (!LUNA.bits) LUNA.bits = Uint8Array.from(atob(ld.b64), (c) => c.charCodeAt(0));
    const N = 5000, g = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < N; i++) { const y = 1 - (i + 0.5) / N * 2, r = Math.sqrt(1 - y * y), th = i * g, e = [Math.sin(th) * r, y, Math.cos(th) * r];        // a spot on the Earth, in the Earth's own coordinates
      const n = [dot(e, m.X), dot(e, m.Y), dot(e, m.Z)], p = [EARTH_AT[0] + n[0] * 1.6, EARTH_AT[1] + n[1] * 1.6, EARTH_AT[2] + n[2] * 1.6];
      if (dot(n, [EYE[0] - p[0], EYE[1] - p[1], EYE[2] - p[2]]) < 0 || hiddenByEarth(p)) continue;                 // turned away, or behind the Moon
      const lat = Math.asin(y) / DEG, lon = Math.atan2(e[0], e[2]) / DEG, k = Math.min(ld.h - 1, Math.floor((90 - lat) / 180 * ld.h)) * ld.w + Math.min(ld.w - 1, Math.floor((lon + 180) / 360 * ld.w)), land = LUNA.bits[k >> 3] & (128 >> (k & 7));
      const day = Math.max(0.06, Math.min(1, dot(n, sun) * 2.2 + 0.25)), c = land ? [0.45, 0.95, 0.55] : [0.25, 0.55, 1];
      a.push(p[0], p[1], p[2], c[0] * day, c[1] * day, c[2] * day, 0.9 * 20, 1.5, (i * 0.618) % 1); }
  }
  function drawBody(t) {
    if (PLANET === "sun") { const a = []; orbitRings(a); dyn("bodyExtras").set(a);
      { const u = use(P_POINT, t); gl.uniform3fv(u.uCam, [0, 0, 0]); gl.uniform1f(u.uLift, 0); gl.uniform1f(u.uReveal, 1); gl.uniform1f(u.uSunMix, 0); gl.uniform1f(u.uWave, 0); gl.uniform1f(u.uTwinkle, 0.2); gl.bindVertexArray(M.bodyExtras.vao); gl.drawArrays(gl.POINTS, 0, M.bodyExtras.count); }
      drawSkyWorlds(true); drawSun([0, 0, 0], 1, 0, 1); drawSkyWorlds(false); return; }
    const B = BODIES[PLANET], a = [], put = (p, c, al, size) => { if (!hiddenByEarth(p)) a.push(p[0], p[1], p[2], c[0], c[1], c[2], al * 20, size, (p[0] * 3.1 + p[2] * 1.7 + 9) % 1); };
    drawSkyWorlds(true);
    if (B.tex.ready) drawSphere(B.tex, [0, 0, 0], 1, IDENT, SUN, B.kind, B.night);
    drawSkyWorlds(false);
    drawLines(M.grid, t, { tint: B.kind ? [1, 0.5, 0.3] : [0.7, 0.8, 1], gradF: 4, gradMix: 0.7 });
    drawPoints(B.marks, t, { lift: 0.004, twinkle: 0.7 });
    if (PLANET === "mars") {                                          // the two moons and their orbit rings
      for (const [r, c] of [[2.766, [0.8, 0.7, 0.6]], [6.922, [0.6, 0.65, 0.8]]]) for (let k = 0; k < 220; k++) { const th = k / 220 * 6.2832; put([Math.sin(th) * r, 0, Math.cos(th) * r], c, 0.22, 0.9); }
      for (const n of ["Phobos", "Deimos"]) { const p = marsMoon(n, Date.now()); for (let k = 0; k < 26; k++) put([p[0] + Math.sin(k * 2.4) * 0.03 * (k / 26), p[1] + Math.cos(k * 1.7) * 0.022 * (k / 26), p[2] + Math.cos(k * 2.4) * 0.03 * (k / 26)], [1, 0.9, 0.8], 0.9, 1.3); }
    } else earthFromMoon(a, SUN);
    dyn("bodyExtras").set(a); { const u = use(P_POINT, t); gl.uniform3fv(u.uCam, [0, 0, 0]); gl.uniform1f(u.uLift, 0); gl.uniform1f(u.uReveal, 1); gl.uniform1f(u.uSunMix, 0); gl.uniform1f(u.uWave, 0); gl.uniform1f(u.uTwinkle, 0.2); gl.bindVertexArray(M.bodyExtras.vao); gl.drawArrays(gl.POINTS, 0, M.bodyExtras.count); }
  }
  function layoutBody() {
    const on = PLANET !== "earth" && !EMBED, max = SMALL ? 6 : 12;
    for (const k in BODIES) { const used = [];
      for (const f of BODIES[k].labels) {
        let s = null;
        if (on && k === PLANET && used.length < max) { const p = f.moon ? marsMoon(f.moon, Date.now()) : f.earth ? EARTH_AT : f.p; if (f.moon || f.earth ? !hiddenByEarth(p) : facing(p)) s = project(p);
          if (s && (s[0] < 40 || s[0] > W - 40 || s[1] < 40 || s[1] > H - 50 || used.some((q) => Math.abs(q[0] - s[0]) < 104 && Math.abs(q[1] - s[1]) < 17))) s = null; }
        if (s) { used.push(s); f.el.style.display = "block"; f.el.style.left = s[0].toFixed(1) + "px"; f.el.style.top = (s[1] - 12).toFixed(1) + "px"; } else f.el.style.display = "none";
      } }
  }
  function pickBody(mx, my, rad) { let best = null, bd = rad * rad * 1.6; for (const o of BODIES[PLANET].picks) { if (!facing(o.p)) continue; const s = project(o.p), d = (s[0] - mx) ** 2 + (s[1] - my) ** 2; if (d < bd) { bd = d; best = o; } } return best; }
  // Each frame away from the Earth: the clock and the direction of the sun, in that world's own coordinates.
  function bodyTick() {
    if (PLANET === "mars") { MARS.now = marsNow(Date.now()); SUN = ll(MARS.now.sunLon, MARS.now.sunLat); }
    else if (PLANET === "moon") { const m = moon.p, s = sunDir(); if (m) SUN = norm([dot(s, m.X), dot(s, m.Y), dot(s, m.Z)]); }
  }
  /* ---------- the Sun: in every world's sky, and a place to fly to ----------
     In the sky it hangs in the sun's real direction (far too big and close, like the rest); in its own view it fills the
     screen, with the Earth and Mars on their real orbits around it (the orbits drawn as rings). The view's figures
     include the Sun's X-ray brightness right now from NOAA's GOES satellite (the flare classes A, B, C, M and X). */
  const sunQuad = mesh(P_SUN, [["aUV", 2]], [-1, -1, 1, -1, -1, 1, 1, 1], gl.TRIANGLE_STRIP);
  function drawSun(c, R, occ, glow) {
    const u = P_SUN.u; gl.useProgram(P_SUN.p); gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.uniform3fv(u.uEye, EYE); gl.uniform3fv(u.uC, c); gl.uniform1f(u.uR, R); gl.uniform1f(u.uTime, now()); gl.uniform1f(u.uOcc, occ); gl.uniform1f(u.uGlow, glow);
    gl.uniform2f(u.uTan, Math.tan(17 * DEG) * W / H, Math.tan(17 * DEG));
    gl.uniformMatrix3fv(u.uCamRot, false, [VIEW[0], VIEW[4], VIEW[8], VIEW[1], VIEW[5], VIEW[9], VIEW[2], VIEW[6], VIEW[10]]);
    gl.bindVertexArray(sunQuad.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  const SOL = { name: "the Sun", kind: -1, night: 1, tex: { ready: false }, picks: [], labels: [] };
  BODIES.sun = SOL;
  const helio = (v) => { const r = Math.hypot(v[0], v[1], v[2]); return [v[0] / r, v[2] / r, -v[1] / r]; };   // the ecliptic as the Sun view's equator
  const SOLAR = { at: 0, now: null, peak: null };
  const xclass = (f) => { if (!(f > 0)) return null; const L = f >= 1e-4 ? ["X", 1e-4] : f >= 1e-5 ? ["M", 1e-5] : f >= 1e-6 ? ["C", 1e-6] : f >= 1e-7 ? ["B", 1e-7] : ["A", 1e-8]; return L[0] + (f / L[1]).toFixed(1); };
  function wantSolar() {
    if (Date.now() - SOLAR.at < 600000) return; SOLAR.at = Date.now();
    getJson("https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json").then((j) => { const x = j.filter((r) => r.energy === "0.1-0.8nm" && r.flux > 0); if (!x.length) return;
      SOLAR.now = xclass(x[x.length - 1].flux); SOLAR.peak = xclass(Math.max(...x.map((r) => r.flux))); SOLAR.sat = x[x.length - 1].satellite; }).catch(() => {});
  }
  const HEADS = [
    () => SOLAR.now ? [SOLAR.now, `X-ray brightness right now (GOES-${SOLAR.sat || 18}, NOAA): flare classes run A, B, C, M, X`] : null,
    () => SOLAR.peak ? [SOLAR.peak, "the strongest X-ray burst in the last 6 hours"] : null,
    () => { const n = marsNow(Date.now()), km = Math.hypot(...n.he) * 149597870.7; return [(km / 1e6).toFixed(1) + " million km", "from the Sun to the Earth today"]; },
    () => { const n = marsNow(Date.now()), km = Math.hypot(...n.he) * 149597870.7; return [(km / 299792.458 / 60).toFixed(1) + " min", "for sunlight to reach the Earth"]; },
    () => ["109 Earths", "would fit across the Sun's face"],
  ];
  // the Earth's and Mars's orbits round the Sun, as faint rings of points (in the Sun view)
  function orbitRings(a) {
    for (const [r, c] of [[9, [0.35, 0.65, 1]], [13, [1, 0.45, 0.3]]]) for (let k = 0; k < 260; k++) { const th = k / 260 * 6.2832; a.push(Math.cos(th) * r, 0, Math.sin(th) * r, c[0], c[1], c[2], 0.22 * 20, 0.9, (k * 0.618) % 1); }
  }

  /* ---------- the other worlds in the sky, and flying between them ----------
     Earth's sky shows the Moon and a red Mars, the Moon's sky the Earth and Mars, Mars's sky the Earth, each in its real
     direction (Mars from the planets' orbits; the Earth from Mars by its real angle from the sun), drawn far too big and
     close like the Moon. A ring and label mark each one; double-click it (double-tap on a touch screen) and the view flies
     there. The Moon and Mars buttons fly the same way. */
  const SKY_D = 26, MARS_R = 0.3, EARTH_R = 0.32;   // still far bigger than real (Mars would be a speck), but not looming
  const eclToFixed = (v, ms) => { const e = 23.439 * DEG, x = v[0], y = v[1] * Math.cos(e) - v[2] * Math.sin(e), z = v[1] * Math.sin(e) + v[2] * Math.cos(e), r = Math.hypot(x, y, z);
    return ll(wrapLon(Math.atan2(y, x) / DEG - gmst(ms) / DEG), Math.asin(z / r) / DEG); };
  let marsSkyAt = 0, marsSkyDir = null;
  function marsDirFromEarth() { const t = Date.now(); if (!marsSkyDir || t - marsSkyAt > 1000) { marsSkyDir = eclToFixed(marsNow(t).geo, t); marsSkyAt = t; } return marsSkyDir; }   // the sky turns 15 degrees an hour: once a second is plenty
  // what each world's sky holds right now, in that world's own coordinates: [{ key, c, R, color, name }]
  function skyWorlds() {
    if (EMBED) return [];
    const out = [], t = Date.now();
    if (PLANET === "earth") {
      if (L.moon.on && moon.p) out.push({ key: "moon", c: moon.p.c, R: MOON_R, color: "silver", name: "the Moon" });
      const d = marsDirFromEarth(); out.push({ key: "mars", c: [d[0] * SKY_D, d[1] * SKY_D, d[2] * SKY_D], R: MARS_R, color: "red", name: "Mars", draw: "mars" });
    } else if (PLANET === "moon" && moon.p) {
      out.push({ key: "earth", c: EARTH_AT, R: 1.6, color: "blue", name: "the Earth" });
      const d = marsDirFromEarth(), m = moon.p, q = [dot(d, m.X), dot(d, m.Y), dot(d, m.Z)];
      out.push({ key: "mars", c: [q[0] * SKY_D, q[1] * SKY_D, q[2] * SKY_D], R: MARS_R, color: "red", name: "Mars", draw: "mars" });
    } else if (PLANET === "mars" && MARS.now) {
      const n = MARS.now, th = n.elong / DEG * n.side, d = ll(n.sunLon + th, n.sunLat * Math.cos(th * DEG));
      out.push({ key: "earth", c: [d[0] * SKY_D, d[1] * SKY_D, d[2] * SKY_D], R: EARTH_R, color: "blue", name: "the Earth", draw: "earth" });
    } else if (PLANET === "sun") {
      const n = marsNow(t), E = helio(n.he), Mm = helio(n.hm);
      out.push({ key: "earth", c: [E[0] * 9, E[1] * 9, E[2] * 9], R: 0.24, color: "blue", name: "the Earth", draw: "earth" });
      out.push({ key: "mars", c: [Mm[0] * 13, Mm[1] * 13, Mm[2] * 13], R: 0.18, color: "red", name: "Mars", draw: "mars" });
    }
    if (PLANET !== "sun" && SUN) out.push({ key: "sun", c: [SUN[0] * 60, SUN[1] * 60, SUN[2] * 60], R: PLANET === "mars" ? 1.0 : 1.5, color: "gold", name: "the Sun", draw: "sun" });
    return out;
  }
  function onScreen(c, R) {
    const d = [c[0] - EYE[0], c[1] - EYE[1], c[2] - EYE[2]], fwd = -dot(d, norm(EYE)); if (fwd < 0.5) return null;
    const s = project(c); if (!s) return null;
    return { s, r: R / fwd / Math.tan(17 * DEG) * (H / 2), behind: fwd > Math.hypot(EYE[0], EYE[1], EYE[2]) };
  }
  // the extra spheres for this frame: the ones beyond the globe first (it covers them), the near ones after it
  function drawSkyWorlds(behind) {
    for (const w of skyWorlds()) { if (!w.draw) continue; const o = onScreen(w.c, w.R); if (!o || o.behind !== behind || (behind && w.draw !== "sun" && hiddenByEarth(w.c))) continue;
      const lit = PLANET === "sun" ? norm([-w.c[0], -w.c[1], -w.c[2]]) : SUN;     // round the Sun, each world is lit from the middle
      if (w.draw === "sun") drawSun(w.c, w.R, 1, 1);
      else if (w.draw === "mars") { if (!MARS.tex.ready && !MARS.asked) { MARS.asked = true; loadInto(MARS.tex, MARS.maps[0]); } if (MARS.tex.ready) drawSphere(MARS.tex, w.c, w.R, IDENT, lit, 1, 0.4); }
      else if (w.draw === "earth") { wantPaint(); if (PAINT.tex.ready) drawSphere(PAINT.tex, w.c, w.R, IDENT, lit, 2, 0.6); } }   // night side 0.6: kept bright enough to find
  }
  const skyTags = {};
  function layoutSkyWorlds() {
    const seen = new Set(), touch = matchMedia("(pointer: coarse)").matches;
    for (const w of skyWorlds()) {
      const o = onScreen(w.c, w.R); if (!o || (o.behind && hiddenByEarth(w.c)) || o.s[0] < -40 || o.s[0] > W + 40 || o.s[1] < -40 || o.s[1] > H + 40) continue;
      let e = skyTags[w.key]; if (!e) { e = skyTags[w.key] = document.createElement("div"); e.className = "skyw"; e.innerHTML = "<i></i><span></span>"; $("#labels").appendChild(e); }
      const r = Math.max(9, o.r) + 7; e.dataset.c = w.color; e.style.display = "block"; e.style.left = o.s[0].toFixed(1) + "px"; e.style.top = o.s[1].toFixed(1) + "px";
      e.firstChild.style.width = e.firstChild.style.height = (r * 2).toFixed(0) + "px"; e.lastChild.style.top = (r + 4).toFixed(0) + "px";
      const txt = `${w.name[0].toUpperCase() + w.name.slice(1)} · ${touch ? "double-tap" : "double-click"} to fly there`; if (e.lastChild.textContent !== txt) e.lastChild.textContent = txt;
      seen.add(w.key);
    }
    for (const k in skyTags) if (!seen.has(k)) skyTags[k].style.display = "none";
  }
  function worldAt(mx, my) {
    let best = null, bd = 1e9;
    for (const w of skyWorlds()) { const o = onScreen(w.c, w.R); if (!o || (o.behind && hiddenByEarth(w.c))) continue; const d = Math.hypot(o.s[0] - mx, o.s[1] - my); if (d < Math.max(22, o.r + 8) && d < bd) { bd = d; best = { w, s: o.s }; } }
    return best;
  }
  window._wpWorlds = () => skyWorlds().map((w) => { const [lon, lat] = lonlat(w.c); return { key: w.key, lon, lat }; });   // where each world hangs in this sky (read-only)
  const warpEl = document.createElement("div"); warpEl.id = "warp"; document.body.appendChild(warpEl);
  let warping = false;
  function warpTo(key, at) {
    if (warping || !key || key === PLANET) return;
    stopFollow(); stopTour(); select(null);
    if (STILL.matches) { setPlanet(key); return; }
    warping = true; const x = at ? at[0] : W / 2, y = at ? at[1] : H / 2;
    warpEl.style.setProperty("--x", x + "px"); warpEl.style.setProperty("--y", y + "px"); warpEl.dataset.to = key;
    warpEl.classList.remove("go"); void warpEl.offsetWidth; warpEl.classList.add("go");
    cam.tDist = Math.max(1.25, cam.tDist * 0.55);                    // rush in
    setTimeout(() => { setPlanet(key); cam.dist = 6; cam.tDist = 3.9; }, 620);   // arrive from afar
    setTimeout(() => { warpEl.classList.remove("go"); warping = false; }, 1500);
  }
  if (!EMBED) canvas.addEventListener("dblclick", (e) => { const h = worldAt(e.clientX, e.clientY); if (h) { e.preventDefault(); warpTo(h.w.key, h.s); } });
  let lastTap = null;
  function doubleTap(mx, my) {          // touch screens: two taps close together on a world
    const t = performance.now(), prev = lastTap; lastTap = { t, x: mx, y: my };
    if (!prev || t - prev.t > 380 || Math.hypot(mx - prev.x, my - prev.y) > 34) return false;
    const h = worldAt(mx, my); if (!h) return false; lastTap = null; warpTo(h.w.key, h.s); return true;
  }

  const HEADL = [
    () => [`${Math.round(moon.p.lit * 100)}% lit`, `${moon.p.name.toLowerCase()}, as seen from Earth right now`],
    () => [num(moon.p.km) + " km", "from the Earth to the Moon right now"],
    () => [(moon.p.km / 299792.458).toFixed(2) + " s", "for light to cross that gap"],
    () => ["27.3 days", "for the Moon to go once round the Earth, and to turn once"],
  ];
  function moonTour() {
    const out = [], add = (k, name, text, dist) => { const m = LUNAMARKS.find((x) => x[0] === name); out.push({ k, title: name, text, at: () => [m[2], m[1]], dist: dist || 2.0, dur: 9, mark: () => ll(m[2], m[1]) }); };
    add("The Moon · landing site", "Apollo 11", "On 20 July 1969 two people stepped out here, on the Sea of Tranquillity. Their footprints are still there: nothing on the Moon blows them away.", 1.8);
    add("The Moon · crater", "Tycho", "A crater 85 km wide and only about 100 million years old. The bright streaks are rock it threw across the Moon.", 2.1);
    add("The Moon · lava plain", "Mare Imbrium", "A sea of frozen lava about 1,100 km across, poured into the scar of a giant impact nearly four billion years ago.", 2.3);
    add("The Moon · crater", "Copernicus", "A crater 93 km wide with terraced walls and central peaks, a favourite in any small telescope.", 1.9);
    add("The Moon · far side", "Mare Orientale", "A bullseye of mountain rings about 930 km across, right on the edge, almost hidden from the Earth.", 2.3);
    add("The Moon · far side", "South Pole-Aitken basin", "The side we never see from home. This basin, about 2,500 km across, is one of the largest impact scars known.", 2.5);
    out.push({ k: "World Pulse · by Tenshi Systems Engineering", title: `${num(moon.p.km)} km from home`, text: `${Math.round(moon.p.lit * 100)}% of the near side is in sunlight right now. Tap any ring for more, or press Earth to go back. Tenshi builds live maps like this for your own data.`, at: () => [cam.lon, 10], dist: 3.9, dur: 11, mark: null, link: ["Talk to us →", "../index.html#ts-contact"] });
    return out;
  }
  const HEADM = [
    () => [num(MARS.now.km / 1e6) + " million km", "from Earth to Mars right now"],
    () => [MARS.now.lightMin.toFixed(1) + " min", "for a radio signal to cross that gap"],
    () => [hhmm(MARS.now.mtc), "Coordinated Mars Time, the planet's own clock"],
    () => ["Sol " + num(MARS.now.sol), "the Mars day count; one sol is 24 h 39 min"],
    () => [`${MARS.now.season}`, `in Mars's northern half (season angle ${Math.round(MARS.now.ls)}° of 360)`],
  ];
  function marsTour() {
    const out = [], add = (k, i, text, dist) => { const m = MARSMARKS[i]; out.push({ k, title: m[0], text, at: () => [m[2], m[1]], dist: dist || 2.1, dur: 9, mark: () => ll(m[2], m[1]) }); };
    add("Mars · volcano", 0, "The tallest volcano in the solar system: about 22 km high, nearly three times Everest, and as wide as Arizona.");
    add("Mars · canyon", 1, "A canyon system about 4,000 km long: laid across the United States it would reach from coast to coast.", 2.3);
    add("Mars · landing site", 16, "Perseverance has been exploring this old river delta since February 2021, collecting rock samples.", 1.9);
    add("Mars · landing site", 17, "Curiosity landed in this crater in August 2012 and has been climbing the mountain in its middle.", 1.9);
    add("Mars · impact basin", 6, "The deepest ground on Mars: about 7 km below the plains around it, and wide enough to hold Western Europe.", 2.3);
    add("Mars · polar cap", 14, "A cap of water ice about 1,000 km across, cut by spiral canyons.", 2.4);
    out.push({ k: "World Pulse · by Tenshi Systems Engineering", title: `${num(MARS.now.km / 1e6)} million km from home`, text: `A radio signal takes ${MARS.now.lightMin.toFixed(1)} minutes to cross that gap right now. Tap any ring for more, or press Earth to go back. Tenshi builds live maps like this for your own data.`, at: () => [cam.lon, 15], dist: 3.9, dur: 11, mark: null, link: ["Talk to us →", "../index.html#ts-contact"] });
    return out;
  }

  /* ---------- more live layers: earthquakes, natural events, aurora, the space station ---------- */
  const dyn = (key) => (M[key] = M[key] || mesh(P_POINT, POINT, null, gl.POINTS, true));
  const dropPicks = (tag) => { for (let i = picks.length - 1; i >= 0; i--) if (picks[i].live === tag) picks.splice(i, 1); };
  // A fine ring of particles around a place (radius in degrees).
  function ring(out, lon, lat, deg, n, c, alpha, size, seed) { for (let i = 0; i < n; i++) { const th = (i / n) * 6.283, p = ll(lon + Math.cos(th) * deg / Math.max(0.15, Math.cos(lat * DEG)), lat + Math.sin(th) * deg); out.push(p[0], p[1], p[2], c[0], c[1], c[2], alpha, size, seed == null ? rnd() : (seed + i * 0.618) % 1); } }

  const QRAMP = [[1, 0.85, 0.4], [1, 0.5, 0.2], [1, 0.2, 0.25], [1, 0.3, 0.8]];
  // Draws the day's earthquakes. In the replay only those that have happened by `until` are drawn, and the newest flare.
  function buildQuakes(until) {
    const a = []; let n = 0, i = 0;
    for (const k of S.quakeList || []) {
      i++; if (until != null && k.time > until) continue; n++;
      const q = Math.min(1, k.m / 7.5), col = ramp(QRAMP, q), p = ll(k.lon, k.lat), fresh = until == null ? 0 : Math.max(0, 1 - (until - k.time) / 2700000);   // flares for 45 replayed minutes
      const g = until == null ? 1 : 0.35 + (1 - fresh) * 0.65, sd = (i * 0.37) % 1;
      a.push(p[0], p[1], p[2], col[0], col[1], col[2], 0.95, (1.2 + q * 2.4) * (1 + fresh * 1.6), sd);
      if (k.m >= 2.5 || fresh) { ring(a, k.lon, k.lat, (0.25 + q * 1.6) * g, 10 + Math.round(q * 34), col, 0.75 + fresh * 0.25, 1.0 + fresh * 0.6, sd);
        if (k.m >= 4.5) ring(a, k.lon, k.lat, (0.6 + q * 3.2) * g, 26 + Math.round(q * 50), col, 0.45 + fresh * 0.4, 0.95, sd + 0.5); }
    }
    dyn("quakes").set(a); return n;
  }
  async function pollQuakes() {
    if (!L.quakes.on || document.hidden) return setTimeout(pollQuakes, 3000);
    try {
      const j = await (await fetch("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson", { signal: AbortSignal.timeout(30000) })).json(), list = []; let big = 0, top = null;
      dropPicks("quake");
      for (const f of j.features || []) {
        const c = f.geometry?.coordinates, m = f.properties?.mag; if (!c || !(m > 0)) continue;
        const k = { m, lon: c[0], lat: c[1], depth: c[2], place: f.properties.place || "", time: f.properties.time }; list.push(k);
        if (m >= 4.5) big++;
        if (!top || m > top.m) top = k;
        picks.push({ p: ll(c[0], c[1]), layer: "quakes", live: "quake", time: k.time, kind: `Earthquake · magnitude ${m.toFixed(1)}`, title: k.place || "Earthquake", sub: `${new Date(k.time).toISOString().slice(11, 16)} UTC · ${Math.round(c[2])} km deep` });
      }
      list.sort((x, y) => x.time - y.time);
      S.quakeList = list; S.quake = top; S.quakes = list.length; buildQuakes(replay.on ? replayTime() : null); L.quakes.count(S.quakes); L.quakes.status("live", `${big} of magnitude 4.5+ · USGS`);
    } catch (e) { if (!M.quakes) L.quakes.status("off", "live feed not reachable right now"); }
    setTimeout(pollQuakes, 5 * 60000);
  }

  async function pollEvents() {
    if (!L.events.on || document.hidden) return setTimeout(pollEvents, 3000);
    try {
      const j = await (await fetch("https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=800", { signal: AbortSignal.timeout(40000) })).json(), a = [], n = {}; let top = null;
      const KIND = { wildfires: ["Wildfire", [1, 0.5, 0.12]], severeStorms: ["Severe storm", [0.6, 0.95, 1]], volcanoes: ["Volcano", [1, 0.2, 0.2]], seaLakeIce: ["Iceberg / sea ice", [0.8, 0.9, 1]] };
      dropPicks("eonet");
      for (const e of j.events || []) {
        const g = e.geometry?.[e.geometry.length - 1], k = KIND[e.categories?.[0]?.id] || ["Natural event", [1, 0.8, 0.5]];
        if (!g || g.type !== "Point") continue;
        const [lon, lat] = g.coordinates, p = ll(lon, lat), storm = k[0] === "Severe storm";
        a.push(p[0], p[1], p[2], k[1][0], k[1][1], k[1][2], 1, storm ? 2.6 : 1.7, rnd());
        if (storm) { ring(a, lon, lat, 1.2, 30, k[1], 0.8, 1.1); ring(a, lon, lat, 2.4, 44, k[1], 0.5, 1.0); ring(a, lon, lat, 3.8, 60, k[1], 0.3, 0.95); } else ring(a, lon, lat, 0.3, 7, k[1], 0.6, 0.95);
        n[k[0]] = (n[k[0]] || 0) + 1;
        { const rank = storm ? 3 : k[0] === "Volcano" ? 2 : k[0] === "Wildfire" ? 1 : 0; if (rank && (!top || rank > top.rank)) top = { rank, kind: k[0], lon, lat, title: e.title }; }
        picks.push({ p, layer: "events", live: "eonet", kind: k[0] + " · active", title: e.title, sub: (g.date || "").slice(0, 10) + " · NASA EONET" });
      }
      S.event = top; S.eventKinds = n; dyn("eonet").set(a); L.events.count(Object.values(n).reduce((x, y) => x + y, 0));
      L.events.status("live", Object.entries(n).map(([k, v]) => `${v} ${k.toLowerCase()}${v > 1 ? "s" : ""}`).join(" · ") + " · NASA EONET");
    } catch (e) { if (!M.eonet) L.events.status("off", "live feed not reachable right now"); }
    setTimeout(pollEvents, 30 * 60000);
  }

  // Aurora: NOAA's 30-minute forecast grid; each cell's chance becomes a curtain of fine particles, green low and violet high.
  async function pollAurora() {
    if (!L.aurora.on || document.hidden) return setTimeout(pollAurora, 3000);
    try {
      const j = await (await fetch("https://services.swpc.noaa.gov/json/ovation_aurora_latest.json", { signal: AbortSignal.timeout(40000) })).json(), a = [], grid = new Uint8Array(360 * 181); let peak = 0, top = null;
      for (const [lon, lat, v] of j.coordinates || []) {
        grid[(((Math.round(lon) % 360) + 360) % 360) * 181 + Math.max(0, Math.min(180, Math.round(lat) + 90))] = v;
        if (v < 6) continue; peak = Math.max(peak, v); if (!top || v > top.v) top = { v, lon: lon > 180 ? lon - 360 : lon, lat };
        for (let k = Math.min(9, Math.ceil(v / 9)); k > 0; k--) { const hgt = rnd(), c = ramp([[0.25, 1, 0.5], [0.3, 1, 0.8], [0.5, 0.6, 1], [0.85, 0.35, 1]], hgt), p = ll(lon + rnd(), lat + rnd() - 0.5, 1.012 + hgt * 0.035);
          a.push(p[0], p[1], p[2], c[0], c[1], c[2], Math.min(0.9, 0.12 + v / 70) * (1 - hgt * 0.5), 0.95 + rnd() * 0.5, rnd()); }
      }
      S.aurora = top; S.auroraGrid = grid; dyn("aurora").set(a); L.aurora.count(peak + "%"); L.aurora.status("live", "peak chance overhead in the next 30 min · NOAA SWPC");
    } catch (e) { if (!M.aurora) L.aurora.status("off", "forecast not reachable right now"); }
    setTimeout(pollAurora, 10 * 60000);
  }

  // Every active satellite, moved along its real orbit (elements from CelesTrak; a simplified two-body model with J2 drift).
  const SATS = []; const T0 = Date.now() / 1000 - now();          // the clock time when this page's timer read zero
  const gmst = (ms = Date.now()) => (((280.46061837 + 360.98564736629 * (ms / 86400000 + 2440587.5 - 2451545)) % 360) * DEG);
  function loadSats() {
    getJson("../data/globe/sats.json").then((j) => {
      const a = [], LAGS = LITE ? [0, 5, 10] : [0, 4, 8, 12, 16]; SATS.length = 0;
      for (const [name, rev, e, inc, raan, argp, M, epoch] of j.sats) {
        const age = T0 - epoch / 1000; if (age > 21 * 86400 || e > 0.8) continue;
        const n = rev * 2 * Math.PI / 86400, sma = Math.cbrt(398600.4418 / (n * n)) / 6371, i = inc * DEG, k = 1.5 * 1.08263e-3 / (sma * (1 - e * e)) ** 2 * n;
        const el = [sma, e, i, raan * DEG - k * Math.cos(i) * age, argp * DEG + k * (2.5 * Math.cos(i) ** 2 - 0.5) * age, (M * DEG + n * age) % (2 * Math.PI), n, rnd()];
        SATS.push({ el, name });
        for (const lag of LAGS) a.push(el[0], el[1], el[2], el[3], el[4], el[5], el[6], el[7], lag);
      }
      M.sats = mesh(P_SAT, [["aEl1", 4], ["aEl2", 4], ["aLag", 1]], a, gl.POINTS);
      const h = Math.round((Date.now() - Date.parse(j.updatedAt)) / 3600000);
      L.sats.count(SATS.length); L.sats.status("live", `moving on their real orbits · elements ${h} h old · CelesTrak`);
    }).catch(() => L.sats.status("off", "first data sync in progress, check back in a few minutes"));
  }
  function satPos(el, t, gm = gmst()) {
    const [a, e, i, O0, w, M0, n] = el, Mn = M0 + n * t; let E = Mn; for (let k = 0; k < 4; k++) E -= (E - e * Math.sin(E) - Mn) / (1 - e * Math.cos(E));
    const xv = a * (Math.cos(E) - e), yv = a * Math.sqrt(1 - e * e) * Math.sin(E), xp = Math.cos(w) * xv - Math.sin(w) * yv, yp = Math.sin(w) * xv + Math.cos(w) * yv, O = O0 - gm;
    return [Math.sin(O) * xp + Math.cos(O) * Math.cos(i) * yp, Math.sin(i) * yp, Math.cos(O) * xp - Math.sin(O) * Math.cos(i) * yp];
  }

  const iss = moverSet([1, 1, 1], 60, 9, 3.6); let issPrev = null;
  // The space station on the map: its name tag that follows it, and its real orbit from the CelesTrak elements, the
  // last half hour behind it fading out and the next orbit ahead (one lap is about 92 minutes), redrawn every few seconds.
  const issTag = document.createElement("div"); issTag.className = "lab isslab mono"; issTag.style.display = "none";
  issTag.innerHTML = `<svg viewBox="0 0 24 12" aria-hidden="true"><rect x="0" y="1" width="8" height="10" rx="1"/><rect x="16" y="1" width="8" height="10" rx="1"/><rect x="8" y="5" width="8" height="2"/><rect x="10" y="3" width="4" height="6" rx="1"/></svg>ISS<b></b>`;
  $("#labels").appendChild(issTag);
  let issPathAt = 0;
  function buildIssPath() {
    const s = SATS.find((x) => x.name === "ISS (ZARYA)"); if (!s) return;
    const t = now(), w = Date.now(), a = [], step = 30, back = -1800, ahead = 5580;
    let prev = null, d = 0;
    for (let dt = back; dt <= ahead; dt += step) {
      const p = satPos(s.el, t + dt, gmst(w + dt * 1000)), al = dt < 0 ? 0.55 * (1 + dt / -back) : 0.55 * (1 - 0.75 * dt / ahead);
      const c = dt < 0 ? [0.75, 0.85, 1] : [1, 0.9, 0.6];
      if (prev) { a.push(...prev.p, ...prev.c, prev.al, d); d += Math.hypot(p[0] - prev.p[0], p[1] - prev.p[1], p[2] - prev.p[2]); a.push(...p, ...c, al, d); }
      prev = { p, c, al };
    }
    if (M.issPath) M.issPath.set(a); else M.issPath = mesh(P_LINE, LINE, a, gl.LINES, true);
    if (!issPrev && !iss.map.has("iss")) {                          // the live feed is quiet: the orbit itself says where the station is
      const p = satPos(s.el, t), q = satPos(s.el, t + 1), r = Math.hypot(...p);
      iss.map.set("iss", { p: norm(p), v: [q[0] / Math.hypot(...q) - p[0] / r, q[1] / Math.hypot(...q) - p[1] / r, q[2] / Math.hypot(...q) - p[2] / r], t0: t, alt: r - 1, title: "International Space Station", sub: `${Math.round((r - 1) * 6371)} km up · position from its orbit` }); iss.rebuild();
      L.space.count("ISS"); L.space.status("model", "position worked out from its orbit (CelesTrak)");
    }
  }
  function layoutIss() {
    const m = L.space.on && PLANET === "earth" && !replay.on && iss.map.get("iss");
    if (!m) { issTag.style.display = "none"; return; }
    const p = moverPos(m, now()), [x, y] = project(p);
    if (hiddenByEarth(p) || x < 20 || x > W - 20 || y < 24 || y > H - 20) { issTag.style.display = "none"; return; }
    issTag.style.display = "block"; issTag.style.left = x.toFixed(1) + "px"; issTag.style.top = (y - 9).toFixed(1) + "px";
    const k = issTag.querySelector("b"), txt = `${Math.round(m.alt * 6371)} km up`; if (k.textContent !== txt) k.textContent = txt;
  }
  async function pollIss() {
    if (!L.space.on || document.hidden) return setTimeout(pollIss, 3000);
    try {
      const j = await (await fetch("https://api.wheretheiss.at/v1/satellites/25544", { signal: AbortSignal.timeout(10000) })).json(), t = now(), p = ll(j.longitude, j.latitude); let v = [0, 0, 0];
      if (issPrev && t - issPrev.t < 60) { const dt = t - issPrev.t; v = [(p[0] - issPrev.p[0]) / dt, (p[1] - issPrev.p[1]) / dt, (p[2] - issPrev.p[2]) / dt]; }
      issPrev = { p, t };
      iss.map.set("iss", { p, v, t0: t, alt: j.altitude / 6371, title: "International Space Station", sub: `${Math.round(j.altitude)} km up · ${Math.round(j.velocity).toLocaleString("en-US")} km/h` }); iss.rebuild();
      L.space.count("ISS"); L.space.status("live", `${Math.round(j.altitude)} km up, ${Math.round(j.velocity).toLocaleString("en-US")} km/h`);
    } catch (e) { if (!issPrev) L.space.status("off", "live position not reachable right now"); }
    setTimeout(pollIss, 6000);
  }

  /* ---------- pointing at things: hover with a mouse, tap or click to select ---------- */
  const tip = $("#tip"), selEl = $("#sel"), narrow = () => innerWidth <= 760;   // narrow: the Layers panel sits along the bottom
  $("#panel").addEventListener("toggle", () => { if ($("#panel").open && narrow()) { select(null); stopTour(); stopReplay(); closeMe(); } });
  let sel = null;         // the selected thing: { kind, title, sub, layer, p | pos(t) }
  // Satellites sit where their orbit puts them now, or at the replayed moment while the replay runs.
  const satNow = (el, t) => replay.on ? satPos(el, t + (replayTime() - Date.now()) / 1000, gmst(replayTime())) : satPos(el, t);
  function pickAt(mx, my, rad) {
    if (PLANET !== "earth") return pickBody(mx, my, rad);
    let best = null, bd = rad * rad; const t = now(), rt = replay.on ? replayTime() : Infinity;
    const near = (p, layer) => { if (!L[layer].on || !facing(p)) return false; const s = project(p), d = (s[0] - mx) ** 2 + (s[1] - my) ** 2; if (d < bd) { bd = d; return true; } return false; };
    for (const o of picks) if (!(o.time > rt) && (o.seed == null || o.big || o.seed < (o.layer === "net" ? Math.max(0.55, KEEP) : KEEP)) && near(o.p, o.layer)) best = o;
    if (!replay.on) for (const [set, layer, kind] of [[iss, "space", "Space station · live"], [planes, "planes", "Aircraft · live"], [ships, "ships", "Ship · live"], [trains, "rail", "Train · live"]])
      for (const [key, m] of set.map) if (near(moverPos(m, t), layer)) best = { layer, kind: m.snap ? "Aircraft · a few minutes ago" : kind, title: m.title, sub: m.sub, info: m.info, pos: (t2) => { const x = set.map.get(key); return x ? moverPos(x, t2) : null; } };
    if (L.sats.on && SATS.length && !best) for (const sat of SATS) { const p = satNow(sat.el, t); if (dot(norm(p), EYE) < 1 / Math.hypot(p[0], p[1], p[2])) continue; const sc = project(p), d = (sc[0] - mx) ** 2 + (sc[1] - my) ** 2;
      if (d < bd) { bd = d; best = { layer: "sats", sat: true, el: sat.el, kind: "Satellite · live orbit", title: sat.name, sub: `${Math.round((Math.hypot(p[0], p[1], p[2]) - 1) * 6371).toLocaleString("en-US")} km up`, pos: (t2) => satNow(sat.el, t2) }; } }
    if (!best) for (const o of SPACE_PICKS) { if (!L[o.layer].on) continue; const p = o.pos(t); if (hiddenByEarth(p)) continue; const sc = project(p); if (!sc) continue; const d = (sc[0] - mx) ** 2 + (sc[1] - my) ** 2; if (d < bd * 1.6) { bd = d; best = o; } }
    if (L.debris.on && DEBRIS.length && !best) for (const sat of DEBRIS) { const p = satNow(sat.el, t); if (dot(norm(p), EYE) < 1 / Math.hypot(p[0], p[1], p[2])) continue; const sc = project(p), d = (sc[0] - mx) ** 2 + (sc[1] - my) ** 2;
      if (d < bd) { bd = d; best = { layer: "debris", sat: true, el: sat.el, kind: "Space debris · live orbit", title: sat.name, sub: `${kmUp(p)} km up`, pos: (t2) => satNow(sat.el, t2) }; } }
    if (!best && L.moon.on && moon.p) { const o = moonOnScreen(); if (o && !hiddenByEarth(moon.p.c) && (o.s[0] - mx) ** 2 + (o.s[1] - my) ** 2 < Math.max(rad, o.r) ** 2) best = moonCard(); }
    if (!best && L.sky.on && SKY) for (const s of SKY.named) { const q = projectSky(skyDir(s[0], s[1])); if (!q) continue; const d = (q[0] - mx) ** 2 + (q[1] - my) ** 2;
      if (d < bd) { bd = d; best = { layer: "sky", sky: [s[0], s[1]], kind: "Star" + (conName(s[4]) ? " · in " + conName(s[4]) : ""), title: s[3], sub: `magnitude ${s[2].toFixed(1)}${s[2] < 1.5 ? ", one of the brightest in the sky" : ""}` }; } }
    return best;
  }
  /* ---------- info cards: a photo and a short write-up for whatever is clicked ----------
     Loaded only on a click, and kept in memory for the visit. Aircraft photos come from Planespotters.net (their terms: the
     photographer's name beside the photo, the photo linking to its page there, the image loaded straight from them);
     everything else from Wikipedia's page summaries (credited and linked). Where no photo of the very thing exists the card
     says whose picture it is: "the type", never passed off as this aircraft or ship. */
  const INFO = new Map();
  const once = (k, f) => { if (!INFO.has(k)) INFO.set(k, f().catch(() => null).then((v) => { if (!v) INFO.delete(k); return v; })); return INFO.get(k); };   // a miss is asked again next time
  const wiki = (title) => once("w:" + title, () => fetch("https://en.wikipedia.org/api/rest_v1/page/summary/" + encodeURIComponent(title.replace(/ /g, "_")), { signal: AbortSignal.timeout(12000) })
    .then((r) => r.ok ? r.json() : null).then((j) => j && j.type === "standard" && j.extract ? { title: j.title, text: j.extract, desc: j.description || "", img: j.thumbnail && j.thumbnail.source, url: j.content_urls && j.content_urls.desktop.page } : null));
  // the first title that exists and (when given) reads like the right kind of thing
  // judged by its short description and opening words, so a city that merely mentions its power station is not taken for it
  async function wikiFind(titles, re) { const ws = await Promise.all(titles.filter(Boolean).map(wiki)); return ws.find((w) => w && (!re || re.test(w.desc + " " + w.text.slice(0, 160)))) || null; }
  // when no page has exactly that name: Wikipedia's search, keeping only a page whose title shares a real word with
  // the name and whose text reads like the right kind of thing ("Robert H Saunders" finds the Moses-Saunders Power Dam)
  async function wikiSearch(name, re) {
    const words = (name.toLowerCase().match(/[\p{L}\d]{4,}/gu) || []).filter((x) => !/^(power|station|plant|base|camp|military|energy|centre|center)$/.test(x)); if (!words.length) return null;
    const j = await once("s:" + name, () => fetch("https://en.wikipedia.org/w/api.php?action=query&list=search&srlimit=3&format=json&origin=*&srsearch=" + encodeURIComponent(name), { signal: AbortSignal.timeout(12000) }).then((r) => r.ok ? r.json() : null));
    const hits = (j && j.query && j.query.search || []).filter((h) => words.some((x) => h.title.toLowerCase().includes(x)));
    return wikiFind(hits.map((h) => h.title), re);
  }
  // a page's own picture, unless it is a logo, emblem, flag, map or diagram: that is no photo of the place
  const realPic = (w) => w && w.img && !/\.svg|logo|emblem|insignia|flag|_map|map_|locator|seal|coat_of_arms|diagram|chart/i.test(w.img) ? w.img : null;
  // Commons photos where Wikipedia's own picture is a logo or a chart (credited with photographer and licence)
  const commons = (file) => once("c:" + file, () => fetch("https://commons.wikimedia.org/w/api.php?action=query&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=640&format=json&origin=*&titles=" + encodeURIComponent("File:" + file), { signal: AbortSignal.timeout(12000) })
    .then((r) => r.ok ? r.json() : null).then((j) => { const pg = j && j.query && Object.values(j.query.pages)[0], ii = pg && pg.imageinfo && pg.imageinfo[0]; if (!ii || !ii.thumburl) return null;
      const m = ii.extmetadata || {}, txt = (v) => (v && v.value || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim(); return { img: ii.thumburl, link: ii.descriptionurl, by: txt(m.Artist), lic: txt(m.LicenseShortName) }; }));
  // typical pictures: [what to call it, the Wikipedia page for the write-up, a Commons photo when that page's own picture will not do]
  const TYPICAL = {
    dc: ["data centre", "Data center"], sat: ["satellite", "Satellite"], starlink: ["Starlink satellites", "Starlink", "Starlink Mission (47926144123).jpg"],
    f0: ["solar farm", "Photovoltaic power station"], f1: ["wind farm", "Wind farm"], f2: ["hydroelectric dam", "Hydroelectricity"], f3: ["nuclear power station", "Nuclear power plant"],
    f4: ["gas-fired power station", "Gas-fired power plant", "New gas-fired power station, Uskmouth - geograph.org.uk - 2266752.jpg"], f5: ["coal-fired power station", "Coal-fired power station"],
    f6: ["oil-fired power station", "Fossil fuel power station"], f7: ["biomass power station", "Biomass", "South Negros BioPower biomass power plant, Negros Occidental, Philippines.jpg"],
    f8: ["geothermal power station", "Geothermal power"], f9: ["power station", "Power station"],
    m0: ["military base", "Military base", "Nellis Air Force Base, aerial view of the threat center.JPEG"], m1: ["military airfield", "Air base"], m2: ["naval base", "Naval base"],
    m3: ["barracks", "Barracks"], m4: ["military training area", "Military training area"] };
  // Hand-picked Wikimedia Commons photos for the "typical" pictures, so neighbouring places do not all show the same one:
  // each place gets its own from the pool (chosen by its name and position, so the same place always shows the same photo).
  const POOLS = {"dc": ["Virginia Tech - data center.jpg", "BalticServers data center.jpg", "Data center roof.jpg", "123Net Data Center (DC2).jpg", "Datacenter Equinix AM3 & AM4 Amsterdam.jpg", "Microsoft Data Center Middenmeer, the Netherlands - 1.jpg", "Microsoft Data Center Middenmeer, the Netherlands - 2.jpg", "Data Center of CNPC.jpg", "Le torrette con i bocchettoni per il raffreddamento ad aria dei server in un data center attivo dal 2015.jpg", "Facebook Clonee data centre from the air - geograph.org.uk - 6023097.jpg", "NOIRLab HQ Server Racks (6V6A0395-CC).jpg", "Cern datacenter.jpg"], "m0": ["Nellis Air Force Base, aerial view.JPEG", "Aerial view of Arnold Air Force Base in 2005.jpg", "Aerial view of Ellsworth Air Force Base.JPG", "Aerial view of Travis Air Force Base near Fairfield, California.jpg", "Dover Air Force Base Aerial View 1995.jpg", "Pope Air Force Base Overhead.jpg", "March Air Force Base photo Don Ramey Logan.jpg", "Nellis Air Force Base, aerial view of the threat center.JPEG", "Tsuiki airfield aerial photograph 2023.jpg", "An aerial view of Sembach Air Base - DPLA - 11bcef8ce635f2304060a52b22f1fe33.jpg", "Aerial of Naval Station Rota (7299648).jpg", "Aerial of Naval Station Rota (7299653).jpg"], "m1": ["Air Force One hangar.jpg", "Dover Air Force Base Aerial View 1995.jpg", "Pope Air Force Base Overhead.jpg", "March Air Force Base photo Don Ramey Logan.jpg", "Aerial view of Ellsworth Air Force Base.JPG", "Aerial view of Travis Air Force Base near Fairfield, California.jpg", "C-17 sits on Aviano Air Base flight line (7801043).jpg", "A specially painted KC-135 Stratotanker sits on the flight line at Rickenbacker Air National Guard Base, Columbus, Ohio, December 4, 2025.jpg", "A U S Air Force F-16 Fighting Falcon from the 555th Fighter Squadron is on the flight line at Aviano Air Base, Italy, March 27, 2019 (5215557).jpg", "Nellis Air Force Base, aerial view.JPEG", "Tsuiki airfield aerial photograph 2023.jpg", "An aerial view of Sembach Air Base - DPLA - 11bcef8ce635f2304060a52b22f1fe33.jpg"], "m2": ["Aerial of Naval Station Rota (7299646).jpg", "Aerial of Naval Station Rota (7299654).jpg", "Aerial of Naval Station Rota (7299650).jpg", "Aerial of Naval Station Rota (7299645).jpg", "Aerial of Naval Station Rota (7299653).jpg", "Aerial of Naval Station Rota (7299658).jpg"], "m3": ["Aerial of Naval Station Rota (7299648).jpg", "Aerial of Naval Station Rota (7299656).jpg", "Aerial of Naval Station Rota (7299651).jpg", "Aerial of Naval Station Rota (7299659).jpg", "Aerial of Naval Station Rota (7299647).jpg", "Aerial view of Xuan Loc Base Camp.jpg"], "m4": ["Army Air Corps section attack MOD 45161938.jpg", "Army Air Corps section attack MOD 45161940.jpg", "Army Air Corps section attack MOD 45161939.jpg", "AAC Wildcat Omani British Joint Training Area.jpg", "Apache attack helicopters over Suffolk during Exercise Talon Gravis.jpg"]};
  const hashStr = (t) => { let h = 2166136261; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  async function typical(key, own, seed) {    // own: "not this one" wording (the thing has no photo of its own); seed: which photo from the pool
    const pool = POOLS[key], file0 = pool && seed != null ? pool[hashStr(String(seed)) % pool.length] : TYPICAL[key][2];
    const [what, page] = TYPICAL[key], file = file0, [w, c] = await Promise.all([wiki(page), file ? commons(file) : null]);
    const label = own === false ? what[0].toUpperCase() + what.slice(1) : `A typical ${what}, not this one`;
    const photo = c ? { img: c.img, link: c.link, credit: `${label}. Photo: ${c.by || "Wikimedia Commons"}${c.lic ? ", " + c.lic : ""}`, site: "Wikimedia Commons" }
      : realPic(w) ? { img: w.img, link: w.url, credit: label, site: "Wikipedia" } : null;
    return { photo, wiki: w };
  }
  const spotted = (hex) => once("p:" + hex, () => fetch("https://api.planespotters.net/pub/photos/hex/" + encodeURIComponent(hex), { signal: AbortSignal.timeout(12000) })
    .then((r) => r.ok ? r.json() : null).then((j) => { const p = j && j.photos && j.photos[0]; return p && p.link ? { img: (p.thumbnail_large || p.thumbnail).src, link: p.link, by: p.photographer || "Planespotters.net" } : null; }));
  // ICAO aircraft type designators -> the Wikipedia page for that family
  const AC_TYPES = [
    [/^A31[89]|^A32[01]$/, "Airbus A320 family"], [/^A(19|20|21)N$/, "Airbus A320neo family"], [/^A33[89]$/, "Airbus A330neo"], [/^A3(3\d|30)|^A332|^A333/, "Airbus A330"],
    [/^A35/, "Airbus A350"], [/^A388/, "Airbus A380"], [/^A34/, "Airbus A340"], [/^A30[06B]|^A3ST/, "Airbus A300"], [/^A310/, "Airbus A310"], [/^BCS|^A22/, "Airbus A220"],
    [/^B73[345]$/, "Boeing 737 Classic"], [/^B73[6789]$/, "Boeing 737 Next Generation"], [/^B3[789X]M$/, "Boeing 737 MAX"], [/^B748/, "Boeing 747-8"], [/^B74/, "Boeing 747"],
    [/^B75/, "Boeing 757"], [/^B76/, "Boeing 767"], [/^B77[89]$/, "Boeing 777X"], [/^B77/, "Boeing 777"], [/^B78/, "Boeing 787 Dreamliner"], [/^B712/, "Boeing 717"],
    [/^MD11/, "McDonnell Douglas MD-11"], [/^MD8|^MD90/, "McDonnell Douglas MD-80"], [/^E[12]9[05]$|^E290|^E295/, "Embraer E-Jet E2 family"], [/^E1[79]\d|^E75/, "Embraer E-Jet family"],
    [/^E1[34]5|^E45X/, "Embraer ERJ family"], [/^CRJ[1-2]/, "Bombardier CRJ100/200"], [/^CRJ/, "Bombardier CRJ700 series"], [/^DH8/, "De Havilland Canada Dash 8"],
    [/^AT7/, "ATR 72"], [/^AT4/, "ATR 42"], [/^C15[02]$/, "Cessna 150"], [/^C172/, "Cessna 172"], [/^C182/, "Cessna 182 Skylane"], [/^C208/, "Cessna 208 Caravan"], [/^PC12/, "Pilatus PC-12"], [/^PC24/, "Pilatus PC-24"],
    [/^BE[29]|^B350|^BE30/, "Beechcraft King Air"], [/^SR2/, "Cirrus SR22"], [/^P28/, "Piper PA-28 Cherokee"], [/^C30J/, "Lockheed Martin C-130J Super Hercules"], [/^C130/, "Lockheed C-130 Hercules"],
    [/^C17$/, "Boeing C-17 Globemaster III"], [/^K35/, "Boeing KC-135 Stratotanker"], [/^A400/, "Airbus A400M Atlas"], [/^SU95/, "Sukhoi Superjet 100"], [/^A124/, "Antonov An-124 Ruslan"],
    [/^E50P/, "Embraer Phenom 100"], [/^E55P/, "Embraer Phenom 300"], [/^CL30|^CL35/, "Bombardier Challenger 300"], [/^CL6/, "Bombardier Challenger 600 series"], [/^GL[57X]|^GLEX/, "Bombardier Global Express"],
    [/^GLF6|^GA6C/, "Gulfstream G650"], [/^GLF5/, "Gulfstream G550"], [/^GLF4/, "Gulfstream IV"], [/^FA7X|^FA8X/, "Dassault Falcon 7X"], [/^F900/, "Dassault Falcon 900"], [/^C56X/, "Cessna Citation Excel"],
    [/^C68A/, "Cessna Citation Latitude"], [/^H25/, "Hawker 800"], [/^LJ/, "Learjet 45"], [/^TBM/, "Socata TBM"], [/^DA42/, "Diamond DA42 Twin Star"], [/^DA40/, "Diamond DA40 Diamond Star"],
    [/^EC35/, "Eurocopter EC135"], [/^EC45|^H145/, "Eurocopter EC145"], [/^AS50/, "Eurocopter AS350 Écureuil"], [/^B06/, "Bell 206"], [/^R44/, "Robinson R44"], [/^S76/, "Sikorsky S-76"],
    [/^C919/, "Comac C919"], [/^AJ27/, "Comac ARJ21"]];
  const acPage = (t) => { t = (t || "").toUpperCase(); for (const [re, page] of AC_TYPES) if (re.test(t)) return page; return null; };
  // AIS ship type codes -> [what it is, its Wikipedia page]
  function shipKind(i) {
    const c = +i.type || 0, big = (+i.len || 0) >= 180;
    if (c >= 80 && c <= 89) return ["Tanker", "Tanker (ship)"];
    if (c >= 70 && c <= 79) return ["Cargo ship", "Cargo ship"];
    if (c >= 60 && c <= 69) return big ? ["Cruise ship", "Cruise ship"] : ["Passenger ship or ferry", "Ferry"];
    if (c >= 40 && c <= 49) return ["High-speed craft", "High-speed craft"];
    return ({ 30: ["Fishing vessel", "Fishing vessel"], 31: ["Tug, towing", "Tugboat"], 32: ["Tug, towing", "Tugboat"], 52: ["Tug", "Tugboat"], 33: ["Dredger", "Dredger"], 35: ["Military vessel", "Warship"],
      36: ["Sailing vessel", "Sailboat"], 37: ["Pleasure craft", "Yacht"], 50: ["Pilot boat", "Pilot boat"], 51: ["Search and rescue", "Search and rescue"], 55: ["Law enforcement", "Patrol boat"] })[c] || ["Vessel", "Ship"];
  }
  const SAT_PAGES = [
    [/^ISS\b/, "International Space Station"], [/^CSS\b|TIANHE|TIANGONG/, "Tiangong space station"], [/^STARLINK/, "Starlink"], [/^ONEWEB/, "OneWeb"], [/^HST$/, "Hubble Space Telescope"],
    [/^NAVSTAR|^GPS\b/, "Global Positioning System"], [/^GSAT0|GALILEO/, "Galileo (satellite navigation)"], [/GLONASS/, "GLONASS"], [/^BEIDOU/, "BeiDou"], [/^IRIDIUM/, "Iridium satellite constellation"],
    [/^GOES/, "Geostationary Operational Environmental Satellite"], [/^METEOSAT|^MSG-/, "Meteosat"], [/^LANDSAT/, "Landsat program"], [/^SENTINEL/, "Copernicus Programme"], [/^TERRA$/, "Terra (satellite)"],
    [/^AQUA$/, "Aqua (satellite)"], [/^NOAA (20|21)|^JPSS/, "Joint Polar Satellite System"], [/^NOAA/, "Polar Operational Environmental Satellites"], [/^GLOBALSTAR/, "Globalstar"], [/^ORBCOMM/, "Orbcomm"],
    [/^KUIPER/, "Project Kuiper"], [/^QIANFAN|^THOUSAND SAILS/, "Qianfan"], [/^FLOCK|^DOVE|^SKYSAT|^PELICAN/, "Planet Labs"], [/^LEMUR/, "Spire Global"], [/^INTELSAT|^IS-\d/, "Intelsat"],
    [/^SES[- ]|^ASTRA/, "SES S.A."], [/^TDRS/, "Tracking and Data Relay Satellite"], [/^O3B/, "O3b"], [/\bDEB\b/, "Space debris"], [/\bR\/B\b/, "Multistage rocket"]];
  const satPage = (n) => { n = (n || "").toUpperCase(); for (const [re, page] of SAT_PAGES) if (re.test(n)) return page; return "Satellite"; };
  function orbitFacts(el) {
    const [a, e, i, , , , n] = el, lo = (a * (1 - e) - 1) * 6371, hi = (a * (1 + e) - 1) * 6371, mid = (lo + hi) / 2, per = 2 * Math.PI / n / 60;
    const cls = Math.abs(mid - 35786) < 600 && e < 0.05 ? "Geostationary orbit, it hangs over one spot" : e > 0.25 ? "Highly elliptical orbit" : mid < 2000 ? "Low Earth orbit" : "Medium Earth orbit";
    const f = (k) => Math.round(k).toLocaleString("en-US") + " km";
    return [["Orbit", cls], ["Height", Math.abs(hi - lo) < 60 ? f(mid) : `${f(lo)} to ${f(hi)}`], ["One lap", per < 120 ? `${Math.round(per)} minutes` : `${(per / 60).toFixed(1)} hours`],
      ["Tilt to the equator", `${(i / DEG).toFixed(1)}°`]];
  }
  const RES = (t) => t.replace(/ \([^)]*\)/g, "");
  // AIS gives the arrival as "MM-DD hh:mm" in UTC with no year
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const etaText = (e) => { const m = /^(\d\d)-(\d\d) (\d\d:\d\d)$/.exec(e || ""); return m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 ? `, due ${+m[2]} ${MON[m[1] - 1]} ${m[3]} UTC` : ""; };
  // What the card for o should hold: { photo, wiki, facts, links }. Unknown things return null and keep the plain card.
  async function infoFor(o) {
    const i = o.info || {}, facts = [], links = [];
    if (o.layer === "planes") {
      const page = acPage(i.type), [ph, w] = await Promise.all([i.hex ? spotted(i.hex) : null, page ? wiki(page) : null]);
      if (i.reg) facts.push(["Registration", i.reg]); if (i.desc) facts.push(["Type", i.desc.replace(/\b\w+/g, (s) => s[0] + s.slice(1).toLowerCase())]); else if (w) facts.push(["Type", RES(w.title) + (i.type ? ` (${i.type})` : "")]);
      if (i.op) facts.push(["Operator", i.op]); if (i.year) facts.push(["Built", i.year]);
      if (i.hex) { facts.push(["Transponder", i.hex.toUpperCase()]); links.push(["Follow it on adsb.lol", "https://adsb.lol/?icao=" + encodeURIComponent(i.hex)]); }
      return { photo: ph ? { img: ph.img, link: ph.link, credit: `Photo of this aircraft by ${ph.by}`, site: "Planespotters.net" } : w && w.img ? { img: w.img, link: w.url, credit: `A ${RES(w.title)}: the type, not this very aircraft`, site: "Wikipedia" } : null, wiki: w, facts, links };
    }
    if (o.layer === "ships" && o.info) {
      const [what, page] = shipKind(i), w = await wiki(page);
      facts.push(["Kind", what]); if (i.flag) facts.push(["Flag", i.flag]);
      if (i.len) facts.push(["Size", `${i.len} m long${i.beam && i.beam < i.len / 2 ? `, ${i.beam} m wide` : ""}`]); if (i.draught) facts.push(["Draught", `${i.draught} m`]);
      if (i.dest) facts.push(["Heading for", i.dest + etaText(i.eta)]); if (i.imo) facts.push(["IMO number", i.imo]); facts.push(["MMSI", i.mmsi]);
      links.push(["Look it up on MarineTraffic", "https://www.marinetraffic.com/en/ais/details/ships/mmsi:" + encodeURIComponent(i.mmsi)]);
      return { photo: w && w.img ? { img: w.img, link: w.url, credit: `A typical ${what.toLowerCase()}, not this very ship`, site: "Wikipedia" } : null, wiki: w, facts, links };
    }
    if (o.layer === "space") { const w = await wiki("International Space Station"); return w && { photo: w.img ? { img: w.img, link: w.url, credit: "The International Space Station", site: "Wikipedia" } : null, wiki: w, facts, links }; }
    if ((o.layer === "sats" || o.layer === "debris") && o.el) {
      const page = satPage(o.title);
      if (page === "Starlink") { const t = await typical("starlink", false); return { photo: t.photo, wiki: t.wiki, facts: orbitFacts(o.el), links }; }
      const w = await wiki(page), pic = realPic(w), t = pic ? null : await typical("sat");
      return { photo: pic ? { img: pic, link: w.url, credit: page === "Satellite" ? "A typical satellite, not this one" : RES(w.title), site: "Wikipedia" } : t.photo, wiki: w || (t && t.wiki), facts: orbitFacts(o.el), links };
    }
    if (o.layer === "fires" && o.fire) return fireInfo(o);
    if (o.layer === "neo") { const w = await wiki("Near-Earth object"); return { photo: realPic(w) ? { img: w.img, link: w.url, credit: "A near-Earth asteroid, not this one", site: "Wikipedia" } : null, wiki: w, facts: [], links: [["NASA's close-approach list", "https://cneos.jpl.nasa.gov/ca/"]] }; }
    if (o.layer === "rail") { const w = await wiki("Rail transport in Finland"); return w && { photo: w.img ? { img: w.img, link: w.url, credit: "Rail in Finland", site: "Wikipedia" } : null, wiki: w, facts, links }; }
    // data centres: who runs it, and a typical data centre (their own pages show logos, not buildings)
    if (o.layer === "net") {
      const op = o.op, OPS = { Google: "Google data centers", Microsoft: "Microsoft Azure", Meta: "Meta Platforms", NTT: "NTT Data", QTS: "QTS Realty Trust", Lumen: "Lumen Technologies", Cogent: "Cogent Communications", Colt: "Colt Technology Services", Vantage: "Vantage Data Centers", STACK: "STACK Infrastructure" };
      const [t, ow] = await Promise.all([typical("dc", undefined, o.title + "|" + o.p.map((v) => v.toFixed(3)).join()), op ? wikiFind([OPS[op], op, op + " Data Centers"], /data cent|cloud|colocation|telecom|internet|network|technolog|computing|hosting|server/i) : null]);
      if (op) facts.push(["Run by", op]); if (o.mw) facts.push([o.kind === "AI campus" ? "Planned power" : "Power", o.mw >= 1000 ? (o.mw / 1000).toFixed(2) + " GW" : o.mw + " MW"]);
      if (o.odc) links.unshift(["Its page on ODC Matrix", o.odc]); if (ow) links.push([`About ${RES(ow.title)} on Wikipedia`, ow.url]);
      return { photo: t.photo, wiki: t.wiki, facts, links };
    }
    // places: only a page that reads like the right kind of place counts, so a namesake town never stands in
    const n = o.title, nn = (n || "").replace(/ \([^)]*\)$/, ""), look = o.layer === "routes" ? [[n, n + " Airport", n + " International Airport"], /airport|airfield/i]
      : o.layer === "ships" ? [["Port of " + n, n], /port|harbou?r/i]
      : o.layer === "power" ? [n === "Power station" ? [] : [n, nn, nn + " Power Station", nn + " power station", nn + " Nuclear Power Plant", nn + " Dam", nn + " Generating Station"], /power|plant|dam|nuclear|wind|solar|generat|electric/i]
      : o.layer === "mil" ? [o.title === "Name not mapped" ? [] : [n], /military|air base|airbase|air force|naval|navy|army|barracks|garrison|training|range|airfield|airport|camp|fort|regiment|brigade|marine|defen[cs]e/i]
      : o.layer === "sky" ? [[n + " (star)", n], /\bstar\b/i] : null;
    if (!look || !n) return null;
    const kind = o.layer === "power" ? "f" + o.fuel : o.layer === "mil" ? "m" + o.mil : null;
    let w = await wikiFind(...look);
    if (!w && (o.layer === "power" || o.layer === "mil") && look[0].length) w = await wikiSearch(nn, look[1]);
    if (w && kind && TYPICAL[kind] && w.title === TYPICAL[kind][1]) w = null;   // the general article is no page of its own
    const pic = realPic(w);
    if (pic) return { photo: { img: pic, link: w.url, credit: RES(w.title), site: "Wikipedia" }, wiki: w, facts, links };
    if (!kind || !TYPICAL[kind]) return w && { photo: null, wiki: w, facts, links };
    const t = await typical(kind, undefined, o.title + "|" + o.p.map((v) => v.toFixed(3)).join());   // no photo of its own: one from that kind's pool, said so
    return { photo: t.photo, wiki: w || t.wiki, facts, links };
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const shortText = (t) => { const s = t.split(/(?<=[.!?])\s+/); let out = ""; for (const x of s) { if (out && (out + x).length > 330) break; out += (out ? " " : "") + x; } return out; };
  async function enrich(o) {
    const box = document.createElement("div"); box.className = "ic loading"; box.innerHTML = `<div class="ic-wait">Looking it up&hellip;</div>`; tip.appendChild(box); tip.classList.add("rich");
    const d = (await infoFor(o)) || { photo: null, wiki: null, facts: [], links: [] };
    if (sel !== o) return;                                              // the visitor moved on meanwhile
    const rel = related(o); showRelated(o, rel);
    let h = "";
    if (d.photo) h += `<a class="ic-ph" href="${esc(d.photo.link)}" target="_blank" rel="noopener"><img src="${esc(d.photo.img)}" alt="${esc(d.photo.credit)}" loading="eager" decoding="async"></a>`
      + `<div class="ic-cr">${esc(d.photo.credit)} &middot; <a href="${esc(d.photo.link)}" target="_blank" rel="noopener">${esc(d.photo.site)}</a></div>`;
    if (d.facts.length) h += `<dl class="ic-fx">${d.facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
    if (rel.rows.length) h += `<div class="ic-nb"><div class="ic-nh">${esc(rel.head)}</div>${rel.rows.map((r, i) => r.o ? `<button type="button" class="ic-nr" data-i="${i}"><i style="background:${r.c}"></i>${esc(r.text)}</button>` : `<div class="ic-nr"><i style="background:${r.c}"></i>${esc(r.text)}</div>`).join("")}</div>`;
    if (d.wiki) h += `<p class="ic-tx">${esc(shortText(d.wiki.text))}</p>`;
    const ln = d.links.slice(); if (d.wiki && d.wiki.url) ln.push([`More on Wikipedia: ${RES(d.wiki.title)}`, d.wiki.url]);
    h += `<div class="ic-ln">${ln.map(([k, u]) => `<a href="${esc(u)}" target="${EMBED && u.startsWith(ODC_BASE) ? "_top" : "_blank"}" rel="noopener">${esc(k)} &rarr;</a>`).join("")}${canFollow(o) ? `<button type="button" class="ic-sh ic-fo">${follow.o && follow.o.title === o.title ? "Stop following" : "&#9678; Follow it"}</button>` : ""}<button type="button" class="ic-sh">Share a link to this &rarr;</button></div>`;
    box.className = "ic"; box.innerHTML = h;
    for (const b of box.querySelectorAll("button.ic-nr")) b.onclick = () => goTo(rel.rows[+b.dataset.i].o);
    box.querySelector(".ic-sh:not(.ic-fo)").onclick = share;
    const fo = box.querySelector(".ic-fo"); if (fo) fo.onclick = () => { if (follow.o && follow.o.title === o.title) stopFollow(); else startFollow(o); refreshFollowBtn(); };
    aiExplainBtn(box, o);
    const img = box.querySelector("img"); if (img) { img.onload = refit; img.onerror = () => { img.closest("a").remove(); refit(); }; }
    refit();
  }

  let tipAt = null;
  function refit() { if (tipAt && !tip.classList.contains("card")) placeTip(tipAt[0], tipAt[1]); }
  // card: a sheet in the bottom dock with a close button (touch and small screens); otherwise a tooltip beside the point.
  function showTip(o, mx, my, card) {
    tip.innerHTML = `<button class="x" type="button" aria-label="Close">&times;</button><div class="k"></div><div class="t"></div><div class="s"></div>`;
    tip.children[1].textContent = o.kind; tip.children[2].textContent = o.title; tip.children[3].textContent = o.sub || "";
    tip.children[0].onclick = () => select(null);
    tip.classList.remove("rich"); tip.classList.toggle("card", !!card); tip.style.display = "block";
    if (card) { tip.style.left = tip.style.top = ""; } else placeTip(mx, my);
  }
  // beside the point, kept on screen whatever its size (a clicked card with a photo is much taller than a hover tip)
  const placeTip = (x, y) => { tipAt = [x, y]; const w = tip.offsetWidth || 260, h = tip.offsetHeight || 60, right = x + 14 + w > W - 8;
    tip.style.left = Math.max(8, right ? x - 14 - w : x + 14) + "px"; tip.style.top = Math.max(8, Math.min(H - 44 - h, y - 10)) + "px"; };
  function hover(mx, my) {
    if (sel) return;
    const o = pickAt(mx, my, 15);
    if (o) showTip(o, mx, my, false); else tip.style.display = "none";
  }
  // Phones (shortest side under 600 px, so a phone held sideways too; tablets are 744+) get no info cards: a tap, a
  // search pick or a shared link just turns the globe there.
  const isPhone = () => Math.min(innerWidth, innerHeight) < 600;
  function select(o, mx, my, card) {
    if (o && isPhone()) o = null;
    sel = o || null;
    if (!sel) { tip.style.display = "none"; tip.classList.remove("card"); selEl.style.display = "none"; if (REL) REL.for = null; return; }
    if (card && narrow()) { $("#panel").open = false; $("#board").hidden = true; }
    showTip(sel, mx, my, card); if (brief && !brief.hidden) hideBrief();
    if (PLANET === "earth" && ["planes", "ships", "space", "sats", "debris", "neo", "fires", "rail", "routes", "power", "mil", "net", "sky", "quakes", "events"].includes(sel.layer)) enrich(sel);
    else showRelated(sel, { lines: [] });
  }
  function tap(mx, my, type) { const touch = type !== "mouse"; if (touch && doubleTap(mx, my)) return; select(pickAt(mx, my, touch ? 30 : 16), mx, my, touch || SMALL); }
  // The ring marks the selection, or the subject of the current tour stop, and follows it as things move.
  function trackSel(t) {
    const mark = !sel && tour.on ? tour.steps[tour.i].mark : null;
    if (!sel && !mark) { if (selEl.style.display !== "none") selEl.style.display = "none"; return; }
    if (sel && sel.layer && !L[sel.layer].on) return select(null);
    let s = null;
    if (sel && sel.sky) s = projectSky(skyDir(sel.sky[0], sel.sky[1]));          // a star: a direction, not a place
    else { const p = sel ? (sel.pos ? sel.pos(t) : sel.p) : mark();
      if (sel && !p) return select(null);
      if (p && (sel && sel.sat ? !hiddenByEarth(p) : facing(p))) s = project(p); }
    if (!s) { selEl.style.display = "none"; return; }
    selEl.style.display = "block"; selEl.style.transform = `translate(${s[0].toFixed(1)}px,${s[1].toFixed(1)}px)`;
    if (sel && !tip.classList.contains("card")) placeTip(s[0], s[1]);
  }

  /* ---------- connections: what a clicked thing touches ----------
     An earthquake or storm lights up the cables, data centres, power stations, ships and airports near it; a data centre
     the power stations that could feed it; a power station the data centres near it; an airport the aircraft around it;
     a port the ships near it. Pulsing lines run out from the selection to each one, and the card lists them (click to go). */
  var REL = { for: null, m: null };   // var: select() may run before this line during start-up
  const kmTo = (a, b) => { const ra = Math.hypot(a[0], a[1], a[2]), rb = Math.hypot(b[0], b[1], b[2]); return Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (ra * rb)))) * 6371; };
  const hex3 = (c) => css(c);
  function within(from, list, km, max) { const out = []; for (const x of list) { const d = kmTo(from, x.p); if (d <= km) out.push({ ...x, d }); } return out.sort((a, b) => a.d - b.d).slice(0, max); }
  const ofLayer = (layer) => picks.filter((o) => o.layer === layer && !(o.layer === "ships" && o.info));
  const movers = (set, layer) => { const t = now(), out = []; for (const [key, m] of set.map) out.push({ p: moverPos(m, t), o: moverPick(set, layer, key, m) }); return out; };
  function related(o) {
    const p = o.pos ? o.pos(now()) : o.p, rows = [], lines = []; let head = "Nearby";
    if (!p || PLANET !== "earth" || o.layer === "sats" || o.layer === "space" || o.layer === "sky") return { rows, head };
    const km = (d) => d < 10 ? `${d.toFixed(1)} km` : `${Math.round(d).toLocaleString("en-US")} km`;
    const addSet = (label, list, color, km0, max, word) => {
      const hits = within(p, list, km0, 400); if (!hits.length) return;
      rows.push({ text: `${hits.length}${hits.length >= 400 ? "+" : ""} ${hits.length === 1 ? word[0] : word[1]} within ${km0.toLocaleString("en-US")} km`, c: hex3(color) });
      for (const h of hits.slice(0, max)) { const generic = /^(Power station|Data centre|Name not mapped|Aircraft)$/.test(h.o.title);
        rows.push({ text: `${h.o.layer === "power" ? h.o.kind : label}${generic ? "" : " · " + h.o.title} · ${km(h.d)}`, c: hex3(color), o: h.o }); lines.push([h.p, color]); }
      for (const h of hits.slice(max, 40)) lines.push([h.p, color]);
    };
    const dcs = () => ofLayer("net").map((x) => ({ p: x.p, o: x })), pws = () => ofLayer("power").map((x) => ({ p: x.p, o: x }));
    if (o.layer === "quakes" || o.layer === "events") {
      head = "What it could touch";
      const mag = +((/magnitude ([\d.]+)/.exec(o.kind || "") || [])[1] || 0), R = o.layer === "quakes" ? Math.round(Math.min(800, Math.max(25, 2.5 * 10 ** (0.33 * mag)))) : 300;   // a bigger quake reaches further
      if (world && world.cables) {                                   // cables: the nearest point of each one within reach
        const hits = [];
        for (const c of world.cables) { let best = 1e9, bp = null; for (let i = 0; i + 1 < c.p.length; i += 2) { const q = ll(c.p[i] / 100, c.p[i + 1] / 100), d = kmTo(p, q); if (d < best) { best = d; bp = q; } } if (best <= R) hits.push({ d: best, p: bp, n: c.n }); }
        hits.sort((a, b) => a.d - b.d);
        if (hits.length) { rows.push({ text: `${hits.length} communication cable${hits.length === 1 ? "" : "s"} within ${R} km${hits[0].n ? `, nearest ${hits[0].n}` : ""} (${km(hits[0].d)})`, c: hex3(C.cable) }); for (const h of hits.slice(0, 40)) lines.push([h.p, C.cable]); }
      }
      addSet("Data centre", dcs(), C.dc, R, 3, ["data centre", "data centres"]);
      addSet("Power station", pws(), [1, 0.85, 0.3], R, 3, ["power station", "power stations"]);
      addSet("Airport", ofLayer("routes").map((x) => ({ p: x.p, o: x })), C.route, R, 2, ["airport", "airports"]);
      addSet("Ship", movers(ships, "ships"), C.ship, R, 2, ["ship under way", "ships under way"]);
    } else if (o.layer === "net") { head = "Power and neighbours";
      addSet("Power station", pws(), [1, 0.85, 0.3], 100, 3, ["power station", "power stations"]);
      addSet("Data centre", dcs().filter((x) => x.o !== o), C.dc, 25, 2, ["other data centre", "other data centres"]);
    } else if (o.layer === "power") { head = "Data centres it could power";
      addSet("Data centre", dcs(), C.dc, 100, 3, ["data centre", "data centres"]);
    } else if (o.layer === "routes") { head = "In the air around it";
      addSet("Aircraft", movers(planes, "planes"), C.air, 100, 3, ["aircraft", "aircraft"]);
    } else if (o.layer === "ships" && !o.info) { head = "Ships near the port";
      addSet("Ship", movers(ships, "ships"), C.ship, 60, 3, ["ship under way", "ships under way"]);
    } else if (o.layer === "mil") { head = "Nearby";
      addSet("Airport", ofLayer("routes").map((x) => ({ p: x.p, o: x })), C.route, 60, 2, ["airport", "airports"]);
      addSet("Power station", pws(), [1, 0.85, 0.3], 40, 2, ["power station", "power stations"]);
    }
    return { rows, head, lines, from: p };
  }
  function showRelated(o, rel) {
    REL.for = o; if (!rel.lines || !rel.lines.length) { if (REL.m) REL.m.count = 0; return; }
    const a = [], from = norm(rel.from);
    for (const [q, c] of rel.lines) {
      const to = norm(q), w = Math.acos(Math.max(-1, Math.min(1, dot(from, to)))), n = Math.max(2, Math.ceil(w / (0.6 * DEG))), s = Math.max(Math.sin(w), 1e-6); let prev = null, d = 0;
      for (let k = 0; k <= n; k++) { const f = k / n, A = Math.sin((1 - f) * w) / s, B = Math.sin(f * w) / s, h = 1 + Math.sin(Math.PI * f) * Math.min(0.03, w * 0.25);
        const pt = w < 1e-6 ? from : [(A * from[0] + B * to[0]) * h, (A * from[1] + B * to[1]) * h, (A * from[2] + B * to[2]) * h];
        if (prev) { a.push(...prev, c[0], c[1], c[2], 0.8, d); d += 0.05; a.push(...pt, c[0], c[1], c[2], 0.8, d); } prev = pt; }
    }
    if (REL.m) REL.m.set(a); else REL.m = mesh(P_LINE, LINE, a, gl.LINES, true);
  }

  /* ---------- the Seeker: find any flight, ship, satellite or place and fly to it ---------- */
  const toLL = (p) => { const r = Math.hypot(p[0], p[1], p[2]); return [Math.atan2(p[0], p[2]) / DEG, Math.asin(p[1] / r) / DEG]; };
  const setOn = (id, on) => { const l = L[id]; if (l && l.on !== on) { l.on = on; l.el.setAttribute("aria-pressed", on); } };
  const MOVER_KIND = { planes: "Aircraft · live", ships: "Ship · live", space: "Space station · live", rail: "Train · live" };
  function moverPick(set, layer, key, m) { return { layer, key, kind: m.snap ? "Aircraft · a few minutes ago" : MOVER_KIND[layer], title: m.title, sub: m.sub, info: m.info, pos: (t2) => { const x = set.map.get(key); return x ? moverPos(x, t2) : null; } }; }
  function satPick(sat) { const p = satNow(sat.el, now()); return { layer: "sats", sat: true, el: sat.el, kind: "Satellite · live orbit", title: sat.name, sub: `${Math.round((Math.hypot(p[0], p[1], p[2]) - 1) * 6371).toLocaleString("en-US")} km up`, pos: (t2) => satNow(sat.el, t2) }; }
  const fold = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  function seek(q0) {
    const q = fold(q0).trim(); if (q.length < 2) return [];
    const out = [], sc = (s) => { s = fold(s); return !s ? 0 : s === q ? 3 : s.startsWith(q) ? 2 : s.includes(q) ? 1 : 0; };
    const add = (score, rank, make) => { if (score) out.push({ s: score * 10 + rank, make }); };
    for (const [key, m] of planes.map) { const i = m.info || {}; add(Math.max(sc(m.title), sc(i.reg), fold(i.hex) === q ? 3 : 0), 5, () => moverPick(planes, "planes", key, m)); }
    for (const [key, m] of ships.map) { const i = m.info || {}; add(Math.max(sc(m.title.replace(/ \([A-Z]{2}\)$/, "")), String(i.imo) === q || String(i.mmsi) === q ? 3 : 0), 5, () => moverPick(ships, "ships", key, m)); }
    for (const [key, m] of iss.map) add(Math.max(sc("ISS"), sc("International Space Station")), 6, () => moverPick(iss, "space", key, m));
    for (const sat of SATS) add(sc(sat.name), 2, () => satPick(sat));
    for (const o of picks) if (o.layer !== "pop" && !(o.time > Date.now())) add(Math.max(sc(o.title), o.layer === "routes" ? (fold((o.kind || "").split(" · ")[1]) === q ? 3 : 0) : 0), o.layer === "routes" ? 4 : 3, () => o);
    for (const h of HUBS) add(sc(h[2]), 7, () => ({ city: true, title: h[2], kind: "City", lon: h[1], lat: h[0] }));
    out.sort((a, b) => b.s - a.s);
    const seen = new Set(), res = [];
    for (const r of out) { const o = r.make(), k = o.layer + "|" + o.title; if (seen.has(k)) continue; seen.add(k); res.push(o); if (res.length >= 8) break; }
    return res;
  }
  function goTo(o, quiet) {
    if (!o) return;
    if (replay.on) stopReplay(); stopTour(); closeMe();
    if (o.city) { select(null); flyTo(o.lon, o.lat - (SMALL ? 4 : 0), 1.7); cam.idle = -45; return; }
    if (o.layer && L[o.layer]) setOn(o.layer, true);
    const p = o.pos ? o.pos(now()) : o.p; if (!p) return;
    const [lon, lat] = toLL(p), r = Math.hypot(p[0], p[1], p[2]);
    flyTo(lon, lat - (SMALL ? 3 : 0), o.layer === "sats" || o.layer === "space" ? Math.min(14, Math.max(2.4, r * 1.9)) : 1.55); cam.idle = -45;
    select(null); setTimeout(() => select(o, 0, 0, narrow() || SMALL), quiet ? 0 : 900);
  }
  const seekBox = document.createElement("div"); seekBox.id = "seek"; seekBox.className = "glass"; seekBox.hidden = true;
  seekBox.innerHTML = `<div class="sk-in"><span class="sk-g" aria-hidden="true">&#8981;</span><input type="search" placeholder="Flight, ship, satellite, airport, base, power station, city&hellip;" aria-label="Search the globe" autocomplete="off" spellcheck="false"><button type="button" class="sk-x" aria-label="Close search">&times;</button></div><ul class="sk-r" role="listbox"></ul><p class="sk-h">Try a flight number like BA117, a ship's name, Starlink, Heathrow, Ramstein or Tokyo. Press / to search any time.</p>`;
  document.body.appendChild(seekBox);
  const skIn = seekBox.querySelector("input"), skR = seekBox.querySelector(".sk-r"); let skRes = [], skI = 0, skT = 0;
  function seekRender() {
    skR.innerHTML = skRes.map((o, i) => `<li role="option" data-i="${i}" class="${i === skI ? "on" : ""}"><span class="k">${esc(o.kind || "")}</span><span class="t">${esc(o.title)}</span>${o.sub ? `<span class="s">${esc(o.sub)}</span>` : ""}</li>`).join("")
      || (skIn.value.trim().length >= 2 ? `<li class="none">Nothing by that name on the globe right now.</li>` : "");
    seekBox.querySelector(".sk-h").hidden = skIn.value.trim().length >= 2;
  }
  function openSeek() { seekBox.hidden = false; skIn.focus(); skIn.select(); }
  function closeSeek() { seekBox.hidden = true; skIn.blur(); }
  skIn.addEventListener("input", () => { clearTimeout(skT); skT = setTimeout(() => { skRes = seek(skIn.value); skI = 0; seekRender(); }, 120); });
  skIn.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (skRes.length) { skI = (skI + (e.key === "ArrowDown" ? 1 : skRes.length - 1)) % skRes.length; seekRender(); } }
    else if (e.key === "Enter") { e.preventDefault(); if (!skRes.length) { skRes = seek(skIn.value); skI = 0; } if (skRes[skI]) { goTo(skRes[skI]); closeSeek(); } }
    else if (e.key === "Escape") closeSeek();
  });
  skR.addEventListener("click", (e) => { const li = e.target.closest("li[data-i]"); if (li) { goTo(skRes[+li.dataset.i]); closeSeek(); } });
  seekBox.querySelector(".sk-x").onclick = closeSeek;
  addEventListener("keydown", (e) => { const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName) || (document.activeElement && document.activeElement.isContentEditable);
    if (!typing && (e.key === "/" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) && !EMBED) { e.preventDefault(); openSeek(); } });
  if ($("#acts") && !EMBED) { const b = document.createElement("button"); b.type = "button"; b.id = "skBtn"; b.innerHTML = "&#8981; Search"; b.onclick = () => (seekBox.hidden ? openSeek() : closeSeek()); $("#acts").prepend(b); }   // search lives behind this button (and / or Ctrl+K)

  /* ---------- focus: one layer on its own, the rest back when you leave ---------- */
  const BASE = new Set(["paint", "land"]); let focusSaved = null;
  const focusBar = document.createElement("div"); focusBar.id = "focusBar"; focusBar.className = "glass"; focusBar.hidden = true; document.body.appendChild(focusBar);
  function focusOn(id) {
    if (!focusSaved) focusSaved = LAYERS.map((l) => [l.id, l.on]);
    for (const l of LAYERS) setOn(l.id, l.id === id || BASE.has(l.id) && L[l.id].on);
    focusBar.innerHTML = `<span>Only <b>${esc(L[id].name)}</b></span><button type="button">Show everything again</button>`; focusBar.hidden = false;
    focusBar.querySelector("button").onclick = focusOff;
  }
  function focusOff() { if (focusSaved) for (const [id, on] of focusSaved) setOn(id, on); focusSaved = null; focusBar.hidden = true; }
  for (const l of LAYERS) {
    const row = l.el, wrap = document.createElement("div"); wrap.className = "lrow"; row.replaceWith(wrap); wrap.appendChild(row);
    const f = document.createElement("button"); f.type = "button"; f.className = "solo"; f.title = `Show only ${l.name}`; f.setAttribute("aria-label", `Show only ${l.name}`); f.innerHTML = "&#9678;";
    f.onclick = (e) => { e.stopPropagation(); focusSaved && LAYERS.every((x) => x.on === (x.id === l.id || BASE.has(x.id) && x.on)) ? focusOff() : focusOn(l.id); };
    wrap.appendChild(f);
  }

  /* ---------- replay: the day's real air traffic from the server's history (a frame every 20 minutes) ---------- */
  const HIST = { asked: false, ready: false, frames: [], i: -1, a: null, b: null, f: 0 };
  function wantHistory() {
    if (HIST.asked) return; HIST.asked = true;
    getJson("/data/live/planes-24h.json?_=" + Math.floor(Date.now() / 600000)).then((j) => { HIST.frames = (j.frames || []).map((f) => ({ t: f.at * 1000, p: f.p, n: f.n })); HIST.ready = HIST.frames.length > 0; HIST.i = -1; }).catch(() => {});
  }
  function framePts(fr) {
    const a = [], c = C.air;
    for (let i = 0; i + 1 < fr.p.length; i += 2) { const q = ll(fr.p[i] / 10, fr.p[i + 1] / 10); a.push(q[0] * 1.004, q[1] * 1.004, q[2] * 1.004, c[0], c[1], c[2], 0.85, 1.5, ((i * 0.618) % 1)); }
    return a;
  }
  function stepHistory(T) {
    if (!HIST.ready) return null;
    const F = HIST.frames; if (T < F[0].t - 1200000) return { before: true };
    let i = F.length - 1; while (i > 0 && F[i].t > T) i--;
    const j = Math.min(F.length - 1, i + 1), f = j === i ? 0 : Math.max(0, Math.min(1, (T - F[i].t) / (F[j].t - F[i].t)));
    if (HIST.i !== i) { HIST.i = i; const A = framePts(F[i]), B = framePts(F[j]);
      if (HIST.a) { HIST.a.set(A); HIST.b.set(B); } else { HIST.a = mesh(P_POINT, POINT, A, gl.POINTS, true); HIST.b = mesh(P_POINT, POINT, B, gl.POINTS, true); } }
    HIST.f = f; return { n: Math.round(F[i].n * (1 - f) + F[j].n * f) };
  }
  function drawHistory(t) { if (!HIST.a || HIST.i < 0) return; drawPoints(HIST.a, t, { twinkle: 0.1, alpha: 1 - HIST.f }); drawPoints(HIST.b, t, { twinkle: 0.1, alpha: HIST.f }); }

  /* ---------- a shared link can open on one thing, its card showing (&sel=) ---------- */
  function selCode(o) {
    if (!o) return "";
    if (o.layer === "planes" && o.info && o.info.hex) return "a:" + o.info.hex;
    if (o.layer === "ships" && o.info && o.info.mmsi) return "s:" + o.info.mmsi;
    if (o.layer === "space") return "iss";
    if (o.layer === "sats") return "o:" + o.title;
    if (o.p && o.layer && o.title) return "k:" + o.layer + ":" + o.title;
    return "";
  }
  function findSel(code) {
    const [k, ...rest] = code.split(":"), v = rest.join(":");
    if (k === "a") { for (const [key, m] of planes.map) if (m.info && m.info.hex === v) return moverPick(planes, "planes", key, m); }
    else if (k === "s") { for (const [key, m] of ships.map) if (m.info && String(m.info.mmsi) === v) return moverPick(ships, "ships", key, m); }
    else if (k === "iss") { for (const [key, m] of iss.map) return moverPick(iss, "space", key, m); }
    else if (k === "o") { const s = SATS.find((x) => x.name === v); if (s) return satPick(s); }
    else if (k === "k") { const i = v.indexOf(":"), layer = v.slice(0, i), title = v.slice(i + 1); return picks.find((o) => o.layer === layer && o.title === title) || null; }
    return null;
  }
  if (QS.get("sel") && !EMBED) {
    const code = QS.get("sel"); let tries = 0;
    const look = () => { const o = findSel(code); if (o) return goTo(o); if (++tries < 40) setTimeout(look, 1500); };
    setTimeout(look, 1800);
  }

  /* ---------- the headline number: one live figure at a time, under the clock ---------- */
  const num = (n) => Math.round(n).toLocaleString("en-US");
  const HEAD = [
    () => L.planes.on && planes.map.size > 20 ? [num(planes.map.size), planeSnap ? "aircraft in the air a few minutes ago" : "aircraft tracked live right now"] : null,
    () => L.vital.on && vital ? [num(vital.b.total * ((Date.now() % 86400000) / 86400000)), "babies born so far today (modelled)"] : null,
    () => L.sats.on && SATS.length ? [num(SATS.length), "satellites circling overhead"] : null,
    () => L.quakes.on && S.quakes != null ? [num(S.quakes), "earthquakes in the last 24 hours"] : null,
    () => L.rain.on && S.rain != null ? [S.rain + "%", "of the globe under rain or snow"] : null,
    () => L.ships.on && ships.map.size ? [num(ships.map.size), "ships under way in the Baltic, live"] : null,
    () => L.surf.on && S.swell ? [S.swell.m.toFixed(1) + " m", "tallest waves on the open ocean right now (model)"] : null,
    () => L.wind.on && S.jet ? [num(S.jet.kmh) + " km/h", "fastest jet-stream wind right now (model)"] : null,
    () => L.markets.on && STOCKS ? [`${S.open} of ${STOCKS.exchanges.length}`, "stock exchanges trading right now"] : null,
    () => { if (!L.markets.on || !MK) return null; const q = MK.quotes.filter((x) => PIN[x.sym] && x.pct != null); return q.length ? [`${q.filter((x) => x.pct >= 0).length} of ${q.length}`, "indexes and commodities up (delayed)"] : null; },
    () => L.vital.on && vital ? [num(vital.d.total * ((Date.now() % 86400000) / 86400000)), "people died so far today (modelled)"] : null,
  ];
  const head = { i: -1, t: 99, el: $("#stat") };
  const headList = () => (PLANET === "sun" ? HEADS : PLANET === "mars" ? (MARS.now ? HEADM : []) : PLANET === "moon" ? (moon.p ? HEADL : []) : HEAD);
  function paintHead() { const HEAD = headList(), v = HEAD[head.i] && HEAD[head.i](); if (!v) { head.t = 99; return; } $("#statN").textContent = v[0]; $("#statL").textContent = v[1]; }
  function updateHead(dt) {
    if (!head.el) return; const HEAD = headList();
    head.t += dt;
    if (head.t > 6) {                                              // move on to the next figure that has data
      for (let k = 1; k <= HEAD.length; k++) { const i = (head.i + k + HEAD.length) % HEAD.length; if (!HEAD[i]()) continue;
        head.t = 0; if (i === head.i) break;
        head.i = i; head.el.classList.remove("in"); setTimeout(() => { paintHead(); head.el.classList.add("in"); }, 260); break; }
      if (head.t > 6) head.t = 5;                                  // nothing has loaded yet: look again in a second
      return;
    }
    if (head.el.classList.contains("in")) paintHead();             // keep the figure ticking while it is on show
  }

  /* ---------- the tour: the camera flies between what is happening right now, with one line about each ----------
     Runs from the Tour button, from world-pulse.html?tour, and by itself (looping) in the embedded preview. */
  const lonlat = (p) => { const n = norm(p); return [Math.atan2(n[0], n[2]) / DEG, Math.asin(n[1]) / DEG]; };
  const wrapLon = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
  function flyTo(lon, lat, dist) { cam.tLon = cam.lon + wrapLon(lon - cam.lon); cam.tLat = lat; cam.tDist = dist; cam.vLon = cam.vLat = 0; }
  const tour = { on: false, steps: [], i: 0, t: 0 };
  // what the strongest quake could touch, in a few words for the briefing ("Within 160 km: 2 cables, 4 power stations.")
  function quakeReach(q) {
    try { const r = related({ layer: "quakes", kind: `Earthquake · magnitude ${q.m}`, p: ll(q.lon, q.lat) }), heads = r.rows.filter((x) => !x.o).map((x) => x.text.replace(/ within \d+ km.*$/, "").replace(/ communication/, ""));
      const km = (/within (\d+) km/.exec((r.rows.find((x) => !x.o) || {}).text || "") || [])[1];
      return heads.length && km ? ` Within ${km} km: ${heads.join(", ")}.` : ""; } catch (e) { return ""; }
  }
  function tourSteps() {
    if (DCMODE) return dcTour();
    // o: dist (camera distance), dur (seconds), mark (false, or a function giving the point to ring), link ([text, address])
    const out = [], add = (k, title, text, at, o = {}) => out.push({ k, title, text, at, dist: o.dist || 2.2, dur: o.dur || 8, link: o.link, mark: o.mark === false ? null : o.mark || (() => { const a = at(); return a ? ll(a[0], a[1]) : null; }) });
    { const [sl, sd] = lonlat(SUN), H = Math.acos(Math.max(-1, Math.min(1, -Math.tan(25 * DEG) * Math.tan(sd * DEG)))) / DEG;   // where the sun is rising at 25°N
      add("Day and night", "Dawn is breaking here", "The sun is rising along this line right now. Behind it the city lights are still on; ahead of it the day has begun.", () => [sl - H, 25], { dist: 2.7, mark: false }); }
    if (L.planes.on && planes.map.size > 30) { const n = new Array(HUBS.length).fill(0), t = now();
      for (const m of planes.map.values()) { const p = norm(moverPos(m, t)); for (let i = 0; i < HUBV.length; i++) if (dot(p, HUBV[i]) > 0.99736) n[i]++; }
      const i = n.indexOf(Math.max(...n));
      if (n[i] > 5) add("Air traffic · live", `Busiest sky we're tracking: ${HUBS[i][2]}`, `${num(n[i])} aircraft within 460 km of ${HUBS[i][2]}${planeSnap ? ", from the latest snapshot" : " at this moment, live"} (adsb.lol).`, () => [HUBS[i][1], HUBS[i][0]], { dist: 1.9, mark: false }); }
    if (L.markets.on && STOCKS) { const open = STOCKS.exchanges.filter((x) => x.open);
      if (open.length) { const x = open.reduce((a, b) => (Math.abs(b.avg) > Math.abs(a.avg) ? b : a));
        add("Markets · trading now", `${x.name} is open`, `${open.length} of ${STOCKS.exchanges.length} exchanges are trading at this moment (regular hours). Here ${x.up} companies are up and ${x.down} down, on delayed prices.`, () => [x.lon, x.lat], { dist: 2.0 }); } }
    if (L.markets.on && MK) { let q = null; for (const x of MK.quotes) if (PIN[x.sym] && x.pct != null && !x.stale && (!q || Math.abs(x.pct) > Math.abs(q.pct))) q = x;
      if (q) add("Markets · delayed", `Biggest move: ${PIN[q.sym][2]}`, `${PIN[q.sym][2]} is ${q.pct >= 0 ? "up" : "down"} ${Math.abs(q.pct).toFixed(2)}% in its latest session, the largest swing on the map.`, () => [PIN[q.sym][0], PIN[q.sym][1]], { dist: 2.1 }); }
    if (L.net.on && S.dc) add("Internet · static map", "Where the internet lives", `${num(S.dc.n)} data centres are mapped in this one cluster, the densest on the globe (OpenStreetMap).`, () => [S.dc.lon, S.dc.lat], { dist: 1.9 });
    if (L.pop.on && S.pop) add("Population · static map", "The most crowded point on the map", `About ${(S.pop.k / 1000).toFixed(1)} million people live in towns and cities inside this half-degree cell (GeoNames).`, () => [S.pop.lon, S.pop.lat], { dist: 2.0 });
    if (L.ships.on && ships.map.size > 10) add("Shipping · live", "Ships under way", `${num(ships.map.size)} ships are moving along the great sea lanes right now; here, through the English Channel, one of the busiest (Open Waters AIS).`, () => [1, 50.6], { dist: 1.9, mark: false });
    if (L.surf.on && S.swell) add("Waves · wave model", `The biggest swell on Earth: ${S.swell.m.toFixed(1)} m`, `Waves this tall, ${Math.round(S.swell.s)} seconds apart, are running across the open ocean here. The coloured lines follow the swell on its way to the coast (NOAA).`, () => [S.swell.lon, S.swell.lat], { dist: 2.4 });
    if (L.cur.on && S.cur) add("Ocean currents · satellite altimetry", `A river in the sea: ${S.cur.sp.toFixed(1)} m/s`, `The fastest surface current mapped right now. The slow dashed lines trace the great currents and the eddies that spin off them (NOAA CoastWatch).`, () => [S.cur.lon, S.cur.lat], { dist: 2.2 });
    if (L.wind.on && S.jet) add("Jet stream · weather model", `The fastest wind on Earth: ${num(S.jet.kmh)} km/h`, `About 10 km up, where airliners cruise. The gold streaks trace the jet stream; the pale ones below are wind near the ground (NOAA GFS).`, () => [S.jet.lon, S.jet.lat], { dist: 2.6 });
    if (L.quakes.on && S.quake) add("Earthquakes · live", `Strongest in 24 hours: magnitude ${S.quake.m.toFixed(1)}`, `${S.quake.place || "Location not named"} · ${new Date(S.quake.time).toISOString().slice(11, 16)} UTC (USGS).${quakeReach(S.quake)}`, () => [S.quake.lon, S.quake.lat], { dist: 2.1 });
    if (L.events.on && S.event) add(`${S.event.kind} · active`, S.event.title, `One of the natural events NASA is tracking right now (EONET).`, () => [S.event.lon, S.event.lat], { dist: 2.1 });
    if (L.aurora.on && S.aurora && S.aurora.v >= 25) add("Aurora · live forecast", "Northern and southern lights", `${S.aurora.v}% chance of aurora overhead here in the next 30 minutes (NOAA).`, () => [S.aurora.lon, S.aurora.lat], { dist: 2.5, mark: false });
    if (L.moon.on && moon.p) { const m = moon.p, tall = W / H < 1, f = tall ? Math.min(2.9, 1.12 / (W / H)) : 1;
      // Look from the far side of the Earth, a little off the line to the Moon, so it stands clear of the Earth's edge:
      // above the Earth on a wide screen, beside a smaller Earth on a tall one (a phone has little room top and bottom).
      add("The Moon · calculated", `${m.name}, ${Math.round(m.lit * 100)}% lit`, `${num(m.km)} km away right now, and straight overhead at the ring on the far side of the Earth. Its pull raises the tides. Drawn much bigger and closer than it is, with its real face and phase.`,
        () => (tall ? [moon.p.lon + 193.5, -moon.p.lat + (SMALL ? 5 : 0)] : [moon.p.lon + 180, -moon.p.lat + 20.5 + (SMALL ? 5 : 0)]), { dist: tall ? Math.min(6, 1 + 11 / f) : 1 + 5 / f, mark: false, dur: 10 }); }
    if (L.space.on && iss.map.has("iss")) add("Space station · live", "The International Space Station", `${iss.map.get("iss").sub}, with a crew on board.`, () => { const m = iss.map.get("iss"); return m ? lonlat(moverPos(m, now())) : null; }, { dist: 2.6, mark: () => { const m = iss.map.get("iss"); return m ? moverPos(m, now()) : null; } });
    add("World Pulse · by Tenshi Systems Engineering", "That's the planet right now", (EMBED ? "Open it full screen to explore." : "Drag, pinch and tap to explore.") + " Tenshi builds live maps like this for your own data.", () => [cam.lon, 20], { dist: 3.9, dur: 11, mark: false, link: ["Talk to us →", "../index.html#ts-contact"] });
    return out;
  }
  // ?dc: fly between the largest AI campuses (by planned power), with a line about each and a link to its page
  function dcTour() {
    const out = [], fmw = (v) => (v >= 1000 ? (v / 1000).toFixed(2) + " GW" : Math.round(v) + " MW");
    const add = (k, title, text, at, o = {}) => out.push({ k, title, text, at, dist: o.dist || 2.2, dur: o.dur || 8, link: o.link, mark: o.mark === false ? null : () => { const a = at(); return a ? ll(a[0], a[1]) : null; } });
    if (!ODC) { add("ODC Matrix", "Every data center on Earth", "Loading the catalogue…", () => [cam.lon, 25], { dist: 3.4, mark: false }); return out; }
    const ai = ODC.filter((d) => d[6] && d[5]).sort((a, b) => b[5] - a[5]);
    add("ODC Matrix · live globe", `${ODC.length.toLocaleString("en-US")} data centers on Earth`, `Light blue points are data centers; the deep electric-blue ones are the ${ai.length} largest AI campuses, sized by power. The moving lights simulate internet traffic: blue along long-haul fibre routes that follow real railways and highways between internet exchanges, out to data centres and to where people live; violet along the undersea cables (mapped ones from OpenStreetMap, major systems drawn approximately from their landing points). Drag to spin, tap any point for its page.`,
      () => [-40, 30], { dist: 3.3, dur: 9, mark: false, link: ["Explore the map →", ODC_BASE + "map.html"] });
    for (const d of ai.slice(0, 8)) add(`AI campus · ${d[3] || "owner undisclosed"}`, d[2], `${fmw(d[5])} of power when finished: about as much as ${Math.round(d[5] * 1000 / 1.23 / 1000) * 1000 >= 1000 ? (Math.round(d[5] * 1000 / 1.23 / 1000) * 1000).toLocaleString("en-US") : "thousands of"} U.S. homes use on average.`,
      () => [d[0], d[1]], { dist: 1.7, link: ["Open its page →", ODC_BASE + d[4]] });
    if (S.dc) add("Where the internet lives", `${S.dc.n.toLocaleString("en-US")} data centers in one cluster`, "The densest knot of data centers on the globe.", () => [S.dc.lon, S.dc.lat], { dist: 1.9, link: ["Data centers by place →", ODC_BASE + "places.html"] });
    return out;
  }
  function showStep() {
    const s = tour.steps[tour.i], c = $("#cap"), a = $("#capLink"); tour.t = 0;
    c.querySelector(".ck").textContent = `${s.k} · ${tour.i + 1} / ${tour.steps.length}`; c.querySelector(".ct").textContent = s.title; c.querySelector(".cs").textContent = s.text;
    if (s.link) { a.hidden = false; a.textContent = s.link[0]; a.href = s.link[1]; a.target = EMBED && s.link[1].startsWith(ODC_BASE) ? "_top" : ""; } else a.hidden = true;
    c.classList.remove("in"); requestAnimationFrame(() => requestAnimationFrame(() => c.classList.add("in")));
    if (tour.i === tour.steps.length - 1) { const p = s.at(); s.at = () => p; }      // the last stop holds still
  }
  function startTour() {
    if (PLANET === "sun") { toast("The tour runs on the Earth, the Moon and Mars. Double-click the Earth to fly home."); return; }
    stopReplay(); closeMe(); select(null); hideHint();
    tour.steps = PLANET === "mars" ? marsTour() : PLANET === "moon" ? moonTour() : tourSteps(); tour.i = 0; tour.on = true;
    $("#board").hidden = true; if (narrow()) $("#panel").open = false;
    $("#cap").hidden = false; $("#tourBtn").textContent = "■ Stop"; showStep();
  }
  function stopTour() { if (!tour.on) return; tour.on = false; if (cine.on) { cine.on = false; document.body.classList.remove("cine", "cine-ui"); try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch (e) {} } $("#cap").hidden = true; $("#tourBtn").textContent = "▶ Tour"; cam.idle = 0; }
  function nextStep() { if (++tour.i < tour.steps.length) return showStep(); if (!EMBED && !cine.on) return stopTour(); tour.steps = tourSteps(); tour.i = 0; showStep(); }   // the preview loops, with fresh figures
  function updateTour(dt) {
    if (!tour.on) return;
    const s = tour.steps[tour.i]; tour.t += dt; cam.idle = -5;      // no idle drift while touring
    const a = s.at(); if (a) flyTo(a[0], a[1] - (SMALL ? 5 : 0), s.dist);
    $("#capBar").style.width = Math.min(100, tour.t / s.dur * 100).toFixed(1) + "%";
    if (tour.t >= s.dur) nextStep();
  }

  /* ---------- "Right now on Earth": a briefing written from the live data (no AI, nothing sent anywhere) ----------
     The same highlights the Tour visits, as a card on arrival: each line flies there, "Play" runs them as the Tour. */
  const brief = document.createElement("section"); brief.id = "brief"; brief.className = "glass"; brief.hidden = true;
  $("#dock").appendChild(brief);
  function showBrief(force) {
    if (PLANET !== "earth" || replay.on || tour.on || (sel && !force)) return;
    // news first: what is happening now; the permanent map facts (data centres, population) and the Moon stay in the Tour
    const RANK = [/^Earthquakes/, /· active$/, /^Air traffic/, /^Markets · delayed/, /^Waves/, /^Jet stream/, /^Aurora/, /^Space station/, /^Shipping/, /^Ocean currents/, /^Markets · trading/];
    const rank = (k) => { const i = RANK.findIndex((re) => re.test(k)); return i < 0 ? 99 : i; };
    const steps = tourSteps().filter((s) => rank(s.k) < 99).sort((a, b) => rank(a.k) - rank(b.k)).slice(0, SMALL ? 4 : 6);
    if (AI.brief) { const b = AI.brief, w = new Date(b.at).toISOString().slice(11, 16);
      steps.length = 0; for (const it of b.items) steps.push({ k: "AI briefing", title: it.title, text: it.text, at: () => [it.lon, it.lat], dist: 2.2 });
      brief.innerHTML = `<div class="mk">Right now on Earth &middot; written ${w} UTC by Claude, an AI</div><button class="cx" type="button" aria-label="Close">&times;</button>`
        + (b.lede ? `<p class="bl">${esc(b.lede)}</p>` : "")
        + `<ol>${steps.map((s, i) => `<li><button type="button" data-i="${i}"><span class="bt">${esc(s.title)}</span><span class="bs">${esc(s.text)}</span></button></li>`).join("")}</ol>`
        + `<div class="ba"><button type="button" class="bp">&#9654; Play the tour</button><span>Written every hour from the live feeds; tap a line to fly there.</span></div>`; }
    else {
    if (!steps.length) return;
    brief.innerHTML = `<div class="mk">Right now on Earth &middot; ${new Date().toISOString().slice(11, 16)} UTC</div><button class="cx" type="button" aria-label="Close">&times;</button>`
      + `<ol>${steps.map((s, i) => `<li><button type="button" data-i="${i}"><span class="bk">${esc(s.k)}</span><span class="bt">${esc(s.title)}</span><span class="bs">${esc(s.text)}</span></button></li>`).join("")}</ol>`
      + `<div class="ba"><button type="button" class="bp">&#9654; Play the briefing</button><span>Written from the live data on the globe, updated as it changes.</span></div>`; }
    brief.querySelector(".cx").onclick = hideBrief;
    brief.querySelector(".bp").onclick = () => { hideBrief(); startTour(); };
    for (const b of brief.querySelectorAll("li button")) b.onclick = () => { const s = steps[+b.dataset.i], a = s.at(); hideBrief(); if (a) { select(null); flyTo(a[0], a[1] - (SMALL ? 5 : 0), s.dist); cam.idle = -45; } };
    brief.hidden = false; if (narrow()) $("#panel").open = false;
  }
  function hideBrief() { brief.hidden = true; try { sessionStorage.setItem("wp-brief", "1"); } catch (e) {} }
  if (!EMBED && !QS.get("sel") && !QS.get("at")) setTimeout(() => { let seen = null; try { seen = sessionStorage.getItem("wp-brief"); } catch (e) {} if (!seen) showBrief(); }, 9000);
  if ($("#acts")) { const b = document.createElement("button"); b.type = "button"; b.id = "nowBtn"; b.innerHTML = "&#9673; Right now"; b.onclick = () => (brief.hidden ? showBrief(true) : hideBrief()); $("#tourBtn").after(b); }

  /* ---------- cinema: no panels, the briefing on a loop, full screen if the browser allows ---------- */
  const cine = { on: false };
  const cineX = document.createElement("button"); cineX.id = "cineX"; cineX.type = "button"; cineX.textContent = "Exit cinema (Esc)"; document.body.appendChild(cineX);
  let cineMoveT = 0;
  function startCine() {
    if (cine.on) return; cine.on = true; hideBrief(); closeSeek(); select(null); stopFollow();
    document.body.classList.add("cine");
    try { if (document.documentElement.requestFullscreen && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {}); } catch (e) {}
    startTour();
  }
  function stopCine() {
    if (!cine.on) return; cine.on = false; document.body.classList.remove("cine", "cine-ui"); stopTour();
    try { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {}); } catch (e) {}
  }
  cineX.onclick = stopCine;
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && cine.on) stopCine(); });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && cine.on) stopCine(); });
  addEventListener("pointermove", () => { if (!cine.on) return; document.body.classList.add("cine-ui"); clearTimeout(cineMoveT); cineMoveT = setTimeout(() => document.body.classList.remove("cine-ui"), 2200); });
  if ($("#acts") && !EMBED) { const b = document.createElement("button"); b.type = "button"; b.id = "cineBtn"; b.innerHTML = "&#9707; Cinema"; b.onclick = startCine; $("#acts").appendChild(b); }

  /* ---------- follow: the camera stays with a plane, ship, satellite or the space station ---------- */
  const follow = { o: null, dist: 1.6 };
  const followBar = document.createElement("div"); followBar.id = "followBar"; followBar.className = "glass"; followBar.hidden = true; document.body.appendChild(followBar);
  const canFollow = (o) => o && o.pos && ["planes", "ships", "space", "sats", "rail"].includes(o.layer);
  // a ship's ETA (AIS "MM-DD hh:mm" in UTC, no year) as a countdown
  function etaLeft(e) {
    const m = /^(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(e || ""); if (!m || +m[1] < 1 || +m[1] > 12) return "";
    const now0 = new Date(); let t = Date.UTC(now0.getUTCFullYear(), m[1] - 1, +m[2], +m[3], +m[4]);
    if (t - now0 > 183 * 864e5) t = Date.UTC(now0.getUTCFullYear() - 1, m[1] - 1, +m[2], +m[3], +m[4]); else if (now0 - t > 183 * 864e5) t = Date.UTC(now0.getUTCFullYear() + 1, m[1] - 1, +m[2], +m[3], +m[4]);
    const d = (t - now0) / 60000; if (d < -30) return "past its expected arrival"; if (d < 1) return "arriving now";
    const h = Math.floor(d / 60), dd = Math.floor(h / 24); return "due in " + (dd ? `${dd} d ${h % 24} h` : h ? `${h} h ${Math.round(d % 60)} min` : `${Math.round(d)} min`);
  }
  function followText() {
    const o = follow.o; if (!o) return "";
    let extra = o.sub || ""; if (o.layer === "ships" && o.info && o.info.dest) { const left = etaLeft(o.info.eta); extra = `heading for ${o.info.dest}${left ? ", " + left : ""}`; }
    if (o.layer === "planes" || o.layer === "space") { const set = o.layer === "planes" ? planes : iss, m = set.map.get(o.key); if (m) extra = m.sub; }
    return `<span>Following <b>${esc(o.title)}</b>${extra ? ` &middot; ${esc(extra)}` : ""}</span>`;
  }
  function startFollow(o) {
    if (!canFollow(o)) return; stopTour(); hideBrief(); follow.o = o; follow.dist = o.layer === "sats" || o.layer === "space" ? Math.max(cam.dist, 2.2) : Math.min(cam.dist, 1.7);
    followBar.hidden = false; renderFollow(); toast(`Following ${o.title}. Drag the globe to stop.`);
  }
  function renderFollow() { if (!follow.o) return; followBar.innerHTML = followText() + `<button type="button">Stop following</button>`; followBar.querySelector("button").onclick = stopFollow; }
  function stopFollow() { if (!follow.o) return; follow.o = null; followBar.hidden = true; cam.idle = 0; if (sel) refreshFollowBtn(); }
  function updateFollow() {
    if (!follow.o) return; const p = follow.o.pos(now()); if (!p) return stopFollow();
    const [lon, lat] = toLL(p); cam.tLon = cam.lon + wrapLon(lon - cam.lon); cam.tLat = Math.max(-78, Math.min(78, lat - (SMALL ? 3 : 0))); cam.idle = -5;
    if (frame % 90 === 0) renderFollow();
  }
  function refreshFollowBtn() { const b = tip.querySelector(".ic-fo"); if (b) b.textContent = follow.o && sel && follow.o.title === sel.title ? "Stop following" : "◎ Follow it"; }

  /* ---------- live figures for the page around the globe (the homepage terminal prints them) ---------- */
  window._wpLive = () => {
    const t = now(), out = { at: new Date().toISOString(), fps: Math.round(FPS), q: Math.round(Q * 100) / 100 };
    out.cam = { lat: cam.lat, lon: wrapLon(cam.lon), km: Math.round((cam.dist - 1) * 6371) };
    out.planes = { n: planes.map.size, snapAt: snapAt || null, live: now() - liveAt < 40 };
    if (planes.map.size > 30) { const n = new Array(HUBS.length).fill(0); for (const m of planes.map.values()) { const p = norm(moverPos(m, t)); for (let i = 0; i < HUBV.length; i++) if (dot(p, HUBV[i]) > 0.99736) n[i]++; }
      const i = n.indexOf(Math.max(...n)); out.busiest = { name: HUBS[i][2], n: n[i] }; }
    out.ships = ships.map.size; out.trains = trains.map.size; out.sats = SATS.length;
    const im = iss.map.get("iss"); if (im) { const p = moverPos(im, t), [lon, lat] = lonlat(p); let near = null, nd = 1e9; for (const h of HUBS) { const d = kmTo(p, ll(h[1], h[0])); if (d < nd) { nd = d; near = h[2]; } }
      out.iss = { lat, lon, km: Math.round(im.alt * 6371), kmh: (/([\d,]+) km\/h/.exec(im.sub || "") || [])[1] || "27,600", near, nearKm: Math.round(nd) }; }
    out.quakes = S.quakes || 0; if (S.quake) out.quake = { m: S.quake.m, place: S.quake.place, time: S.quake.time, depth: Math.round(S.quake.depth || 0), lat: S.quake.lat, lon: S.quake.lon };
    if (S.eventKinds) out.events = S.eventKinds; if (S.event) out.event = S.event.title;
    if (S.jet) out.jet = S.jet; if (S.swell) out.swell = { m: S.swell.m, s: S.swell.s, lat: S.swell.lat, lon: S.swell.lon }; if (S.aurora) out.aurora = S.aurora.v; if (S.rain != null) out.rain = S.rain;
    if (S.cur) out.current = { sp: S.cur.sp };
    if (STOCKS) out.exchanges = { open: STOCKS.exchanges.filter((x) => x.open).length, all: STOCKS.exchanges.length };
    if (MK) { let q = null; for (const x of MK.quotes) if (PIN[x.sym] && x.pct != null && !x.stale && (!q || Math.abs(x.pct) > Math.abs(q.pct))) q = x; if (q) out.move = { name: PIN[q.sym][2], pct: q.pct }; }
    if (world) { out.cables = (world.cables || []).length; out.dcs = (world.dcs || []).length; out.bases = (world.bases || []).length; out.airports = (world.airports || []).length;
      if (world.power) { out.plants = world.power.length; out.gw = Math.round(world.power.reduce((a, x) => a + x[2], 0) / 1000); } }
    { const [sl, sd] = lonlat(SUN); out.sun = { lat: sd, lon: sl }; }
    { const d = marsDirFromEarth(), [ml, md] = lonlat(d), n = marsNow(Date.now()); out.mars = { lat: md, lon: ml, km: Math.round(n.km) }; }
    out.layers = LAYERS.filter((l) => l.on).length; out.layersAll = LAYERS.length;
    return out;
  };

  /* ---------- more live layers, fetched on the server (tools/server/globe_extra.py -> /data/live/) ----------
     Space debris (CelesTrak: the Fengyun-1C, Cosmos 2251, Iridium 33 and Cosmos 1408 clouds) moving on its orbits in
     grey; wildfire hotspots (NASA FIRMS, once its key is on the server) flickering; weather balloons (SondeHub) lifted
     to their height; ocean buoys (NOAA NDBC) coloured by water temperature; radiation sensors (Safecast) coloured by
     dose; and asteroids passing Earth (NASA JPL): real miss distances, times and speeds, the direction illustrative.
     Each point can be clicked; space objects through SPACE_PICKS (they hang off the surface). */
  const DEBRIS = [], SPACE_PICKS = []; let EXTRA = null, NEOS = [];
  const kmUp = (p) => Math.round((Math.hypot(p[0], p[1], p[2]) - 1) * 6371).toLocaleString("en-US");
  function loadDebris() {
    getJson("/data/live/debris.json?_=" + Math.floor(Date.now() / 3600000)).then((j) => {
      const a = []; DEBRIS.length = 0;
      for (const [name, rev, e, inc, raan, argp, M, epoch] of j.sats) {
        const age = T0 - epoch / 1000; if (age > 30 * 86400 || e > 0.8 || !(rev > 0)) continue;
        const n = rev * 2 * Math.PI / 86400, sma = Math.cbrt(398600.4418 / (n * n)) / 6371, i = inc * DEG, k = 1.5 * 1.08263e-3 / (sma * (1 - e * e)) ** 2 * n;
        const el = [sma, e, i, raan * DEG - k * Math.cos(i) * age, argp * DEG + k * (2.5 * Math.cos(i) ** 2 - 0.5) * age, (M * DEG + n * age) % (2 * Math.PI), n, rnd()];
        DEBRIS.push({ el, name }); a.push(el[0], el[1], el[2], el[3], el[4], el[5], el[6], el[7], 0);
      }
      M.debris = mesh(P_SAT, [["aEl1", 4], ["aEl2", 4], ["aLag", 1]], a, gl.POINTS);
      L.debris.count(DEBRIS.length); L.debris.status("live", "pieces of four great debris clouds on their real orbits · CelesTrak");
    }).catch(() => L.debris.status("off", "waiting for the server's first debris download"));
  }
  const RADC = (u) => u < 0.1 ? [0.35, 1, 0.45] : u < 0.2 ? [0.75, 1, 0.3] : u < 0.4 ? [1, 0.85, 0.25] : u < 1 ? [1, 0.5, 0.2] : [1, 0.2, 0.25];
  const neoSize = (H) => { if (H == null) return ""; const km = 1329 / Math.sqrt(0.14) * Math.pow(10, -H / 5), m = km * 1000; return m < 1000 ? `about ${Math.round(m / 5) * 5} m wide` : `about ${(km).toFixed(1)} km wide`; };
  function neoDir(name) { let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0; const a = (h % 3600) / 3600 * 6.2832, b = ((h >> 12) % 1000) / 1000 * 1.2 - 0.6; return [norm([Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b)]), norm([-Math.sin(a), 0.3, Math.cos(a)])]; }
  // lunar distances -> drawing units, squeezed so even the far ones stay in view (0.1 lunar distances: 1.9 Earth-radii out; 1: 3; 5: 5; 19: 8.4)
  const ldR = (ld) => 1.4 + 1.6 * Math.sqrt(Math.max(ld, 0.01));
  function neoPos(o, ms) { const ld = o.au * 389.17, h = (ms - o.t) / 1000 * o.v / 384400, rr = ldR(Math.hypot(ld, h)), dir = norm([o.d[0] * ld + o.u[0] * h, o.d[1] * ld + o.u[1] * h, o.d[2] * ld + o.u[2] * h]); return [dir[0] * rr, dir[1] * rr, dir[2] * rr]; }
  function loadExtra() {
    getJson("/data/live/extra.json?_=" + Math.floor(Date.now() / 600000)).then((j) => {
      EXTRA = j; dropPicks("extra");
      // wildfire hotspots
      if (j.fires && j.fires.length) { const a = []; for (const [lon, lat, frp] of j.fires) { const p = ll(lon, lat), q = Math.min(1, Math.log10(1 + frp) / 3), c = mix3([1, 0.75, 0.25], [1, 0.25, 0.1], q); a.push(p[0], p[1], p[2], c[0], c[1], c[2], 0.55 + q * 0.45, 1.0 + q * 2.2, rnd()); }
        for (const f of j.fires) picks.push({ p: ll(f[0], f[1]), layer: "fires", live: "extra", fire: f, kind: `Wildfire hotspot \u00b7 ${fireSize(f[2])}`, title: "Fire seen from space", sub: `${f[2]} MW of heat \u00b7 NASA FIRMS` });
        buildFireMarks(j.fires); FIRE_A = a; FIRE_T = j.fires.map(fireTime);
        dyn("fires").set(a); L.fires.count(j.fires.length); L.fires.status("live", "fire hotspots seen from space today and yesterday · NASA FIRMS (VIIRS on NOAA-21), the brightest 15,000"); }
      else L.fires.status("off", j.status && j.status.fires === "no key" ? "switches on once a free NASA FIRMS key is added to the server" : "no hotspots in the latest download");
      // weather balloons, lifted to their height (drawn six times higher than true so they read; alt is in metres)
      { const a = [], ln = [], now0 = Date.now(); let n = 0;
        for (const [lon, lat, alt, climb, type, serial, seen] of j.balloons || []) { const age = (now0 - seen) / 60000; if (age > 360) continue; n++;
          const up = Math.max(0, alt) / 1000 / 6371 * 6, p = ll(lon, lat, 1 + up), g = ll(lon, lat), live = age < 30, c = live ? [0.95, 0.97, 1] : [0.6, 0.7, 0.85];
          a.push(p[0], p[1], p[2], c[0], c[1], c[2], live ? 1 : 0.55, live ? 2.6 : 1.8, rnd()); ln.push(...g, 0.7, 0.85, 1, 0.12, 0, ...p, 0.9, 0.95, 1, 0.5, 1);
          picks.push({ p: g, layer: "balloons", live: "extra", kind: "Weather balloon · " + (type || "radiosonde"), title: serial || "Radiosonde", sub: `${(alt / 1000).toFixed(1)} km up · ${climb > 0.5 ? `climbing ${climb} m/s` : climb < -0.5 ? `falling ${-climb} m/s, after bursting` : "drifting"} · last heard ${Math.round(age)} min ago · SondeHub` }); }
        dyn("balloons").set(a); if (M.balloonLines) M.balloonLines.set(ln); else M.balloonLines = mesh(P_LINE, LINE, ln, gl.LINES, true);
        L.balloons.count(n); L.balloons.status("live", "radiosondes in the air or heard in the last 6 hours · SondeHub"); }
      // ocean buoys, coloured by water temperature
      { const a = []; for (const [lon, lat, st, wv, wt, ws, dp] of j.buoys || []) { const p = ll(lon, lat), c = wt != null ? tcol(wt) : [0.4, 0.85, 1];
          a.push(p[0], p[1], p[2], c[0], c[1], c[2], 0.95, 2.6, rnd());
          picks.push({ p, layer: "buoys", live: "extra", kind: "Ocean buoy · NOAA NDBC", title: "Station " + st, sub: [wv != null ? `waves ${wv} m${dp ? ` every ${dp} s` : ""}` : "", wt != null ? `water ${wt}°C` : "", ws != null ? `wind ${Math.round(ws * 3.6)} km/h` : ""].filter(Boolean).join(" · ") }); }
        dyn("buoys").set(a); L.buoys.count((j.buoys || []).length); L.buoys.status("live", "the latest reading from each buoy, coloured by water temperature · NOAA"); }
      // radiation sensors
      { const a = []; for (const [lon, lat, u, place, cc] of j.radiation || []) { const p = ll(lon, lat), c = RADC(u); a.push(p[0], p[1], p[2], c[0], c[1], c[2], 1, 2.8, rnd());
          picks.push({ p, layer: "rad", live: "extra", kind: "Radiation · Safecast sensor", title: [place, cc].filter(Boolean).join(", ") || "Safecast sensor", sub: `${u.toFixed(2)} µSv/h${u < 0.25 ? ", within normal background (about 0.05 to 0.25)" : u < 1 ? ", above usual background" : ", well above background"}` }); }
        dyn("rad").set(a); L.rad.count((j.radiation || []).length); L.rad.status("live", "fixed sensors read in the last 30 days, coloured by dose · Safecast (CC0)"); }
      // asteroids passing Earth
      { NEOS = (j.asteroids || []).filter((r) => Math.abs(Date.now() - r[1]) < 7 * 864e5).map(([name, t, au, v, H]) => { const [d, u0] = neoDir(name), u = norm([u0[0] - d[0] * dot(u0, d), u0[1] - d[1] * dot(u0, d), u0[2] - d[2] * dot(u0, d)]); return { name, t, au, v, H, d, u }; });
        const ln = []; for (const o of NEOS) { let prev = null, dd = 0; for (let k = -40; k <= 40; k++) { const p = neoPos(o, o.t + k * 3 * 3600000); if (prev) { ln.push(...prev, 1, 0.8, 0.5, 0.32, dd); dd += 0.05; ln.push(...p, 1, 0.8, 0.5, 0.32, dd); } prev = p; } }
        if (M.neoLines) M.neoLines.set(ln); else M.neoLines = mesh(P_LINE, LINE, ln, gl.LINES, true);
        SPACE_PICKS.length = 0; for (const o of NEOS) SPACE_PICKS.push({ layer: "neo", sat: true, kind: "Asteroid · passing Earth", title: o.name, get sub() { const ld = o.au * 389.17, past = Date.now() > o.t; return `${past ? "passed" : "passes"} ${ld.toFixed(1)} lunar distances away (${(o.au * 149.6).toFixed(1)} million km) on ${new Date(o.t).toUTCString().slice(5, 22)} UTC · ${o.v.toFixed(1)} km/s${o.H != null ? " · " + neoSize(o.H) : ""} · NASA JPL; its direction here is illustrative`; }, pos: () => neoPos(o, Date.now()) });
        L.neo.count(NEOS.length); L.neo.status("live", "close approaches this week: real distances, times and speeds, direction illustrative · NASA JPL"); }
    }).catch(() => { for (const id of ["fires", "balloons", "buoys", "rad", "neo"]) L[id].status("off", "waiting for the server's first download"); });
  }
  function drawMore(t, live) {
    if (L.debris.on && M.debris) { const u = use(P_SAT, t), rt = live ? Date.now() : replayTime(); if (!live) gl.uniform1f(u.uNow, t + (rt - Date.now()) / 1000); gl.uniform1f(u.uGmst, gmst(rt)); gl.uniform4f(u.uTint, 0.9, 0.9, 0.98, 1); gl.uniform1f(u.uSz, 1.9); gl.bindVertexArray(M.debris.vao); gl.drawArrays(gl.POINTS, 0, M.debris.count); }
    if (!live) { if (L.fires.on && FIRE_T) { { const T = replayTime(); if (Math.abs(T - FIRE_AT) > 120000) { FIRE_AT = T; fireReplay(T); } } if (M.firesRp) drawPoints(M.firesRp, t, { lift: 0.0015, twinkle: 0.5 }); } return; }
    if (L.fires.on && M.fires) drawPoints(M.fires, t, { lift: 0.0015, twinkle: 0.9 });
    if (L.balloons.on && M.balloons) { drawLines(M.balloonLines, t, { lift: 0 }); drawPoints(M.balloons, t, { twinkle: 0.2 }); }
    if (L.buoys.on && M.buoys) drawPoints(M.buoys, t, { lift: 0.0015, twinkle: 0.35, wave: 0 });
    if (L.rad.on && M.rad) drawPoints(M.rad, t, { lift: 0.002, twinkle: 0.5 });
    if (L.neo.on && NEOS.length) { drawLines(M.neoLines, t, { lift: 0, pulse: 0.8, freq: 3, speed: 0.2, hot: [1, 0.95, 0.8] }); const a = [], now0 = Date.now(); for (const o of NEOS) { const p = neoPos(o, now0); a.push(p[0], p[1], p[2], 1, 0.88, 0.6, 1, 4.6, 0.5); } dyn("neos").set(a); drawPoints(M.neos, t, { twinkle: 0.1 }); }
  }

  /* ---------- wildfires, explained: flame markers on the biggest clusters, and a card for every hotspot ----------
     Hotspots are grouped on a 1.5-degree grid; the twelve hottest groups get a flame marker and a label. Every hotspot
     and marker opens a card: a real fire photo (savanna or forest, chosen by region), where it is (NASA's name for a
     tracked fire nearby, else the nearest airport's town), when it was seen and whether by day or night, how intense,
     how many hotspots burn around it, and what usually causes fires there at this time of year (worded as typical,
     never as certain: the satellite sees heat, not the cause), with a link to NASA's own fire map at that spot. */
  const FIRE_POOL = { savanna: ["Route Bimbila-Yendi, Ghana.JPG", "Gambian bushfire.jpg", "Fire hawks.jpg", "Burning grass kazi.jpg", "Sheyenne National Grasslands Prescribed Fire 10-21-23 (53922439102).jpg"],
    forest: ["Pioneer Fire - Night - Flames fury burn trees.jpg", "Huge fire flames from forest fire.jpg", "Flames of fire in forest.jpg", "Creeping Flames through the Ponderosa Forest (54210807661).jpg", "Glacier National Park fires at night (110e3004-fa48-4385-898e-e055aeca1251).jpg", "Task Force Utah on Autumn Lane fire night shift.jpg", "Border 2 Fire on mountainside at night 8-03-2026.jpg"] };
  const inBox = (lon, lat, b) => lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];
  // [box west, south, east, north], months (1-12), savanna?, what is usually happening
  const FIRE_CONTEXT = [
    [[46, 23, 52, 31.5], null, false, "This spot sits in one of the world's big oil fields. Satellites see gas flares at oil and gas wells as hot spots too, so this may be a flare rather than a wildfire."],
    [[5, 4, 8, 6.5], null, false, "This is the Niger Delta, crowded with oil wells. Many hot spots here are gas flares rather than wildfires."],
    [[70, 58, 80, 64], null, false, "West Siberia's oil and gas fields lie here; steady hot spots are often gas flares."],
    [[-104, 31, -101, 33], null, false, "The Permian Basin, a major US oil field: steady hot spots here are often gas flares rather than wildfires."],
    [[73, 28, 78, 32.5], [10, 11], false, "October and November are stubble-burning season in Punjab and Haryana: farmers burn rice straw after the harvest to clear fields for wheat. The smoke drifts over Delhi."],
    [[-18, 4, 40, 17], [11, 12, 1, 2, 3], true, "It is the dry season in the Sahel and the savannas south of it. Most fires here now are lit on purpose: farmers clearing fields and stubble, herders renewing grazing, hunters driving game. The grass burns fast and grows back with the rains."],
    [[10, -20, 42, -4], [5, 6, 7, 8, 9, 10], true, "It is the dry season in the southern African savannas. Most fires here are lit to clear farmland and renew grazing, with some wildfires; the grass recovers with the rains."],
    [[-75, -20, -40, 5], [7, 8, 9, 10, 11], false, "It is the dry season in the Amazon and the Brazilian savanna. Many fires are set to clear forest or renew pasture, and some escape into the forest."],
    [[95, 10, 110, 25], [1, 2, 3, 4], false, "It is burning season in mainland Southeast Asia: farmers burn rice stubble and hill fields before planting, and the smoke builds into a regional haze."],
    [[120, -20, 150, -11], [5, 6, 7, 8, 9, 10, 11], true, "Northern Australia's tropical savanna burns every dry season. Much of it is planned burning early in the season, often by Aboriginal rangers, to stop fiercer fires later."],
    [[113, -39, 154, -25], [11, 12, 1, 2], false, "It is summer bushfire season in southern Australia: hot, dry, windy days can turn a spark into a fast-moving fire."],
    [[-125, 32, -114, 49], [6, 7, 8, 9, 10, 11], false, "It is fire season in the western United States: dry forests and brush burn, often driven by wind."],
    [[-10, 35, 30, 45], [6, 7, 8, 9], false, "It is summer fire season around the Mediterranean, when dry scrub and pine forest burn easily."],
    [[-170, 48, -50, 72], [5, 6, 7, 8, 9], false, "It is summer in the northern forests of Canada and Alaska, where lightning starts many fires deep in the boreal forest."],
    [[60, 48, 180, 72], [4, 5, 6, 7, 8, 9], false, "It is fire season in the Siberian forest and steppe, where farm burning and lightning both start fires."]];
  function fireContext(lon, lat, month) {
    for (const [b, months, sav, text] of FIRE_CONTEXT) if (inBox(lon, lat, b) && (!months || months.includes(month))) return { text, savanna: sav, flare: !months };
    const sav = Math.abs(lat) < 20; return { text: "A fire seen from orbit. It may be a wildfire, a planned burn, farmland or stubble being cleared, or an industrial heat source: the satellite sees the heat, not the cause.", savanna: sav };
  }
  const fireSize = (frp) => frp < 5 ? "small" : frp < 20 ? "moderate" : frp < 100 ? "large" : "very intense";
  let AIRPORTS = null;
  function placeNear(p) {
    const ev = picks.filter((x) => x.layer === "events" && /fire/i.test(x.kind)).map((x) => ({ x, d: kmTo(p, x.p) })).sort((a, b) => a.d - b.d)[0];
    if (ev && ev.d < 80) return { name: ev.x.title, tracked: true };
    if (!AIRPORTS) AIRPORTS = picks.filter((x) => x.layer === "routes");
    let best = null, bd = 1e9; for (const a of AIRPORTS) { const d = kmTo(p, a.p); if (d < bd) { bd = d; best = a; } }
    if (!best) return null; const town = (best.sub || best.title).split(",")[0].trim(), cc = ((best.sub || "").split(",")[1] || "").trim();
    const [lo1, la1] = toLL(best.p), [lo2, la2] = toLL(p), y = Math.sin((lo2 - lo1) * DEG) * Math.cos(la2 * DEG), x = Math.cos(la1 * DEG) * Math.sin(la2 * DEG) - Math.sin(la1 * DEG) * Math.cos(la2 * DEG) * Math.cos((lo2 - lo1) * DEG);
    const dir = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((Math.atan2(y, x) / DEG + 360) % 360) / 45) % 8], km = Math.round(bd / (bd > 100 ? 10 : 1)) * (bd > 100 ? 10 : 1);
    return { town, name: bd < 15 ? `near ${town}${cc ? ", " + cc : ""}` : `${km.toLocaleString("en-US")} km ${dir} of ${town}${cc ? ", " + cc : ""}`, km: bd };
  }
  /* In the 24-hour replay the fires light up when the satellite saw them: each one flashes white-hot as it appears, then
     settles to its colour; only the fires seen in the 24 hours before the replay's moment are drawn. NOAA-21 crosses each
     place around 1:30 in the afternoon and again around 1:30 at night, so the fires arrive in bands that follow its orbit. */
  let FIRE_A = null, FIRE_T = null, FIRE_N = 0, FIRE_AT = 0;          // FIRE_AT: the replay moment last drawn (redrawn every 2 minutes of replay time)
  const fireTime = (f) => { if (!f[3]) return NaN; const [y, m, d] = String(f[3]).split("-").map(Number), hm = String(f[4]).padStart(4, "0"); return Date.UTC(y, m - 1, d, +hm.slice(0, 2), +hm.slice(2)); };
  function fireReplay(T) {
    const out = [], A = FIRE_A; let n = 0;
    for (let i = 0; i < FIRE_T.length; i++) { const ft = FIRE_T[i], age = T - ft; if (!(age >= 0 && age < 86400000)) continue; n++;
      const k = i * 9, fresh = Math.max(0, 1 - age / 5400000);                  // the first hour and a half: a white-hot flash, fading
      out.push(A[k], A[k + 1], A[k + 2], A[k + 3] + (1 - A[k + 3]) * fresh, A[k + 4] + (1 - A[k + 4]) * fresh * 0.9, A[k + 5] + (1 - A[k + 5]) * fresh * 0.7, Math.min(1, A[k + 6] + fresh * 0.5), A[k + 7] * (1 + fresh * 1.6), A[k + 8]); }
    dyn("firesRp").set(out); FIRE_N = n;
  }
  // The biggest fire clusters, as data only (no labels on the globe since 2026-12-12): the AI guide reads them.
  const FIREMK = [];
  function buildFireMarks(list) {
    FIREMK.length = 0;
    const g = new Map();
    for (const f of list) { const k = Math.floor(f[1] / 1.5) + "," + Math.floor(f[0] / 1.5), c = g.get(k) || g.set(k, { n: 0, sum: 0, max: 0, lon: 0, lat: 0, w: 0, top: null }).get(k), w = f[2] + 1;
      c.n++; c.sum += f[2]; c.lon += f[0] * w; c.lat += f[1] * w; c.w += w; if (f[2] > c.max) { c.max = f[2]; c.top = f; } }
    // the hottest groups, at least 450 km apart so the labels don't pile up where a whole region is burning
    const top = []; for (const c of [...g.values()].filter((c) => c.n >= 8).sort((a, b) => b.sum - a.sum)) { c.p = ll(c.lon / c.w, c.lat / c.w);
      if (!top.some((t) => kmTo(t.p, c.p) < 450)) top.push(c); if (top.length >= 12) break; }
    for (const c of top) { const lon = c.lon / c.w, lat = c.lat / c.w, p = c.p, near = placeNear(p), flare = fireContext(lon, lat, new Date().getUTCMonth() + 1).flare, size = flare ? "Likely gas flares" : c.sum > 3000 ? "Major fire" : c.sum > 800 ? "Large fire" : "Fire";
      const o = { layer: "fires", fire: c.top, cluster: c, p, kind: `${size} · ${c.n.toLocaleString("en-US")} hotspots`, title: near ? (near.tracked ? near.name : (flare ? "Hot spots " : "Fires ") + near.name) : "Fire cluster", sub: `${Math.round(c.sum).toLocaleString("en-US")} MW of heat seen from orbit · NASA FIRMS` };
      FIREMK.push({ o, p }); }
  }
  async function fireInfo(o) {
    const f = o.fire || [0, 0, 0], p = o.p, [lon, lat] = toLL(p), month = new Date().getUTCMonth() + 1, ctx = fireContext(lon, lat, month);
    const pool = FIRE_POOL[ctx.savanna ? "savanna" : "forest"], file = pool[hashStr(o.title + lon.toFixed(2) + lat.toFixed(2)) % pool.length], c = ctx.flare ? null : await commons(file);
    const facts = [], near = o.cluster ? null : placeNear(p);
    if (near) facts.push(["Where", near.name]);
    if (f[3]) facts.push(["Seen", `${f[3]} at ${String(f[4]).padStart(4, "0").replace(/(\d\d)(\d\d)/, "$1:$2")} UTC, ${f[5] === "N" ? "at night" : "by day"}`]);
    facts.push(["Heat", `${(o.cluster ? o.cluster.max : f[2]).toLocaleString("en-US")} MW at its hottest point: ${fireSize(o.cluster ? o.cluster.max : f[2])}`]);
    let n = 0, sum = 0; if (EXTRA && EXTRA.fires) for (const g of EXTRA.fires) { if (Math.abs(g[1] - lat) > 0.6 || kmTo(p, ll(g[0], g[1])) > 50) continue; n++; sum += g[2]; }
    facts.push(["Around it", `${n.toLocaleString("en-US")} hotspot${n === 1 ? "" : "s"} within 50 km${n > 40 ? ": a big fire front, or many fields burning at once" : n > 8 ? ": several fires close together" : ""}`]);
    const text = `${ctx.text} The heat figure is fire radiative power, the energy the fire gives off as measured from orbit; a typical grass fire gives a few to a few dozen megawatts, a raging forest fire hundreds.`;
    return { photo: c ? { img: c.img, link: c.link, credit: `A typical ${ctx.savanna ? "grass and savanna fire" : "forest fire"}, not this one. Photo: ${c.by || "Wikimedia Commons"}${c.lic ? ", " + c.lic : ""}`, site: "Wikimedia Commons" } : null,
      wiki: { text, title: "What is going on", url: null }, facts, links: [["See it on NASA's fire map", `https://firms.modaps.eosdis.nasa.gov/map/#d:24hrs;@${lon.toFixed(3)},${lat.toFixed(3)},9.0z`]] };
  }

  /* ---------- the AI guide: Ask the Globe, "Explain this" on cards, and the hourly AI briefing ----------
     Claude answers on the server (tools/server/ai_service.py, /api/ai/*); the key never reaches the browser. The globe
     asks /api/ai/status once and shows none of this while the guide is switched off. A question goes with a short
     summary of what the globe shows right now (the view, the layers, the nearest things, the highlights), so the answer
     is about this moment; the answer can move the camera (go) and open a card (open). */
  const AI = { on: false, brief: null };
  if (!EMBED) fetch("/api/ai/status", { cache: "no-store" }).then((r) => r.ok ? r.json() : null).then((j) => { if (j && j.on) aiOn(); }).catch(() => {});
  const askBox = document.createElement("section"); askBox.id = "ask"; askBox.className = "glass"; askBox.hidden = true;
  askBox.innerHTML = `<div class="mk">&#10022; Ask the Globe &middot; AI guide</div><button class="cx" type="button" aria-label="Close">&times;</button>`
    + `<form class="af"><input type="text" maxlength="300" placeholder="What's happening in Africa? Where is the ISS? Fly me to a volcano&hellip;" aria-label="Ask the globe a question" autocomplete="off"><button type="submit">Ask</button></form>`
    + `<div class="aa" aria-live="polite"></div><div class="an">Answers by Claude, an AI, from the live data on the globe. It can be wrong.</div>`;
  $("#dock").appendChild(askBox);
  function aiOn() {
    AI.on = true;
    const b = document.createElement("button"); b.id = "askBtn"; b.type = "button"; b.innerHTML = "&#10022; Ask the globe";
    b.onclick = () => (askBox.hidden ? openAsk() : (askBox.hidden = true)); $("#acts").insertBefore(b, $("#acts").firstChild);
    loadBrief(); setInterval(loadBrief, 15 * 60000);
  }
  function loadBrief() {
    getJson("/data/live/ai-brief.json?_=" + Math.floor(Date.now() / 600000)).then((j) => { if (j && j.items && j.items.length && Date.now() - Date.parse(j.at) < 3 * 3600000) { AI.brief = j; startTicker(j); } }).catch(() => {});
  }
  /* The ticker: one AI headline at a time along the bottom, with the planet's mood this hour (a word and a coloured
     dot from calm teal to fierce red). Click a headline to fly there. window._wpMood lets other parts (the music)
     follow the mood. */
  const tkr = document.createElement("button"); tkr.id = "tick"; tkr.type = "button"; tkr.className = "glass"; tkr.hidden = true;
  tkr.innerHTML = `<span class="md"><i></i><b></b></span><span class="tt"></span>`;
  $("#dock").appendChild(tkr);
  let tickI = 0, tickT = 0;
  function startTicker(j) {
    const list = (j.ticker || []).filter((x) => x && x.text);
    if (j.mood) { const lv = j.mood.level, hue = 170 - lv * 1.7; tkr.querySelector(".md i").style.background = `hsl(${hue},90%,58%)`; tkr.querySelector(".md i").style.boxShadow = `0 0 8px hsl(${hue},90%,58%)`; tkr.querySelector(".md b").textContent = j.mood.word || ""; tkr.querySelector(".md").title = `Planet mood this hour: ${j.mood.word} (${lv}/100). ${j.mood.why || ""}`; window._wpMood = j.mood; }
    tkr.querySelector(".md").hidden = !j.mood;
    if (!list.length && !j.mood) return;
    clearInterval(tickT); tickI = 0;
    const show = () => { const it = list[tickI++ % Math.max(1, list.length)], tt = tkr.querySelector(".tt");
      tt.classList.remove("in"); setTimeout(() => { tt.textContent = it ? it.text : (j.mood && j.mood.why) || ""; tkr._it = it; tt.classList.add("in"); }, 350); };
    show(); if (list.length > 1) tickT = setInterval(show, 9000);
    tkr.hidden = EMBED;
  }
  tkr.onclick = () => { const it = tkr._it; if (it && PLANET === "earth") { select(null); stopTour(); flyTo(it.lon, it.lat - (SMALL ? 5 : 0), 1.9); cam.idle = -45; } };
  function openAsk() { hideBrief(); stopTour(); closeMe(); askBox.hidden = false; if (narrow()) $("#panel").open = false; setTimeout(() => askBox.querySelector("input").focus(), 50); }
  askBox.querySelector(".cx").onclick = () => { askBox.hidden = true; };
  function aiContext() {
    const [vlon, vlat] = [wrapLon(cam.lon), cam.lat], c = ll(vlon, vlat), layers = {};
    for (const l of LAYERS) if (l.on && l.el) { const t = l.el.querySelector(".ct"); layers[l.id] = t ? t.textContent : ""; }
    const near = [], seen = new Set();
    for (const o of picks) { if (!o.p || o.layer === "routes" && near.length > 20) continue; const d = kmTo(c, o.p); if (d < 2500) near.push([d, o]); }
    near.sort((a, b) => a[0] - b[0]);
    const nearOut = []; for (const [d, o] of near) { const k = o.layer + o.title; if (seen.has(k)) continue; seen.add(k); const [lo, la] = lonlat(o.p); nearOut.push({ layer: o.layer, kind: o.kind, title: o.title, sub: o.sub, lon: +lo.toFixed(2), lat: +la.toFixed(2), km: Math.round(d) }); if (nearOut.length >= 20) break; }
    const hi = PLANET === "earth" ? tourSteps().slice(0, 12).map((s) => { const a = s.at && s.at(); return { kind: s.k, title: s.title, text: s.text, lon: a ? +(+a[0]).toFixed(2) : null, lat: a ? +(+a[1]).toFixed(2) : null }; }) : [];
    const fires = FIREMK.map((m) => { const [lo, la] = lonlat(m.p); return { title: m.o.title, kind: m.o.kind, sub: m.o.sub, lon: +lo.toFixed(2), lat: +la.toFixed(2) }; });
    const events = picks.filter((o) => o.layer === "events").slice(0, 15).map((o) => { const [lo, la] = lonlat(o.p); return { kind: o.kind, title: o.title, lon: +lo.toFixed(2), lat: +la.toFixed(2) }; });
    return { planet: PLANET, view: { lon: +vlon.toFixed(1), lat: +vlat.toFixed(1), distance: +cam.dist.toFixed(2) }, layers_on: layers, selected: sel ? { kind: sel.kind, title: sel.title, sub: sel.sub } : null,
      highlights: hi, biggest_fire_clusters: fires, nasa_events: events, nearest_to_view_centre: nearOut };
  }
  async function aiPost(path, body) {
    const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "The guide is resting for a moment. Try again soon."); return j;
  }
  askBox.querySelector("form").onsubmit = async (e) => {
    e.preventDefault(); const inp = askBox.querySelector("input"), q = inp.value.trim(), out = askBox.querySelector(".aa"), btn = askBox.querySelector("form button");
    if (!q || btn.disabled) return; btn.disabled = true; out.className = "aa wait"; out.textContent = "Looking at the planet…";
    try {
      const j = await aiPost("/api/ai/ask", { q, ctx: aiContext() });
      out.className = "aa"; out.textContent = j.text || "";
      aiLayers(j);
      const hit = j.open && picks.find((o) => o.title && o.title.toLowerCase() === String(j.open).toLowerCase());
      if (PLANET === "earth" && hit) { goTo(hit); }
      else if (PLANET === "earth" && j.go) { select(null); flyTo(j.go[0], j.go[1] - (SMALL ? 5 : 0), j.go[2]); cam.idle = -45; }
    } catch (err) { out.className = "aa err"; out.textContent = err.message; }
    btn.disabled = false;
  };
  // The guide's layer and replay commands: show, hide, only, and replay from N hours ago (or off).
  function aiLayers(j) {
    const set = (id, v) => { const l = L[id]; if (l && l.on !== v) { l.on = v; l.el.setAttribute("aria-pressed", v); } };
    if (j.only) { const keep = new Set([...j.only, "paint", "sky", "moon"]); for (const l of LAYERS) set(l.id, keep.has(l.id)); }
    for (const id of j.show || []) set(id, true);
    for (const id of j.hide || []) set(id, false);
    if (j.replay === "off") stopReplay();
    else if (typeof j.replay === "number" && PLANET === "earth") { if (!replay.on) startReplay(); replay.f = Math.max(0, Math.min(1, 1 - j.replay / 24)); replay.hold = 0; replay.play = true; $("#rpPlay").textContent = "❚❚"; }
  }
  // "Explain this": a button on every card; the note is cached on the server, so the same thing twice costs once.
  function aiExplainBtn(box, o) {
    if (!AI.on || !o.p) return; const ln = box.querySelector(".ic-ln"); if (!ln) return;
    const b = document.createElement("button"); b.type = "button"; b.className = "ic-sh ic-ai"; b.innerHTML = "&#10022; Explain this (AI)"; ln.insertBefore(b, ln.firstChild);
    b.onclick = async () => {
      b.disabled = true; b.textContent = "Thinking…"; const [lo, la] = lonlat(o.p), facts = [...box.querySelectorAll(".ic-fx div")].map((d) => [d.querySelector("dt").textContent, d.querySelector("dd").textContent]);
      try { const j = await aiPost("/api/ai/explain", { o: { layer: o.layer, kind: o.kind, title: o.title, sub: o.sub, lon: lo, lat: la, facts } });
        if (sel !== o) return; const p = document.createElement("p"); p.className = "ic-tx ic-aitx"; p.textContent = j.text; ln.parentNode.insertBefore(p, ln); b.remove(); refit(); }
      catch (err) { b.disabled = false; b.textContent = err.message; }
    };
  }

  /* ---------- the minimap in the homepage's control panel draws from these (window._wpMini) ----------
     The land mask and population once; the live things (aircraft sample, quakes, storms, the ISS and its next lap, the
     sun, the globe's view) refreshed at most every second. Positions are [lon, lat]. */
  let miniCache = null, miniAt = 0;
  window._wpMini = () => {
    const tn = now(); if (miniCache && tn - miniAt < 1) { miniCache.cam = { lat: cam.lat, lon: wrapLon(cam.lon), dist: cam.dist, planet: PLANET }; return miniCache; }
    const o = { land: world && world.land, pop: world && world.pop, cam: { lat: cam.lat, lon: wrapLon(cam.lon), dist: cam.dist, planet: PLANET } };
    if (PLANET === "earth") { const [sl, sd] = lonlat(SUN); o.sun = [sl, sd]; }
    const ac = []; let k = 0; for (const m of planes.map.values()) { if (k++ % 3) continue; ac.push(lonlat(moverPos(m, tn))); if (ac.length > 2500) break; } o.planes = ac; o.nPlanes = planes.map.size;
    o.quakes = (S.quakeList || []).map((q) => [q.lon, q.lat, q.m, q.time]);
    o.storms = picks.filter((x) => x.layer === "events").map((x) => { const [lo, la] = lonlat(x.p); return [lo, la, x.kind]; });
    const im = iss.map.get("iss"); if (im) o.iss = lonlat(moverPos(im, tn));
    const sat = SATS.find((x) => /^ISS/.test(x.name)); if (sat) { const tr = []; for (let dt = 0; dt <= 5600; dt += 80) tr.push(lonlat(satPos(sat.el, tn + dt, gmst(Date.now() + dt * 1000)))); o.issTrack = tr; }
    miniCache = o; miniAt = tn; return o;
  };

  /* ---------- what's above me: satellites, aircraft and the space station over the visitor's own spot ---------- */
  const me = { on: false, p: null, lon: 0, lat: 0, src: "", pass: null }, meEl = $("#meDot");
  function aboveMe() {
    stopTour(); stopReplay(); select(null);
    $("#me").hidden = false; $("#board").hidden = true; if (narrow()) $("#panel").open = false;
    const go = (lon, lat, src) => { Object.assign(me, { on: true, lon, lat, p: ll(lon, lat), src, pass: null }); flyTo(lon, lat - (narrow() ? 5 : 0), 1.9); cam.idle = -90; renderMe(); nearMe(); };
    const fallback = () => go(wrapLon(cam.lon), cam.lat, "the centre of your view, because your location wasn't shared");
    if (!navigator.geolocation) return fallback();
    $("#meBody").textContent = "Asking your device where you are…";
    navigator.geolocation.getCurrentPosition((g) => go(g.coords.longitude, g.coords.latitude, "your location"), fallback, { timeout: 12000, maximumAge: 600000 });
  }
  function closeMe() { me.on = false; $("#me").hidden = true; meEl.style.display = "none"; }
  // Aircraft around the spot, asked for with the position rounded to a tenth of a degree (about 10 km).
  async function nearMe() {
    if (!me.on || planeSnap) return; const at = me.p;                  // with the snapshot there is nothing to ask for, so no position is sent anywhere
    try { const r = await fetch(`/api/adsb/v2/lat/${me.lat.toFixed(1)}/lon/${me.lon.toFixed(1)}/dist/100`, { signal: AbortSignal.timeout(12000) }); if (r.ok) { takePlanes(await r.json(), now()); planes.dirty = true; } } catch (e) {}
    if (me.on && me.p === at) setTimeout(nearMe, 20000);
  }
  // How high something stands above the horizon of a place (degrees), and how far away it is (km).
  const elev = (p, o) => { const d = [p[0] - o[0], p[1] - o[1], p[2] - o[2]], r = Math.hypot(d[0], d[1], d[2]); return [Math.asin(dot(d, o) / r) / DEG, r * 6371]; };
  // The next time the space station climbs 10° above the place: its orbit stepped forward 24 hours (simplified model, so an estimate).
  function issPass() {
    const s = SATS.find((x) => x.name === "ISS (ZARYA)"); if (!s) return null;
    const t0 = now(), w0 = Date.now(); let start = null, peak = 0;
    for (let dt = 0; dt <= 86400; dt += 20) { const el = elev(satPos(s.el, t0 + dt, gmst(w0 + dt * 1000)), me.p)[0];
      if (el >= 10) { if (start == null) start = dt; peak = Math.max(peak, el); } else if (start != null) break; }
    return { sat: s, start: start == null ? null : w0 + start * 1000, peak };
  }
  function renderMe() {
    if (!me.on) return; const t = now(), rows = [];
    if (SATS.length) { let n = 0, best = null;
      for (const s of SATS) { const [el, km] = elev(satPos(s.el, t), me.p); if (el >= 10) { n++; if (!best || el > best.el) best = { el, km, name: s.name }; } }
      rows.push([num(n), `satellites above you right now${best ? `. Highest: ${best.name}, ${Math.round(best.el)}° up, ${num(best.km)} km away` : ""}`]); }
    { let n = 0, best = null;
      for (const m of planes.map.values()) { const km = Math.acos(Math.min(1, dot(norm(moverPos(m, t)), me.p))) * 6371; if (km <= 150) { n++; if (!best || km < best.km) best = { km, m }; } }
      rows.push([num(n), best ? `aircraft within 150 km. Nearest: ${best.m.title}, ${Math.round(best.km)} km away (${best.m.sub})` : "aircraft tracked within 150 km right now"]); }
    if (SATS.length) { let ps = me.pass || (me.pass = issPass());
      if (ps) { const el = elev(satPos(ps.sat.el, t), me.p)[0];
        if (el < 10 && ps.start != null && Date.now() > ps.start) ps = me.pass = issPass();       // that pass is over: find the next
        const mins = ps.start == null ? null : Math.round((ps.start - Date.now()) / 60000);
        rows.push(["ISS", el >= 10 ? `the space station is above you now, ${Math.round(el)}° up` : mins == null ? "no space station pass over you in the next 24 hours" : `next space station pass in about ${mins >= 60 ? Math.floor(mins / 60) + " h " + (mins % 60) + " min" : Math.max(1, mins) + " min"}, climbing to ${Math.round(ps.peak)}° (estimate)`]); } }
    if (WX) { const c = tempC(me.lon, me.lat), u = wxAt(WX.u, me.lon, me.lat) * 0.5, v = wxAt(WX.v, me.lon, me.lat) * 0.5, from = COMPASS[Math.round((((Math.atan2(-u, -v) / DEG) + 360) % 360) / 45) % 8];
      rows.push([`${Math.round(c)}°C`, `(${Math.round(c * 9 / 5 + 32)}°F) air temperature, with wind at ${Math.round(Math.hypot(u, v) * 3.6)} km/h from the ${from} (weather model, about 100 km resolution)`]); }
    { const w = waveAt(me.lon, me.lat); if (w) rows.push([w.m.toFixed(1) + " m", `waves offshore, ${Math.round(w.s)} s apart, from the ${from8(w.from)} (${swellKind(w.s)}, wave model)`]); }
    if (OC && OC.tides) { let st = null, bd = 0.0188;                 // the nearest tide station within about 120 km
      for (const s of OC.tides) { const d = Math.acos(Math.min(1, dot(ll(s[0], s[1]), me.p))); if (d < bd) { bd = d; st = s; } }
      const t = st && tideNow(st, Date.now() / 60000); if (t) rows.push(["Tide", `at ${st[2]}: ${tideText(t)} (predicted)`]); }
    if (S.quakeList) { let n = 0, top = 0; for (const k of S.quakeList) if (Math.acos(Math.min(1, dot(ll(k.lon, k.lat), me.p))) * 6371 <= 500) { n++; top = Math.max(top, k.m); }
      if (n) rows.push([num(n), `earthquake${n > 1 ? "s" : ""} within 500 km in the last 24 hours, the strongest magnitude ${top.toFixed(1)}`]); }
    if (moon.p) { const el = Math.asin(Math.max(-1, Math.min(1, dot(me.p, moon.p.dir)))) / DEG;
      rows.push(["Moon", `${moon.p.name.toLowerCase()}, ${Math.round(moon.p.lit * 100)}% lit, ${el > 0 ? `${Math.round(el)}° above your horizon` : "below your horizon right now"}`]); }
    if (S.auroraGrid) { const v = S.auroraGrid[(((Math.round(me.lon) % 360) + 360) % 360) * 181 + Math.round(me.lat) + 90]; if (v >= 5) rows.push([v + "%", "chance of aurora overhead in the next 30 minutes"]); }
    const body = $("#meBody"); body.textContent = "";
    for (const [n, text] of rows) { const r = el("div", "mr"); r.append(el("b", "mono", n), el("span", null, text)); body.append(r); }
    body.append(el("p", "mn", `Using ${me.src}. Worked out on this device; ${planeSnap ? "nothing about your position leaves it" : "only a rounded position goes to adsb.lol to find nearby aircraft"}.`));
  }
  function trackMe() {
    if (!me.on || !me.p) return;
    if (!facing(me.p)) { meEl.style.display = "none"; return; }
    const s = project(me.p); meEl.style.display = "block"; meEl.style.transform = `translate(${s[0].toFixed(1)}px,${s[1].toFixed(1)}px)`;
  }

  /* ---------- replay: the last 24 hours in half a minute ----------
     Only things with a time attached can replay: the day-and-night line, the earthquakes (in the order they happened)
     and the satellites (run along their orbits). Everything live-only is hidden meanwhile, and the bar says so. */
  const replay = { on: false, f: 0, play: true, base: 0, hold: 0, scrub: false };
  const replayTime = () => replay.base - 86400000 * (1 - replay.f);
  function startReplay() {
    stopTour(); closeMe(); select(null);
    Object.assign(replay, { on: true, f: 0, play: true, base: Date.now(), hold: 0 });
    if (L.planes.on) wantHistory();
    const rn = $("#rp .rn"); if (rn) rn.textContent = "Replaying day and night, earthquakes, wildfires as the satellite spotted them, satellite orbits and the day's air traffic (the positions your server recorded, a frame every 20 minutes). Ships, trains, wind, the sea and weather are live-only, so they are hidden until you return to live.";
    $("#rp").hidden = false; $("#board").hidden = true; if (narrow()) $("#panel").open = false; $("#rpPlay").textContent = "❚❚"; $("#rpBtn").textContent = "■ Live";
  }
  function stopReplay() { if (!replay.on) return; replay.on = false; $("#rp").hidden = true; $("#rpBtn").textContent = "↺ Replay 24 h"; SUN = sunDir(); buildQuakes(null); }
  function updateReplay(dt) {
    if (!replay.on) return;
    if (replay.play && !replay.scrub) { replay.f = Math.min(1, replay.f + dt / 28); if (replay.f >= 1 && (replay.hold += dt) > 2.5) return stopReplay(); }
    const T = replayTime(); SUN = sunDir(new Date(T));
    const hs = L.planes.on ? stepHistory(T) : null;
    if (frame % 5 === 0) { const n = buildQuakes(T);
      $("#rpTime").textContent = new Date(T).toUTCString().slice(5, 22) + " UTC"; $("#rpN").textContent = [L.quakes.on ? `${num(n)} earthquake${n === 1 ? "" : "s"} so far` : "", L.fires.on && FIRE_T ? `${num(FIRE_N)} fire hotspots in the last 24 h` : "", hs ? (hs.before ? "aircraft: recording started later" : `${num(hs.n)} aircraft`) : ""].filter(Boolean).join(" · ");
      if (!replay.scrub) $("#rpRange").value = Math.round(replay.f * 1000); }
  }

  /* ---------- share: a link that opens on this exact view (place, zoom and which layers are on) ---------- */
  function shareUrl() {
    const off = LAYERS.filter((l) => !l.on && !l.off).map((l) => l.id), on = LAYERS.filter((l) => l.on && l.off).map((l) => l.id);
    return location.origin + location.pathname + `?at=${wrapLon(cam.lon).toFixed(1)},${cam.lat.toFixed(1)},${cam.dist.toFixed(2)}` + (off.length ? "&off=" + off.join(",") : "") + (on.length ? "&on=" + on.join(",") : "") + (PLANET !== "earth" ? "&planet=" + PLANET : "") + (sel && selCode(sel) ? "&sel=" + encodeURIComponent(selCode(sel)) : "");
  }
  let toastT = 0;
  function toast(text) { const e = $("#toast"); e.textContent = text; e.classList.add("in"); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove("in"), 3200); }
  async function share() {
    const url = shareUrl();
    if (navigator.share) { try { await navigator.share({ title: sel ? `${sel.title} on World Pulse` : "World Pulse", text: sel ? `${sel.kind}: ${sel.title}, live on a 3D map of the networks that run the planet` : "A live 3D map of the networks that run the planet", url }); return; } catch (e) { if (e && e.name === "AbortError") return; } }
    try { await navigator.clipboard.writeText(url); toast(sel ? `Link to ${sel.title} copied` : "Link to this view copied"); } catch (e) { history.replaceState(null, "", url); toast("The link to this view is now in the address bar"); }
  }

  if ($("#tourBtn")) {
    $("#tourBtn").onclick = () => (tour.on ? stopTour() : startTour()); $("#capNext").onclick = nextStep; $("#capStop").onclick = stopTour;
    for (const id of ["#plBtn", "#plBtn2"]) $(id).onclick = () => warpTo($(id).dataset.p);
    $("#meBtn").onclick = aboveMe; $("#meX").onclick = closeMe; $("#shBtn").onclick = share;
    $("#rpBtn").onclick = () => (replay.on ? stopReplay() : startReplay()); $("#rpX").onclick = stopReplay;
    $("#rpPlay").onclick = () => { if (replay.f >= 1) { replay.f = 0; replay.hold = 0; replay.play = true; } else replay.play = !replay.play; $("#rpPlay").textContent = replay.play ? "❚❚" : "▶"; };
    const rg = $("#rpRange"); rg.oninput = () => { replay.f = rg.value / 1000; replay.hold = 0; };
    rg.addEventListener("pointerdown", () => { replay.scrub = true; }); for (const ev of ["pointerup", "pointercancel", "change"]) rg.addEventListener(ev, () => { replay.scrub = false; });
  }

  /* ---------- the sun ---------- */
  function sunDir(d = new Date()) {
    const start = Date.UTC(d.getUTCFullYear(), 0, 0), doy = (d - start) / 86400000, h = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
    const B = (2 * Math.PI * (doy - 81)) / 364, eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B);
    return ll(-15 * (h - 12 + eot / 60), -23.44 * Math.cos((2 * Math.PI * (doy + 10)) / 365));
  }

  /* ---------- drawing ---------- */
  function use(prog, t) {
    gl.useProgram(prog.p); const u = prog.u;
    if (u.uMVP) gl.uniformMatrix4fv(u.uMVP, false, MVP);
    if (u.uCam) gl.uniform3fv(u.uCam, EYE);
    if (u.uTime) gl.uniform1f(u.uTime, t);
    if (u.uNow) gl.uniform1f(u.uNow, t);
    if (u.uAlpha) gl.uniform1f(u.uAlpha, 1);
    if (u.uKeep) gl.uniform1f(u.uKeep, 1);
    if (u.uBig) gl.uniform1f(u.uBig, 99);
    if (u.uPx) gl.uniform1f(u.uPx, RS * Math.max(0.85, Math.min(2.4, 3.2 / viewD)) * (H < 420 ? 0.8 : 1));
    return u;
  }
  function drawPoints(m, t, o = {}) {
    if (!m || !m.count) return; const u = use(P_POINT, t);
    if (o.keep != null) gl.uniform1f(u.uKeep, o.keep); if (o.big != null) gl.uniform1f(u.uBig, o.big);
    gl.uniform1f(u.uLift, o.lift || 0); gl.uniform1f(u.uReveal, o.reveal ?? 1); gl.uniform1f(u.uSunMix, o.sun || 0); gl.uniform1f(u.uTwinkle, o.twinkle ?? 0.25); gl.uniform1f(u.uWave, o.wave || 0); gl.uniform1f(u.uAlpha, o.alpha ?? 1); gl.uniform3fv(u.uSun, SUN);
    gl.bindVertexArray(m.vao); gl.drawArrays(gl.POINTS, 0, m.count);
  }
  const STILL = matchMedia("(prefers-reduced-motion: reduce)");
  function drawDcs(t) {
    if (!M.dcs || !M.dcs.count) return; const u = use(P_DC, t);
    gl.uniform1f(u.uLift, 0.0022); gl.uniform1f(u.uMotion, STILL.matches ? 0 : 1); gl.uniform1f(u.uKeep, Math.max(0.55, KEEP));
    gl.bindVertexArray(M.dcs.vao); gl.drawArrays(gl.POINTS, 0, M.dcs.count);
  }
  function drawLines(m, t, o = {}) {
    if (!m || !m.count) return; const u = use(P_LINE, t);
    gl.uniform1f(u.uLift, o.lift || 0); gl.uniform1f(u.uPulse, o.pulse || 0); gl.uniform1f(u.uFreq, o.freq || 60); gl.uniform1f(u.uSpeed, o.speed || 1); gl.uniform3fv(u.uHot, o.hot || [1, 1, 1]); gl.uniform3fv(u.uTint, o.tint || [1, 1, 1]); gl.uniform1f(u.uGradF, o.gradF || 1); gl.uniform1f(u.uGradMix, o.tint ? (o.gradMix ?? 0.85) : 0);
    gl.bindVertexArray(m.vao); gl.drawArrays(gl.LINES, 0, m.count);
  }
  function drawOther(m, prog, t) { if (!m || !m.count) return; use(prog, t); gl.bindVertexArray(m.vao); gl.drawArrays(gl.POINTS, 0, m.count); }

  let SUN = sunDir(), last = now(), frame = 0, coverSkip = 0;
  gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.clearColor(0.02, 0.012, 0.05, 1);
  /* ---------- "What if": a hypothetical US–Russia nuclear exchange, drawn for illustration ----------
     Behind the ☢ button, after a notice. Russia launches its land-based missiles and submarine missiles at US missile
     fields, bomber and submarine bases, command centres and cities; US ground-based interceptors (Fort Greely, Alaska
     and Vandenberg, California) stop a handful in space; the US launches on warning at Russia's. Detonations flash, blast
     rings spread and fallout drifts east on the prevailing westerlies. Sites are public, approximate locations; timings
     are compressed (about 30 minutes of flight in 15 seconds); the plumes are illustrative, not a fallout model. The other
     layers are put away meanwhile and come back after. Sober captions; the last one points to Princeton's "Plan A". */
  const RU_LAUNCH = [[35.75, 54.03], [45.6, 51.67], [40.56, 56.87], [47.92, 56.62], [59.85, 50.8], [89.83, 55.32], [83.0, 55.3], [104.3, 52.35], [83.75, 53.36], [72.0, 54.9]];
  const RU_SUBS = [[38, 74.5], [152, 53], [10, 72], [178, 48]];
  const US_TARGETS = [[-101.36, 48.42, "Minot AFB, ND"], [-101.0, 47.9, "Minuteman field, ND"], [-111.18, 47.5, "Malmstrom AFB, MT"], [-110.3, 47.2, "Minuteman field, MT"], [-104.86, 41.15, "F.E. Warren AFB, WY"],
    [-104.0, 41.5, "Minuteman field, WY"], [-93.55, 38.73, "Whiteman AFB, MO"], [-93.66, 32.5, "Barksdale AFB, LA"], [-95.91, 41.12, "Offutt AFB, NE"], [-104.85, 38.74, "Cheyenne Mountain, CO"], [-81.53, 30.8, "Kings Bay, GA"],
    [-122.72, 47.73, "Naval Base Kitsap-Bangor, WA"], [-77.04, 38.9, "Washington, DC"], [-74.0, 40.71, "New York"], [-118.24, 34.05, "Los Angeles"], [-87.63, 41.88, "Chicago"], [-95.37, 29.76, "Houston"], [-76.29, 36.85, "Norfolk, VA"],
    [-117.16, 32.72, "San Diego"], [-122.42, 37.77, "San Francisco"], [-71.06, 42.36, "Boston"], [-84.39, 33.75, "Atlanta"], [-80.19, 25.76, "Miami"], [-122.33, 47.61, "Seattle"], [-112.07, 33.45, "Phoenix"], [-96.8, 32.78, "Dallas"],
    [-75.16, 39.95, "Philadelphia"], [-83.05, 42.33, "Detroit"], [-104.99, 39.74, "Denver"], [-157.95, 21.35, "Pearl Harbor, HI"]];
  const US_LAUNCH = [[-101.2, 48.1], [-110.8, 47.4], [-104.4, 41.3]];
  const US_SUBS = [[-30, 55], [-155, 45], [-15, 64], [170, 40]];
  const RU_TARGETS = [[37.62, 55.76, "Moscow"], [30.32, 59.94, "St Petersburg"], [35.75, 54.03, "Kozelsk missile field"], [45.6, 51.67, "Tatishchevo missile field"], [40.56, 56.87, "Teykovo missile base"],
    [47.92, 56.62, "Yoshkar-Ola missile base"], [59.85, 50.8, "Dombarovsky missile field"], [89.83, 55.32, "Uzhur missile field"], [83.0, 55.3, "Novosibirsk"], [104.3, 52.35, "Irkutsk"], [83.75, 53.36, "Barnaul missile base"],
    [46.2, 51.48, "Engels bomber base"], [33.42, 69.07, "Severomorsk naval base"], [131.9, 43.12, "Vladivostok"], [158.4, 52.93, "Vilyuchinsk submarine base"], [60.6, 56.84, "Yekaterinburg"], [49.11, 55.79, "Kazan"],
    [44.0, 56.33, "Nizhny Novgorod"], [39.72, 47.23, "Rostov-on-Don"], [73.37, 54.99, "Omsk"], [61.4, 55.16, "Chelyabinsk"], [50.1, 53.2, "Samara"], [39.2, 51.66, "Voronezh"], [44.5, 48.71, "Volgograd"]];
  const INTERCEPTORS = [[-145.7, 63.95, "Fort Greely, Alaska"], [-120.57, 34.74, "Vandenberg, California"]];
  const SCN = { on: false, t0: 0, ms: [], ints: [], booms: [], lm: null, saved: null, step: -1, flashed: {} };
  const rndS = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };      // repeatable "random"
  function arcPos(A, B, f, h) { const w = Math.acos(Math.max(-1, Math.min(1, dot(A, B)))), s = Math.max(Math.sin(w), 1e-6), a = Math.sin((1 - f) * w) / s, b = Math.sin(f * w) / s, r = 1 + h * Math.sin(Math.PI * f);
    return [(a * A[0] + b * B[0]) * r, (a * A[1] + b * B[1]) * r, (a * A[2] + b * B[2]) * r]; }
  function planScenario() {
    const ms = [], ints = [];
    // Russia: every target gets warheads from the nearest-feeling site; coastal and command targets also from submarines
    US_TARGETS.forEach((tg, i) => { const n = i < 12 ? 2 : 1;
      for (let k = 0; k < n; k++) { const sub = (i === 10 || i === 11 || i === 12 || i === 17 || i === 29) && k === 0, from = sub ? RU_SUBS[i % RU_SUBS.length] : RU_LAUNCH[(i * 3 + k * 5) % RU_LAUNCH.length];
        ms.push({ side: "ru", from, to: tg, t0: sub ? 4 + rndS(i + k) * 1.5 : 2.5 + rndS(i * 7 + k) * 4, dur: sub ? 10 : 15, h: sub ? 0.12 : 0.24, name: tg[2], jit: [rndS(i * 3 + k) - 0.5, rndS(i * 5 + k) - 0.5] }); } });
    // missile defence: interceptors meet a handful of the incoming warheads in space
    const victims = ms.filter((m) => m.side === "ru" && m.dur === 15).filter((_, i) => i % 9 === 2).slice(0, 5);
    victims.forEach((m, i) => { const site = INTERCEPTORS[i % 2], fI = 0.62, tI = m.t0 + m.dur * fI; m.killed = tI; m.killF = fI;
      ints.push({ site, m, tI, t0: tI - 4, P: arcPos(ll(m.from[0], m.from[1]), ll(m.to[0] + m.jit[0] * 0.3, m.to[1] + m.jit[1] * 0.3), fI, m.h) }); });
    // the US launches on warning
    RU_TARGETS.forEach((tg, i) => { const n = i < 2 ? 3 : i < 11 ? 2 : 1;
      for (let k = 0; k < n; k++) { const sub = k === 1 && i % 2 === 0, from = sub ? US_SUBS[(i + k) % US_SUBS.length] : US_LAUNCH[(i + k) % US_LAUNCH.length];
        ms.push({ side: "us", from, to: tg, t0: 8 + rndS(i * 11 + k) * 4, dur: sub ? 11 : 15, h: sub ? 0.13 : 0.24, name: tg[2], jit: [rndS(i * 13 + k) - 0.5, rndS(i * 17 + k) - 0.5] }); } });
    for (const m of ms) { m.A = ll(m.from[0], m.from[1]); m.B = ll(m.to[0] + m.jit[0] * 0.3, m.to[1] + m.jit[1] * 0.3); m.tE = m.t0 + m.dur; }
    SCN.ms = ms; SCN.ints = ints;
  }
  const STEPS = [
    [0, "Hypothetical scenario · T+0 min", "Launch detected", "Russia launches its land-based missiles from fields across the country, and submarines in the Arctic and the Pacific fire theirs. Flight time to the United States: about 30 minutes; from submarines, 10 to 15."],
    [5, "Early warning · T+2 min", "The clock starts", "Satellites see the rocket plumes and radars track the warheads. The President has only minutes to decide."],
    [8, "Launch on warning · T+8 min", "The United States answers", "Minuteman III missiles leave their silos in North Dakota, Montana and Wyoming, and Trident submarines fire from the Atlantic and the Pacific before the incoming warheads arrive."],
    [11.5, "Missile defence · T+20 min", "A few are stopped in space", "Interceptors from Fort Greely, Alaska and Vandenberg, California destroy a handful of warheads mid-flight. There are only 44 of them: built for a small attack, not this."],
    [14, "First detonations · T+25 min", "Submarine warheads arrive first", "Shorter flights from submarines strike command centres and bases near the coasts."],
    [18, "Counterforce · T+30 min", "Missile fields and bases are hit", "Warheads fall on silos, bomber and submarine bases and command centres, and on cities. Ground bursts over hardened silos throw up the most fallout."],
    [24, "Russia is hit · T+38 min", "The US warheads arrive", "Missile fields across Russia, its bomber and submarine bases, and Moscow, St Petersburg and other cities."],
    [31, "Fallout · the hours and days after", "Radioactive dust drifts downwind", "Plumes spread for hundreds of kilometres on the winds. These follow the prevailing westerlies and are illustrative, not a fallout model."],
    [45, "The aftermath", "Why this must never happen", "Princeton University's \"Plan A\" study (2019) estimated more than 90 million people killed or injured in the first hours of a US–Russia nuclear war, before fires, fallout, famine and the long cold that would follow. That is what arms control, hotlines and de-escalation are for."]];
  const scnBox = document.createElement("section"); scnBox.id = "scen"; scnBox.className = "glass"; scnBox.hidden = true; $("#dock").appendChild(scnBox);
  const flashEl = document.createElement("div"); flashEl.id = "nflash"; document.body.appendChild(flashEl);
  function scenarioNotice() {
    if (SCN.on) return stopScenario(); stopTour(); stopFollow(); hideBrief(); select(null); if (replay.on) stopReplay(); if (PLANET !== "earth") setPlanet("earth");
    scnBox.innerHTML = `<div class="mk">Hypothetical scenario</div><div class="st">A nuclear war between the US and Russia</div><p>An illustration, not a prediction: targets are public, approximate locations, the timeline is squeezed into a minute, and the fallout is drawn, not modelled. It shows missiles striking cities and the people in them.</p><div class="sb"><button type="button" class="go">Show it</button><button type="button" class="no">Not now</button></div>`;
    scnBox.hidden = false; if (narrow()) $("#panel").open = false;
    scnBox.querySelector(".go").onclick = startScenario; scnBox.querySelector(".no").onclick = () => { scnBox.hidden = true; };
  }
  function startScenario() {
    planScenario(); SCN.on = true; SCN.t0 = now(); SCN.step = -1; SCN.ci = 0; SCN.flashed = {}; SCN.booms = [];
    SCN.saved = LAYERS.map((l) => [l.id, l.on]); for (const l of LAYERS) setOn(l.id, l.id === "paint");
    flyTo(-40, 74, 4.4); cam.idle = -9999; $("#scnBtn").textContent = "■ Stop scenario";
  }
  function stopScenario() {
    if (!SCN.on) { scnBox.hidden = true; return; } SCN.on = false; scnBox.hidden = true; if (SCN.lm) SCN.lm.count = 0; if (M.scen) M.scen.count = 0;
    if (SCN.saved) for (const [id, on] of SCN.saved) setOn(id, on); SCN.saved = null; cam.idle = 0; for (const e of scnTags) e.el.style.display = "none"; $("#scnBtn").textContent = "☢ What if";
  }
  function scnCaption(i) {
    const [, k, title, text] = STEPS[i], last = i === STEPS.length - 1;
    scnBox.innerHTML = `<div class="mk">${esc(k)}</div><button class="cx" type="button" aria-label="Stop">&times;</button><div class="st">${esc(title)}</div><p>${esc(text)}</p>`
      + (last ? `<div class="sb"><a href="https://www.armscontrol.org/act/2020-07/features/plan-how-nuclear-war-could-progress" target="_blank" rel="noopener">About Plan A &rarr;</a><button type="button" class="no">Back to the live globe</button></div>` : `<div class="sp"><i></i></div>`);
    scnBox.hidden = false; scnBox.querySelector(".cx").onclick = stopScenario; const b = scnBox.querySelector(".no"); if (b) b.onclick = stopScenario;
  }
  const scnTags = [];
  function scnTag(name, p, born, side) { let e = scnTags.find((x) => x.free); if (!e) { const el = document.createElement("div"); el.className = "lab scnlab"; $("#labels").appendChild(el); e = { el }; scnTags.push(e); }
    Object.assign(e, { free: false, p, born, side, name }); e.el.textContent = name; e.el.dataset.side = side; }
  function updateScenario() {
    if (!SCN.on) return;
    const T = now() - SCN.t0;
    let i = SCN.step; while (i + 1 < STEPS.length && T >= STEPS[i + 1][0]) i++;
    if (i !== SCN.step) { SCN.step = i; scnCaption(i); }
    const bar = scnBox.querySelector(".sp i"); if (bar) { const a = STEPS[i][0], b = i + 1 < STEPS.length ? STEPS[i + 1][0] : a + 1; bar.style.width = Math.min(100, (T - a) / (b - a) * 100) + "%"; }
    // the camera follows the story
    const CAMS = [[14.5, -97, 40, 2.6], [24.5, 60, 56, 2.7], [38, -30, 62, 4.6]]; while (SCN.ci < CAMS.length && T >= CAMS[SCN.ci][0]) { const c = CAMS[SCN.ci++]; flyTo(c[1], c[2], c[3]); }
    cam.idle = -9999;
    // detonations: each warhead that has landed (and was not intercepted) becomes a boom once
    for (const m of SCN.ms) if (!m.boom && !m.killed && T >= m.tE) { m.boom = true; SCN.booms.push({ lon: m.to[0] + m.jit[0] * 0.3, lat: m.to[1] + m.jit[1] * 0.3, t: m.tE, side: m.side, k: SCN.booms.length, ground: /field|AFB|base|Mountain|Kings|Kitsap/.test(m.name) });
      if (!SCN.flashed[m.side]) { SCN.flashed[m.side] = 1; if (!STILL.matches) { flashEl.classList.remove("on"); void flashEl.offsetWidth; flashEl.classList.add("on"); } }
      if (!scnTags.some((x) => !x.free && x.name === m.name)) scnTag(m.name, ll(m.to[0], m.to[1]), T, m.side); }
    for (const e of scnTags) if (!e.free && T - e.born > 4.5) { e.free = true; e.el.style.display = "none"; }
    if (T > 60) stopScenario();
  }
  function drawScenario(t) {
    if (!SCN.on) return;
    const T = now() - SCN.t0, L = [], P = [], RU = [1, 0.32, 0.25], US = [0.35, 0.7, 1], add = (p, c, al, size, seed) => P.push(p[0], p[1], p[2], c[0], c[1], c[2], al, size, seed || 0.5);
    // missiles: a bright head and a fading trail along the arc
    for (const m of SCN.ms) {
      const end = m.killed ? m.killed : m.tE; if (T < m.t0 || T > end + 0.05) continue;
      const f = Math.min(1, (T - m.t0) / m.dur), c = m.side === "ru" ? RU : US, f0 = Math.max(0, f - 0.4), N = 18; let prev = null, d = 0;
      for (let k = 0; k <= N; k++) { const g = f0 + (f - f0) * k / N, p = arcPos(m.A, m.B, g, m.h), al = 0.85 * k / N; if (prev) { L.push(...prev.p, c[0], c[1], c[2], prev.al, d); d += 0.02; L.push(...p, c[0], c[1], c[2], al, d); } prev = { p, al }; }
      add(arcPos(m.A, m.B, f, m.h), [1, 0.95, 0.85], 1, 4.6);
    }
    // interceptors: a white streak up from the ground to meet a warhead, then a flash in space
    for (const it of SCN.ints) {
      if (T >= it.t0 && T <= it.tI) { const f = (T - it.t0) / (it.tI - it.t0), S = ll(it.site[0], it.site[1]), N = 14; let prev = null, d = 0;
        for (let k = 0; k <= N; k++) { const g = Math.max(0, f - 0.5) + (f - Math.max(0, f - 0.5)) * k / N, q = [S[0] + (it.P[0] - S[0]) * g, S[1] + (it.P[1] - S[1]) * g, S[2] + (it.P[2] - S[2]) * g], r = 1 + (Math.hypot(...it.P) - 1) * Math.sin(g * Math.PI / 2), n0 = norm(q), p = [n0[0] * r, n0[1] * r, n0[2] * r];
          if (prev) { L.push(...prev, 0.8, 1, 1, 0.9 * k / N, d); d += 0.02; L.push(...p, 0.8, 1, 1, 0.9 * k / N, d); } prev = p; }
        const n0 = norm([S[0] + (it.P[0] - S[0]) * f, S[1] + (it.P[1] - S[1]) * f, S[2] + (it.P[2] - S[2]) * f]), r = 1 + (Math.hypot(...it.P) - 1) * Math.sin(f * Math.PI / 2); add([n0[0] * r, n0[1] * r, n0[2] * r], [0.85, 1, 1], 1, 2.6); }
      const a = T - it.tI; if (a >= 0 && a < 1.6) { add(it.P, [0.85, 1, 1], 1 - a / 1.6, 12 * (1 - a / 1.6) + 2); for (let k = 0; k < 16; k++) { const th = k / 16 * 6.283, rr = 0.012 + a * 0.05; add([it.P[0] + Math.cos(th) * rr, it.P[1] + Math.sin(th) * rr, it.P[2] + Math.sin(th + 1) * rr * 0.5], [0.7, 1, 1], 0.8 * (1 - a / 1.6), 1.4); } }
    }
    // detonations: flash, fireball, blast rings, then fallout drifting east
    for (const b of SCN.booms) {
      const a = T - b.t, p = ll(b.lon, b.lat);
      if (a < 0.7) add(p, [1, 1, 0.94], 1, 42 * (1 - a / 0.7) + 4);                                  // the flash
      if (a < 6) add(p, a < 1.5 ? [1, 0.8, 0.35] : [1, 0.38, 0.16], Math.max(0, 1 - a / 6), 12 * (1 - a / 12));   // the fireball
      add(p, [1, 0.42, 0.18], 0.55, 4.5, 0.9);                                                       // what keeps burning
      if (a < 3.6) { const e = 1 - Math.pow(1 - a / 3.6, 3); ring(P, b.lon, b.lat, 0.15 + 2.6 * e, 56, [1, 0.78, 0.4], 1 - a / 3.6, 2.4, 0.3);   // the blast front
        ring(P, b.lon, b.lat, 0.08 + 1.4 * e, 40, [1, 0.32, 0.2], 1 - a / 3.6, 2.1, 0.6); }
      if (a > 0.8) { const grow = Math.min(1, (a - 0.8) / 12), Lmax = b.ground ? 10 : 5.5, len = Lmax * grow, bear = (78 + rndS(b.k) * 24) * DEG, cl = Math.max(0.2, Math.cos(b.lat * DEG));
        for (let k = 0; k < 150; k++) { const u = Math.sqrt(rndS(b.k * 97 + k)), v = (rndS(b.k * 131 + k) - 0.5) * (0.35 + 1.6 * u) * (0.35 + grow), along = u * len;
          const dlon = (Math.sin(bear) * along + Math.cos(bear) * v) / cl, dlat = Math.cos(bear) * along - Math.sin(bear) * v, q = ll(b.lon + dlon, b.lat + dlat), c = mix3([1, 0.9, 0.35], [0.85, 0.3, 1], u);
          add(q, c, 0.72 * (1 - u * 0.55) * Math.min(1, (a - 0.8) * 0.7), 3.4, rndS(k)); } }
    }
    if (SCN.lm) SCN.lm.set(L); else SCN.lm = mesh(P_LINE, LINE, L, gl.LINES, true);
    dyn("scen").set(P);
    drawLines(SCN.lm, t, { lift: 0 }); drawPoints(M.scen, t, { twinkle: 0.15 });
  }
  function layoutScenario() {
    if (!SCN.on) return;
    const used = [];
    for (const e of scnTags) { if (e.free) continue; let s = facing(e.p) ? project(e.p) : null;
      if (s && (used.length >= 7 || used.some((q) => Math.abs(q[0] - s[0]) < 120 && Math.abs(q[1] - s[1]) < 20))) s = null;
      if (!s) { e.el.style.display = "none"; continue; } used.push(s); e.el.style.display = "block"; e.el.style.left = s[0].toFixed(1) + "px"; e.el.style.top = (s[1] - 14).toFixed(1) + "px"; }
  }
  if ($("#acts") && !EMBED) { const b = document.createElement("button"); b.type = "button"; b.id = "scnBtn"; b.innerHTML = "☢ What if"; b.title = "A hypothetical US–Russia nuclear exchange, drawn for illustration"; b.onclick = scenarioNotice; $("#acts").appendChild(b); }

  /* ---------- the clock: Zulu (UTC) time, and sunrise and sunset under the crosshair ----------
     The sunrise equation (NOAA's simplified form, good to a minute or two), for the point at the centre of the view, today
     in UTC; the times are Zulu too. Near the poles it says when the sun stays up or down all day. On the Moon and Mars the
     line stands down (their days are another story). */
  function sunTimes(lat, lon, ms) {
    const s = (d) => Math.sin(d * DEG), n = Math.floor(ms / 86400000 + 2440587.5 - 2451545 + 0.0008), J = n - lon / 360;
    const M = (357.5291 + 0.98560028 * J) % 360, C = 1.9148 * s(M) + 0.02 * s(2 * M) + 0.0003 * s(3 * M), lam = (M + C + 282.9372) % 360;
    const Jt = 2451545 + J + 0.0053 * s(M) - 0.0069 * s(2 * lam), dec = Math.asin(s(lam) * s(23.44)), cw = (s(-0.833) - s(lat) * Math.sin(dec)) / (Math.cos(lat * DEG) * Math.cos(dec));
    if (cw > 1) return { down: true }; if (cw < -1) return { up: true };
    const w = Math.acos(cw) / DEG, ms2 = (jd) => (jd - 2440587.5) * 86400000, z = (m) => new Date(m).toISOString().slice(11, 16) + "Z", r = ms2(Jt - w / 360), st = ms2(Jt + w / 360);
    return { rise: z(r), set: z(st), riseMs: r, setMs: st };
  }
  // Time zone -> its main city [latitude, longitude, name], so a visitor's own sunrise can be shown without asking
  // where they are (the browser already knows the zone; nothing is sent anywhere).
  const TZCITY = {
    "America/New_York": [40.71, -74.01, "New York"], "America/Detroit": [42.33, -83.05, "Detroit"], "America/Toronto": [43.65, -79.38, "Toronto"], "America/Chicago": [41.88, -87.63, "Chicago"],
    "America/Denver": [39.74, -104.99, "Denver"], "America/Phoenix": [33.45, -112.07, "Phoenix"], "America/Los_Angeles": [34.05, -118.24, "Los Angeles"], "America/Vancouver": [49.28, -123.12, "Vancouver"],
    "America/Anchorage": [61.22, -149.9, "Anchorage"], "Pacific/Honolulu": [21.31, -157.86, "Honolulu"], "America/Edmonton": [53.55, -113.49, "Edmonton"], "America/Winnipeg": [49.9, -97.14, "Winnipeg"],
    "America/Halifax": [44.65, -63.57, "Halifax"], "America/St_Johns": [47.56, -52.71, "St. John's"], "America/Indiana/Indianapolis": [39.77, -86.16, "Indianapolis"], "America/Kentucky/Louisville": [38.25, -85.76, "Louisville"],
    "America/Boise": [43.62, -116.2, "Boise"], "America/Puerto_Rico": [18.47, -66.11, "San Juan"], "America/Mexico_City": [19.43, -99.13, "Mexico City"], "America/Monterrey": [25.69, -100.32, "Monterrey"],
    "America/Tijuana": [32.51, -117.04, "Tijuana"], "America/Guatemala": [14.63, -90.51, "Guatemala City"], "America/Panama": [8.98, -79.52, "Panama City"], "America/Bogota": [4.71, -74.07, "Bogotá"],
    "America/Lima": [-12.05, -77.04, "Lima"], "America/Caracas": [10.48, -66.9, "Caracas"], "America/Santiago": [-33.45, -70.67, "Santiago"], "America/Argentina/Buenos_Aires": [-34.6, -58.38, "Buenos Aires"],
    "America/Sao_Paulo": [-23.55, -46.63, "São Paulo"], "America/Montevideo": [-34.9, -56.16, "Montevideo"], "America/Havana": [23.11, -82.37, "Havana"], "America/Jamaica": [18.0, -76.79, "Kingston"],
    "Europe/London": [51.51, -0.13, "London"], "Europe/Dublin": [53.35, -6.26, "Dublin"], "Europe/Lisbon": [38.72, -9.14, "Lisbon"], "Europe/Madrid": [40.42, -3.7, "Madrid"], "Europe/Paris": [48.86, 2.35, "Paris"],
    "Europe/Brussels": [50.85, 4.35, "Brussels"], "Europe/Amsterdam": [52.37, 4.9, "Amsterdam"], "Europe/Berlin": [52.52, 13.4, "Berlin"], "Europe/Zurich": [47.38, 8.54, "Zurich"], "Europe/Rome": [41.9, 12.5, "Rome"],
    "Europe/Vienna": [48.21, 16.37, "Vienna"], "Europe/Prague": [50.08, 14.44, "Prague"], "Europe/Warsaw": [52.23, 21.01, "Warsaw"], "Europe/Copenhagen": [55.68, 12.57, "Copenhagen"], "Europe/Stockholm": [59.33, 18.07, "Stockholm"],
    "Europe/Oslo": [59.91, 10.75, "Oslo"], "Europe/Helsinki": [60.17, 24.94, "Helsinki"], "Europe/Athens": [37.98, 23.73, "Athens"], "Europe/Istanbul": [41.01, 28.98, "Istanbul"], "Europe/Kiev": [50.45, 30.52, "Kyiv"],
    "Europe/Kyiv": [50.45, 30.52, "Kyiv"], "Europe/Bucharest": [44.43, 26.1, "Bucharest"], "Europe/Budapest": [47.5, 19.04, "Budapest"], "Europe/Moscow": [55.76, 37.62, "Moscow"], "Atlantic/Reykjavik": [64.15, -21.94, "Reykjavík"],
    "Africa/Casablanca": [33.57, -7.59, "Casablanca"], "Africa/Lagos": [6.52, 3.38, "Lagos"], "Africa/Cairo": [30.04, 31.24, "Cairo"], "Africa/Nairobi": [-1.29, 36.82, "Nairobi"], "Africa/Johannesburg": [-26.2, 28.05, "Johannesburg"],
    "Africa/Accra": [5.6, -0.19, "Accra"], "Africa/Addis_Ababa": [9.03, 38.74, "Addis Ababa"], "Asia/Dubai": [25.2, 55.27, "Dubai"], "Asia/Riyadh": [24.71, 46.68, "Riyadh"], "Asia/Tehran": [35.69, 51.39, "Tehran"],
    "Asia/Jerusalem": [31.77, 35.22, "Jerusalem"], "Asia/Karachi": [24.86, 67.0, "Karachi"], "Asia/Kolkata": [28.61, 77.21, "New Delhi"], "Asia/Calcutta": [28.61, 77.21, "New Delhi"], "Asia/Dhaka": [23.81, 90.41, "Dhaka"],
    "Asia/Kathmandu": [27.72, 85.32, "Kathmandu"], "Asia/Bangkok": [13.76, 100.5, "Bangkok"], "Asia/Jakarta": [-6.21, 106.85, "Jakarta"], "Asia/Singapore": [1.35, 103.82, "Singapore"], "Asia/Kuala_Lumpur": [3.14, 101.69, "Kuala Lumpur"],
    "Asia/Manila": [14.6, 120.98, "Manila"], "Asia/Ho_Chi_Minh": [10.82, 106.63, "Ho Chi Minh City"], "Asia/Hong_Kong": [22.32, 114.17, "Hong Kong"], "Asia/Shanghai": [31.23, 121.47, "Shanghai"], "Asia/Taipei": [25.03, 121.57, "Taipei"],
    "Asia/Seoul": [37.57, 126.98, "Seoul"], "Asia/Tokyo": [35.68, 139.69, "Tokyo"], "Asia/Kabul": [34.56, 69.21, "Kabul"], "Asia/Tashkent": [41.3, 69.24, "Tashkent"], "Asia/Almaty": [43.24, 76.95, "Almaty"],
    "Australia/Perth": [-31.95, 115.86, "Perth"], "Australia/Adelaide": [-34.93, 138.6, "Adelaide"], "Australia/Darwin": [-12.46, 130.84, "Darwin"], "Australia/Brisbane": [-27.47, 153.03, "Brisbane"],
    "Australia/Sydney": [-33.87, 151.21, "Sydney"], "Australia/Melbourne": [-37.81, 144.96, "Melbourne"], "Australia/Hobart": [-42.88, 147.33, "Hobart"], "Pacific/Auckland": [-36.85, 174.76, "Auckland"],
    "Pacific/Fiji": [-18.14, 178.44, "Suva"], "Pacific/Guam": [13.44, 144.79, "Hagåtña"] };
  const HOME = (() => { try { const z = Intl.DateTimeFormat().resolvedOptions().timeZone; return TZCITY[z] ? { lat: TZCITY[z][0], lon: TZCITY[z][1], name: TZCITY[z][2] } : null; } catch (e) { return null; } })();
  const localHM = (m) => new Date(m).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  let clockSun = "";
  // the visitor's own sun first (their exact spot once "Above me" has it, else their time zone's main city), then the crosshair's
  function updateClock() {
    $("#utc").textContent = "ZULU HOURS " + new Date().toISOString().slice(11, 19);
    const el = $("#sunrs"); if (!el) return;
    const rows = [], tips = [], now0 = Date.now();
    const you = me.lat || me.lon ? { lat: me.lat, lon: me.lon, name: "your location", exact: true } : HOME;
    if (you) { const t = sunTimes(you.lat, you.lon, now0), where = you.exact ? "AT YOUR LOCATION" : "NEAR " + you.name.toUpperCase();
      if (t.up || t.down) rows.push(`<b>${t.up ? "SUN UP" : "SUN DOWN"} ALL DAY ${where}</b>`);
      else { rows.push(`<b>${where}: SUNRISE ${t.rise} \u00b7 SUNSET ${t.set}</b>`); rows.push(`<i>${localHM(t.riseMs)} \u2013 ${localHM(t.setMs)} your time</i>`); }
      tips.push(you.exact ? "Yours: worked out from the location you shared with Above me, on this device only" : `Yours: from your device's time zone (${you.name}); use Above me for your exact spot. Nothing is sent anywhere`); }
    if (PLANET === "earth" && !replay.on) { const lat = Math.max(-89.9, Math.min(89.9, cam.lat)), lon = wrapLon(cam.lon), t = sunTimes(lat, lon, now0);
      rows.push(`<span>CROSSHAIR: ${t.up ? "SUN UP ALL DAY" : t.down ? "SUN DOWN ALL DAY" : `\u2191 ${t.rise} \u2193 ${t.set}`}</span>`);
      tips.push(`Crosshair: ${Math.abs(lat).toFixed(1)}\u00b0${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(1)}\u00b0${lon >= 0 ? "E" : "W"}, the centre of the view`); }
    const html = rows.join("");
    if (html !== clockSun) { clockSun = html; el.innerHTML = html; el.hidden = !html; el.title = tips.join(" \u00b7 ") + ". Times are today's, in Zulu (UTC) unless marked."; }
  }
  function tick() {
    requestAnimationFrame(tick);
    if (document.hidden) { last = now(); return; }
    // phones: while the page's panels cover most of the screen (window._tsCovered, set by index.html), draw one frame in
    // four; the skipped frames still move the clock on, so motion and the performance watch see ordinary frame times
    if (window._tsCovered && (++coverSkip & 3)) { last = now(); return; }
    const t = now(), raw = t - last, dt = Math.min(0.1, raw); last = t; frame++; watchPerf(raw);
    if (canvas.clientWidth !== W || canvas.clientHeight !== H) resize();
    updateTour(dt); updateFollow(); updateScenario(); updateReplay(dt); updateCamera(dt); wantDetail(dt);
    if (world) reveal = Math.min(1, reveal + dt / 2.4);
    if (frame % 120 === 1) { if (!replay.on && PLANET === "earth") SUN = sunDir(); updateClock(); }
    else if (frame % 20 === 0) updateClock();
    const live = !replay.on;                                       // live-only layers are hidden during the replay
    { const ms = live ? Date.now() : replayTime(); updateSky(ms); updateMoon(ms); }
    const moonView = L.moon.on && PLANET === "earth" ? moonOnScreen() : null;
    if (PLANET !== "earth") bodyTick();
    if (live) spawnVital(dt, t);
    if (evDirty) { M.events.set(evData); evDirty = false; }
    for (const s of [planes, ships, trains]) if (s.dirty && frame % 20 === 0) s.rebuild();

    gl.bindFramebuffer(gl.FRAMEBUFFER, RT.ms); gl.viewport(0, 0, RT.w, RT.h);
    gl.disable(gl.BLEND);
    pass(P_BG, { fbo: RT.ms, w: RT.w, h: RT.h }, (u) => { gl.uniform2f(u.uOff, cam.lon / 50, -cam.lat / 50); gl.uniform1f(u.uAsp, W / H); });
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    { const u = use(P_POINT, t); gl.uniform3fv(u.uCam, [0, 0, 0]); gl.uniform1f(u.uLift, 0); gl.uniform1f(u.uReveal, 1); gl.uniform1f(u.uSunMix, 0); gl.uniform1f(u.uWave, 0); gl.uniform1f(u.uTwinkle, 0.55); gl.uniform1f(u.uPx, RS); gl.uniformMatrix4fv(u.uMVP, false, SKYM);
      for (const m of [M.mw, M.faint, M.stars]) if (m && m.count) { gl.bindVertexArray(m.vao); gl.drawArrays(gl.POINTS, 0, m.count); } }
    if (L.sky.on && M.conLines) { const u = use(P_LINE, t); gl.uniformMatrix4fv(u.uMVP, false, SKYM); gl.uniform3fv(u.uCam, [0, 0, 0]); gl.uniform1f(u.uLift, 0); gl.uniform1f(u.uPulse, 0.35); gl.uniform1f(u.uFreq, 6); gl.uniform1f(u.uSpeed, 0.08); gl.uniform3fv(u.uHot, [0.9, 0.95, 1]); gl.uniform3fv(u.uTint, [0.75, 0.5, 1]); gl.uniform1f(u.uGradF, 9); gl.uniform1f(u.uGradMix, 0.5); gl.bindVertexArray(M.conLines.vao); gl.drawArrays(gl.LINES, 0, M.conLines.count); }
    if (moonView && moonView.behind) drawMoon(t);                   // the Moon beyond the Earth goes down first, so the Earth covers it
    if (PLANET === "earth") { gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); drawSkyWorlds(true); gl.blendFunc(gl.SRC_ALPHA, gl.ONE); }
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (PLANET !== "moon" && PLANET !== "sun") { const u = P_ATMO.u; gl.useProgram(P_ATMO.p); gl.uniform1f(u.uMars, PLANET === "mars" ? 1 : 0); gl.uniformMatrix4fv(u.uProj, false, PROJ); gl.uniform1f(u.uD, viewD); gl.uniform1f(u.uS, viewD / Math.sqrt(viewD * viewD - 1));
      gl.uniform3f(u.uSunV, VIEW[0] * SUN[0] + VIEW[4] * SUN[1] + VIEW[8] * SUN[2], VIEW[1] * SUN[0] + VIEW[5] * SUN[1] + VIEW[9] * SUN[2], VIEW[2] * SUN[0] + VIEW[6] * SUN[1] + VIEW[10] * SUN[2]);
      gl.bindVertexArray(quad.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    if (PLANET !== "earth") drawBody(t); else {
    const painted = L.paint.on && PAINT.tex.ready;
    if (L.paint.on) wantPaint();
    if (painted) { PAINT.fade = Math.min(1, (PAINT.fade || 0) + dt * 1.6); drawSphere(PAINT.tex, [0, 0, 0], 1, IDENT, SUN, 2, 0.16, PAINT.fade, DET); }   // the painted Earth, under everything else, fading in once it arrives
    drawLines(M.grid, t, { tint: [0.2, 0.7, 1], gradF: 4, gradMix: 0.6 });
    if (L.temp.on && live && M.temp) drawPoints(M.temp, t, { reveal, twinkle: 0.2, alpha: painted ? 0.55 : 1 });      // temperature recolours the land and sea dots
    if (DET.alpha < 0.6) drawLines(M.coast, t, { lift: 0.0005, tint: [0.25, 0.9, 1], gradF: 5, gradMix: 0.7, pulse: painted ? 0 : 0.5, freq: 1.5, speed: 0.12, hot: [0.8, 1, 1] });   // over the painting, a steady outline
    if (L.pop.on) drawPoints(M.lights, t, { lift: 0.0008, sun: 2, twinkle: 0.5 });
    if (L.roads.on) { stepRoadFlow(t); drawLines(M.roads, t, { lift: 0.001, pulse: 1, freq: 28, speed: 0.55, hot: [1, 0.95, 0.7], tint: [1, 0.3, 0.45], gradF: 30 }); drawPoints(M.roadFlow, t, { lift: 0.0016, twinkle: 0.25 }); drawPoints(M.roadLive, t, { lift: 0.0022, twinkle: 0.6 }); }
    if (L.rail.on) drawLines(M.rails, t, { lift: 0.0012, pulse: 1, freq: 20, speed: 0.4, hot: [0.95, 1, 0.7], tint: [0.2, 0.95, 0.75], gradF: 24 });
    if (L.net.on) {
      drawLines(M.cables, t, { lift: 0.0016, pulse: 1.3, freq: 7, speed: 0.6, hot: [1, 1, 1], tint: [0.75, 0.3, 1], gradF: 9 });
      if (DCMODE) { drawLines(M.dcLinks, t, {}); drawOther(M.dcFlow, P_FLOWLOW, t); drawOther(M.dcPath, P_PATHFLOW, t); drawPoints(M.dcRouters, t, { lift: 0.0028, twinkle: 0.35 }); }
      drawDcs(t);
    }
    if (L.ships.on) { drawPoints(M.ports, t, { lift: 0.0018, twinkle: 0.3 }); if (live) drawOther(ships.mesh, P_MOVER, t); }
    if (L.rail.on && live) drawOther(trains.mesh, P_MOVER, t);
    if (L.routes.on) { drawLines(M.arcs, t, { tint: [1, 0.55, 0.8], gradF: 3.1416, gradMix: 1 }); drawOther(M.flow, P_FLOW, t); drawPoints(M.airports, t, { lift: 0.0025, twinkle: 0.2 }); }
    if (L.planes.on && live) drawOther(planes.mesh, P_MOVER, t);
    if (L.cur.on && live) drawLines(M.cur, t, { lift: 0, pulse: 1, freq: 3, speed: 0.2, hot: [0.85, 1, 1] });
    if (L.surf.on && live) { drawLines(M.swell, t, { pulse: 1, freq: 2, speed: 0.5, hot: [1, 1, 0.9] }); drawPoints(M.surfPts, t, { lift: 0.003, twinkle: 0.5 }); }
    if (L.tide.on && live) { drawLines(M.tideLines, t, { pulse: 1.3, freq: 1, speed: 0.6, hot: [1, 1, 1] }); drawPoints(M.tideHeads, t, { twinkle: 0.4 }); }
    if (L.wind.on && live) { drawLines(M.wind, t, { pulse: 1, freq: 1, speed: 0.4, hot: [1, 1, 1] }); drawLines(M.jet, t, { pulse: 1.1, freq: 1, speed: 0.55, hot: [1, 1, 0.9] }); }
    if (L.clouds.on && live) drawPoints(M.clouds, t, { sun: 1, twinkle: 0.35 });
    if (L.rain.on && live) drawOther(M.rain, P_RAIN, t);
    if (L.power.on) drawPoints(M.power, t, { lift: 0.002, twinkle: 0.45, keep: KEEP, big: 2.0 });
    if (L.mil.on) drawPoints(M.mil, t, { lift: 0.0024, twinkle: 0.4, keep: KEEP, big: 1.45 });
    if (L.quakes.on) drawPoints(M.quakes, t, { lift: 0.003, twinkle: 0.95 });
    if (L.events.on) drawPoints(M.eonet, t, { lift: 0.004, twinkle: 0.8 });
    if (SCN.on) drawScenario(t);
    if (!live && L.planes.on) drawHistory(t);                        // the day's recorded air traffic, during the replay
    if (REL.m && REL.m.count && REL.for && REL.for === sel) drawLines(REL.m, t, { lift: 0.003, pulse: 1.6, freq: 2.2, speed: 0.9, hot: [1, 1, 1] });
    if (L.aurora.on && live) drawPoints(M.aurora, t, { twinkle: 0.95 });
    drawMore(t, live);
    if (L.sats.on && M.sats) { const u = use(P_SAT, t), rt = live ? Date.now() : replayTime(); if (!live) gl.uniform1f(u.uNow, t + (rt - Date.now()) / 1000); gl.uniform1f(u.uGmst, gmst(rt)); gl.uniform4f(u.uTint, 0, 0, 0, 0); gl.uniform1f(u.uSz, 1); gl.bindVertexArray(M.sats.vao); gl.drawArrays(gl.POINTS, 0, M.sats.count); }
    if (L.space.on && live) {
      if (t - issPathAt > 5 && SATS.length) { issPathAt = t; buildIssPath(); }
      drawLines(M.issPath, t, { lift: 0, pulse: 1.2, freq: 1.2, speed: 0.25, hot: [1, 1, 1] });   // pulses run the way the station flies
      drawOther(iss.mesh, P_MOVER, t); }
    if (L.pop.on) { drawLines(M.popLines, t, { pulse: 0.9, freq: 1, speed: 0.45, hot: [1, 1, 1] }); drawPoints(M.popDots, t, { twinkle: 0.55 }); }
    if (L.vital.on && live) drawOther(M.events, P_EVENT, t);
    if (L.moon.on) drawPoints(M.sublunar, t, { lift: 0.004, twinkle: 0.6 });
    if (L.markets.on) { drawLines(M.stockLines, t, { pulse: 1.4, freq: 1, speed: 0.7, hot: [1, 1, 1] }); drawPoints(M.stockHeads, t, { twinkle: 0.6 }); drawPoints(M.xRings, t, { lift: 0.001, twinkle: 0.9 }); drawLines(M.spikes, t, { pulse: 1.5, freq: 1, speed: 0.9, hot: [1, 1, 1] }); drawPoints(M.heads, t, { twinkle: 0.5 }); }

    if (moonView && !moonView.behind) drawMoon(t);                  // the Moon on the camera's side of the Earth goes down last
    if (PLANET === "earth") drawSkyWorlds(false);
    }

    // resolve the anti-aliased picture, bloom it at three sizes, then tone-map to the screen
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, RT.ms); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, RT.scene.fbo);
    gl.blitFramebuffer(0, 0, RT.w, RT.h, 0, 0, RT.w, RT.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.disable(gl.BLEND);
    blur(RT.b1, RT.scene, 0.11); blur(RT.b2, RT.b1[0], 0.0); blur(RT.b3, RT.b2[0], 0.0);
    pass(P_COMP, null, (u) => { bindTex(0, RT.scene, u.uScene); bindTex(1, RT.b1[0], u.uB1); bindTex(2, RT.b2[0], u.uB2); bindTex(3, RT.b3[0], u.uB3); gl.uniform1f(u.uTime, t % 100); gl.uniform2f(u.uRes, RT.w, RT.h); });
    gl.enable(gl.BLEND);
    gl.bindVertexArray(null);
    if (frame % 2 === 0) { layoutLabels(); layoutSky(); layoutMoon(); layoutBody(); layoutIss(); layoutSkyWorlds(); layoutScenario(); }
    trackSel(t); trackMe(); if (frame % 15 === 0) updateHead(dt * 15); if (me.on && frame % 60 === 0) renderMe();
  }

  /* ---------- data ---------- */
  const getJson = async (url) => { const r = await fetch(url, { cache: "no-cache" }); if (!r.ok) throw new Error(r.status); return r.json(); };
  getJson("../data/globe/world.json").then(buildWorld).catch(() => { reveal = 1; for (const id of ["routes", "ships", "rail", "roads", "net", "pop", "vital", "power", "mil"]) L[id].status("off", "first data sync in progress, check back in a few minutes"); });
  const loadMarkets = () => getJson("../data/globe/markets.json").then(buildMarkets).catch(() => { if (!MK) L.markets.status("off", "first data sync in progress"); });
  loadMarkets(); setInterval(loadMarkets, 5 * 60000); loadStocks(); setInterval(loadStocks, 5 * 60000); loadWeather(); setInterval(loadWeather, 30 * 60000); setTimeout(loadOcean, 600); setInterval(loadOcean, 20 * 60000);
  getJson("../data/globe/sky.json").then(buildSky).catch(() => L.sky.status("off", "star catalogue could not be loaded"))
    .then(() => fetch("../data/globe/stars.bin")).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject())).then(buildFaint).catch(() => {});
  getJson("../data/globe/moon.json").then(buildMoon).catch(() => {});
  setTimeout(() => loadInto(LUNA.tex, "../data/globe/moon-1k.jpg"), 2500);                 // the small Moon map, for the Moon beside the Earth
  if (BODIES[QS.get("planet")] && !EMBED) setPlanet(QS.get("planet"), QS.has("at"));   // a shared view of Mars or the Moon keeps its own camera
  if (DCMODE && $("#cta")) { $("#cta").href = ODC_BASE + "map.html"; $("#cta").textContent = "Open the full map \u2192"; }
  if (EMBED) setTimeout(startTour, DCMODE ? 2500 : 9000);                           // the embedded preview tours by itself, on a loop
  else if (QS.has("tour")) setTimeout(startTour, 7000);              // world-pulse.html?tour starts the tour by itself
  if (/[?&]board/.test(location.search)) { $("#board").hidden = false; $("#panel").open = false; }
  L.planes.status("off", "connecting to live feed"); L.rain.status("off", "loading the latest satellite image");

  const spinBtn = $("#spinBtn");
  if (spinBtn) {
    spinBtn.onclick = () => {
      spinPaused = !spinPaused;
      spinBtn.setAttribute("aria-pressed", String(spinPaused));
      spinBtn.classList.toggle("on", spinPaused);
      spinBtn.innerHTML = spinPaused ? "&#9654; Resume spin" : "&#10074;&#10074; Pause spin";
    };
  }
  const setAllLayers = (val) => {
    for (const k of Object.keys(L)) {
      L[k].on = val;
      if (L[k].el) L[k].el.setAttribute("aria-pressed", String(val));
    }
  };
  const allBtn = $("#allLayersBtn"), clrBtn = $("#clearLayersBtn");
  if (allBtn) allBtn.onclick = () => setAllLayers(true);
  if (clrBtn) clrBtn.onclick = () => setAllLayers(false);

  setTimeout(loadDebris, 3000); setTimeout(loadExtra, 2600); setInterval(loadExtra, 600000); setInterval(loadDebris, 6 * 3600000);
  setTimeout(pollPlanes, 1200); setTimeout(pollSnapshot, 600); setTimeout(pollShips, 2500); setTimeout(pollTrains, 3500); setTimeout(pollRoads, 4500); setTimeout(pollRain, 800); setTimeout(pollQuakes, 1500); setTimeout(pollEvents, 2000); setTimeout(pollAurora, 3000); setTimeout(pollIss, 1000); setTimeout(pollClouds, 1800); loadSats();
  tick();
})();
