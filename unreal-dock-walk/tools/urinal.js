// The Zurn Z.UR1.S wall urinal with its battery flush valve, modelled from the catalog photo and sizes: 18.5 in wide,
// 14.25 in deep. The height (28 in) and the valve's sizes were measured off the photo. Asked for by the marina, at slip A30.
// Inches: x across, y up from the bottom of the china, z out from the wall. Loaded by capture.js.
// It hangs on a small tiled wall panel that stands on the dock, so that it has something to hang on.
export const LIP = 24; // height of the china's front lip above the dock, the usual height for a wall urinal
export function urinal(T, put) {
  const G = {}, IN = 1 / 12, CHINA = '#f6f5f1', UP = LIP - 2.6;
  const add = (g, mat, color) => { g.translate(0, UP, 0); g.scale(IN, IN, IN); put(G, g, mat, color); };
  const at = (g, x, y, z) => (g.translate(x, y, z), g);
  const mix = (a, b, t) => a + (b - a) * t, curve = (keys, y) => { // smooth line through [height, value] points
    let i = 0; while (i < keys.length - 2 && y > keys[i + 1][0]) i++;
    const [a, b] = [keys[i], keys[i + 1]], s = k => k < 1 ? (keys[1][1] - keys[0][1]) / (keys[1][0] - keys[0][0]) : k > keys.length - 2 ? (keys[k][1] - keys[k - 1][1]) / (keys[k][0] - keys[k - 1][0])
      : (() => { const p = (keys[k][1] - keys[k - 1][1]) / (keys[k][0] - keys[k - 1][0]), q = (keys[k + 1][1] - keys[k][1]) / (keys[k + 1][0] - keys[k][0]); return p * q <= 0 ? 0 : 2 * p * q / (p + q); })();
    const h = b[0] - a[0], t = Math.max(0, Math.min(1, (y - a[0]) / h)), t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * a[1] + (t3 - 2 * t2 + t) * h * s(i) + (3 * t2 - 2 * t3) * b[1] + (t3 - t2) * h * s(i + 1);
  };

  // ---- the china: one skin that runs up the outside, over the rim, and down into the bowl ----
  const H = 28, HALF = 9.25;
  const width = [[0, 5.0], [1.2, 6.3], [3.2, 7.6], [6, 8.3], [12, 8.75], [H, HALF]], front = [[0, 12.6], [2.6, 14.25], [6, 12.9], [12, 11.7], [20, 11.3], [H, 10.6]]; // the sides lean in and the lip reaches out toward the bottom
  // a grid of (across, up) points on the front; the bowl's opening is a rounded rectangle, and inside it the depth falls away to the back wall
  const OPEN = { lo: 2.2, hi: 21.9, r: 1.5 }, BAND = { lo: -9, hi: 26.9, r: 1.0 };   // the bowl, and the shallow recess that carries the badge above it
  const across = y => curve(width, y) - 1.45;
  const inside = (o, x, y) => { const cy = (o.lo + o.hi) / 2, hy = (o.hi - o.lo) / 2, qx = Math.abs(x) - across(y) + o.r, qy = Math.abs(y - cy) - hy + o.r; return o.r - Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - Math.min(Math.max(qx, qy), 0); }; // inches in from the edge
  const ease = (n, a, b) => { const t = Math.max(0, Math.min(1, (n - a) / (b - a))); return t * t * (3 - 2 * t); };
  const back = (x, y) => { const floor = 2.2 + Math.max(0, 7.5 - y) ** 2 * 0.19; return floor + (x / 7) ** 2 * 2.4; }; // curved back wall that sweeps forward into the lip
  const depth = (x, y) => {
    const w = curve(width, y), f = curve(front, y), e = w - Math.abs(x), top = H - y, R = 1.1, soft = q => q >= R ? 0 : R - Math.sqrt(Math.max(0, R * R - (R - q) ** 2));
    let z = f - soft(e) - soft(top);
    z -= 1.0 * ease(inside(BAND, x, y), -0.35, 0.75) * ease(y, 5, 13);
    z = mix(z, Math.min(z, back(x, y)), ease(inside(OPEN, x, y), -0.4, 1.5));
    return z;
  };
  const NX = 150, NY = 210, pos = [], idx = [], id = (i, j) => j * (NX + 1) + i;
  const spread = t => { const s = 2 * t - 1; return Math.sign(s) * (1 - (1 - Math.abs(s)) ** 1.35); }; // more points near the edges
  for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) { const v = (spread(j / NY) + 1) / 2, y = v * H, x = spread(i / NX) * curve(width, y); pos.push(x, y, depth(x, y)); }
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const a = id(i, j), b = id(i + 1, j), c = id(i, j + 1), d = id(i + 1, j + 1); idx.push(a, b, d, a, d, c); }
  const edge = []; for (let i = 0; i <= NX; i++) edge.push(id(i, 0)); for (let j = 1; j <= NY; j++) edge.push(id(NX, j)); for (let i = NX - 1; i >= 0; i--) edge.push(id(i, NY)); for (let j = NY - 1; j > 0; j--) edge.push(id(0, j));
  const skirt = pos.length / 3; edge.forEach(k => pos.push(pos[k * 3], pos[k * 3 + 1], 0));
  edge.forEach((k, i) => { const n = (i + 1) % edge.length, a = k, b = edge[n], c = skirt + i, d = skirt + n; idx.push(a, c, b, b, c, d); });
  const china = new T.BufferGeometry(); china.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); china.setIndex(idx); china.computeVertexNormals(); add(china, 'China', CHINA);
  // the trap that hangs below
  const lathe = (P, n = 40) => { const g = new T.LatheGeometry(P.map(p => new T.Vector2(...p)), n); return g; };
  const trap = lathe([[0.01, -3.6], [1.3, -3.45], [2.1, -2.8], [2.45, -1.6], [2.6, 0.6]]); trap.scale(1, 1, 1.15); add(at(trap, 0, 0, 5), 'China', CHINA);
  // strainer in the bowl: a chrome dome with slots
  const dy = 3.9, dz = depth(0, dy) + 0.05, dome = (g => { g.rotateX(0.75); return at(g, 0, dy, dz); });
  add(dome(lathe([[1.5, 0], [1.45, 0.18], [1.05, 0.62], [0.5, 0.86], [0.01, 0.92]])), 'Chrome', '#ffffff');
  for (let k = 0; k < 10; k++) { const s = new T.BoxGeometry(0.16, 0.1, 0.85); s.rotateX(0.62); s.translate(0, 0.55, 1.03); s.rotateY(k * Math.PI / 5); add(dome(s), 'Rubber', '#0b0c0d'); }

  // ---- the flush valve on top ----
  const pz = 4.75, tube = (P, y = 0) => add(at(lathe(P), 0, H + y, pz), 'Chrome', '#ffffff');
  const rod = (r, l, axis, n = 32) => { const g = new T.CylinderGeometry(r, r, l, n); if (axis === 'x') g.rotateZ(Math.PI / 2); if (axis === 'z') g.rotateX(Math.PI / 2); return g; };
  tube([[1.55, -0.1], [1.55, 0.35], [1.4, 0.55], [1.25, 0.6], [1.25, 1.35], [1.05, 1.5], [0.6, 1.55]]);                      // spud nut
  tube([[0.42, 1.4], [0.42, 6.6]]);                                                                                       // supply tube
  tube([[0.42, 6.4], [0.72, 6.7], [0.85, 8.9], [1.0, 9.1], [1.0, 10.1], [0.9, 10.2], [0.9, 10.6], [1.12, 10.7], [1.12, 11.4], [0.95, 11.6], [0.95, 12.3], [1.35, 13.0], [1.75, 13.5], [1.75, 13.75], [1.95, 13.8], [1.95, 14.9], [1.8, 15.15], [1.3, 15.55], [0.95, 15.65], [0.95, 15.95], [0.8, 16.1], [0.01, 16.12]]); // body and cap
  const vy = H + 13.0;
  add(at(rod(0.75, pz - 0.4, 'z'), 0, vy, pz / 2 - 0.2), 'Chrome', '#ffffff'); add(at(rod(1.05, 0.9, 'z', 6), 0, vy, pz - 1.7), 'Chrome', '#ffffff'); // pipe back to the wall
  add(at((g => (g.rotateX(Math.PI / 2), g))(lathe([[2.1, 0], [2.0, 0.25], [1.2, 0.55], [0.8, 0.6]])), 0, vy, 0.02), 'Chrome', '#ffffff');              // wall flange
  add(at(rod(0.62, 2.6, 'x'), 1.5, vy, 1.7), 'Chrome', '#ffffff'); add(at((g => (g.rotateZ(-Math.PI / 2), g))(lathe([[0.62, 0], [0.98, 0.1], [0.98, 1.2], [0.8, 1.4], [0.01, 1.45]])), 2.6, vy, 1.7), 'Chrome', '#ffffff'); // shut-off
  // battery box with its sensor eye, out to the front
  const slab = (w, h, d, r) => { const s = new T.Shape(), a = w / 2 - r, b = h / 2 - r; s.absarc(a, b, r, 0, Math.PI / 2); s.absarc(-a, b, r, Math.PI / 2, Math.PI); s.absarc(-a, -b, r, Math.PI, Math.PI * 1.5); s.absarc(a, -b, r, Math.PI * 1.5, Math.PI * 2); s.closePath(); const g = new T.ExtrudeGeometry(s, { depth: d - 0.4, bevelEnabled: true, bevelSize: 0.2, bevelOffset: -0.2, bevelThickness: 0.2, bevelSegments: 4, curveSegments: 10 }); g.translate(0, 0, 0.2 - d / 2); return g; };
  const by = H + 11.6, box = (g, x, y, z) => { at(g, x, y, z); return at(g, -2.9, by, pz + 0.35); };
  add(box(slab(4.6, 2.9, 2.5, 0.6), 0, 0, 0), 'Chrome', '#ffffff'); add(box(rod(0.75, 1.4, 'x'), 2.6, 0, -0.3), 'Chrome', '#ffffff');
  add(box(rod(0.55, 0.08, 'z'), 1.15, 0.1, 1.27), 'Rubber', '#08090a'); add(box(rod(0.26, 0.08, 'z'), 0.1, 0.1, 1.27), 'Rubber', '#08090a');
  // the blue badge on the front
  const badge = new T.CircleGeometry(0.62, 32); badge.scale(1, 0.55, 1); add(at(badge, 0, 24.6, depth(0, 24.6) + 0.03), 'Pedestal', '#5b7391');
  const lines = new T.PlaneGeometry(0.7, 0.07); add(at(lines, 0, 24.6, depth(0, 24.6) + 0.05), 'Pedestal', '#eef1f4');

  // ---- the wall panel it hangs on: tile on the front, stainless trim, two feet ----
  const deck = -UP, W = 24, TOP = 74 + deck, B = (w, h, d, x, y, z) => at(new T.BoxGeometry(w, h, d), x, y, z);
  add(B(W, 72, 3, 0, deck + 38, -1.72), 'Pedestal', '#8c9296');
  for (let r = 0; r < 12; r++) for (let c = 0; c < 4; c++) add(B(5.88, 5.88, 0.25, (c - 1.5) * 6, deck + 5 + r * 6, -0.12), 'China', (r + c) % 2 ? '#dfe6e8' : '#e8edee');
  add(B(W + 1, 0.8, 4, 0, TOP + 0.3, -1.6), 'Aluminum', '#c4c6c8'); [-1, 1].forEach(s => { add(B(0.6, 74, 4, s * (W / 2 + 0.2), deck + 37, -1.6), 'Aluminum', '#c4c6c8'); add(B(2.5, 1.2, 22, s * (W / 2 - 2), deck + 0.6, -3), 'Aluminum', '#c4c6c8'); });
  return G;
}
