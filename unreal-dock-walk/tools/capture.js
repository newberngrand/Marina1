// Turns the captured dock walk into Unreal-ready pieces. Loaded by export_dock_walk.py, never by the website.
// Meshes are written in meters, Y up (standard glTF); Unreal's importer turns that into centimeters, Z up:
//   Unreal X = east, Unreal Y = south, Unreal Z = up, with the middle of the marina at 0,0 and the water at Z = 0.
import { lighthouse, lighthousePlate } from './lighthouse.js';
import { gull, HEAD } from './gull.js';
import { urinal } from './urinal.js';
import { dufour36, dufourMark } from './dufour36.js';
import { hunter49, hunterMarks, dockCleats, flag } from './hunter49.js';
const FT = 0.3048, CM = 30.48;
let E, X, T;
let last = Promise.resolve(); // files go one at a time: the browser drops some if many large ones are sent together
const post = (path, body) => last = last.catch(() => {}).then(async () => { for (let n = 1; ; n++) try { const r = await fetch(path, { method: 'POST', body }); if (!r.ok) throw new Error(path + ': ' + r.status); return r; } catch (e) { if (n === 3) throw e; await new Promise(r => setTimeout(r, 400 * n)); } });
const lin = hex => { const c = new T.Color(hex); return [c.r, c.g, c.b]; };

// ---------- glTF writer: { name, prims: [{ mat, pos, nor, uv, col }] } ----------
async function saveMesh(name, groups) {
  const bufs = [], views = [], acc = [], mats = [], prims = [];
  let off = 0;
  const add = (arr, n, type) => {
    const d = new Float32Array(arr); bufs.push(d); views.push({ buffer: 0, byteOffset: off, byteLength: d.byteLength, target: 34962 });
    const a = { bufferView: views.length - 1, componentType: 5126, count: d.length / n, type };
    if (type === 'VEC3' && n === 3 && add.mm) { a.min = [1e9, 1e9, 1e9]; a.max = [-1e9, -1e9, -1e9]; for (let i = 0; i < d.length; i++) { a.min[i % 3] = Math.min(a.min[i % 3], d[i]); a.max[i % 3] = Math.max(a.max[i % 3], d[i]); } }
    off += d.byteLength; acc.push(a); return acc.length - 1;
  };
  let tris = 0;
  for (const mat of Object.keys(groups)) {
    const g = groups[mat]; if (!g.pos.length) continue;
    add.mm = true; const at = { POSITION: add(g.pos, 3, 'VEC3') }; add.mm = false;
    at.NORMAL = add(g.nor, 3, 'VEC3'); at.TEXCOORD_0 = add(g.uv, 2, 'VEC2'); at.COLOR_0 = add(g.col, 4, 'VEC4');
    mats.push({ name: mat, doubleSided: false, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0 } });
    prims.push({ attributes: at, material: mats.length - 1 }); tris += g.pos.length / 9;
  }
  const json = { asset: { version: '2.0', generator: 'New Bern Grand Marina dock walk export' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name }],
    meshes: [{ name, primitives: prims }], materials: mats, accessors: acc, bufferViews: views, buffers: [{ byteLength: off }] };
  let js = new TextEncoder().encode(JSON.stringify(json)); const pad = (4 - js.length % 4) % 4;
  const jl = js.length + pad, total = 12 + 8 + jl + 8 + off, out = new ArrayBuffer(total), dv = new DataView(out), u8 = new Uint8Array(out);
  dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true); dv.setUint32(12, jl, true); dv.setUint32(16, 0x4E4F534A, true);
  u8.fill(32, 20, 20 + jl); u8.set(js, 20); dv.setUint32(20 + jl, off, true); dv.setUint32(24 + jl, 0x004E4942, true);
  let p = 28 + jl; for (const b of bufs) { u8.set(new Uint8Array(b.buffer), p); p += b.byteLength; }
  await post('/__save/meshes/' + name + '.glb', out);
  layout.meshes[name] = { triangles: tris, materials: mats.map(m => m.name) };
}
const group = () => ({ pos: [], nor: [], uv: [], col: [] });
// add a three.js geometry (feet) to groups; matOf(geometry, triangle normal) names the material
function put(groups, g, matOf, color) {
  const P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, C = g.attributes.color, I = g.index, n = I ? I.count : P.count;
  const flatCol = color ? lin(color) : null;
  for (let i = 0; i < n; i += 3) {
    const v = [0, 1, 2].map(k => I ? I.getX(i + k) : i + k);
    const m = typeof matOf === 'string' ? matOf : matOf(g, N.getY(v[0])), o = groups[m] || (groups[m] = group());
    // skip slivers with no area (they only cause import warnings)
    const a = v.map(j => [P.getX(j), P.getY(j), P.getZ(j)]), e = [0, 1, 2].map(k => a[1][k] - a[0][k]), f = [0, 1, 2].map(k => a[2][k] - a[0][k]);
    if (Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) < 1e-7) continue;
    v.forEach((j, k) => {
      o.pos.push(a[k][0] * FT, a[k][1] * FT, a[k][2] * FT); o.nor.push(N.getX(j), N.getY(j), N.getZ(j));
      o.uv.push(U ? U.getX(j) : 0, U ? 1 - U.getY(j) : 0);
      if (flatCol) o.col.push(...flatCol, 1); else if (C) o.col.push(C.getX(j), C.getY(j), C.getZ(j), 1); else o.col.push(1, 1, 1, 1);
    });
  }
  return groups;
}
// three.js matrix (feet) -> Unreal [x, y, z, qx, qy, qz, qw, sx, sy, sz]
function ue(m) {
  const p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3(); m.decompose(p, q, s);
  const r = v => +v.toFixed(5);
  return [r(p.x * CM), r(p.z * CM), r(p.y * CM), r(-q.x), r(-q.z), r(-q.y), r(q.w), r(s.x), r(s.z), r(s.y)];
}
const at = (x, h, z, yaw, sx, sy, sz) => ue(new T.Matrix4().compose(new T.Vector3(x, h, z), new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), yaw || 0), new T.Vector3(sx || 1, sy || 1, sz || 1)));
const point = (x, y, h) => [+(E.wx(x) * CM).toFixed(2), +(E.wz(y) * CM).toFixed(2), +(h * CM).toFixed(2)]; // map point + feet -> Unreal
async function saveCanvas(name, c) { const b = await new Promise(r => c.toBlob(r, 'image/png')); await post('/__save/textures/' + name + '.png', b); }

