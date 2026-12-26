// A Dufour 36 Classic (2000-2004), modelled from the maker's specifications and photos: 36.33 ft over all, 30.08 ft on the
// waterline, 12.33 ft beam, 5.83 ft draft, masthead sloop. Everything else was measured off the photos.
// Feet: x toward the bow, y up from the water, z to starboard. Loaded by capture.js. Blue bimini, dodger and sail cover.
export function dufour36(T, put) {
  const G = {}, WHITE = '#f1f2ef', DECK = '#c9ccc6', BLUE = '#155e9e', STEEL = '#ffffff', BLACK = '#101113';
  const add = (g, mat, color = WHITE) => put(G, g, mat, color);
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

  // ---------------------------------------------------------------- the hull
  const STERN = -17.9, BOW = 17.4, KINK = -11.2;
  const beam = line([[-17.9, 3.75], [-15.5, 4.5], [-11.2, 5.35], [-6, 5.98], [-1.5, 6.165], [3, 5.95], [7, 5.15], [11, 3.72], [14.5, 1.95], [17.4, 0.1]]);
  const sheer = line([[-17.9, 3.4], [-11.2, 3.42], [-3, 3.5], [5, 3.75], [12, 4.12], [17.4, 4.5]]);
  const keel = line([[-17.9, 0.62], [-14.1, 0], [-10, -0.72], [-4, -1.5], [1, -1.75], [7, -1.55], [12, -1.05], [15, -0.62], [17.4, -0.15]]);
  const cut = x => 3.42 + (x - KINK) / (STERN - KINK) * (0.86 - 3.42); // the slope of the transom
  const lean = (x, y) => x - 1.5 * step(9, 17.4, x) * (sheer(x) - y) / 4.4 - 0.5 * step(15, 17.4, x) * clamp((1.2 - y) / 1.4, 0, 1) ** 2; // the stem leans forward
  const rim = x => { const full = (clamp((cut(x) - keel(x)) / (sheer(x) - keel(x)), 0, 1)); return x >= KINK ? Math.PI / 2 : Math.acos(1 - full ** (1 / squash(x))); };
  const squash = x => 1.38 - 0.42 * step(3, 17, x), fill = x => 0.72 + 0.5 * step(4, 17, x);
  const hullAt = (x, a) => { const y = keel(x) + (sheer(x) - keel(x)) * (1 - Math.cos(a)) ** squash(x); return [lean(x, y), y, beam(x) * Math.sin(a) ** fill(x)]; };
  const at = []; for (let x = STERN; x < BOW - 1e-6; x += x < -10.8 && x > -11.6 ? 0.1 : x > 14 ? 0.18 : 0.32) at.push(+x.toFixed(3)); at.push(BOW);
  if (!at.includes(KINK)) { at.push(KINK); at.sort((a, b) => a - b); }
  const NS = 44, hull = at.map(x => { const m = rim(x), half = []; for (let j = 0; j <= NS; j++) half.push(hullAt(x, m * (1 - j / NS))); return half; });
  const mark = p => [p[0], 1 - (sheer(clamp(p[0], STERN, BOW)) - p[1])]; // where on the topsides: along, and how far below the deck
  add(skin(hull, true, mark), 'DufourHull', '#ffffff'); add(skin(hull.map(r => r.map(p => [p[0], p[1], -p[2]])), false, mark), 'DufourHull', '#000000');
  const lip = hull[0]; add(skin([lip, lip.map(p => [p[0], 0.86, p[2]])], true), 'BoatGelcoat'); add(skin([lip, lip.map(p => [p[0], 0.86, p[2]])].map(r => r.map(p => [p[0], p[1], -p[2]])), false), 'BoatGelcoat');
  // fin keel with a little bulb, and the deep spade rudder
  const foil = (rows, tone) => add(skin(rows.map(([y, le, c, t]) => { const o = []; for (let i = 0; i <= 28; i++) { const a = i / 28 * 2 * Math.PI, s = (1 + Math.cos(a)) / 2, th = t * 2.6 * (0.2969 * Math.sqrt(s) - 0.126 * s - 0.3516 * s * s + 0.2843 * s ** 3 - 0.1036 * s ** 4) * Math.sign(Math.sin(a)); o.push([le - c * s, y, th * c]); } return o; }), false), 'DufourHull', tone);
  foil([[-1.2, 5.2, 5.4, 0.12], [-3.5, 4.5, 4.6, 0.12], [-4.9, 4.2, 4.5, 0.14], [-5.4, 4.2, 4.9, 0.21], [-5.7, 4.0, 4.7, 0.18], [-5.83, 3.4, 3.4, 0.02]], '#ffffff');
  foil([[0.05, -12.5, 2.1, 0.13], [-2.6, -12.6, 2.0, 0.12], [-4.2, -12.9, 1.6, 0.11], [-4.95, -13.3, 0.9, 0.08], [-5.05, -13.6, 0.4, 0.03]], '#ffffff');

  // ---------------------------------------------------------------- deck, cabin and cockpit, as one molding
  const camber = (x, z) => 0.22 * (1 - (z / Math.max(0.1, beam(x))) ** 2), deck = (x, z) => sheer(x) + 0.06 + camber(x, z);
  const cabW = line([[-2.7, 4.2], [2, 3.95], [6, 3.2], [9.5, 2.1], [12.2, 1.1], [17.4, 0.05]]), cabH = line([[-2.7, 1.5], [1.5, 1.42], [5, 1.12], [8.5, 0.62], [11, 0.2], [12.2, 0], [17.4, 0]]);
  const BACK = -2.7;
  const upper = x => { const B = beam(x), W = Math.min(cabW(x), B * 0.86), H = cabH(x), d = deck(x, W); return mirror([[x, sheer(x), B], [x, deck(x, B * 0.97), B * 0.97], [x, deck(x, (W + B) / 2), (W + B) / 2], [x, d, W], [x, d + H * 0.62, W - H * 0.3], [x, d + H * 0.86, W - H * 0.48], [x, d + H * 0.98, W - H * 0.82], [x, d + H * 1.05, (W - H * 0.8) * 0.55], [x, d + H * 1.08, 0]]); };
  const cabinTop = (x, z) => { const s = upper(x), i = s.findIndex((p, k) => k && p[2] <= Math.abs(z)), a = s[i - 1], b = s[i]; return a[1] + (b[1] - a[1]) * (a[2] - Math.abs(z)) / Math.max(1e-6, a[2] - b[2]); };
  const comb = line([[-11.2, 0.42], [-9, 0.72], [-5, 0.92], [-2.7, 1.12]]), combZ = line([[-11.2, 3.95], [-7, 4.3], [-2.7, 4.3]]), SOLE = 2.15, SEAT = 3.42;
  const well = (x, inner, floor) => { const B = beam(x), Z = combZ(x), d = deck(x, Z), h = d + comb(x); return mirror([[x, sheer(x), B], [x, deck(x, B * 0.97), B * 0.97], [x, d, Z], [x, h - 0.12, Z - 0.16], [x, h, Z - 0.3], [x, h, Z - 0.72], [x, SEAT, Z - 1.0], [x, SEAT, inner], [x, floor, Math.max(0, inner - 0.05)], [x, floor, 0]].filter((p, i) => i !== 1)); };
  const S = []; const run = (a, b, n, f) => { for (let i = 0; i <= n; i++) S.push(f(a + (b - a) * i / n)); };
  run(KINK, -10.0, 5, x => well(x, 0.02, SEAT)); run(-10.0, -7.3, 9, x => well(x, 2.75, SOLE)); run(-7.3, BACK, 16, x => well(x, 1.25, SOLE));
  add(skin(S, false), 'BoatGelcoat'); S.length = 0; run(BACK, 17.4, 90, upper); add(skin(S, false), 'BoatGelcoat');
  // a wall across the boat between two cross-sections that meet at the same place
  const take = (r, z) => { let i = r.findIndex((p, q) => q && p[2] <= z + 1e-6); if (i < 1) i = r.length - 1; const a = r[i - 1], b = r[i], f = a[2] - b[2] < 1e-5 ? 1 : clamp((a[2] - z) / (a[2] - b[2]), 0, 1); return [a[0], a[1] + (b[1] - a[1]) * f, z]; };
  const wall = (low, high, flip) => { const n = 160, B = Math.min(low[0][2], high[0][2]), lo = [], hi = []; for (let k = 0; k <= n; k++) { const z = B * (1 - 2 * k / n), a = take(low, z), b = take(high, z); lo.push(a); hi.push([b[0], Math.max(a[1], b[1]), z]); } add(skin([lo, hi], flip), 'BoatGelcoat'); };
  wall(well(BACK, 1.25, SOLE), upper(BACK), false); wall(upper(BACK), well(BACK, 1.25, SOLE), true);

  // the sugar-scoop stern: two broad wings, and a well between them with a step and a bathing platform
  const wing = line([[-17.9, 1.5], [-14.5, 1.35], [-11.2, 1.65]]);
  const scoop = (x, y) => { const e = hullAt(x, rim(x)), t = cut(x), w = Math.max(0.3, e[2] - wing(x)); return mirror([[x, t, e[2]], [x, t + 0.05, e[2] - 0.1], [x, t + 0.05, w + 0.08], [x, t, w], [x, Math.min(y, t), w - 0.12], [x, Math.min(y, t), 0]]); };
  const Q = [], go = (a, b, n, f) => { for (let i = 0; i <= n; i++) { const x = a + (b - a) * i / n; Q.push(scoop(x, f(x))); } };
  go(STERN, -17.35, 3, x => cut(x)); go(-17.35, -14.75, 12, () => 1.0); go(-14.7, -12.9, 9, () => 1.86); go(-12.88, -12.3, 6, x => 1.95 + (x + 12.88) / 0.58 * 1.05); go(-12.25, KINK, 6, x => cut(x));
  add(skin(Q, false), 'BoatGelcoat');
  wall(scoop(KINK, cut(KINK)), well(KINK, 0.02, SEAT), false); // the back of the helm seat
  both(s => { add(box(1.7, 0.05, 1.4, -15.9, 1.04, s * 0.75), 'BoatTeak'); add(box(0.95, 0.05, 1.45, -13.9, 1.9, s * 0.78), 'BoatTeak'); });
  // folded swim ladder on the edge, shower box, and the oval vents on the quarters
  both(s => steel(pipe([[-16.9, 1.12, s * 0.62], [-17.6, 1.1, s * 0.62], [-17.95, 1.0, s * 0.6]], 0.045))); [-17.1, -17.45, -17.8].forEach(x => steel(rod([x, 1.13, -0.62], [x, 1.13, 0.62], 0.04)));
  add(box(0.05, 0.42, 0.5, -12.7, 2.35, 2.45), 'BoatCanvas', '#2a2c2f');
  { // the boat's name across the back wall
    const a = Math.atan2(0.58, 1.05), g = new T.PlaneGeometry(3.7, 3.7 / 4.555); g.rotateY(-Math.PI / 2); g.rotateZ(-a); g.translate(-12.61, 2.47, 0); add(g, 'BoatName', '#ffffff'); }
  both(s => { const c = hullAt(-12.4, Math.PI / 2 * 0.93), g = ball(0.26, 0, 0, 0, 1.25, 0.72, 0.14); g.rotateX(s * -0.1); g.translate(c[0], c[1] - 0.12, s * (c[2] + 0.0)); steel(g); });

  // cockpit: teak seats and sole, coaming cap line, companionway
  both(s => { const top = (a, b, z0, z1, y) => add(skin([[[a, y, s * z0], [a, y, s * z1]], [[b, y, s * z0], [b, y, s * z1]]], s > 0), 'BoatTeak'); top(-7.25, -2.8, 1.32, 3.2, SEAT + 0.02); top(-9.95, -7.35, 2.82, 3.15, SEAT + 0.02); top(-11.1, -10.05, 0.05, 2.95, SEAT + 0.02); top(-9.95, -7.35, 0.02, 2.6, SOLE + 0.02); top(-7.25, -2.8, 0.02, 1.1, SOLE + 0.02); });
  add(box(0.06, 2.55, 2.1, BACK - 0.05, 4.05, 0), 'BoatGlass'); both(s => add(box(0.12, 2.7, 0.14, BACK - 0.06, 4.05, s * 1.12), 'BoatTeak'));
  { const y = cabinTop(-1.2, 0) + 0.07; add(box(2.9, 0.12, 2.3, -1.35, y, 0), 'BoatGlass'); both(s => steel(rod([-2.8, y - 0.03, s * 1.22], [1.6, cabinTop(1.6, 1.2) + 0.04, s * 1.22], 0.05))); add(box(1.4, 0.2, 2.7, 0.8, cabinTop(0.8, 0) + 0.05, 0), 'BoatGelcoat'); }

  // cabin windows: a long one forward and two square ones, with the blue stripe running between them
  const side = (x, f, s, out = 0.02) => { const W = Math.min(cabW(x), beam(x) * 0.86), H = cabH(x), d = deck(x, W); return [x, d + H * 0.62 * f + out * 0.4, s * (W - H * 0.3 * f + out)]; };
  const pane = (a, b, lo, hi, mat, color, out, slant = 0) => both(s => { const rows = []; for (let i = 0; i <= 10; i++) { const t = i / 10, r = []; for (let j = 0; j <= 4; j++) { const f = j / 4, x = a + (b - a) * t + slant * (f - 0.5), h = Math.min(1, Math.min(t, 1 - t) * 9) ** 0.5; r.push(side(x, (lo(t) + hi(t)) / 2 + (hi(t) - lo(t)) * (f - 0.5) * (0.6 + 0.4 * h), s, out)); } rows.push(r); } add(skin(rows, s < 0), mat, color); });
  const flat = v => () => v;
  [[-0.9, 0.15], [1.5, 2.55]].forEach(([a, b]) => { pane(a - 0.08, b + 0.08, flat(0.3), flat(0.93), 'Stainless', STEEL, 0.02, 0.1); pane(a, b, flat(0.38), flat(0.86), 'BoatGlass', '#ffffff', 0.035, 0.1); });
  pane(5.0, 7.9, t => 0.4 + 0.05 * t, t => 0.98 - 0.12 * t, 'BoatGlass', '#ffffff', 0.03, 0.25);
  [[-2.6, -1.15], [0.4, 1.25], [2.8, 4.7]].forEach(([a, b]) => pane(a, b, flat(0.56), flat(0.7), 'BoatCanvas', BLUE, 0.018));

  // hatches, handrails, vents, non-skid
  const hatch = (x, z, w, d) => { const y = Math.max(cabinTop(x, z), cabinTop(x, 0)) + 0.03; const sl = Math.atan2(cabinTop(x + 0.5, z) - cabinTop(x - 0.5, z), 1); [[w, d, 0.12, 'Stainless'], [w - 0.18, d - 0.18, 0.17, 'BoatGlass']].forEach(([a, b, h, m]) => { const g = new T.BoxGeometry(a, h, b); g.rotateZ(sl); g.translate(x, y, z); add(g, m); }); };
  hatch(9.6, 0, 1.7, 1.7); hatch(6.6, 0, 1.3, 1.5); hatch(2.9, 1.9, 0.9, 0.9); hatch(2.9, -1.9, 0.9, 0.9);
  both(s => { const p = [-0.4, 0.8, 2.1, 3.4, 4.7].map(x => [x, cabinTop(x, 2.7) + 0.2, s * (2.7 - Math.max(0, x - 2) * 0.1)]); add(pipe(p, 0.05), 'BoatTeak'); p.forEach(q => add(box(0.22, 0.24, 0.1, q[0], q[1] - 0.12, q[2]), 'BoatTeak')); });
  const grip = (a, b, zi, zo) => both(s => { const rows = []; for (let i = 0; i <= 24; i++) { const x = a + (b - a) * i / 24, r = []; for (let j = 0; j <= 4; j++) { const z = zi(x) + (zo(x) - zi(x)) * j / 4; r.push([x, (Math.abs(z) > cabW(x) ? deck(x, z) : cabinTop(x, z)) + 0.02, s * z]); } rows.push(r); } add(skin(rows, s > 0), 'BoatGelcoat', DECK); });
  grip(-10.8, 11.5, x => (x < BACK ? combZ(x) : Math.min(cabW(x), beam(x) * 0.86)) + 0.16, x => beam(x) * 0.93); grip(12.0, 16.0, () => 0.06, x => beam(x) * 0.8);

  // the aluminum toe rail with its row of slots
  both(s => { const p = []; for (let x = KINK + 0.05; x <= 17.0; x += 0.4) p.push([x, sheer(x), s * (beam(x) - 0.05)]); p.forEach((q, i) => { const n = p[i + 1]; if (!n) return; [[0.03, 0.05], [0.2, 0.05]].forEach(([y, h]) => { const g = new T.BoxGeometry(Math.hypot(n[0] - q[0], n[2] - q[2]) + 0.01, h, 0.05); g.rotateZ(Math.atan2(n[1] - q[1], 0.4)); g.rotateY(-Math.atan2(n[2] - q[2], n[0] - q[0])); g.translate((q[0] + n[0]) / 2, (q[1] + n[1]) / 2 + y, (q[2] + n[2]) / 2); steel(g); }); steel(box(0.13, 0.16, 0.045, q[0], q[1] + 0.11, q[2])); }); });

  // ---------------------------------------------------------------- pulpit, stanchions, lifelines, pushpit
  const edge = (x, s, h) => [x, sheer(x) + h, s * (beam(x) - 0.22)], POSTS = [-8.6, -5.4, -1.9, 1.7, 5.3, 8.9, 12.0];
  both(s => {
    POSTS.forEach(x => { const a = edge(x, s, 0.05), b = edge(x, s, 2.05); b[2] += s * 0.04; steel(rod(a, b, 0.045)); steel(lathe([[0.12, 0], [0.12, 0.05], [0.07, 0.08], [0.06, 0.25]], a[0], a[1], a[2], 12)); });
    [1.05, 2.02].forEach(h => { let last = [-10.9, sheer(-11) + h, s * 4.95]; POSTS.concat([14.0]).forEach(x => { const p = edge(x, s, h); steel(rod(last, p, 0.014, 6)); last = p; }); });
    steel(pipe([edge(14.0, s, 0.05), edge(14.0, s, 1.4), edge(14.3, s, 2.05), [16.2, 6.5, s * 0.95], [17.5, 6.6, s * 0.5], [17.75, 6.1, s * 0.42], [17.0, 4.6, s * 0.2]], 0.05)); steel(pipe([edge(14.0, s, 1.05), [16.0, 5.5, s * 0.95], [17.4, 5.6, s * 0.38]], 0.04)); steel(rod([15.9, 4.5, s * 0.75], [16.1, 6.48, s * 0.95], 0.045));
    steel(pipe([[-9.9, 3.6, s * 5.1], [-9.9, 5.0, s * 5.1], [-10.1, 5.5, s * 5.05], [-11.3, 5.5, s * 4.85], [-11.75, 5.5, s * 4.3], [-11.8, 5.5, s * 2.5], [-11.8, 5.2, s * 2.3], [-11.8, 3.3, s * 2.3]], 0.05)); steel(pipe([[-9.9, 4.55, s * 5.1], [-11.3, 4.55, s * 4.85], [-11.75, 4.55, s * 4.3], [-11.8, 4.55, s * 2.3]], 0.04)); steel(rod([-11.45, 3.4, s * 4.75], [-11.45, 5.5, s * 4.75], 0.045)); steel(rod([-11.8, 3.3, s * 3.6], [-11.8, 5.5, s * 3.6], 0.045));
  });
  // the yellow horseshoe buoy on the stern rail
  { const p = []; for (let i = 0; i <= 16; i++) { const a = -0.7 + i / 16 * (Math.PI + 1.4); p.push([-12.0, 4.75 + Math.sin(a) * 0.55, 3.0 + Math.cos(a) * 0.5]); } add(pipe(p, 0.2, 3), 'BoatCanvas', '#d9a800'); }

  // bow: roller, anchor, windlass, cleats, navigation light
  steel(box(1.7, 0.1, 0.32, 17.3, 4.62, 0)); both(s => steel(box(0.9, 0.34, 0.05, 17.75, 4.74, s * 0.17))); { const g = rod([0, 0, -0.16], [0, 0, 0.16], 0.12, 14); g.translate(18.05, 4.72, 0); add(g, 'BoatCanvas', BLACK); }
  steel(rod([15.9, 4.8, 0], [18.1, 4.82, 0], 0.06)); add(skin([[[18.35, 4.62, 0], [18.05, 4.2, -0.32], [17.45, 3.75, -0.42]], [[18.42, 4.55, 0], [18.05, 4.05, 0], [17.35, 3.62, 0]], [[18.35, 4.62, 0], [18.05, 4.2, 0.32], [17.45, 3.75, 0.42]]], false), 'Stainless', '#9aa0a6'); add(skin([[[18.35, 4.62, 0], [18.05, 4.2, 0.32], [17.45, 3.75, 0.42]], [[18.34, 4.6, 0], [18.0, 4.2, 0], [17.4, 3.8, 0]], [[18.35, 4.62, 0], [18.05, 4.2, -0.32], [17.45, 3.75, -0.42]]], false), 'Stainless', '#9aa0a6');
  add(lathe([[0.26, 0], [0.26, 0.2], [0.16, 0.26], [0.16, 0.42], [0.24, 0.5], [0.22, 0.58], [0.01, 0.6]], 14.6, deck(14.6, 0), 0), 'Stainless'); add(box(1.5, 0.05, 1.3, 13.6, deck(13.6, 0) + 0.02, 0), 'BoatGelcoat', '#e9eae6');
  const cleat = (x, z, y) => { both(k => steel(rod([x + k * 0.12, y, z], [x + k * 0.12, y + 0.16, z], 0.04))); steel(rod([x - 0.42, y + 0.18, z], [x + 0.42, y + 0.18, z], 0.045)); };
  both(s => { cleat(14.9, s * 1.05, deck(14.9, 1.05)); cleat(-10.4, s * 4.75, deck(-10.4, 4.75)); cleat(0.6, s * 5.55, deck(0.6, 5.55)); });
  add(ball(0.13, 17.6, 6.72, 0.0, 1.2, 1, 1), 'BoatCanvas', '#c6cacc');

  // winches, clutches, genoa tracks
  const winch = (x, y, z, k) => add(lathe([[0.36, 0], [0.36, 0.08], [0.27, 0.14], [0.22, 0.35], [0.26, 0.5], [0.3, 0.54], [0.3, 0.6], [0.16, 0.66], [0.05, 0.67]].map(p => [p[0] * k, p[1] * k]), x, y, z), 'Stainless');
  both(s => { winch(-5.6, deck(-5.6, 4.3) + comb(-5.6), s * (combZ(-5.6) - 0.5), 0.85); winch(-1.9, cabinTop(-1.9, 2.2), s * 2.2, 0.62); winch(-7.9, deck(-7.9, 4.3) + comb(-7.9), s * (combZ(-7.9) - 0.5), 0.68);
    for (let k = 0; k < 4; k++) add(box(0.5, 0.18, 0.1, -0.95, cabinTop(-0.95, 2.0) + 0.09, s * (1.8 + k * 0.14)), 'BoatCanvas', BLACK);
    for (let i = 0; i < 9; i++) { const a = -3 + i, z = Math.min(beam(a) - 0.62, 5.25), b = Math.min(beam(a + 1) - 0.62, 5.25); steel(rod([a, deck(a, z) + 0.05, s * z], [a + 1, deck(a + 1, b) + 0.05, s * b], 0.045, 6)); } add(box(0.4, 0.3, 0.16, 1.4, deck(1.4, 5.25) + 0.2, s * 5.25), 'BoatCanvas', BLACK); });
  // mainsheet track on the cabin roof
  { const y = cabinTop(1.75, 0) + 0.25; steel(rod([1.75, y, -2.5], [1.75, y, 2.5], 0.07)); both(s => steel(rod([1.75, cabinTop(1.75, 2.3) - 0.05, s * 2.3], [1.75, y, s * 2.3], 0.07))); add(box(0.4, 0.2, 0.4, 1.75, y + 0.1, 0), 'BoatCanvas', BLACK); both(s => add(rod([1.75, y + 0.1, s * 0.08], [0.9, 9.15, s * 0.05], 0.03, 6), 'BoatCanvas', '#d8d9d4')); }

  // wheel, pedestal, instruments
  { const x = -8.35, y = 4.55; add(lathe([[0.42, 0], [0.34, 0.1], [0.24, 0.3], [0.2, 1.9], [0.3, 2.1], [0.42, 2.25], [0.42, 2.5], [0.3, 2.62], [0.01, 2.65]], x + 0.45, SOLE, 0), 'BoatGelcoat');
    const w = new T.TorusGeometry(1.5, 0.05, 10, 60); w.rotateY(Math.PI / 2); w.translate(x, y - 0.1, 0); add(w, 'BoatCanvas', BLACK); for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; steel(rod([x + 0.06, y - 0.1, 0], [x, y - 0.1 + Math.sin(a) * 1.5, Math.cos(a) * 1.5], 0.028)); } steel(rod([x - 0.05, y - 0.1, 0], [x + 0.45, y - 0.1, 0], 0.09));
    steel(pipe([[x + 0.7, SOLE, 0.45], [x + 0.7, 4.9, 0.45], [x + 0.7, 5.35, 0.3], [x + 0.7, 5.35, -0.3], [x + 0.7, 4.9, -0.45], [x + 0.7, SOLE, -0.45]], 0.045)); add(box(0.32, 0.75, 1.0, x + 0.62, 5.6, 0), 'BoatGelcoat'); add(box(0.02, 0.58, 0.8, x + 0.45, 5.6, 0), 'BoatGlass'); add(ball(0.26, x + 0.45, 4.85, 0, 1, 0.9, 1), 'BoatCanvas', BLACK); }

  // ---------------------------------------------------------------- mast, boom, sails furled, rigging
  const MX = 4.5, FOOT = cabinTop(MX, 0), TOP = 48.6, up = (x, r1, r2, a, b) => { const g = new T.CylinderGeometry(1, 1, b - a, 24); g.scale(r1, 1, r2); g.translate(x, (a + b) / 2, 0); return g; };
  add(up(MX, 0.29, 0.19, FOOT, TOP), 'Stainless', '#ffffff'); add(up(MX, 0.42, 0.32, FOOT - 0.05, FOOT + 0.12), 'Stainless'); add(box(1.0, 0.16, 0.24, MX + 0.05, TOP + 0.02, 0), 'Stainless');
  const boomY = x => 9.25 + (MX - x) * 0.03, END = -8.2; { const g = rod([MX - 0.35, boomY(MX), 0], [END, boomY(END), 0], 0.2, 16); add(g, 'Stainless'); add(box(0.12, 0.42, 0.36, END, boomY(END), 0), 'BoatCanvas', BLACK); }
  { // blue cover over the flaked mainsail, rising up the front of the mast
    const rows = []; for (let i = 0; i <= 40; i++) { const t = i / 40, x = MX + 0.45 + (END + 0.35 - MX - 0.45) * t, h = 0.62 + 2.3 * Math.exp(-t * 7.5) + 0.5 * (1 - t), w = (0.34 + 0.18 * (1 - t)) * (1 + 0.06 * Math.sin(i * 2.1)), e = Math.min(1, Math.min(i, 40 - i) / 1.5) ** 0.5, r = []; for (let j = 0; j <= 20; j++) { const a = j / 20 * Math.PI * 2, c = Math.cos(a), s = Math.sin(a); r.push([x, boomY(x) - 0.12 + (h / 2) * (1 + c * (0.35 + 0.65 * e)), w * s * (0.25 + 0.75 * e) * (c > 0 ? 1 - 0.55 * c * c : 1)]); } rows.push(r); } cloth(rows, 'BoatCanvas', BLUE); for (let x = 2.5; x > END + 1; x -= 1.5) steel(ball(0.045, x, boomY(x) - 0.02, 0.4)); }
  add(rod([MX - 0.3, FOOT + 0.5, 0], [1.6, boomY(1.6) - 0.15, 0], 0.08, 10), 'Stainless'); // vang
  const head = [MX + 0.4, TOP, 0], tack = [17.05, 4.75, 0], F = t => tack.map((v, i) => v + (head[i] - v) * t);
  steel(rod(tack, head, 0.025, 6)); { const a = F(0.045), b = F(0.955); // the rolled-up genoa in its blue strip, with a slight spiral
    const rows = [], ax = V(...b).sub(V(...a)).normalize(), u = V(0, 0, 1), v = ax.clone().cross(u); for (let i = 0; i <= 160; i++) { const t = i / 160, r0 = 0.045 + 0.2 * Math.sin(Math.PI * Math.min(1, t * 1.15 + 0.12)) ** 0.6 * (1 - 0.55 * t), c = V(...a).lerp(V(...b), t), r = []; for (let j = 0; j <= 14; j++) { const q = j / 14 * Math.PI * 2, R = r0 * (1 + 0.1 * Math.cos(q - i * 0.45)); const p = c.clone().addScaledVector(u, Math.sin(q) * R).addScaledVector(v, Math.cos(q) * R); r.push([p.x, p.y, p.z]); } rows.push(r); } cloth(rows, 'BoatCanvas', BLUE); }
  { const a = F(0.012), b = F(0.03); steel(rod(a, b, 0.3, 20)); add(rod(F(0.015), F(0.027), 0.24, 16), 'BoatCanvas', BLACK); steel(rod(F(0.03), F(0.034), 0.34, 20)); }
  [[19.5, 3.05], [33.5, 2.35]].forEach(([y, l]) => both(s => { const g = rod([MX - 0.05, y, s * 0.15], [MX - 0.75, y + 0.18, s * l], 0.09, 10, 0.05); steel(g); add(ball(0.08, MX - 0.75, y + 0.18, s * l), 'BoatCanvas', '#e8e8e4'); }));
  both(s => { const cp = [MX - 0.55, deck(MX - 0.5, 5.2), s * 5.15], wire = (...p) => p.slice(1).forEach((q, i) => steel(rod(p[i], q, 0.017, 6)));
    wire(cp, [MX - 0.75, 19.68, s * 3.05], [MX - 0.75, 33.68, s * 2.35], [MX, TOP - 0.3, s * 0.15]); wire([MX - 0.75, 19.68, s * 3.05], [MX, 33.2, s * 0.17]); wire([MX - 1.3, cp[1], s * 5.05], [MX, 19.2, s * 0.17]); wire([MX + 0.6, deck(MX + 0.6, 4.95), s * 4.9], [MX, 19.3, s * 0.17]);
    [cp, [MX - 1.3, cp[1], s * 5.05], [MX + 0.6, cp[1], s * 4.9]].forEach(p => steel(rod([p[0], p[1] - 0.05, p[2]], [p[0], p[1] + 0.9, p[2] * 0.985], 0.045)));
    wire([MX - 0.35, TOP, 0], [-8.55, 12.2, 0], [-11.35, 3.55, s * 4.1]); wire([MX - 0.36, FOOT + 1, s * 0.1], [MX - 0.38, TOP - 0.4, s * 0.08]); wire([-6.8, boomY(-6.8) + 0.4, 0], [MX - 0.4, 33.0, 0]);
  });
  steel(rod([MX - 0.3, TOP, 0.1], [MX - 0.3, TOP + 3.0, 0.1], 0.018, 6)); steel(rod([MX + 0.2, TOP, 0], [MX + 0.2, TOP + 0.7, 0], 0.015, 6)); add(rod([MX - 0.1, TOP + 0.7, 0], [MX + 0.55, TOP + 0.7, 0], 0.018, 6), 'BoatCanvas', '#a01818'); add(ball(0.12, MX - 0.05, TOP + 0.2, 0), 'BoatCanvas', '#d7dadc'); add(ball(0.13, MX + 0.4, 26, 0), 'BoatCanvas', '#d7dadc');

  // ---------------------------------------------------------------- blue canvas: the dodger and the bimini
  const arch = (x, w, y0, y1, k = 0.42, lean0 = 0) => t => { const a = Math.PI * t, c = Math.cos(a), s = Math.sin(a), pow = (v, e) => Math.sign(v) * Math.abs(v) ** e, h = pow(s, k); return [x + lean0 * (1 - h), y0 + (y1 - y0) * h, w * pow(c, k * 1.35)]; };
  const A = arch(1.75, 3.05, cabinTop(1.75, 3) - 0.05, cabinTop(1.75, 0) + 0.06, 0.5), Bw = arch(-0.65, 3.5, 5.0, 7.75, 0.46, 0.55), Cw = arch(-3.7, 3.95, 4.45, 7.95, 0.42, 0.35), N = 48;
  const between = (f, g, a, b, t0, t1, n = 6, bulge = 0) => { const rows = []; for (let i = 0; i <= n; i++) { const u = a + (b - a) * i / n, r = []; for (let j = 0; j <= N; j++) { const t = t0 + (t1 - t0) * j / N, p = f(t), q = g(t); r.push(p.map((v, k) => v + (q[k] - v) * u + (k === 1 ? bulge * Math.sin(Math.PI * u) * Math.sin(Math.PI * t) : 0))); } rows.push(r); } return rows; };
  cloth(between(Bw, Cw, 0, 1, 0, 1, 10, 0.1), 'BoatCanvas', BLUE);
  cloth(between(A, Bw, 0, 0.13, 0, 1, 2), 'BoatCanvas', BLUE); cloth(between(A, Bw, 0.87, 1, 0, 1, 2), 'BoatCanvas', BLUE);
  [[0, 0.075], [0.345, 0.375], [0.625, 0.655], [0.925, 1]].forEach(([a, b]) => cloth(between(A, Bw, 0.13, 0.87, a, b), 'BoatCanvas', BLUE)); [[0.075, 0.345], [0.375, 0.625], [0.655, 0.925]].forEach(([a, b]) => cloth(between(A, Bw, 0.13, 0.87, a, b), 'ClearVinyl', '#ffffff'));
  [Bw, Cw].forEach(f => { const p = []; for (let i = 0; i <= 24; i++) p.push(f(i / 24).map((v, k) => v - (k === 1 ? 0.06 : 0))); steel(pipe(p, 0.045, 4)); });
  both(s => steel(pipe([[-3.72, 4.6, s * 3.9], [-4.0, 5.6, s * 3.9], [-4.0, 6.5, s * 3.75], [-3.7, 7.0, s * 3.6]], 0.045)));
  // bimini over the wheel: a crowned top with a hanging edge, on three bows
  const bim = x => t => { const u = (x + 7.65) / 2.75, crown = 9.02 - 0.16 * u * u, z = Math.cos(Math.PI * t), k = Math.abs(z); return [x, crown - 0.24 * z * z - 0.95 * clamp((k - 0.86) / 0.14, 0, 1) ** 1.6, Math.sign(z) * Math.min(k / 0.93, 1) * 3.95]; };
  { const rows = []; for (let i = 0; i <= 18; i++) { const x = -4.95 - 5.35 * i / 18, f = bim(x), r = []; for (let j = 0; j <= N; j++) { const p = f(j / N); p[1] -= 0.05 * Math.sin(Math.PI * ((i / 9) % 1)); r.push(p); } rows.push(r); } cloth(rows, 'BoatCanvas', BLUE);
    [[-4.95, 0.06], [-10.3, -0.06]].forEach(([x, d]) => { const f = bim(x), a = [], b = []; for (let j = 0; j <= N; j++) { const p = f(j / N); a.push(p); b.push([p[0] + d, p[1] - 0.3 * Math.sin(Math.PI * j / N) ** 0.3, p[2]]); } cloth([a, b], 'BoatCanvas', BLUE); }); }
  both(s => { const hinge = [-7.7, deck(-7.7, 4.3) + comb(-7.7), s * 4.0]; [-5.0, -7.65, -10.25].forEach(x => { const f = bim(x), p = []; for (let i = 0; i <= 12; i++) { const q = f(i / 24); p.push([q[0], q[1] - 0.09, q[2] * s * 0.965]); } steel(pipe(p, 0.045, 3)); steel(rod(hinge, p[0], 0.045)); }); steel(rod([-5.0, 8.0, s * 3.9], [-3.9, 4.7, s * 4.05], 0.012, 6)); steel(rod([-10.25, 8.0, s * 3.9], [-10.9, 5.5, s * 4.95], 0.012, 6)); });

  // fenders, three to a side, and a coiled line on the rail
  both(s => [-4.15, 0.6, 6.4].forEach(x => { const z = s * (beam(x) + 0.36), y = 1.35; add(lathe([[0.01, -1.0], [0.2, -0.95], [0.36, -0.7], [0.38, 0], [0.36, 0.7], [0.2, 0.95], [0.09, 1.05], [0.07, 1.2], [0.01, 1.2]], x, y, z), 'BoatGelcoat', '#eceeee'); both(k => add(lathe(k > 0 ? [[0.375, 0.62], [0.3, 0.85], [0.1, 1.06]] : [[0.1, -1.0], [0.3, -0.85], [0.375, -0.62]], x, y, z), 'BoatCanvas', BLUE)); add(rod([x, y + 1.15, z], [x, sheer(x) + 1.05, s * (beam(x) - 0.18)], 0.025, 6), 'BoatCanvas', '#d8d9d4'); }));
  { const c = edge(-5.4, 1, 1.5); for (let i = 0; i < 5; i++) { const g = new T.TorusGeometry(0.34 + i * 0.012, 0.035, 6, 24); g.scale(0.7, 1.5, 1); g.translate(c[0] + i * 0.02, c[1] - 0.35, c[2] + 0.1 + i * 0.05); add(g, 'BoatCanvas', '#cfd2d6'); } }
  return G;
}

export function dufourMark() { // the "36 Classic" on the topsides
  const c = document.createElement('canvas'); c.width = c.height = 512; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 512, 512); x.fillStyle = '#000'; x.textAlign = 'center';
  x.font = '300px Georgia'; x.fillText('36', 256, 290); x.font = 'italic 130px "Segoe Script", "Brush Script MT", cursive'; x.fillText('Classic', 256, 430, 470); return c;
}
