// Shared shaping tools for the boats modelled from photos (dufour36.js, hunter49.js). Everything is in feet.
//   add(geometry, material, color) puts a finished piece on the boat; the rest make the pieces.
export function boatkit(T, put, white) {
  const G = {}, STEEL = '#ffffff', add = (g, mat, color = white) => put(G, g, mat, color);
  const V = (x, y, z) => new T.Vector3(x, y, z), clamp = (v, a, b) => Math.max(a, Math.min(b, v)), step = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const line = keys => v => { // smooth curve through [x, value] points
    let i = 0; while (i < keys.length - 2 && v > keys[i + 1][0]) i++;
    const sl = k => { if (k < 1 || k > keys.length - 2) { const a = keys[k < 1 ? 0 : k - 1], b = keys[k < 1 ? 1 : k]; return (b[1] - a[1]) / (b[0] - a[0]); } const p = (keys[k][1] - keys[k - 1][1]) / (keys[k][0] - keys[k - 1][0]), q = (keys[k + 1][1] - keys[k][1]) / (keys[k + 1][0] - keys[k][0]); return p * q <= 0 ? 0 : 2 * p * q / (p + q); };
    const [a, b] = [keys[i], keys[i + 1]], h = b[0] - a[0], t = clamp((v - a[0]) / h, 0, 1), u = t * t, w = u * t;
    return (2 * w - 3 * u + 1) * a[1] + (w - 2 * u + t) * h * sl(i) + (3 * u - 2 * w) * b[1] + (w - u) * h * sl(i + 1);
  };
  // a skin over rows of points; edges sharper than 30 degrees stay sharp
  const skin = (rows, flip, uvOf) => {
    const tris = [], n = rows[0].length, sum = new Map(), key = p => p.map(v => Math.round(v * 2000)).join();
    const tri = (a, b, c) => { if (flip) [b, c] = [c, b]; const e = b.map((v, i) => v - a[i]), f = c.map((v, i) => v - a[i]), N = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], l = Math.hypot(...N); if (l < 1e-7) return; const t = { p: [a, b, c], N, u: N.map(v => v / l) }; tris.push(t); t.p.forEach(p => { const k = key(p); sum.has(k) ? sum.get(k).push(t) : sum.set(k, [t]); }); };
    for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < n; j++) { const a = rows[i][j], b = rows[i + 1][j], c = rows[i][j + 1], d = rows[i + 1][j + 1]; tri(a, b, d); tri(a, d, c); }
    const pos = [], nor = [], uv = [];
    tris.forEach(t => t.p.forEach(p => { const s = [0, 0, 0]; sum.get(key(p)).forEach(o => { if (o.u[0] * t.u[0] + o.u[1] * t.u[1] + o.u[2] * t.u[2] > 0.866) o.N.forEach((v, i) => s[i] += v); }); const l = Math.hypot(...s) || 1; pos.push(...p); nor.push(...s.map(v => v / l)); uv.push(...(uvOf ? uvOf(p) : [0, 0])); }));
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new T.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2)); return g;
  };
  const cloth = (rows, mat, color, thick = 0.03) => { // both sides of a sheet
    add(skin(rows, false), mat, color); add(skin(rows, true), mat, color); };
  const box = (w, h, d, x, y, z, turn) => { const g = new T.BoxGeometry(w, h, d); if (turn) g.rotateY(turn); g.translate(x, y, z); return g; };
  const rod = (a, b, r, n = 8, r2 = r) => { const p = V(...a), q = V(...b), g = new T.CylinderGeometry(r2, r, p.distanceTo(q), n); g.applyQuaternion(new T.Quaternion().setFromUnitVectors(V(0, 1, 0), q.clone().sub(p).normalize())); g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2); return g; };
  const pipe = (pts, r = 0.042, seg = 10) => { const c = new T.CatmullRomCurve3(pts.map(p => V(...p)), false, 'catmullrom', 0.25); return new T.TubeGeometry(c, pts.length * seg, r, 8, false); };
  const ball = (r, x, y, z, sx = 1, sy = 1, sz = 1) => { const g = new T.SphereGeometry(r, 20, 14); g.scale(sx, sy, sz); g.translate(x, y, z); return g; };
  const lathe = (P, x, y, z, n = 24) => { const g = new T.LatheGeometry(P.map(p => new T.Vector2(...p)), n); g.translate(x, y, z); return g; };
  const both = f => [1, -1].forEach(f), steel = g => add(g, 'Stainless', STEEL), mirror = half => half.concat(half.slice(0, -1).reverse().map(p => [p[0], p[1], -p[2]]));
  return { G, add, V, clamp, step, line, skin, cloth, box, rod, pipe, ball, lathe, both, steel, mirror };
}