const layout = { about: 'Unreal units: centimeters, X east, Y south, Z up, water at Z 0. Instances are [x,y,z, qx,qy,qz,qw, sx,sy,sz].', meshes: {}, instances: {}, instance_colors: {}, facades: {} };

// ---------- which material each captured part gets ----------
const STAINLESS = ['#cfd3d6', '#d7dadd', '#c9ccd0', '#9aa0a6', '#d5d8dc'], CANVAS = ['#1d4f7a', '#6b6f73', '#7a2a2a', '#24384f', '#2a5379', '#e9e6df'];
function boatMat(g) {
  const h = g.userData.hex;
  if (g.userData.hull) return 'BoatHull';
  if (g.userData.glass) return 'BoatGlass';
  if (h === '#c9b48e') return 'BoatTeak';
  if (STAINLESS.includes(h)) return 'Stainless';
  if (CANVAS.includes(h)) return 'BoatCanvas';
  return 'BoatGelcoat';
}
function vcMat(g, ny) {
  const s = g.userData.sec, h = g.userData.hex;
  if (s === 'dock_edges') return 'Rubber';
  if (s === 'gangways') return 'Aluminum';
  if (s === 'pool') return ny > 0.6 ? 'PoolWater' : 'ConcretePainted';
  if (s === 'trestle' || s === 'road_bridge') return h === '#6d7378' ? 'SteelPainted' : 'ConcretePainted';
  if (s === 'sign_poles') return 'SteelPainted';
  return 'Painted';
}

