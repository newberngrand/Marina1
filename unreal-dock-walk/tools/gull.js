// A ring-billed gull, built feather by feather. Loaded by capture.js.
// Everything here is in centimeters: x toward the bill, y up, z to the bird's right.
//   fly    wings held straight out and flat; the gull material in Unreal bends them to flap (its UVs mark the wing: v = 1)
//   stand  standing with its wings folded, feet at y = 0;  head: its head, turning about HEAD
export const HEAD = [9.6, 21.8];
export function gull(T, put) {
  const CM = 1 / 30.48, WHITE = [0.86, 0.86, 0.84], GREY = [0.36, 0.39, 0.42], BLACK = [0.012, 0.012, 0.014], YELLOW = [0.78, 0.55, 0.05], LEG = [0.62, 0.48, 0.08];
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * Math.max(0, Math.min(1, t))), step = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const add = (G, pos, idx, col, wing) => {
    const g = new T.BufferGeometry(), n = pos.length / 3, uv = []; for (let i = 0; i < n; i++) uv.push(0, wing ? 0 : 1); // the writer flips v
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new T.Float32BufferAttribute(col, 3)); g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals(); g.scale(CM, CM, CM); put(G, g, 'Gull');
  };
  const spline = (S, t) => { // smooth curve through the sections
    const f = t * (S.length - 1), i = Math.min(S.length - 2, Math.floor(f)), u = f - i, p = [S[Math.max(0, i - 1)], S[i], S[i + 1], S[Math.min(S.length - 1, i + 2)]];
    return S[0].map((_, k) => 0.5 * (2 * p[1][k] + (p[2][k] - p[0][k]) * u + (2 * p[0][k] - 5 * p[1][k] + 4 * p[2][k] - p[3][k]) * u * u + (3 * p[1][k] - p[0][k] - 3 * p[2][k] + p[3][k]) * u ** 3));
  };
  // a rounded body along a curve: sections are [x, y, half width, half height, (z)]
  const loft = (G, S, color, { rings = 48, sides = 28, wing = false, side = 1 } = {}) => {
    const pos = [], col = [], idx = [];
    for (let i = 0; i <= rings; i++) {
      const t = i / rings, s = spline(S, t), a = spline(S, Math.max(0, t - 0.01)), b = spline(S, Math.min(1, t + 0.01)), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / l, ny = (b[0] - a[0]) / l;
      for (let j = 0; j < sides; j++) {
        const q = j / sides * 2 * Math.PI, w = Math.sin(q) * Math.max(0.02, s[2]), h = Math.cos(q) * Math.max(0.02, s[3]);
        const p = [s[0] + nx * h, s[1] + ny * h, (s[4] || 0) + w]; pos.push(p[0], p[1], p[2] * side); col.push(...color(p, Math.cos(q), t, Math.sin(q)));
      }
    }
    const f = (a, b, c) => side > 0 ? idx.push(a, b, c) : idx.push(a, c, b);
    for (let i = 0; i < rings; i++) for (let j = 0; j < sides; j++) { const a = i * sides + j, b = i * sides + (j + 1) % sides, c = a + sides, d = b + sides; f(a, b, c); f(b, d, c); }
    for (let j = 1; j + 1 < sides; j++) { const o = rings * sides; f(0, j + 1, j); f(o, o + j, o + j + 1); }
    add(G, pos, idx, col, wing);
  };
  // one feather: base point, direction, which way its face looks, length, width, color(t along, u across, top or bottom); sharp makes a pointed tip
  const V = (x, y, z) => new T.Vector3(x, y, z);
  const feather = (G, base, dir, face, len, wid, color, { sharp = 0, droop = 0, roll = 0, wing = false, side = 1, shape = null, thick = 0.05 } = {}) => {
    const d = V(...dir).normalize(), n0 = V(...face); n0.addScaledVector(d, -n0.dot(d)).normalize(); const n = n0.clone().applyAxisAngle(d, roll), a = d.clone().cross(n), rows = 12, cols = 6, tone = 0.93 + rnd() * 0.12;
    [1, -1].forEach(up => {
      const pos = [], col = [], idx = [];
      for (let i = 0; i <= rows; i++) for (let j = 0; j <= cols; j++) {
        const t = i / rows, u = j / cols * 2 - 1, tip = t > 0.7 ? Math.sqrt(Math.max(0, 1 - ((t - 0.7) / 0.3) ** 2)) : 1, w = wid * (0.55 + 0.45 * step(0, 0.25, t)) * (tip * (1 - sharp) + sharp * (1 - step(0.35, 1.02, t)) ** 0.8);
        const p = V(...base).addScaledVector(d, len * t * (1 - 0.03 * u * u)).addScaledVector(a, u * w / 2).addScaledVector(n, -0.1 * wid * u * u - droop * t * t + up * thick);
        if (shape) shape(p);
        pos.push(p.x, p.y, p.z * side); const c = color(t, u, up), shaft = Math.abs(u) < 0.1 ? 0.9 : 1, edge = 1 - 0.16 * Math.abs(u) ** 3; col.push(...c.map(v => v * tone * shaft * edge));
      }
      for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { const p = i * (cols + 1) + j, q = p + cols + 1, f = (x, y, z) => (up > 0) === (side > 0) ? idx.push(x, y, z) : idx.push(x, z, y); f(p, p + 1, q); f(p + 1, q + 1, q); }
      add(G, pos, idx, col, wing);
    });
  };
  const ball = (G, x, y, z, r, c) => { const g = new T.SphereGeometry(r, 14, 10); g.translate(x, y, z); const n = g.attributes.position.count, k = []; for (let i = 0; i < n; i++) k.push(...c); add(G, Array.from(g.attributes.position.array), Array.from(g.index.array), k); };
  const white = (p, up) => mix(WHITE, [0.7, 0.71, 0.72], -up * 0.25);

  // head and bill, drawn with the back of the head at x = 0; the bill is yellow with the black ring
  const head = (G, x, y) => {
    loft(G, [[-4.2, -2.4, 0.4, 0.5], [-2.8, -1.1, 2.4, 2.5], [-0.4, 0.2, 2.95, 2.95], [2, 0.45, 2.75, 2.7], [4.1, 0.2, 2.1, 2.05], [5.4, -0.15, 1.25, 1.35], [6.1, -0.35, 0.8, 0.95]].map(s => [s[0] + x, s[1] + y, s[2], s[3]]), white, { rings: 30 });
    const bill = t => t > 0.62 && t < 0.8 ? BLACK : t >= 0.8 ? [0.8, 0.55, 0.12] : YELLOW;
    loft(G, [[5.2, 0.05, 0.75, 0.62], [7, -0.05, 0.55, 0.52], [8.7, -0.1, 0.42, 0.5], [9.9, -0.35, 0.28, 0.42], [10.5, -0.95, 0.08, 0.14]].map(s => [s[0] + x, s[1] + y, s[2], s[3]]), (p, u, t) => bill(t), { rings: 40, sides: 16 });
    loft(G, [[5.0, -0.55, 0.66, 0.5], [7, -0.6, 0.48, 0.42], [8.7, -0.72, 0.33, 0.4], [9.6, -0.72, 0.08, 0.1]].map(s => [s[0] + x, s[1] + y, s[2], s[3]]), (p, u, t) => t > 0.66 && t < 0.88 ? BLACK : YELLOW.map(v => v * 0.9), { rings: 40, sides: 16 });
    [-1, 1].forEach(s => { ball(G, x + 2.9, y + 0.95, s * 2.12, 0.46, [0.1, 0.025, 0.015]); ball(G, x + 2.92, y + 0.96, s * 2.2, 0.41, [0.5, 0.42, 0.16]); ball(G, x + 2.94, y + 0.97, s * 2.35, 0.3, [0.004, 0.004, 0.004]); });
  };
  const tail = (G, x, y, tilt, fan, n = 12) => { for (let i = 0; i < n; i++) { const a = (i / (n - 1) - 0.5) * 2, r = Math.abs(a); feather(G, [x, y - r * 0.5 - (i % 2) * 0.05, a * 1.8], [-Math.cos(a * fan), tilt, Math.sin(a * fan)], [0, 1, 0], 13.4 - r * 0.8, 3.1, () => WHITE, { roll: a * 0.1 }); } };

  // ---- in flight
  const fly = {};
  loft(fly, [[-15.5, 0.7, 0.5, 0.4], [-12, 0.5, 2.6, 1.7], [-6, 0, 4.7, 3.9], [1, -0.4, 5.6, 5.0], [7, -0.3, 5.3, 4.9], [11.5, 0.3, 4.2, 4.1], [15, 0.9, 3.4, 3.4], [18, 1.2, 2.9, 2.9], [19.5, 1.2, 1.5, 1.5]], (p, up) => mix(white(p, up), GREY, step(0.25, 0.6, up) * step(-12, -8, p[0]) * (1 - step(7, 10.5, p[0]))));
  head(fly, 17.2, 1.3); tail(fly, -12.5, 0.8, 0.0, 0.42);
  [-1, 1].forEach(s => loft(fly, [[-9, -3.0, 0.4, 0.4], [-12, -2.2, 0.5, 0.45], [-15, -1.4, 0.45, 0.4], [-18.5, -1.0, 1.0, 0.18], [-20, -0.9, 0.5, 0.1]].map(q => [...q, s * 1.3]), () => LEG, { rings: 14, sides: 10 })); // feet tucked under the tail
  const lead = z => z < 22 ? 6.5 + 5.5 * Math.sin((z - 3) / 19 * Math.PI / 2) : 12 - 17 * ((z - 22) / 37) ** 1.7; // front edge of the wing, z out from the middle of the bird
  const arch = p => { const c = (lead(Math.min(58, Math.max(3, Math.abs(p.z)))) - p.x) / 17; p.y += 1.3 * Math.sin(Math.PI * Math.min(1, Math.max(0, c + 0.12))) - 0.9 * Math.max(0, c - 0.4); };
  for (const side of [1, -1]) {
    const o = { wing: true, side, shape: arch }, back = z => { const a = step(16, 50, z) * 1.02 + step(24, 40, z) * 0.16; return [-Math.cos(a), 0, Math.sin(a)]; };
    // arm and hand: a smooth rounded front edge that the feathers grow from
    const pos = [], col = [], idx = [], NZ = 44, NC = 22;
    for (let i = 0; i <= NZ; i++) for (let j = 0; j < NC; j++) {
      const z = 2.5 + i / NZ * 46, q = j / NC * 2 * Math.PI, ch = (8.6 - 5.8 * step(18, 48, z)) * (1 - 0.75 * step(43, 48.5, z)), c = (1 - Math.cos(q)) / 2, th = (1.25 - 0.85 * step(6, 44, z)) * Math.sin(q) * Math.sqrt(1 - c * 0.92) * 1.25;
      const p = V(lead(z) + 0.2 - c * ch, th + 0.25, z); arch(p); pos.push(p.x, p.y, p.z * side);
      col.push(...(Math.sin(q) > 0 ? mix(GREY.map(v => v * (0.95 + 0.08 * Math.sin(z * 2.1 + c * 9))), WHITE, 1 - step(0.0, 0.1, c)) : mix(WHITE, GREY, 0.12 * step(20, 45, z))));
    }
    for (let i = 0; i < NZ; i++) for (let j = 0; j < NC; j++) { const a = i * NC + j, b = i * NC + (j + 1) % NC, c = a + NC, d = b + NC; side > 0 ? idx.push(a, c, b, b, c, d) : idx.push(a, b, c, b, d, c); }
    add(fly, pos, idx, col, true);
    // long flight feathers of the arm: grey above, white tips
    for (let i = 0; i < 19; i++) { const z = 3.5 + i * 1.32; feather(fly, [lead(z) - 5, 0.1 + i * 0.006, z], back(z), [0, 1, 0], 13.2 - 1.5 * step(12, 28, z), 2.9, (t, u, up) => mix(up > 0 ? GREY : [0.62, 0.64, 0.66], WHITE, step(0.8, 0.88, t)), { ...o, roll: 0.05, droop: 0.4 }); }
    // the ten primaries: black ends, more toward the front, with white spots
    for (let i = 0; i < 10; i++) {
      const k = i / 9, z = 27.5 + 17.5 * k, a = 0.42 + 0.93 * k ** 0.85, len = 14.5 + 6.2 * Math.sin(k * 2.2), black = 1.02 - 0.12 - 0.62 * k ** 1.4;
      feather(fly, [lead(z) - 1.9 + 0.9 * k, 0.2 + i * 0.03, z], [-Math.cos(a), 0, Math.sin(a)], [0, 1, 0], len, 3.0 - 0.5 * k, (t, u, up) => { const g = up > 0 ? GREY : [0.6, 0.62, 0.64]; let c = mix(g, BLACK.map(v => v * (up > 0 ? 1 : 2.5)), step(black - 0.03, black + 0.03, t + 0.05 * Math.abs(u))); if (i > 7 && t > 0.74 && t < 0.87 && Math.abs(u) < 0.75) c = WHITE; else if (i <= 7 && t > 0.965) c = WHITE; return c; }, { ...o, sharp: 0.35 + 0.25 * k, roll: 0.05, droop: -0.5 * k });
    }
    // shorter covering feathers, two rows above and one below
    for (let i = 0; i < 24; i++) { const z = 3.2 + i * 1.62; feather(fly, [lead(z) - 3.6 + 1.5 * step(24, 42, z), 0.55, z], back(z), [0, 1, 0], 7.6 - 2.6 * step(24, 42, z), 2.7, () => GREY, { ...o, roll: 0.06, thick: 0.03 }); }
    for (let i = 0; i < 24; i++) { const z = 3 + i * 1.55; feather(fly, [lead(z) - 1.8 + 0.9 * step(24, 40, z), 0.95 - 0.4 * step(8, 40, z), z], back(z), [0, 1, 0], 5.4 - 2.2 * step(24, 40, z), 2.4, () => GREY.map(v => v * 1.05), { ...o, roll: 0.05, thick: 0.03 }); }
    for (let i = 0; i < 24; i++) { const z = 3.2 + i * 1.62; feather(fly, [lead(z) - 3.4 + 1.5 * step(24, 42, z), -0.35, z], back(z), [0, 1, 0], 7 - 2.6 * step(24, 42, z), 2.8, () => WHITE, { ...o, roll: 0.06, thick: 0.03 }); }
  }

  // ---- standing
  const stand = {}, hd = {};
  loft(stand, [[-17, 10.6, 0.5, 0.5], [-13, 11.4, 2.6, 2.1], [-7, 12.4, 4.6, 4.2], [-0.5, 13.6, 5.6, 5.5], [4.6, 15.6, 5.4, 5.6], [7.6, 18.0, 4.8, 5.1], [9.0, 20.2, 4.0, 4.3], [9.7, 22.3, 3.3, 3.5], [10.1, 24.0, 2.75, 2.8], [10.2, 25.4, 1.6, 1.5]], (p, up) => mix(white(p, up), GREY, step(0.3, 0.65, up) * step(-12, -8, p[0]) * (1 - step(4, 7, p[0]))), { rings: 60 });
  tail(stand, -13, 11.6, -0.14, 0.12);
  [-1, 1].forEach(side => {
    // the folded wing: one smooth shape, with the overlapping feathers drawn on it, a white crescent, then the black tips
    const lay = p => { // edges of overlapping feathers, in rows that get longer toward the tail
      const x = 9 - p[0], y = p[1] - 0.17 * p[0], row = Math.sqrt(Math.max(0, x)) * 2.1, i = Math.floor(row), q = (y / (1.5 + 0.12 * i) + i * 0.5) % 1, u = Math.abs((q + 1) % 1 - 0.5) * 2, e = (row - i) - (1 - 0.45 * u * u);
      return 1 + 0.06 * step(-0.10, -0.01, e) * (1 - step(0, 0.03, e)) - 0.10 * step(0, 0.03, e) * (1 - step(0.05, 0.3, e));
    };
    loft(stand, [[8.8, 17.0, 0.3, 0.8, 3.3], [7.0, 16.7, 1.7, 3.2, 3.9], [2.5, 15.7, 2.3, 4.5, 4.0], [-3, 14.6, 2.2, 4.4, 3.6], [-8.5, 13.7, 1.8, 3.5, 2.6], [-14, 12.9, 1.0, 2.0, 1.6], [-18, 12.3, 0.25, 0.6, 1.0]],
      (p, up, t) => mix(mix(GREY.map(v => v * lay(p)), WHITE, 1 - step(0.02, 0.09, t)), WHITE, step(-13.2, -14.0, p[0]) * step(0.6, 0.2, Math.abs(up)) + (p[1] < 11.2 + 0.1 * p[0] ? 0.5 : 0)), { side, rings: 150, sides: 90 });
    // wing tips: black, white-spotted, crossing above the tail
    for (let i = 0; i < 6; i++) feather(stand, [-10.5 - i * 0.5, 13.9 - i * 0.24, 1.9 - i * 0.05], [-1, -0.05 - i * 0.012, -0.09], [0, 0.55, 1], 12 + i * 1.55, 2.7, (t) => t > 0.93 ? WHITE : BLACK, { side, sharp: 0.45, roll: 0.05 });
    // legs and webbed feet
    const z = 2.3 * side;
    loft(stand, [[-0.2, 10.4, 2.3, 2.6], [0.4, 8.4, 1.5, 1.6], [0.6, 6.9, 0.7, 0.75], [0.6, 6.3, 0.35, 0.4]].map(q => [...q, 2.3]), white, { side, rings: 10, sides: 12 });
    loft(stand, [[0.6, 7, 0.36, 0.4], [0.2, 4, 0.33, 0.36], [0, 3.6, 0.4, 0.45], [0.2, 0.6, 0.34, 0.38], [0.6, 0.3, 0.4, 0.3]].map(q => [...q, 2.3]), () => LEG, { side, rings: 20, sides: 10 });
    [-0.42, 0, 0.42].forEach(a => loft(stand, [[0.2, 0.42, 0.34, 0.34, z], [2.5, 0.3, 0.27, 0.26, z + Math.sin(a) * 2.6], [4.6, 0.22, 0.2, 0.2, z + Math.sin(a) * 4.8], [5.3, 0.12, 0.05, 0.08, z + Math.sin(a) * 5.5]], () => LEG, { rings: 14, sides: 8 }));
    const web = []; [[0.4, 0], [4.4, -1.95], [3.9, -1], [4.6, 0], [3.9, 1], [4.4, 1.95]].forEach(q => web.push(q[0], 0.22, z + q[1])); add(stand, web, [0, 2, 1, 0, 3, 2, 0, 4, 3, 0, 5, 4], Array(6).fill(LEG.map(v => v * 0.8)).flat());
  });
  head(hd, 0.5, 2.0);
  return { fly, stand, head: hd };
}