// ---------- things made better than the website can afford ----------
function roundedPlank() { // one deck board: 1 ft long (stretched per board), 5.4 in wide, 1.5 in thick, eased edges
  const w = 0.225, h = 0.125, b = 0.018, s = new T.Shape();
  s.moveTo(-w, -h); s.lineTo(w, -h); s.lineTo(w, -b); s.lineTo(w - b, 0); s.lineTo(-w + b, 0); s.lineTo(-w, -b); s.closePath();
  const g = new T.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }); g.translate(0, 0, -0.5); // length along z
  const P = g.attributes.position, U = g.attributes.uv, N = g.attributes.normal;
  for (let i = 0; i < P.count; i++) U.setXY(i, Math.abs(N.getY(i)) > 0.4 ? P.getX(i) : P.getY(i), P.getZ(i));
  return g;
}
function planks(poly, top, out, rnd) { // boards laid across the long direction of a dock outline (map units)
  let bi = 0, bl = 0;
  poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > bl) { bl = l; bi = i; } });
  const a = poly[bi], b = poly[(bi + 1) % poly.length], ux = (b[0] - a[0]) / bl, uy = (b[1] - a[1]) / bl, vx = -uy, vy = ux;
  const Q = poly.map(p => [(p[0] - a[0]) * ux + (p[1] - a[1]) * uy, (p[0] - a[0]) * vx + (p[1] - a[1]) * vy]);
  const t0 = Math.min(...Q.map(p => p[0])), t1 = Math.max(...Q.map(p => p[0])), pitch = 0.47 / E.S;
  for (let t = t0 + pitch / 2; t < t1; t += pitch) {
    const hits = [];
    Q.forEach((p, i) => { const q = Q[(i + 1) % Q.length]; if ((p[0] > t) !== (q[0] > t)) hits.push(p[1] + (q[1] - p[1]) * (t - p[0]) / (q[0] - p[0])); });
    hits.sort((m, n) => m - n);
    for (let k = 0; k + 1 < hits.length; k += 2) {
      const len = (hits[k + 1] - hits[k]) * E.S, mid = (hits[k] + hits[k + 1]) / 2; if (len < 0.3) continue;
      const x = a[0] + ux * t + vx * mid, y = a[1] + uy * t + vy * mid;
      out.push(at(E.wx(x), top - rnd() * 0.012, E.wz(y), Math.atan2(vx, vy) + (rnd() < 0.5 ? Math.PI : 0) + (rnd() - 0.5) * 0.004, 1, 1, len - rnd() * 0.05));
    }
  }
}
function carGroups() { // a plain modern hatchback, nose toward -z (15 ft)
  const G = {}, side = (pts, w) => { const s = new T.Shape(); pts.forEach((p, i) => i ? s.lineTo(p[0], p[1]) : s.moveTo(p[0], p[1])); s.closePath(); const g = new T.ExtrudeGeometry(s, { depth: w - 0.5, bevelEnabled: true, bevelSize: 0.2, bevelThickness: 0.25, bevelSegments: 4, curveSegments: 8 }); g.translate(0, 0, -(w - 0.5) / 2); g.rotateY(-Math.PI / 2); return g; };
  put(G, side([[-7.2, 1], [-7.3, 2.3], [-6.6, 2.8], [-3.6, 3.15], [6.6, 3.2], [7.2, 2.6], [7.2, 1]], 5.9), 'CarPaint', '#ffffff');
  put(G, side([[-3.4, 3.1], [-1.2, 4.55], [4.2, 4.6], [6.5, 3.2]], 5.3), 'CarGlass', '#10161c');
  put(G, side([[-1.1, 4.6], [-0.9, 4.72], [4.1, 4.75], [4.4, 4.6]], 5.0), 'CarPaint', '#ffffff');
  [-4.6, 4.6].forEach(z => [-1, 1].forEach(s => {
    const w = new T.CylinderGeometry(1.08, 1.08, 0.7, 28); w.rotateZ(Math.PI / 2); w.translate(s * 2.72, 1.08, z); put(G, w, 'Rubber', '#15161a');
    const r = new T.CylinderGeometry(0.68, 0.68, 0.74, 20); r.rotateZ(Math.PI / 2); r.translate(s * 2.73, 1.08, z); put(G, r, 'Aluminum', '#b9bec4');
  }));
  [-1, 1].forEach(s => { const h = new T.BoxGeometry(1.1, 0.35, 0.3); h.translate(s * 2.1, 2.45, -7.3); put(G, h, 'Aluminum', '#eef2f5'); const t = new T.BoxGeometry(1.0, 0.4, 0.3); t.translate(s * 2.2, 2.75, 7.15); put(G, t, 'CarTail', '#a01010'); });
  return G;
}
function rippleNormal(N, seed, kmin, kmax, count, strength) { // tileable wind ripples running mostly one way
  const c = document.createElement('canvas'); c.width = c.height = N; const x = c.getContext('2d'), img = x.createImageData(N, N), d = img.data, rnd = E.mulberry32(seed);
  const GX = new Float32Array(N * N), GY = new Float32Array(N * N); let made = 0;
  while (made < count) {
    const k = kmin * Math.pow(kmax / kmin, rnd()), a = 0.5 + (rnd() + rnd() + rnd() - 1.5) * 1.5, kx = Math.round(Math.cos(a) * k), ky = Math.round(Math.sin(a) * k), km = Math.hypot(kx, ky); if (km < kmin * 0.7) continue; made++;
    const amp = (0.5 + rnd()) / Math.pow(km, 1.15), ph = rnd() * 6.283;
    const cx = [], sx = []; for (let i = 0; i < N; i++) { cx.push(Math.cos(6.283185 * kx * i / N + ph)); sx.push(Math.sin(6.283185 * kx * i / N + ph)); }
    for (let j = 0; j < N; j++) { const cy = Math.cos(6.283185 * ky * j / N), sy = Math.sin(6.283185 * ky * j / N); for (let i = 0; i < N; i++) { const v = (cx[i] * cy - sx[i] * sy) * amp, o = j * N + i; GX[o] += v * kx; GY[o] += v * ky; } }
  }
  let rms = 0; for (let i = 0; i < N * N; i++) rms += GX[i] * GX[i] + GY[i] * GY[i]; const k = strength / Math.sqrt(rms / N / N);
  for (let i = 0; i < N * N; i++) { const nx = -GX[i] * k, ny = -GY[i] * k, l = Math.hypot(nx, ny, 1); d[i * 4] = (nx / l * 0.5 + 0.5) * 255; d[i * 4 + 1] = (ny / l * 0.5 + 0.5) * 255; d[i * 4 + 2] = (1 / l * 0.5 + 0.5) * 255; d[i * 4 + 3] = 255; }
  x.putImageData(img, 0, 0); return c;
}

export async function run(e, x) {
  E = e; X = x; T = E.THREE; layout.feet_to_cm = CM;
  const rnd = E.mulberry32(77), jobs = [];
  const save = (name, g) => jobs.push(saveMesh(name, g));

  // --- docks: a solid body, individually laid boards, and a plain shape to walk on ---
  const nd = X.docks.length, docks = E.walk.slice(0, nd), fingers = E.walk.slice(nd + E.gangways.length), D = E.DOCK_H, boards = [];
  const prism = (poly, base, top) => { const s = new T.Shape(); poly.forEach((p, i) => i ? s.lineTo(E.wx(p[0]), -E.wz(p[1])) : s.moveTo(E.wx(p[0]), -E.wz(p[1]))); const g = new T.ExtrudeGeometry(s, { depth: top - base, bevelEnabled: false }); g.rotateX(-Math.PI / 2); g.translate(0, base, 0); return g; };
  const body = {}, walkable = {};
  docks.forEach(p => { put(body, prism(p, D - 1.3, D - 0.13), 'DockFrame', '#4a4640'); put(walkable, prism(p, D - 1.3, D), 'DockFrame'); planks(p, D, boards, rnd); });
  fingers.forEach(p => { put(body, prism(p, D - 1.1, D - 0.15), 'DockFrame', '#4a4640'); put(walkable, prism(p, D - 1.1, D - 0.02), 'DockFrame'); planks(p, D - 0.02, boards, rnd); });
  save('dock_body', body); save('dock_walkable', walkable); save('deck_board', put({}, roundedPlank(), 'DeckBoards')); layout.instances.deck_board = boards;

  // --- everything the page colors by part, split back into named pieces ---
  const secs = {};
  X.parts.vc.forEach(g => { const s = g.userData.sec; if (s !== 'cars') put(secs[s] || (secs[s] = {}), g, vcMat); });
  Object.keys(secs).forEach(s => save(s, secs[s]));
  const rail = {}; X.rail.forEach(g => put(rail, g, 'FenceIron')); save('fence_posts', rail);
  const track = {}; X.track.forEach(g => put(track, g, g.userData.hex === '#5e5650' ? 'RailSteel' : 'Ballast')); save('railroad_track', track);
  [['paved', 'riverwalk', 'Riverwalk'], ['road', 'streets', 'Asphalt'], ['flatRoof', 'roofs_flat', 'RoofFlat'], ['shingle', 'roofs_shingle', 'RoofShingle']].forEach(([k, name, mat]) => { const g = {}; X.parts[k].forEach(p => put(g, p, mat)); save(name, g); });
  Object.keys(X.parts.walls).forEach(k => { const g = {}; X.parts.walls[k].forEach(p => put(g, p, 'Facade_' + k)); if (Object.keys(g).length) save('walls_' + k, g); });

  // --- plain meshes and repeated (instanced) things straight from the scene ---
  const INST = { tree_trunk: 'Bark', tree_core: 'TreeCore', tree_leaves: 'Leaves', lamp_post: 'LampIron', lamp_glass: 'LampGlow', piling: 'Piling', piling_cap: 'PilingCap', pedestal: 'Pedestal', pedestal_light: 'DockLight',
    railroad_tie: 'RailTie', far_tree_core: 'TreeCore', far_tree_leaves: 'Leaves', far_house_walls: 'Facade_siding', far_house_roof: 'HouseRoof' };
  const ROUND = { piling: new T.CylinderGeometry(0.55, 0.58, 1, 28), piling_cap: new T.ConeGeometry(0.62, 0.9, 28).translate(0, 0.45, 0) }; // same size, smoother
  const LH = lighthouse(T, put), MODEL = { pedestal: LH.pedestal, pedestal_light: LH.light }; jobs.push(saveCanvas('sign_lighthouse', lighthousePlate())); // the real pedestal
  const m4 = new T.Matrix4(), col = new T.Color();
  E.scene.traverse(o => {
    if (o.isInstancedMesh && INST[o.name]) {
      if (!layout.instances[o.name]) { layout.instances[o.name] = []; if (o.instanceColor) layout.instance_colors[o.name] = []; save(o.name, MODEL[o.name] || put({}, ROUND[o.name] || o.geometry, INST[o.name])); }
      for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m4); layout.instances[o.name].push(ue(m4)); if (o.instanceColor) { o.getColorAt(i, col); layout.instance_colors[o.name].push([col.r, col.g, col.b].map(v => +v.toFixed(4))); } }
    } else if (o.isMesh && ['land', 'far_shore', 'seawall', 'fence_panels'].includes(o.name)) {
      if (o.name === 'land' || o.name === 'far_shore') save(o.name, put({}, o.geometry, (g, ny) => ny > 0.6 ? 'Grass' : 'Bulkhead'));
      else save(o.name, put({}, o.geometry, o.name === 'seawall' ? 'Seawall' : 'FencePanel'));
    }
  });

  // --- the Dufour 36 Classic takes the place of the made-up boat in slip A19, bow in like the others ---
  const berth = X.boats.findIndex(b => b.slip === 'A19'), old = X.boats.splice(berth, 1)[0];
  save('boat_dufour_36', dufour36(T, put)); jobs.push(saveCanvas('sign_dufour', dufourMark()));
  layout.instances.boat_dufour_36 = [at(E.wx(old.c[0]), 0, E.wz(old.c[1]), old.yaw)];

  // --- the Hunter 49 in slip A40, stern to: 3 ft off the dock, bow toward the river, tied to the dock and the pilings at the finger ends ---
  // (a40 is the slip; out points from the dock to the river. In the boat's own feet the dock edge is 27.5 ft behind her middle.)
  const a40 = E.slips.find(s => s.key === 'A40'), taken = X.boats.findIndex(b => b.slip === 'A40'); if (taken >= 0) X.boats.splice(taken, 1);
  const ol = Math.hypot(a40.c[0] - a40.edge[0], a40.c[1] - a40.edge[1]), out = [(a40.c[0] - a40.edge[0]) / ol, (a40.c[1] - a40.edge[1]) / ol], mid = [a40.edge[0] + out[0] * 27.5 / E.S, a40.edge[1] + out[1] * 27.5 / E.S], yaw40 = Math.atan2(-out[1], out[0]);
  const ped = X.pedestals.find(p => p[0] === 'A40'), px40 = (ped[1] - mid[0]) * E.S, py40 = (ped[2] - mid[1]) * E.S, DOCK = { edge: -27.5, y: D, cleatX: -28.6, cleatZ: 7, pileX: 10.8, pileZ: 14.15, power: [px40 * out[0] + py40 * out[1], -px40 * out[1] + py40 * out[0]] };
  save('boat_hunter_49', hunter49(T, put, DOCK)); save('dock_cleats_a40', dockCleats(T, put, DOCK)); jobs.push(saveCanvas('sign_hunter', hunterMarks()), saveCanvas('sign_flag', flag()));
  layout.instances.boat_hunter_49 = layout.instances.dock_cleats_a40 = [at(E.wx(mid[0]), 0, E.wz(mid[1]), yaw40)]; layout.hunter_power = DOCK.power;

  // --- boats: a small fleet of designs, reused and slightly resized for every slip ---
  const kinds = {}, white = h => new T.Color(h).getHSL({}).l > 0.5, hullHex = b => b.parts[0].userData.hex; layout.boats = [];
  X.boats.forEach(b => { const k = (b.sail ? 'sail' : 'motor') + '_' + String(Math.round(b.len / 6) * 6).padStart(2, '0') + 'ft' + (white(hullHex(b)) ? '' : '_navy'); (kinds[k] || (kinds[k] = [])).push(b); });
  Object.keys(kinds).sort().forEach(k => {
    const list = kinds[k], reps = [], looks = new Set();
    list.slice().sort((a, b) => Math.abs(a.len - median(list)) - Math.abs(b.len - median(list))).forEach(b => { const look = b.parts.map(p => p.userData.hex).join(); if (reps.length < 3 && !looks.has(look)) { looks.add(look); reps.push(b); } });
    reps.forEach((r, i) => { const g = {}; r.parts.forEach(p => put(g, p, boatMat)); r.mesh = 'boat_' + k + '_' + 'abc'[i]; save(r.mesh, g); layout.instances[r.mesh] = []; });
    list.forEach((b, i) => { const r = b.mesh ? b : reps[i % reps.length], s = b.len / r.len; const t = at(E.wx(b.c[0]), 0, E.wz(b.c[1]), b.yaw, s, s, b.beam / r.beam); layout.instances[r.mesh].push(t); layout.boats.push({ slip: b.slip, mesh: r.mesh, length_ft: +b.len.toFixed(1), beam_ft: +b.beam.toFixed(1), sail: b.sail }); });
  });

  layout.boats.push({ slip: 'A19', mesh: 'boat_dufour_36', length_ft: 36.3, beam_ft: 12.3, sail: true }, { slip: 'A40', mesh: 'boat_hunter_49', length_ft: 49.9, beam_ft: 14.8, sail: true }); X.boats.push(old, old);

  // --- cars, train ---
  save('car', carGroups()); layout.instances.car = []; layout.instance_colors.car = [];
  X.cars.forEach(c => { layout.instances.car.push(at(E.wx(c[0]), E.LAND_H + 0.07, E.wz(c[1]), c[2] + (rnd() < 0.5 ? Math.PI : 0))); layout.instance_colors.car.push(lin(c[3])); });
  save('train_loco', put({}, E.locoGeometry(), 'TrainPaint'));
  const load = E.train.cars[0].children[1].geometry.clone(); load.translate(0, 11.3, 0);
  ['#5b4636', '#6e5a48', '#4d4f52', '#7a4a2f'].forEach((c, i) => save('train_hopper_' + 'abcd'[i], put(put({}, E.hopperGeometry(c), 'TrainPaint'), load, 'Ballast', '#6f6a63')));
  layout.train_track = []; for (let y = -2580; y <= 3580; y += 40) layout.train_track.push(point(E.railX(y), y, E.railH(y) + 0.55));

  // --- signs: slip numbers on the pedestals, dock letters on their poles, sharing one picture each ---
  const signs = async (name, items, cols, cw, ch, draw, quad) => {
    const rows = Math.ceil(items.length / cols), c = document.createElement('canvas'); c.width = cols * cw; c.height = rows * ch; const cx = c.getContext('2d'), G = { ['Sign_' + name]: group() }, o = G['Sign_' + name];
    items.forEach((it, i) => {
      const u = i % cols, v = Math.floor(i / cols); cx.save(); cx.translate(u * cw, v * ch); draw(cx, it, cw, ch); cx.restore();
      quad(it).forEach(({ c: p, r, w, h, n, lean = 0 }) => { // center, right vector, size, normal (feet), how far the top leans back
        const V = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
        V.forEach(([a, b]) => { o.pos.push((p[0] + r[0] * a * w / 2 - n[0] * lean * b) * FT, (p[1] + b * h / 2) * FT, (p[2] + r[2] * a * w / 2 - n[2] * lean * b) * FT); o.nor.push(...n); o.uv.push((u + (a + 1) / 2) / cols, (v + (1 - b) / 2) / rows); o.col.push(1, 1, 1, 1); });
      });
    });
    await saveCanvas('sign_' + name, c); await saveMesh('signs_' + name, G);
  };
  const byKey = {}; E.slips.forEach(s => byKey[s.key] = s);
  jobs.push(signs('slips', X.pedestals, 16, 160, 96, (c, p, w, h) => {
    c.fillStyle = byKey[p[0]].color; c.fillRect(0, 0, w, h); c.strokeStyle = '#fff'; c.lineWidth = 6; c.strokeRect(6, 6, w - 12, h - 12);
    c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = 'bold ' + (p[0].length > 3 ? 48 : 58) + 'px Arial'; c.fillText(p[0], w / 2, h / 2 + 3);
  }, p => [1, -1].map(sd => { // a plate on the head, above the hose hooks, on the dock side and the slip side
    const th = p[3], n = [Math.sin(th) * sd, 0, Math.cos(th) * sd], r = [n[2], 0, -n[0]], off = 0.427, h = 2.62;
    return { c: [E.wx(p[1]) + n[0] * off, D + h, E.wz(p[2]) + n[2] * off], r, w: 0.56, h: 0.336, n, lean: -0.005 };
  })));
  jobs.push(signs('letters', X.letters, 4, 256, 256, (c, t, w) => {
    c.fillStyle = '#0e2a4a'; c.fillRect(0, 0, w, w); c.strokeStyle = '#e8b648'; c.lineWidth = 12; c.strokeRect(14, 14, w - 28, w - 28);
    c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = 'bold 150px Arial'; c.fillText(t[0], w / 2, w / 2 + 8);
  }, t => { const b = t[3] ? E.LAND_H : D; return [1, -1].map(sd => ({ c: [E.wx(t[1]), b + 7.6, E.wz(t[2]) + sd * 0.2], r: [sd, 0, 0], w: 2.6, h: 2.6, n: [0, 0, sd] })); }));

  // --- the urinal at slip A30: on the dock with its back to the slip, about a foot and a half in from the edge ---
  const a30 = byKey.A30, ix = a30.edge[0] - a30.c[0], iy = a30.edge[1] - a30.c[1], il = Math.hypot(ix, iy), px = a30.edge[0] + ix / il * 1.5, py = a30.edge[1] + iy / il * 1.5;
  save('urinal', urinal(T, put)); layout.instances.urinal = [at(E.wx(px), D, E.wz(py), Math.atan2(E.wx(px) - E.wx(a30.c[0]), E.wz(py) - E.wz(a30.c[1])))];

  // --- seagulls ---
  const bird = gull(T, put); save('gull_fly', bird.fly); save('gull_stand', bird.stand); save('gull_head', bird.head); layout.gull_head = [HEAD[0], 0, HEAD[1]];

  // --- pictures ---
  for (const k of Object.keys(E.FACADES)) {
    const f = E.FACADES[k], ph = E.PHOTO_WALL[f.kind], pc = ph && E.photoCache[ph.id], w = new T.Color(f.wall);
    jobs.push(saveCanvas('facade_' + k, E.facadeTexture(f).image));
    layout.facades[k] = pc ? { photo: ph.id, repeat: [2 * f.bayW / ph.tile, 2 * f.floorH / ph.tile], tint: ['r', 'g', 'b'].map(q => +(w[q] / Math.max(0.02, pc.avg[q])).toFixed(4)) } : { photo: null };
  }
  const sh = E.photoCache.roof_slates_02; layout.shingle_gain = sh ? ['r', 'g', 'b'].map(q => +(0.6 / Math.max(0.05, sh.avg[q])).toFixed(4)) : [1, 1, 1];
  jobs.push(saveCanvas('fence', X.tex.fence.image), saveCanvas('leaves', E.leafTexture().image));
  jobs.push(saveCanvas('water_ripples_n', rippleNormal(1024, 5, 6, 60, 90, 0.16)), saveCanvas('water_swell_n', rippleNormal(512, 9, 2, 14, 40, 0.10)));

  // --- places Unreal needs to know ---
  const cg = E.gangways.reduce((b, g) => !b || Math.abs(g.x - 890) < Math.abs(b.x - 890) ? g : b, null);
  layout.start = { at: point(E.player.x, E.player.y, E.LAND_H), yaw: 90 }; // facing south, down C dock
  layout.sun = { to_sun: [E.sunDir.x, E.sunDir.z, E.sunDir.y].map(v => +v.toFixed(4)) };
  layout.slips = E.slips.map(s => { const ex = s.edge[0], ey = s.edge[1], dx = ex - s.c[0], dy = ey - s.c[1], l = Math.hypot(dx, dy) || 1; return { key: s.key, dock: s.dock, size_ft: +s.size, stand: point(ex + dx / l * 3, ey + dy / l * 3, D), center: point(s.c[0], s.c[1], 0) }; });
  layout.docks = docks.map(p => ({ outline: p.map(q => point(q[0], q[1], D)) }));
  layout.gangways = E.gangways.map(g => ({ top: point(g.x, g.ys, E.LAND_H), foot: point(g.x, g.y1, D) }));
  layout.shore = E.shore.map(p => point(p[0], p[1], E.LAND_H));
  await Promise.all(jobs);
  layout.counts = { slips: E.slips.length, boats: X.boats.length, boards: boards.length, meshes: Object.keys(layout.meshes).length };
  await post('/__save/layout.json', JSON.stringify(layout));
  await post('/__done', '');
}
function median(list) { const a = list.map(b => b.len).sort((p, q) => p - q); return a[a.length >> 1]; }
