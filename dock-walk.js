// Walk the Docks in 3D: builds a walkable 3D marina from images/marina-slip-map.svg.
// SVG units are mapped to feet (S feet per unit); SVG x -> world X, SVG y -> world Z (north is -Z).
import * as THREE from 'three';
import { Water } from 'three/addons/objects/Water.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

var S = 0.8;                 // feet per SVG unit (a 30' slip is ~37 units long)
var CX = 1000, CY = 800;     // SVG point placed at the world origin
var DOCK_H = 1.8;            // dock deck height above the water, feet
var LAND_H = 5;              // riverwalk / bulkhead height, feet
var EYE = 5.4;               // eye height above whatever you stand on
var WALK = 7, JOG = 16;      // feet per second
// Free flight: fly anywhere over the marina and town, from just above the water up to FLY_MAX feet
var FLY_MIN = 2.5;           // closest you can get to the water, a dock, a roof or the ground, feet
var FLY_MAX = 1200;          // ceiling, feet
var FLY_BOUNDS = [-2400, -2300, 4400, 3400]; // SVG x0, y0, x1, y1 you can fly within

var $ = function (id) { return document.getElementById(id); };
var wrap = $('dwWrap'), canvas = $('dwCanvas');
var touchUI = matchMedia('(pointer: coarse)').matches;
var lowPower = touchUI || Math.min(screen.width, screen.height) < 700;
// HD = ambient-occlusion post-processing and sharper shadows; on by default on desktops, remembered per browser
var hq = !lowPower;
try { var savedQ = localStorage.getItem('dwQuality'); if (savedQ) hq = savedQ === 'high'; } catch (e) {}

function wx(x) { return (x - CX) * S; }
function wz(y) { return (y - CY) * S; }

// ---------- 2D geometry helpers (SVG coordinates) ----------
function pts(str) {
  return str.trim().split(/\s+/).map(function (p) { var a = p.split(','); return [+a[0], +a[1]]; });
}
function inPoly(x, y, poly) {
  var c = false;
  for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function segDist(px, py, ax, ay, bx, by) {
  var dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
  t = Math.max(0, Math.min(1, t));
  var qx = ax + t * dx - px, qy = ay + t * dy - py;
  return Math.sqrt(qx * qx + qy * qy);
}
function polyDist(x, y, poly) {
  if (inPoly(x, y, poly)) return 0;
  var d = Infinity;
  for (var i = 0; i < poly.length; i++) { var a = poly[i], b = poly[(i + 1) % poly.length]; d = Math.min(d, segDist(x, y, a[0], a[1], b[0], b[1])); }
  return d;
}
function centroid(poly) {
  var x = 0, y = 0; poly.forEach(function (p) { x += p[0]; y += p[1]; }); return [x / poly.length, y / poly.length];
}
function bbox(poly) {
  var b = [Infinity, Infinity, -Infinity, -Infinity];
  poly.forEach(function (p) { b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]); });
  return b;
}
function rectPoly(x1, y1, x2, y2, w) { // a strip of width w along the segment
  var dx = x2 - x1, dy = y2 - y1, l = Math.hypot(dx, dy) || 1, nx = -dy / l * w / 2, ny = dx / l * w / 2;
  return [[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]];
}
function mulberry32(a) {
  return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

// ---------- 3D helpers ----------
function shapeOf(poly) {
  var s = new THREE.Shape();
  poly.forEach(function (p, i) { var x = wx(p[0]), y = -wz(p[1]); if (i) s.lineTo(x, y); else s.moveTo(x, y); });
  return s;
}
function extrude(poly, base, top) { // vertical prism from base to top (feet)
  var g = new THREE.ExtrudeGeometry(shapeOf(poly), { depth: top - base, bevelEnabled: false });
  g.rotateX(-Math.PI / 2); g.translate(0, base, 0);
  return g;
}
function flat(poly, h) {
  var g = new THREE.ShapeGeometry(shapeOf(poly)); g.rotateX(-Math.PI / 2); g.translate(0, h, 0); return g;
}
function paint(g, hex) { // vertex colors so many parts can share one mesh
  g = g.index ? g.toNonIndexed() : g;
  var c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (var i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function paintBy(g, topHex, sideHex) { // one color on upward faces, another on the sides
  g = g.index ? g.toNonIndexed() : g;
  var t = new THREE.Color(topHex), s = new THREE.Color(sideHex), nr = g.attributes.normal, n = nr.count, a = new Float32Array(n * 3);
  for (var i = 0; i < n; i++) { var c = nr.getY(i) > 0.6 ? t : s; a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function strip(g) { // keep only the attributes every merged part has
  Object.keys(g.attributes).forEach(function (k) { if (k !== 'position' && k !== 'normal' && k !== 'uv' && k !== 'color') g.deleteAttribute(k); });
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  return g;
}
function merged(list, mat) {
  var m = new THREE.Mesh(mergeGeometries(list.map(strip), false), mat);
  m.castShadow = m.receiveShadow = true;
  return m;
}
// Photo-scanned PBR texture sets (CC0, polyhaven.com) in images/pbr: color, normal and roughness maps.
// UVs here are in feet, so tileFeet is how much ground one copy of the texture covers.
var texLoader = new THREE.TextureLoader();
function pbrMaterial(id, tileFeet, opts) {
  opts = opts || {};
  var maps = {};
  ['diff', 'nor', 'rough'].forEach(function (k) {
    var t = texLoader.load('images/pbr/' + id + '_' + k + '.jpg');
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1 / tileFeet, 1 / tileFeet); t.anisotropy = 8;
    if (opts.rot) t.rotation = opts.rot;
    if (k === 'diff') t.colorSpace = THREE.SRGBColorSpace;
    maps[k] = t;
  });
  var ns = opts.normal || 1;
  return new THREE.MeshStandardMaterial({ map: maps.diff, normalMap: maps.nor, normalScale: new THREE.Vector2(ns, ns), roughnessMap: maps.rough, roughness: opts.rough || 1, color: opts.color || 0xffffff });
}
function canvasTex(w, h, draw) {
  var c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  var t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
function waterNormals() { // tileable ripple normal map, generated so nothing extra has to download
  var N = 256, c = document.createElement('canvas'); c.width = c.height = N;
  var x = c.getContext('2d'), img = x.createImageData(N, N), d = img.data, rnd = mulberry32(3), waves = [];
  while (waves.length < 18) { var kx = Math.round((rnd() * 2 - 1) * 12), ky = Math.round((rnd() * 2 - 1) * 12), km = Math.hypot(kx, ky); if (km >= 3 && km <= 13) waves.push([kx, ky, 0.5 + rnd(), rnd() * 6.283]); }
  for (var j = 0; j < N; j++) for (var i = 0; i < N; i++) {
    var gx = 0, gy = 0;
    waves.forEach(function (w) { var ph = 6.283 * (w[0] * i + w[1] * j) / N + w[3], c2 = Math.cos(ph) * w[2] / (1 + Math.hypot(w[0], w[1]) * 0.15); gx += c2 * w[0]; gy += c2 * w[1]; });
    var nx = -gx * 0.018, ny = -gy * 0.018, nz = 1, l = Math.hypot(nx, ny, nz), o = (j * N + i) * 4;
    d[o] = (nx / l * 0.5 + 0.5) * 255; d[o + 1] = (ny / l * 0.5 + 0.5) * 255; d[o + 2] = (nz / l * 0.5 + 0.5) * 255; d[o + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  var t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}
function labelSprite(text, bg, fg, wFeet, opts) {
  opts = opts || {};
  var W = opts.round ? 128 : 160, H = opts.round ? 128 : 80;
  var tex = canvasTex(W, H, function (x) {
    x.fillStyle = bg; x.strokeStyle = '#fff'; x.lineWidth = 6;
    x.beginPath();
    if (opts.round) x.arc(W / 2, H / 2, W / 2 - 5, 0, 7);
    else if (x.roundRect) x.roundRect(4, 4, W - 8, H - 8, 22); else x.rect(4, 4, W - 8, H - 8);
    x.fill(); x.stroke();
    if (opts.ring) { x.strokeStyle = opts.ring; x.lineWidth = 7; x.beginPath(); x.arc(W / 2, H / 2, W / 2 - 13, 0, 7); x.stroke(); }
    x.fillStyle = fg; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = 'bold ' + (opts.round ? 72 : (text.length > 3 ? 44 : 52)) + 'px Arial, Helvetica, sans-serif';
    x.fillText(text, W / 2, H / 2 + 3);
  });
  var sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
  sp.scale.set(wFeet, wFeet * H / W, 1);
  return sp;
}

// ---------- foliage ----------
function leafTexture() { // a 2x2 atlas of leaf clusters on a see-through background (light, so each tree's color tints it)
  var N = 512;
  var t = canvasTex(N, N, function (x) {
    var rnd = mulberry32(77);
    x.clearRect(0, 0, N, N);
    for (var q = 0; q < 4; q++) {
      var ox = (q % 2) * N / 2, oy = Math.floor(q / 2) * N / 2, H = N / 4;
      for (var i = 0; i < 260; i++) {
        var a = rnd() * 6.283, d = Math.pow(rnd(), 0.6) * H * 0.82, lx = ox + H + Math.cos(a) * d, ly = oy + H + Math.sin(a) * d;
        var len = 9 + rnd() * 9, wid = len * (0.42 + rnd() * 0.2), ang = rnd() * 6.283;
        var l = 38 + rnd() * 34 - (d / H) * 6;  // a little darker toward the inside of the cluster
        x.save(); x.translate(lx, ly); x.rotate(ang);
        x.fillStyle = 'hsl(' + (78 + rnd() * 30) + ',' + (32 + rnd() * 22) + '%,' + l + '%)';
        x.beginPath(); x.moveTo(-len / 2, 0); x.quadraticCurveTo(0, -wid, len / 2, 0); x.quadraticCurveTo(0, wid, -len / 2, 0); x.fill();
        x.strokeStyle = 'rgba(40,50,20,.35)'; x.lineWidth = 0.8; x.beginPath(); x.moveTo(-len / 2, 0); x.lineTo(len / 2, 0); x.stroke(); // midrib
        x.restore();
      }
    }
  });
  t.anisotropy = maxAniso; t.generateMipmaps = true;
  return t;
}
function leafCrown(n, R) { // n leaf cards scattered through a sphere of radius R, lit as one rounded canopy
  var rnd = mulberry32(n * 7 + 3), pos = [], nor = [], uv = [], q = new THREE.Quaternion(), e = new THREE.Euler();
  var corners = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
  for (var i = 0; i < n; i++) {
    var u = rnd() * 2 - 1, th = rnd() * 6.283, s = Math.sqrt(1 - u * u), rr = R * (0.45 + 0.55 * Math.pow(rnd(), 0.5));
    var cx = s * Math.cos(th) * rr, cy = u * rr * 0.9, cz = s * Math.sin(th) * rr, size = R * (0.3 + rnd() * 0.22);
    var out = new THREE.Vector3(cx, cy + R * 0.25, cz).normalize();
    q.setFromEuler(e.set(rnd() * 6.283, rnd() * 6.283, rnd() * 6.283));
    var qa = (rnd() * 4) | 0, u0 = (qa % 2) * 0.5, v0 = Math.floor(qa / 2) * 0.5;
    corners.forEach(function (c) {
      var p = new THREE.Vector3(c[0] * size, c[1] * size, 0).applyQuaternion(q);
      pos.push(cx + p.x, cy + p.y, cz + p.z);
      nor.push(out.x, out.y, out.z);
      uv.push(u0 + (c[0] * 0.5 + 0.5) * 0.5, v0 + (c[1] * 0.5 + 0.5) * 0.5);
    });
  }
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

// Woods and neighborhoods beyond the modeled waterfront: leafy trees in clumps and simple clapboard houses, thinning
// out with distance (the haze hides the rest). o: x0..x1, y0..y1 (SVG), base height, seed, houses (share),
// ok(x, y) where things may go, dense(x, y) 0..1 how wooded.
function countryside(leafMat, o) {
  var rnd = mulberry32(o.seed), step = lowPower ? 150 : 105, T = [], H = [];
  var clump = function (x, y) { return 0.5 + 0.22 * Math.sin(x * 0.0041 + o.seed) * Math.cos(y * 0.0037 - o.seed) + 0.18 * Math.sin((x + y) * 0.011) + 0.1 * Math.cos(x * 0.023 - y * 0.017); };
  for (var y = o.y0; y < o.y1; y += step) for (var x = o.x0; x < o.x1; x += step) {
    var px = x + (rnd() - 0.5) * step, py = y + (rnd() - 0.5) * step;
    if (!o.ok(px, py)) continue;
    var dist = Math.hypot(px - 1000, py - 600), keep = dist < 2000 ? 1 : Math.max(0.15, Math.pow(2000 / dist, 1.3));
    if (rnd() > keep) continue;
    var f = Math.max(0, Math.min(1, clump(px, py))) * o.dense(px, py);
    if (rnd() < o.houses * (1 - f * 0.8)) H.push([px, py, 24 + rnd() * 22, 26 + rnd() * 26, rnd() < 0.7 ? 1 : 2, rnd()]);
    var nT = rnd() < f ? 2 + (rnd() * 2 | 0) : (rnd() < 0.35 ? 1 : 0);
    for (var k = 0; k < nT; k++) T.push([px + (rnd() - 0.5) * step * 0.9, py + (rnd() - 0.5) * step * 0.9, 10 + rnd() * 10]);
  }
  // Split into big tiles so whatever is off-screen is skipped. These all live on layer 1: the camera sees them, but
  // the water's mirror render and the shadow map leave them out (they're far off and would cost a lot to draw twice).
  var TILE = 2600, tiles = {};
  T.forEach(function (t) { var k = Math.floor(t[0] / TILE) + ',' + Math.floor(t[1] / TILE); (tiles[k] = tiles[k] || { T: [], H: [] }).T.push(t); });
  H.forEach(function (h) { var k = Math.floor(h[0] / TILE) + ',' + Math.floor(h[1] / TILE); (tiles[k] = tiles[k] || { T: [], H: [] }).H.push(h); });
  var m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(), c = new THREE.Color();
  var coreG = new THREE.IcosahedronGeometry(1, 0), leafG = leafCrown(lowPower ? 10 : 16, 1), coreM = new THREE.MeshStandardMaterial({ roughness: 1, flatShading: false });
  var cols = ['#ffffff', '#f3e6b8', '#cfe0ea', '#d8e2c8', '#ffffff', '#efe2d2', '#e9d9c4', '#c9d4d9'], roofs = ['#4a4d52', '#5a4a40', '#3d4247', '#6b6f73', '#7a3b2e', '#54585e'];
  var wallG = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), roofG = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4).translate(0, 0.5, 0);
  var wallM = new THREE.MeshStandardMaterial({ map: facadeTexture(FACADES.siding), roughness: 0.85 }), roofM = new THREE.MeshStandardMaterial({ roughness: 0.9 });
  var put = function (mesh) { mesh.layers.set(1); mesh.receiveShadow = true; mesh.computeBoundingSphere(); scene.add(mesh); };
  Object.keys(tiles).forEach(function (key) {
    var tt = tiles[key];
    if (tt.T.length) {
      var core = new THREE.InstancedMesh(coreG, coreM, tt.T.length), leaf = new THREE.InstancedMesh(leafG, leafMat, tt.T.length);
      tt.T.forEach(function (t, i) {
        var r = t[2] * S * 1.2, h = r * (0.8 + rnd() * 0.5), hue = 0.22 + rnd() * 0.08;
        q.setFromEuler(new THREE.Euler(0, rnd() * 6.28, 0));
        m4.compose(v.set(wx(t[0]), o.base + h * 0.7 + r * 0.6, wz(t[1])), q, sc.set(r * 0.85, (h * 0.7 + r * 0.6) * 1.05, r * 0.85)); core.setMatrixAt(i, m4); // reaches the ground: reads as trunk + shade from afar
        core.setColorAt(i, c.setHSL(hue + 0.02, 0.45, 0.055));
        m4.compose(v.set(wx(t[0]), o.base + h + r * 0.85, wz(t[1])), q, sc.set(r, r * 0.92, r)); leaf.setMatrixAt(i, m4);
        leaf.setColorAt(i, c.setHSL(hue, 0.35 + rnd() * 0.25, 0.5).multiplyScalar(0.75 + rnd() * 0.6));
      });
      put(core); put(leaf);
    }
    if (tt.H.length) {
      var walls = new THREE.InstancedMesh(wallG, wallM, tt.H.length), rf = new THREE.InstancedMesh(roofG, roofM, tt.H.length);
      tt.H.forEach(function (h, i) {
        var w = h[2] * S, d = h[3] * S, ht = h[4] * 10.5, yaw = (h[5] < 0.5 ? 0 : Math.PI / 2) + (rnd() - 0.5) * 0.12;
        q.setFromEuler(new THREE.Euler(0, yaw, 0));
        m4.compose(v.set(wx(h[0]), o.base, wz(h[1])), q, sc.set(w, ht, d)); walls.setMatrixAt(i, m4);
        walls.setColorAt(i, c.set(cols[(rnd() * cols.length) | 0]));
        m4.compose(v.set(wx(h[0]), o.base + ht, wz(h[1])), q, sc.set(w * 1.12, 6 + rnd() * 6, d * 1.12)); rf.setMatrixAt(i, m4);
        rf.setColorAt(i, c.set(roofs[(rnd() * roofs.length) | 0]));
      });
      put(walls); put(rf);
    }
  });
}
// The scene color that shows as a given screen color after exposure and ACES tone mapping (inverse of three's curve)
function sceneColorForScreen(r, g, b) {
  var c = new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace); // -> linear
  var Out = new THREE.Matrix3().set(1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602);
  var In = new THREE.Matrix3().set(0.59719, 0.35458, 0.04823, 0.07600, 0.90834, 0.01566, 0.02840, 0.13383, 0.83777);
  var v = new THREE.Vector3(c.r, c.g, c.b).applyMatrix3(Out.clone().invert());
  var fit = function (x) { x = Math.min(0.985, Math.max(0, x)); var A = 0.983729 * x - 1, B = 0.4329510 * x - 0.0245786, C = 0.238081 * x + 0.000090537; return (-B - Math.sqrt(Math.max(B * B - 4 * A * C, 0))) / (2 * A); };
  v.set(fit(v.x), fit(v.y), fit(v.z)).applyMatrix3(In.clone().invert()).divideScalar(renderer.toneMappingExposure / 0.6);
  return new THREE.Color(Math.max(0, v.x), Math.max(0, v.y), Math.max(0, v.z));
}

// ---------- photo-real textures (drawn in code, so nothing extra to download) ----------
function speckleTexture(base, tones, n, sizeMax, tileFeet, extra) {
  var t = canvasTex(256, 256, function (x, w, h) {
    var rnd = mulberry32(base.length * 97 + n);
    x.fillStyle = base; x.fillRect(0, 0, w, h);
    for (var i = 0; i < n; i++) {
      x.fillStyle = tones[Math.floor(rnd() * tones.length)];
      x.globalAlpha = 0.25 + rnd() * 0.5;
      var s = 1 + rnd() * sizeMax; x.fillRect(rnd() * w, rnd() * h, s, s * (0.6 + rnd()));
    }
    x.globalAlpha = 1;
    if (extra) extra(x, w, h, rnd);
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1 / tileFeet, 1 / tileFeet);
  return t;
}
var FACADES = {
  brick:    { kind: 'brick', wall: '#8b4a35', alt: ['#7a3f2c', '#9a5640', '#83442f', '#6f3a2a', '#a35c44'], bayW: 11, floorH: 11, win: 0.4, frame: '#f2eee6', grid: true },
  brick2:   { kind: 'brick', wall: '#a0583b', alt: ['#8f4d33', '#b0654a', '#94513a', '#a9603f'], bayW: 10, floorH: 11, win: 0.38, frame: '#efe9dc', grid: true },
  brick3:   { kind: 'brick', wall: '#6e3b2c', alt: ['#5f3226', '#7c4433', '#663628', '#86503c'], bayW: 10, floorH: 11.5, win: 0.4, frame: '#e9e4d8', grid: true },
  // the riverwalk condos, as in the photos: red brick bays alternating with cream stone bays stacked with glass balconies
  condo:    { kind: 'brick', wall: '#93503a', alt: ['#8c3f2c', '#a04a35', '#963f2e', '#86412f'], bayW: 13, floorH: 10.5, win: 0.5, frame: '#f1ece2', condoBay: true },
  condoBase:{ kind: 'stone', wall: '#e3d7bd', alt: ['#d9ccb0', '#eadfc8', '#d4c6a9'], bayW: 13, floorH: 11, win: 0.6, frame: '#f4f0e6', grid: true },
  hotel:    { kind: 'brick', wall: '#8a4632', alt: ['#7c3e2c', '#97513b'], bayW: 8, floorH: 10, win: 0.86, frame: '#c98a4a', band: true },
  white:    { kind: 'stucco', wall: '#e9e4d8', alt: ['#dedad0', '#f1ede4', '#d8d2c4'], bayW: 10, floorH: 11, win: 0.42, frame: '#ffffff', grid: true },
  colonial: { kind: 'brick', wall: '#924c36', alt: ['#80412f', '#a15a42'], bayW: 9, floorH: 12, win: 0.36, frame: '#fbf8f2', shutters: true, grid: true },
  siding:   { kind: 'siding', wall: '#f2f0ea', alt: ['#e4e1d9'], bayW: 11, floorH: 10.5, win: 0.36, frame: '#ffffff', shutters: true, grid: true },
  store:    { kind: 'store', wall: '#7a3f2c', alt: ['#6b3727', '#874632'], bayW: 12, floorH: 13 }
};
// Photographed wall surfaces (CC0 scans from polyhaven.com, in images/pbr). Brick and plaster walls show the photo
// wherever the facade drawing below is see-through, at true size (tile = feet one copy covers), with its bumps.
var PHOTO_WALL = {
  brick:  { id: 'red_brick_03', tile: 3.6 },
  store:  { id: 'red_brick_03', tile: 3.6 },
  stone:  { id: 'beige_wall_001', tile: 6 },
  stucco: { id: 'beige_wall_001', tile: 6 }
};
function facadeTexture(f) { // one tile = 2 bays x 2 floors, so neighbouring windows differ
  var T = 256, C = 128, photo = !!(PHOTO_WALL[f.kind] && photoCache[PHOTO_WALL[f.kind].id]);
  var t = canvasTex(T * 2, T * 2, function (x) { // drawn at double resolution
    x.scale(2, 2);
    var rnd = mulberry32(f.bayW * 131 + f.floorH * 7 + f.wall.length + f.alt.length * 17);
    if (photo) x.clearRect(0, 0, T, T);  // the wall itself comes from the photo
    else { x.fillStyle = f.wall; x.fillRect(0, 0, T, T); }
    if (f.kind === 'siding') {                                            // painted clapboards with shadow lines
      for (var sy = 0; sy < T; sy += 7) { x.fillStyle = f.alt[0]; x.fillRect(0, sy, T, 1); x.fillStyle = 'rgba(0,0,0,.16)'; x.fillRect(0, sy + 6, T, 1); }
      for (var cb = 0; cb < T; cb += C) { x.fillStyle = '#ffffff'; x.fillRect(cb, 0, 3, T); }
    } else if (!photo) {
      for (var n = 0; n < 2500; n++) { x.fillStyle = f.alt[Math.floor(rnd() * f.alt.length)]; x.fillRect(rnd() * T, rnd() * T, 2, 2); }
    }
    if (f.kind === 'stone') { x.fillStyle = 'rgba(120,105,80,.22)'; for (var sl = 10; sl < T; sl += 21) x.fillRect(0, sl, T, 1.5); } // rusticated stone courses
    for (var row = 0; row < 2; row++) for (var col = 0; col < 2; col++) {
      var ox = col * C, oy = row * C;
      if (f.kind === 'store') { storefront(x, ox, oy, C, rnd, col); continue; }
      if (f.condoBay && col === 1) { condoBalcony(x, ox, oy, C, rnd); continue; }
      var ww = C * f.win, wx0 = ox + (C - ww) / 2, wy = oy + C * 0.2, wh = C * 0.56;
      if (f.band) { x.fillStyle = '#b8743c'; x.fillRect(ox, oy + C * 0.78, C, C * 0.12); }
      if (f.shutters) {
        x.fillStyle = f.kind === 'siding' ? ['#24303c', '#2f4a37', '#5a2a24'][Math.floor(rnd() * 3)] : '#26303a';
        x.fillRect(wx0 - 11, wy, 8, wh); x.fillRect(wx0 + ww + 3, wy, 8, wh);
        x.fillStyle = 'rgba(0,0,0,.25)'; for (var lv = wy + 3; lv < wy + wh; lv += 4) { x.fillRect(wx0 - 10, lv, 6, 1); x.fillRect(wx0 + ww + 4, lv, 6, 1); }
      }
      if (f.kind === 'brick' && !f.band) { x.fillStyle = '#d8d0c0'; x.fillRect(wx0 - 5, wy - 9, ww + 10, 6); }      // stone lintel
      x.fillStyle = f.frame; x.fillRect(wx0 - 3, wy - 3, ww + 6, wh + 6);
      var g = x.createLinearGradient(0, wy, 0, wy + wh), v = rnd();
      g.addColorStop(0, '#b4c6d3'); g.addColorStop(0.42, '#62788c'); g.addColorStop(1, '#26323e');
      x.fillStyle = g; x.fillRect(wx0, wy, ww, wh);
      if (v < 0.22) { // blinds
        x.fillStyle = 'rgba(232,226,210,.85)'; x.fillRect(wx0, wy, ww, wh * (0.3 + rnd() * 0.5));
        x.fillStyle = 'rgba(0,0,0,.12)'; for (var bl = wy + 2; bl < wy + wh * 0.8; bl += 3) x.fillRect(wx0, bl, ww, 1);
      } else if (v < 0.42) { // curtains
        x.fillStyle = ['#c9b48a', '#9c4a3c', '#e8e0cf', '#6b7c5a'][Math.floor(rnd() * 4)]; x.globalAlpha = 0.8;
        x.fillRect(wx0, wy, ww * 0.25, wh); x.fillRect(wx0 + ww * 0.75, wy, ww * 0.25, wh); x.globalAlpha = 1;
      } else if (v < 0.5) { x.fillStyle = 'rgba(255,214,140,.55)'; x.fillRect(wx0, wy, ww, wh); }   // a lamp on inside
      else if (v < 0.62) { x.fillStyle = 'rgba(10,14,20,.45)'; x.fillRect(wx0, wy, ww, wh); }
      x.fillStyle = 'rgba(255,255,255,.18)'; x.beginPath(); x.moveTo(wx0, wy + wh * 0.6); x.lineTo(wx0 + ww * 0.5, wy); x.lineTo(wx0 + ww * 0.7, wy); x.lineTo(wx0, wy + wh * 0.9); x.fill(); // sky glint
      x.fillStyle = f.frame; x.fillRect(wx0, wy + wh * 0.48, ww, 2.5);
      if (f.grid) { for (var gx = 1; gx < 3; gx++) x.fillRect(wx0 + ww * gx / 3 - 0.5, wy, 1.5, wh); x.fillRect(wx0, wy + wh * 0.24, ww, 1.2); x.fillRect(wx0, wy + wh * 0.74, ww, 1.2); }
      else if (ww > 40) { for (var k = 1; k < 3; k++) x.fillRect(wx0 + ww * k / 3, wy, 2, wh); }
      else x.fillRect(wx0 + ww / 2 - 1, wy, 2, wh);
      x.fillStyle = f.kind === 'siding' ? '#ffffff' : '#d9d2c3'; x.fillRect(wx0 - 6, wy + wh + 2, ww + 12, 5);       // sill
      x.fillStyle = 'rgba(0,0,0,.18)'; x.fillRect(wx0 - 6, wy + wh + 7, ww + 12, 2);
      if (f.balcony) {
        x.fillStyle = '#e8e4dc'; x.fillRect(ox, oy + C * 0.86, C, C * 0.06);
        x.fillStyle = 'rgba(40,45,50,.8)'; for (var b = 2; b < C; b += 6) x.fillRect(ox + b, oy + C * 0.72, 1, C * 0.14); x.fillRect(ox, oy + C * 0.72, C, 2);
      }
      x.fillStyle = 'rgba(30,25,20,.08)'; x.fillRect(wx0 + 4, wy + wh + 9, ww - 8, C * 0.12);                       // grime under the sill
    }
    x.fillStyle = 'rgba(0,0,0,.1)'; x.fillRect(0, C - 2, T, 2); x.fillRect(0, T - 2, T, 2);
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
var photoCache = {}, PHOTO_IDS = ['red_brick_03', 'beige_wall_001', 'roof_slates_02'];
function preloadPhotos() { // loaded before the marina is built; each gets its average color, used to tint it
  return Promise.all(PHOTO_IDS.map(function (id) {
    return Promise.all([texLoader.loadAsync('images/pbr/' + id + '_diff.jpg'), texLoader.loadAsync('images/pbr/' + id + '_nor.jpg')]).then(function (ts) {
      var p = photoCache[id] = { diff: ts[0], nor: ts[1], avg: new THREE.Color(0.5, 0.5, 0.5) };
      p.diff.colorSpace = THREE.SRGBColorSpace;
      [p.diff, p.nor].forEach(function (t) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = maxAniso; });
      try {
        var c = document.createElement('canvas'); c.width = c.height = 16; var x = c.getContext('2d'); x.drawImage(p.diff.image, 0, 0, 16, 16);
        var d = x.getImageData(0, 0, 16, 16).data, r = 0, g = 0, b = 0;
        for (var i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
        p.avg.setRGB(r / 256 / 255, g / 256 / 255, b / 256 / 255, THREE.SRGBColorSpace);
      } catch (e) {}
    }).catch(function () {}); // a missing photo just falls back to the drawn walls
  }));
}
function photoMaps(id) { return photoCache[id] || null; }
function facadeMaterial(f) {
  var mat = new THREE.MeshStandardMaterial({ map: facadeTexture(f), roughness: 0.88, vertexColors: true });
  var ph = PHOTO_WALL[f.kind], p = ph && photoMaps(ph.id);
  if (!p) return mat;
  var rx = 2 * f.bayW / ph.tile, ry = 2 * f.floorH / ph.tile;
  // the facade's UVs count window bays and floors, so the photo repeats to stay true to size on every style
  var nor = p.nor.clone(); nor.repeat.set(rx, ry); nor.needsUpdate = true;
  mat.normalMap = nor; mat.normalScale.set(1.1, 1.1);
  var want = new THREE.Color(f.wall), tint = new THREE.Color(want.r / Math.max(0.02, p.avg.r), want.g / Math.max(0.02, p.avg.g), want.b / Math.max(0.02, p.avg.b));
  mat.onBeforeCompile = function (sh) {
    sh.uniforms.photoMap = { value: p.diff }; sh.uniforms.photoRep = { value: new THREE.Vector2(rx, ry) }; sh.uniforms.photoTint = { value: tint };
    sh.fragmentShader = 'uniform sampler2D photoMap; uniform vec2 photoRep; uniform vec3 photoTint;\n' + sh.fragmentShader
      .replace('#include <map_fragment>', [
        'float facadeA = 1.0;',
        '#ifdef USE_MAP',
        '  vec4 fc = texture2D( map, vMapUv ); facadeA = fc.a;',
        '  vec3 wallPhoto = texture2D( photoMap, vMapUv * photoRep ).rgb * photoTint;',
        '  diffuseColor.rgb *= mix( wallPhoto, fc.rgb, fc.a );',
        '#endif'].join('\n'))
      .replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * ( 1.0 - facadeA );') // windows and trim stay flat
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix( roughnessFactor, 0.35, facadeA * 0.6 );');
  };
  return mat;
}
function condoBalcony(x, ox, oy, C, rnd) { // a cream stone bay with a sliding door and a glass-and-aluminum balcony
  x.fillStyle = '#e4d9c1'; x.fillRect(ox, oy, C, C);
  for (var n = 0; n < 500; n++) { x.fillStyle = ['#d8ccb2', '#ece3cf', '#d2c5aa'][Math.floor(rnd() * 3)]; x.fillRect(ox + rnd() * C, oy + rnd() * C, 2, 2); }
  x.fillStyle = 'rgba(0,0,0,.12)'; x.fillRect(ox, oy, 3, C); x.fillRect(ox + C - 3, oy, 3, C);           // shadow where the bay steps out
  x.fillStyle = '#f2eee6'; x.fillRect(ox + C * 0.24, oy + C * 0.12, C * 0.52, C * 0.76);                  // white door frame
  var g = x.createLinearGradient(0, oy + C * 0.14, 0, oy + C * 0.86);
  g.addColorStop(0, '#a9bccb'); g.addColorStop(0.5, '#5b7084'); g.addColorStop(1, '#2a3642');
  x.fillStyle = g; x.fillRect(ox + C * 0.27, oy + C * 0.15, C * 0.46, C * 0.7);
  x.fillStyle = '#f2eee6'; x.fillRect(ox + C * 0.5 - 1.5, oy + C * 0.15, 3, C * 0.7);
  x.fillStyle = 'rgba(255,255,255,.16)'; x.beginPath(); x.moveTo(ox + C * 0.27, oy + C * 0.6); x.lineTo(ox + C * 0.47, oy + C * 0.15); x.lineTo(ox + C * 0.55, oy + C * 0.15); x.lineTo(ox + C * 0.27, oy + C * 0.8); x.fill();
  x.fillStyle = '#d6ccb6'; x.fillRect(ox, oy + C * 0.88, C, C * 0.08);                                   // balcony slab edge
  x.fillStyle = 'rgba(190,215,225,.55)'; x.fillRect(ox + 2, oy + C * 0.62, C - 4, C * 0.26);             // glass railing panel
  x.fillStyle = '#c9cdd0'; x.fillRect(ox + 2, oy + C * 0.61, C - 4, 3); for (var p = 2; p < C; p += C / 4) x.fillRect(ox + p, oy + C * 0.61, 2, C * 0.27);
}
function storefront(x, ox, oy, C, rnd, col) {
  var signs = ['#1f3b2d', '#5b1f24', '#1d2e4a', '#2b2b2b', '#6b4a1e', '#3c2f4d'];
  x.fillStyle = signs[Math.floor(rnd() * signs.length)]; x.fillRect(ox + 4, oy + C * 0.06, C - 8, C * 0.18);   // sign band
  x.fillStyle = 'rgba(240,225,190,.85)'; for (var l = 0; l < 6; l++) x.fillRect(ox + 18 + l * 15 + rnd() * 3, oy + C * 0.12, 9, C * 0.06);
  var aw = ['#2f5d3a', '#7a2a2a', '#1d3c63', '#c9b48a'][Math.floor(rnd() * 4)];                                   // striped awning
  for (var st = 0; st < C - 8; st += 10) { x.fillStyle = (st / 10) % 2 ? aw : '#efe9dc'; x.fillRect(ox + 4 + st, oy + C * 0.26, 10, C * 0.1); }
  x.fillStyle = '#2a2a28'; x.fillRect(ox + 6, oy + C * 0.37, C - 12, C * 0.6);
  var g = x.createLinearGradient(0, oy + C * 0.38, 0, oy + C * 0.95);
  g.addColorStop(0, '#9fb3c1'); g.addColorStop(0.5, '#4f6476'); g.addColorStop(1, '#243240');
  x.fillStyle = g; x.fillRect(ox + 9, oy + C * 0.39, C - 18, C * 0.48);
  x.fillStyle = 'rgba(255,220,160,.25)'; x.fillRect(ox + 9, oy + C * 0.6, C - 18, C * 0.27);
  x.fillStyle = '#2a2a28'; x.fillRect(ox + C / 2 - 1, oy + C * 0.39, 3, C * 0.48);
  if (col === 1) { x.fillStyle = '#3a2a1e'; x.fillRect(ox + C * 0.62, oy + C * 0.45, C * 0.2, C * 0.52); x.fillStyle = '#c8a050'; x.fillRect(ox + C * 0.78, oy + C * 0.7, 3, 3); }
  x.fillStyle = '#6b6560'; x.fillRect(ox + 6, oy + C * 0.88, C - 12, C * 0.09);                                  // kickplate
}
function roofTexture(kind) {
  var t = canvasTex(256, 256, function (x, w, h) {
    var rnd = mulberry32(kind === 'shingle' ? 3 : 8);
    if (kind === 'shingle') {                                            // staggered shingles (light base, tinted per roof)
      x.fillStyle = '#d8d8d8'; x.fillRect(0, 0, w, h);
      for (var r = 0; r < h; r += 16) for (var c = (r / 16 % 2) * 12 - 12; c < w; c += 24) {
        var l = 70 + rnd() * 25; x.fillStyle = 'hsl(0,0%,' + l + '%)'; x.fillRect(c + 1, r, 22, 15);
        x.fillStyle = 'rgba(0,0,0,.35)'; x.fillRect(c, r + 14, 24, 2); x.fillRect(c, r, 1, 15);
      }
    } else {                                                             // gravel / membrane flat roof with seams
      x.fillStyle = '#d0d0d0'; x.fillRect(0, 0, w, h);
      for (var i = 0; i < 6000; i++) { var l2 = 55 + rnd() * 45; x.fillStyle = 'hsl(0,0%,' + l2 + '%)'; x.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2); }
      x.fillStyle = 'rgba(0,0,0,.18)'; for (var s = 0; s < w; s += 64) x.fillRect(s, 0, 2, h);
      for (var k = 0; k < 8; k++) { x.fillStyle = 'rgba(40,40,40,' + rnd() * 0.12 + ')'; x.beginPath(); x.ellipse(rnd() * w, rnd() * h, 20 + rnd() * 50, 10 + rnd() * 30, 0, 0, 7); x.fill(); }
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  var rep = kind === 'shingle' ? 1 / 12 : 1 / 30; t.repeat.set(rep, rep);
  return t;
}
function cloudDome() {
  var W = 512, H = 160, c = document.createElement('canvas'); c.width = W; c.height = H;
  var x = c.getContext('2d'), img = x.createImageData(W, H), d = img.data, rnd = mulberry32(42);
  var G = 64, lat = []; for (var i = 0; i < G * G; i++) lat.push(rnd());
  function vn(px, py, per) { // periodic value noise
    var x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    var X0 = ((x0 % per) + per) % per, X1 = (X0 + 1) % per, Y0 = ((y0 % G) + G) % G, Y1 = (Y0 + 1) % G;
    var a = lat[Y0 * G + X0], b = lat[Y0 * G + X1], cc = lat[Y1 * G + X0], dd = lat[Y1 * G + X1];
    return a + (b - a) * fx + (cc - a) * fy + (a - b - cc + dd) * fx * fy;
  }
  for (var j = 0; j < H; j++) for (var i2 = 0; i2 < W; i2++) {
    var v = 0, amp = 0.55, fr = 1;
    for (var o = 0; o < 5; o++) { var per = 8 * fr; v += vn(i2 / W * per, j / H * 3 * fr + o * 3.7, per) * amp; amp *= 0.5; fr *= 2; }
    var t = j / H, band = Math.sin(Math.min(1, t * 1.15) * Math.PI) * (0.55 + t * 0.6);
    var a2 = Math.max(0, Math.min(1, (v - 0.54) * 5)) * band, k = (j * W + i2) * 4, sh = 250 - Math.max(0, v - 0.62) * 140;
    d[k] = sh * 0.97; d[k + 1] = sh * 0.98; d[k + 2] = sh; d[k + 3] = a2 * 240;
  }
  x.putImageData(img, 0, 0);
  var tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = THREE.RepeatWrapping;
  var m = new THREE.Mesh(new THREE.SphereGeometry(7000, 48, 12, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false }));
  m.renderOrder = 1;
  return m;
}
function walls(poly, base, top, bayW, floorH) { // building walls with UVs measured in window bays / floors
  var A = 0, pos = [], uv = [], n = poly.length;
  for (var i = 0; i < n; i++) { var p = poly[i], q2 = poly[(i + 1) % n]; A += p[0] * q2[1] - q2[0] * p[1]; }
  var vTop = (top - base) / floorH / 2;
  for (var e = 0; e < n; e++) {
    var a = poly[e], b = poly[(e + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]) * S, u1 = Math.max(1, Math.round(L / bayW));
    var A0 = [wx(a[0]), base, wz(a[1])], B0 = [wx(b[0]), base, wz(b[1])], B1 = [wx(b[0]), top, wz(b[1])], A1 = [wx(a[0]), top, wz(a[1])];
    var tA0 = [0, 0], tB0 = [u1 / 2, 0], tB1 = [u1 / 2, vTop], tA1 = [0, vTop];
    var tris = A < 0 ? [[A0, tA0], [B0, tB0], [B1, tB1], [A0, tA0], [B1, tB1], [A1, tA1]] : [[A0, tA0], [B1, tB1], [B0, tB0], [A0, tA0], [A1, tA1], [B1, tB1]];
    tris.forEach(function (v) { pos.push(v[0][0], v[0][1], v[0][2]); uv.push(v[1][0], v[1][1]); });
  }
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}
function hipRoof(poly, base, rise, k) { // sloped roof: the outline shrunk toward its middle as it rises
  var c = centroid(poly), topPoly = poly.map(function (p) { return [c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k]; });
  var A = 0, pos = [], uv = [], n = poly.length;
  for (var i = 0; i < n; i++) { var p = poly[i], q2 = poly[(i + 1) % n]; A += p[0] * q2[1] - q2[0] * p[1]; }
  for (var e = 0; e < n; e++) {
    var a = poly[e], b = poly[(e + 1) % n], ta = topPoly[e], tb = topPoly[(e + 1) % n];
    var A0 = [wx(a[0]), base, wz(a[1])], B0 = [wx(b[0]), base, wz(b[1])], B1 = [wx(tb[0]), base + rise, wz(tb[1])], A1 = [wx(ta[0]), base + rise, wz(ta[1])];
    var Le = Math.hypot(B0[0] - A0[0], B0[2] - A0[2]), dxe = (B0[0] - A0[0]) / (Le || 1), dze = (B0[2] - A0[2]) / (Le || 1);
    var slopeLen = Math.hypot(rise, Math.abs((A1[0] - A0[0]) * dze - (A1[2] - A0[2]) * dxe));
    var uvOf = function (v) { return [(v[0] - A0[0]) * dxe + (v[2] - A0[2]) * dze, (v[1] - base) / (rise || 1) * slopeLen]; };
    var tris = A < 0 ? [A0, B0, B1, A0, B1, A1] : [A0, B1, B0, A0, A1, B1];
    tris.forEach(function (v) { pos.push(v[0], v[1], v[2]); var t2 = uvOf(v); uv.push(t2[0], t2[1]); });
  }
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return [g, flat(topPoly, base + rise)];
}

// ---------- scene ----------
var renderer, scene, camera, water, sun, sunDir = new THREE.Vector3();
var walk = [], blocked = [], gangways = [], slips = [], slipByKey = {}, labels = [], marker;
var shore = [], land = [], pedWalk = []; // pedWalk: main docks and gangways, where the strolling people go
var player = { x: 0, y: 0, h: LAND_H, yaw: Math.PI, pitch: -0.05, fly: false, vel: new THREE.Vector3(), lift: null, speedMul: 1, landing: false };
var maxAniso = 8, buildings = [], farShore = null; // buildings: { poly, bb, top } so flying can't pass through walls

function setup() {
  renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: !lowPower, powerPreference: 'high-performance' });
  ar.base = Math.min(devicePixelRatio || 1, lowPower ? 1.5 : 2);
  renderer.setPixelRatio(ar.base);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.6;
  renderer.shadowMap.enabled = !lowPower;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  maxAniso = Math.min(16, renderer.capabilities.getMaxAnisotropy() || 8);

  scene = new THREE.Scene();
  // haze the color of the photo sky's horizon (123,141,179 on screen), so distant land melts into the sky
  scene.fog = new THREE.Fog(sceneColorForScreen(123, 141, 179), 1200, 5200); // pushed out as you climb (see update)
  camera = new THREE.PerspectiveCamera(68, 1, 0.3, 26000);
  camera.rotation.order = 'YXZ';
  camera.layers.enable(1); // layer 1: distant scenery, left out of the water reflection and shadows

  // The sky is a real photographed sky (images/sky-dome.jpg, the top of a CC0 panorama from polyhaven.com),
  // and the matching HDR (images/sky-env-1k.hdr) lights and reflects in everything. The sun is placed where it is in the photo.
  var skyRot = Math.atan2(Math.sin(SKY.sunU * 6.2832), Math.cos(SKY.sunU * 6.2832)) - SKY.rotate; // dome turn that puts the photo sun at SKY.rotate
  var th = SKY.sunV * SKY.cover * Math.PI, ph = SKY.sunU * 6.2832 - skyRot;
  sunDir.set(Math.cos(ph) * Math.sin(th), Math.cos(th), Math.sin(ph) * Math.sin(th)).normalize();

  // procedural sky as a fallback until the photo arrives (or if it can't load)
  var sky = new Sky(); sky.scale.setScalar(8000);
  var u = sky.material.uniforms;
  u.turbidity.value = 2.2; u.rayleigh.value = 2.6; u.mieCoefficient.value = 0.003; u.mieDirectionalG.value = 0.8;
  u.sunPosition.value.copy(sunDir);
  scene.add(sky);
  var clouds = cloudDome(); scene.add(clouds);

  var pm = new THREE.PMREMGenerator(renderer), envScene = new THREE.Scene(), sky2 = new Sky();
  sky2.scale.setScalar(1000); sky2.material.uniforms.sunPosition.value.copy(sunDir);
  ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG'].forEach(function (k) { sky2.material.uniforms[k].value = u[k].value; });
  envScene.add(sky2);
  scene.environment = pm.fromScene(envScene).texture;

  skyDome = photoSky(skyRot, function () { sky.visible = clouds.visible = false; });
  scene.add(skyDome);
  new RGBELoader().load('images/sky-env-1k.hdr', function (t) {
    t.mapping = THREE.EquirectangularReflectionMapping;
    var old = scene.environment;
    scene.environment = pm.fromEquirectangular(t).texture;
    // three's equirect lookup sits half a turn from the dome's UVs; turn it to line up with the photo sun
    scene.environmentRotation.set(0, skyRot + Math.PI, 0);
    scene.environmentIntensity = SKY.envIntensity;
    t.dispose(); if (old) old.dispose();
  });

  scene.add(new THREE.HemisphereLight(0xdfefff, 0x5a6b4a, 0.12));
  sun = new THREE.DirectionalLight(0xfff1dc, SKY.sunIntensity);
  sun.castShadow = renderer.shadowMap.enabled;
  sun.shadow.mapSize.set(hq ? 4096 : 2048, hq ? 4096 : 2048);
  var sc = sun.shadow.camera; sc.left = sc.bottom = -170; sc.right = sc.top = 170; sc.near = 10; sc.far = 900;
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.4;
  scene.add(sun, sun.target);

  water = new Water(new THREE.PlaneGeometry(70000, 70000), {
    textureWidth: lowPower ? 512 : 1024, textureHeight: lowPower ? 512 : 1024,
    waterNormals: waterNormals(), sunDirection: sunDir.clone(), sunColor: 0xfff0d8,
    waterColor: sceneColorForScreen(30, 62, 98), distortionScale: 0.9, fog: true // deep navy from above and a sky mirror at low angles, as in the aerial photos
  });
  water.material.uniforms.size.value = 3.5;
  // Real river water is dark and only mirror-like at low angles: lower the base reflectance and the milky haze
  water.material.fragmentShader = water.material.fragmentShader
    .replace('float rf0 = 0.3;', 'float rf0 = 0.05;')
    .replace('sunColor * diffuseLight * 0.3 + scatter', 'sunColor * diffuseLight * 0.03 + scatter')
    .replace('vec3( 0.1 ) + reflectionSample * 0.9 + reflectionSample * specularLight', 'reflectionSample * vec3( 0.5, 0.64, 0.84 ) + reflectionSample * specularLight');
  water.rotation.x = -Math.PI / 2;
  scene.add(water);

  if (hq) { // ambient occlusion: soft contact shadows where boards meet pilings, boats meet docks, walls meet the ground
    composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
    composer.addPass(new RenderPass(scene, camera));
    var gtao = new GTAOPass(scene, camera, 1, 1);
    gtao.updateGtaoMaterial({ radius: 4, distanceExponent: 1.4, thickness: 4, scale: 1, samples: 12, distanceFallOff: 1 });
    gtao.blendIntensity = 0.85;
    var gRender = gtao.render;
    gtao.render = function () { // keep the water (and its mirror render) and the sky dome out of the AO depth pass
      var sv = skyDome && skyDome.visible;
      water.visible = false; if (sv) skyDome.visible = false; camera.layers.disable(1); // (distant scenery needs no AO)
      gRender.apply(gtao, arguments);
      water.visible = true; if (sv) skyDome.visible = true; camera.layers.enable(1);
    };
    composer.addPass(gtao);
    // bloom: only the brightest highlights (sun glitter on the water, chrome, the dock lights) softly glow
    bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.5, 1.05);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
    // a light photographic finish: a touch of contrast and warmth and a soft vignette
    composer.addPass(new ShaderPass({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: [
        'uniform sampler2D tDiffuse; varying vec2 vUv;',
        'void main() {',
        '  vec3 c = texture2D(tDiffuse, vUv).rgb;',
        '  c = mix(c, c * c * (3.0 - 2.0 * c), 0.18);',                 // gentle S-curve
        '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',
        '  c = mix(vec3(l), c, 1.07) * vec3(1.015, 1.0, 0.985);',        // a bit more color, a hint of warmth
        '  vec2 d = vUv - 0.5; c *= 1.0 - dot(d, d) * 0.42;',            // vignette
        '  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);',
        '}'].join('\n')
    }));
  }
}

// ---------- the photographed sky ----------
var SKY = {
  cover: 0.52,        // sky-dome.jpg is the top 52% of the full panorama (zenith to just below the horizon)
  sunU: 0.5925,       // where the sun sits in the photo (0..1 across, 0..1 down)
  sunV: 0.587,
  rotate: Math.atan2(0.31, -0.95), // which way the sun should be in the marina: low in the west-southwest, afternoon
  sunIntensity: 2.6,
  envIntensity: 0.9
};
var skyDome, composer, bloom;
// The photo is shown exactly as shot. Because the renderer tone-maps everything (ACES), the dome's shader runs the
// tone curve backwards first, so after tone mapping the pixels land back on the photo's own colors; that also gives
// the water reflection real sky brightness to work with.
function photoSky(rot, onReady) {
  var g = new THREE.SphereGeometry(7600, 96, 32, 0, Math.PI * 2, 0, Math.PI * SKY.cover);
  g.scale(-1, 1, 1); // seen from inside without mirroring the picture
  var mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: null }, exposure: { value: renderer.toneMappingExposure } },
    vertexShader: 'varying vec2 vUv;\nvoid main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: [
      'uniform sampler2D map; uniform float exposure; varying vec2 vUv;',
      'const mat3 ACESIn = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));',
      'const mat3 ACESOut = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));',
      'vec3 invFit(vec3 c) {', // inverse of three.js RRTAndODTFit: solve (0.983729c-1)v^2 + (0.432951c-0.0245786)v + (0.238081c+0.000090537) = 0
      '  vec3 A = 0.983729 * c - 1.0, B = 0.4329510 * c - 0.0245786, C = 0.238081 * c + 0.000090537;',
      '  return (-B - sqrt(max(B * B - 4.0 * A * C, 0.0))) / (2.0 * A);',
      '}',
      'void main() {',
      '  vec3 c = texture2D(map, vUv).rgb;', // linear (texture is tagged sRGB)
      '  vec3 x = clamp(inverse(ACESOut) * c, 0.0, 0.985);',
      '  vec3 col = max(inverse(ACESIn) * invFit(x), 0.0) / (exposure / 0.6);',
      '  gl_FragColor = vec4(col, 1.0);',
      '  #include <tonemapping_fragment>',
      '  #include <colorspace_fragment>',
      '}'
    ].join('\n'),
    side: THREE.FrontSide, depthWrite: false, fog: false
  });
  var m = new THREE.Mesh(g, mat);
  m.rotation.y = rot; m.renderOrder = -1; m.frustumCulled = false; m.visible = false;
  texLoader.load('images/sky-dome.jpg', function (t) {
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    mat.uniforms.map.value = t; m.visible = true; onReady();
  });
  m.onBeforeRender = function () { mat.uniforms.exposure.value = renderer.toneMappingExposure; };
  return m;
}

// ---------- build from the SVG ----------
function build(svgText) {
  var doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  var q = function (sel) { return Array.prototype.slice.call(doc.querySelectorAll(sel)); };
  // silvered gray deck boards laid across the docks (one texture = 4.9 ft square), lifted a little: the scan is dark
  var woodMat = pbrMaterial('wood_planks_grey', 4.92, { rot: Math.PI / 2, normal: 1.4, color: new THREE.Color(1.3, 1.27, 1.22) });
  var vcMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
  var boatMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.05 });
  // glossy gelcoat hulls: dark antifouling below the waterline and a boot stripe just above it, painted by height
  var hullMat = new THREE.MeshPhysicalMaterial({ vertexColors: true, color: 0xe2e2e0, roughness: 0.32, clearcoat: 0.55, clearcoatRoughness: 0.14 });
  hullMat.onBeforeCompile = function (sh) {
    sh.vertexShader = 'varying float vHullY;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvHullY = ( modelMatrix * vec4( transformed, 1.0 ) ).y;');
    sh.fragmentShader = 'varying float vHullY;\n' + sh.fragmentShader.replace('#include <color_fragment>', [
      '#include <color_fragment>',
      'float hl = dot( diffuseColor.rgb, vec3( 0.3, 0.59, 0.11 ) ), aa = fwidth( vHullY ) + 0.01;',
      'vec3 stripe = hl < 0.25 ? vec3( 0.8 ) : vec3( 0.012, 0.035, 0.1 );',
      'diffuseColor.rgb = mix( stripe, diffuseColor.rgb, smoothstep( 0.42 - aa, 0.42 + aa, vHullY ) );',
      'diffuseColor.rgb = mix( vec3( 0.02, 0.025, 0.035 ), diffuseColor.rgb, smoothstep( 0.08 - aa, 0.08 + aa, vHullY ) );'].join('\n'));
  };
  var glassMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.06, metalness: 0, envMapIntensity: 0.55 }); // dark tinted windows with a glint of sky
  var woodParts = [], partsVC = [], boatParts = [], hullParts = [], glassParts = [], grassParts = [], pavedParts = [], roadParts = [], wallParts = {};
  var grassMat = pbrMaterial('leafy_grass', 6.56, { color: 0xa8c47e });     // lawn (tinted greener: the scan is late-summer brown)
  var pavedMat = pbrMaterial('brushed_concrete', 8.2, { color: new THREE.Color(1.4, 1.38, 1.34) }); // riverwalk
  var roadMat = pbrMaterial('asphalt_02', 9.84);
  var bulkMat = new THREE.MeshStandardMaterial({ roughness: 0.9, color: 0x8d877c });
  var wallMats = {}; Object.keys(FACADES).forEach(function (k) { wallMats[k] = facadeMaterial(FACADES[k]); wallParts[k] = []; });
  var flatRoofMat = new THREE.MeshStandardMaterial({ map: roofTexture('flat'), vertexColors: true, roughness: 0.95 });
  // sloped roofs: photographed weathered shingles (CC0, polyhaven.com), brightened to neutral so each roof's own color tints it
  var shP = photoMaps('roof_slates_02'), shingleMat;
  if (shP) {
    var shD = shP.diff.clone(), shN = shP.nor.clone();
    [shD, shN].forEach(function (t) { t.repeat.set(1 / 9, 1 / 9); t.needsUpdate = true; });
    shingleMat = new THREE.MeshStandardMaterial({ map: shD, normalMap: shN, vertexColors: true, roughness: 0.92 });
    shingleMat.color.setRGB(0.6 / Math.max(0.05, shP.avg.r), 0.6 / Math.max(0.05, shP.avg.g), 0.6 / Math.max(0.05, shP.avg.b));
  } else shingleMat = new THREE.MeshStandardMaterial({ map: roofTexture('shingle'), vertexColors: true, roughness: 0.9 });
  var flatRoofParts = [], shingleParts = [], tintRnd = mulberry32(21);
  function tint() { var l = 0.82 + tintRnd() * 0.18, w = tintRnd() * 0.06; return new THREE.Color(l, l - w * 0.5, l - w).getHexString(); }
  var m4 = new THREE.Matrix4(), qn = new THREE.Quaternion(), v3 = new THREE.Vector3();
  var treeSpots = [], allB = [];

  // A building: textured walls, a flat or hip roof, and a parapet / rooftop units on flat roofs
  function building(poly, floors, style, roof, opts) {
    opts = opts || {};
    var f = FACADES[style], base = LAND_H, tc = '#' + (opts.tint || tint());
    if (opts.store && floors > 1) {                       // shop fronts on the ground floor downtown
      wallParts.store.push(paint(walls(poly, base, base + FACADES.store.floorH, FACADES.store.bayW, FACADES.store.floorH), '#' + tint()));
      base += FACADES.store.floorH; floors -= 1;
    } else if (opts.baseStyle) {                          // a different ground floor (the condos' cream stone base)
      var bf = FACADES[opts.baseStyle];
      wallParts[opts.baseStyle].push(paint(walls(poly, base, base + bf.floorH, bf.bayW, bf.floorH), '#ffffff'));
      base += bf.floorH; floors -= 1;
    }
    var top = base + floors * f.floorH;
    wallParts[style].push(paint(walls(poly, base, top, f.bayW, f.floorH), tc));
    if (opts.hip) {
      var hr = hipRoof(poly, top, opts.hip, opts.k || 0.6);
      shingleParts.push(paint(hr[0], roof), paint(hr[1], roof));
    } else {
      flatRoofParts.push(paint(flat(poly, top), roof));
      partsVC.push(paint(walls(poly, top, top + 2.2, 50, 2.2), '#d9d3c7'));
      var bb = bbox(poly), rr = mulberry32(Math.round(bb[0] * 7 + bb[1]));
      for (var u = 0; u < (opts.units || 2); u++) {
        var ux = bb[0] + (bb[2] - bb[0]) * (0.25 + rr() * 0.5), uy = bb[1] + (bb[3] - bb[1]) * (0.25 + rr() * 0.5);
        if (!inPoly(ux, uy, poly)) continue;
        var bx = new THREE.BoxGeometry(6 + rr() * 8, 3 + rr() * 2, 5 + rr() * 6); bx.translate(wx(ux), top + 2, wz(uy)); partsVC.push(paint(bx, '#b7b4ad'));
      }
    }
    if (opts.block !== false) blocked.push(poly);
    allB.push(poly);
    buildings.push({ poly: poly, bb: bbox(poly), top: top + (opts.hip || 2.2) });
    return top;
  }

  // Shoreline and land (stretched beyond the map edges so the world doesn't end in a cliff)
  shore = pts(q('polyline')[0].getAttribute('points'));
  // (land runs far past the map in every direction, so from the air the world fades into haze instead of ending)
  var ext = [[-30000, shore[0][1] - 40], [-2600, shore[0][1] - 40]].concat(shore, [[4600, shore[shore.length - 1][1] - 30], [32000, shore[shore.length - 1][1] - 30]]);
  land = ext.concat([[32000, -30000], [-30000, -30000]]);
  var landG = extrude(land, -3, LAND_H);
  var landMesh = new THREE.Mesh(landG, [grassMat, bulkMat]); landMesh.receiveShadow = true; scene.add(landMesh);
  // The concrete seawall, textured from a photo of the marina's own bulkhead (images/photo-tex/seawall.jpg: three
  // sheet-pile panels with the cap on top, the tan tide band and the dark wet growth at the waterline; ~6.2 ft wide)
  (function () {
    var t = texLoader.load('images/photo-tex/seawall.jpg');
    t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping; t.anisotropy = 8;
    var pos = [], uv = [], run = 0, TILE = 6.2, V0 = -1.6;
    for (var i = 0; i < ext.length - 1; i++) {
      var a = ext[i], b = ext[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy), ox = -dy / l * 0.4, oy = dx / l * 0.4;
      var A = [wx(a[0] + ox), wz(a[1] + oy)], B = [wx(b[0] + ox), wz(b[1] + oy)], u0 = run / TILE, u1 = (run + l * S) / TILE;
      var v = function (h) { return (h - V0) / (LAND_H - V0); };
      [[A, u0, -3], [B, u1, -3], [B, u1, LAND_H], [A, u0, -3], [B, u1, LAND_H], [A, u0, LAND_H]].forEach(function (p) {
        pos.push(p[0][0], p[2], p[0][1]); uv.push(p[1], v(p[2]));
      });
      run += l * S;
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    var m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: t, roughness: 0.95, side: THREE.DoubleSide }));
    m.receiveShadow = true; scene.add(m);
  })();
  // concrete riverwalk along the bulkhead
  for (var i = 0; i < ext.length - 1; i++) {
    var a = ext[i], b = ext[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy), nx = dy / l * 26, ny = -dx / l * 26;
    pavedParts.push(flat([[a[0], a[1]], [b[0], b[1]], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]], LAND_H + 0.05));
    for (var lt = 30; lt < l; lt += 70) { // riverwalk lamp posts
      var lx = a[0] + dx * lt / l + nx * 0.85, ly = a[1] + dy * lt / l + ny * 0.85;
      if (lx > -400 && lx < 2500) treeSpots.push({ lamp: true, x: lx, y: ly });
    }
  }
  q('polygon').forEach(function (p) {
    var f = p.getAttribute('fill'), poly = pts(p.getAttribute('points'));
    if (f === '#cfcac2') roadParts.push(flat(poly, LAND_H + 0.06));
    else if (f === 'url(#roof)') { // DoubleTree-style brick hotel with a band of windows on each floor
      building(poly, 5, 'hotel', '#7d7a74', { units: 9 });
    } else if (f === 'url(#roof2)') { // the brick colonial office building with a gray slate roof
      building(poly, 3, 'colonial', '#5b6168', { hip: 14, k: 0.78 });
    } else if (f === '#f4ecdc') { // gazebo
      partsVC.push(paint(extrude(poly, LAND_H, LAND_H + 1), '#f4ecdc'));
      var gc = centroid(poly), roof = new THREE.ConeGeometry(18 * S, 8, 6); roof.translate(wx(gc[0]), LAND_H + 12, wz(gc[1]));
      partsVC.push(paint(roof, '#7a5a3a'));
      for (var k = 0; k < 6; k += 2) { var cg = new THREE.CylinderGeometry(0.3, 0.3, 8, 6); cg.translate(wx(poly[k][0]), LAND_H + 5, wz(poly[k][1])); partsVC.push(paint(cg, '#f4ecdc')); }
      blocked.push(poly);
    } else if (f === 'url(#ties)') { // railroad trestle over the water, carried across the river
      var rp = poly.map(function (pt) { return pt.slice(); });
      var sx = (rp[2][0] - rp[1][0]) / (rp[2][1] - rp[1][1]);
      rp[2] = [rp[1][0] + sx * (3600 - rp[1][1]), 3600]; rp[3] = [rp[0][0] + sx * (3600 - rp[0][1]), 3600];
      partsVC.push(paintBy(extrude(rp, 14, 17), '#6b625a', '#4a443c'));
      for (var t = 0; t < 1; t += 0.012) {
        var mx = rp[0][0] + (rp[3][0] - rp[0][0]) * t, my = rp[0][1] + (rp[3][1] - rp[0][1]) * t, w2 = (rp[1][0] - rp[0][0]);
        if (inPoly(mx, my, land)) continue;
        // square-edged concrete piers under a dark steel span, as in the photos of the trestle
      var pg = new THREE.BoxGeometry(Math.abs(w2) * S * 1.05, 20, 2.6); pg.translate(wx(mx + w2 * 0.5), 4, wz(my)); partsVC.push(paintBy(pg, '#c7bfae', '#b7ae9c'));
      var cap = new THREE.BoxGeometry(Math.abs(w2) * S * 1.15, 1.2, 3.2); cap.translate(wx(mx + w2 * 0.5), 13.6, wz(my)); partsVC.push(paint(cap, '#c9c1b0'));
      }
      blocked.push(poly);
    }
  });
  q('ellipse').forEach(function (el) {
    var cx = +el.getAttribute('cx'), cy = +el.getAttribute('cy'), rx = +el.getAttribute('rx'), ry = +el.getAttribute('ry'), poly = [];
    for (var a2 = 0; a2 < 24; a2++) poly.push([cx + rx * Math.cos(a2 / 24 * 6.283), cy + ry * Math.sin(a2 / 24 * 6.283)]);
    partsVC.push(paintBy(extrude(poly, LAND_H, LAND_H + 1.2), '#4fb6d6', '#f2efe8'));
    blocked.push(poly);
  });

  // Riverwalk condos on the west end (red brick, five floors, balconies), as in the aerial photos
  building([[340, 270], [440, 270], [440, 330], [425, 330], [425, 390], [340, 390]], 5, 'condo', '#a19d95', { units: 5, baseStyle: 'condoBase', tint: 'ffffff' });
  building([[470, 330], [600, 330], [600, 470], [540, 470], [540, 410], [470, 410]], 5, 'condo', '#a19d95', { units: 6, baseStyle: 'condoBase', tint: 'ffffff' });
  building([[455, 250], [590, 250], [590, 300], [455, 300]], 4, 'brick2', '#8f8b84', { units: 3 });
  // green-roofed convention center by the Cunningham Bridge
  building([[2000, 95], [2260, 95], [2260, 200], [2000, 200]], 2, 'white', '#3f8c78', { hip: 18, k: 0.55 });
  building([[1850, 60], [1960, 60], [1960, 120], [1850, 120]], 3, 'brick', '#5b6168', { hip: 9, k: 0.7 });

  // Parking lots behind the hotel, with cars
  var lots = [[[760, 95], [1300, 95], [1300, 150], [760, 150]], [[1215, 175], [1310, 175], [1310, 285], [1215, 285]]];
  var cars = [], carRnd = mulberry32(99), carCols = ['#f2f2f0', '#1e1f22', '#8d9196', '#2b4a7a', '#8a1f1f', '#c9c3b5', '#3b3f45', '#e6e6e3'];
  lots.forEach(function (lp) {
    roadParts.push(flat(lp, LAND_H + 0.07));
    var bb = bbox(lp), horiz = bb[2] - bb[0] > bb[3] - bb[1];
    for (var cx2 = bb[0] + 8; cx2 < bb[2] - 6; cx2 += horiz ? 11.5 : 26) for (var cy2 = bb[1] + 8; cy2 < bb[3] - 6; cy2 += horiz ? 26 : 11.5) {
      if (carRnd() < 0.3) continue;
      cars.push([cx2, cy2, horiz ? Math.PI / 2 : 0, carCols[Math.floor(carRnd() * carCols.length)]]);
    }
  });
  cars.forEach(function (c) {
    var body = new THREE.BoxGeometry(6, 2.6, 14.5), cab = new THREE.BoxGeometry(5.4, 1.9, 7.5), glass = new THREE.BoxGeometry(5.5, 1.3, 7.2);
    body.translate(0, 1.7, 0); cab.translate(0, 3.6, -0.6); glass.translate(0, 3.55, -0.6);
    [paint(body, c[3]), paint(cab, c[3]), paint(glass, '#25303a')].forEach(function (g) { g.rotateY(c[2]); g.translate(wx(c[0]), LAND_H, wz(c[1])); partsVC.push(g); });
  });

  // Downtown New Bern behind the waterfront: brick blocks, white storefronts, church steeples and lots of trees
  var town = mulberry32(5), styles = ['brick', 'brick', 'brick2', 'brick3', 'white', 'brick2', 'brick3', 'white'], roofs = ['#5d5f63', '#9e9a92', '#3c3e42', '#8b8f94'];
  var houseCols = ['#ffffff', '#f3e6b8', '#cfe0ea', '#d8e2c8', '#ffffff', '#efe2d2'], shingleCols = ['#4a4d52', '#5a4a40', '#3d4247', '#6b6f73', '#7a3b2e'];
  var railX = function (y) { return 70 + (y - 90) * 0.2 + 27; };
  for (var by = -1500; by < 60; by += 140) {
    roadParts.push(flat([[-1200, by - 22], [3000, by - 22], [3000, by], [-1200, by]], LAND_H + 0.04));
    for (var bx0 = -500; bx0 < 2700; bx0 += 170) {
      var x0 = bx0, x1 = bx0 + 145, y0 = by, y1 = Math.min(by + 118, 70);
      if (by === -1500) roadParts.push(flat([[bx0 + 145, -1520], [bx0 + 170, -1520], [bx0 + 170, 72], [bx0 + 145, 72]], LAND_H + 0.04));
      if ((x0 < 735 && x1 > 630) || (x0 < 1405 && x1 > 1315)) continue;           // Middle St and Craven St
      if (Math.abs((x0 + x1) / 2 - railX((y0 + y1) / 2)) < 140) continue;          // the railroad line
      var downtown = Math.max(0, 1 - Math.hypot((x0 + x1) / 2 - 1050, (y0 + y1) / 2 + 300) / 1100);
      if (town() < 0.13) { for (var tk = 0; tk < 7; tk++) treeSpots.push({ x: x0 + town() * 145, y: y0 + town() * (y1 - y0), r: 9 + town() * 7 }); continue; }
      var lx0 = x0;
      while (lx0 < x1 - 20) {
        var w = 28 + town() * 50, lx1 = Math.min(x1, lx0 + w), depth = (y1 - y0) * (0.45 + town() * 0.55);
        var front = town() < 0.5, ly0 = front ? y1 - depth : y0, ly1 = front ? y1 : y0 + depth;
        var floors = Math.max(1, Math.round(1.5 + town() * 2 + downtown * 3 * town()));
        var lot = [[lx0, ly0], [lx1, ly0], [lx1, ly1], [lx0, ly1]];
        if (downtown < 0.35 && town() < 0.6) {          // historic clapboard houses with shingled hip roofs
          building(lot, town() < 0.7 ? 2 : 3, 'siding', shingleCols[Math.floor(town() * shingleCols.length)],
            { hip: 8 + town() * 6, k: 0.35 + town() * 0.3, tint: new THREE.Color(houseCols[Math.floor(town() * houseCols.length)]).getHexString(), block: ly1 > -120 });
        } else {
          building(lot, floors, styles[Math.floor(town() * styles.length)], roofs[Math.floor(town() * roofs.length)],
            { units: 1, block: ly1 > -120, store: downtown > 0.3 && front && town() < 0.75 });
        }
        if (town() < 0.6) treeSpots.push({ x: (lx0 + lx1) / 2 + (town() - 0.5) * 20, y: front ? y0 + 8 : y1 - 8, r: 8 + town() * 7 });
        lx0 = lx1 + 4 + town() * 10;
      }
    }
  }
  for (var tt2 = 0; tt2 < 700; tt2++) treeSpots.push({ x: -500 + town() * 3100, y: -1500 + town() * 1560, r: 8 + town() * 9 }); // downtown tree canopy
  roadParts.push(flat([[640, -1520], [725, -1520], [725, 90], [640, 90]], LAND_H + 0.05), flat([[1325, -1520], [1395, -1520], [1395, 90], [1325, 90]], LAND_H + 0.05));
  [[905, -380, 70], [1235, -720, 85], [505, -860, 64], [1585, -330, 60]].forEach(function (c, i) { // church steeples
    var bs = 26, t0 = LAND_H, poly = [[c[0] - bs / 2, c[1] - bs / 2], [c[0] + bs / 2, c[1] - bs / 2], [c[0] + bs / 2, c[1] + bs / 2], [c[0] - bs / 2, c[1] + bs / 2]];
    wallParts[i % 2 ? 'white' : 'brick'].push(paint(walls(poly, t0, t0 + c[2], 10, 11), '#ffffff'));
    var belfry = new THREE.BoxGeometry(bs * S * 0.8, 14, bs * S * 0.8); belfry.translate(wx(c[0]), t0 + c[2] + 7, wz(c[1])); partsVC.push(paint(belfry, '#f4f1ea'));
    var spire = new THREE.ConeGeometry(bs * S * 0.5, 46, 8); spire.translate(wx(c[0]), t0 + c[2] + 14 + 23, wz(c[1])); partsVC.push(paint(spire, i % 2 ? '#f4f1ea' : '#4a4d52'));
    var nave = [[c[0] - 30, c[1] + bs / 2], [c[0] + 30, c[1] + bs / 2], [c[0] + 30, c[1] + 120], [c[0] - 30, c[1] + 120]];
    buildings.push({ poly: poly, bb: bbox(poly), top: t0 + c[2] + 60 }, { poly: nave, bb: bbox(nave), top: t0 + 50 });
    wallParts[i % 2 ? 'white' : 'brick'].push(paint(walls(nave, t0, t0 + 34, 12, 34 / 2), '#ffffff'));
    var hr = hipRoof(nave, t0 + 34, 16, 0.25); shingleParts.push(paint(hr[0], '#6b6f74'), paint(hr[1], '#6b6f74'));
  });

  // Alfred A. Cunningham Bridge, heading across the Trent from the east end of downtown
  (function () {
    var a = [2330, 240], b = [3050, 2120], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L, nx = -uy, ny = ux, hw = 26;
    var deckH = function (t) { return LAND_H + Math.min(1, t / 160) * 13; };
    for (var t = 0; t < L; t += 40) {
      var t2 = Math.min(L, t + 40), p0 = [a[0] + ux * t, a[1] + uy * t], p1 = [a[0] + ux * t2, a[1] + uy * t2];
      var seg = [[p0[0] + nx * hw, p0[1] + ny * hw], [p1[0] + nx * hw, p1[1] + ny * hw], [p1[0] - nx * hw, p1[1] - ny * hw], [p0[0] - nx * hw, p0[1] - ny * hw]];
      var h0 = deckH(t2);
      partsVC.push(paintBy(extrude(seg, h0 - 3, h0), '#9a9893', '#b9b6ae'));
      [1, -1].forEach(function (sd) { var wl = rectPoly(p0[0] + nx * hw * sd, p0[1] + ny * hw * sd, p1[0] + nx * hw * sd, p1[1] + ny * hw * sd, 2); partsVC.push(paint(extrude(wl, h0, h0 + 3.2), '#c9c6be')); });
      if (t > 120 && !inPoly(p0[0], p0[1], land)) [0.7, -0.7].forEach(function (sd) {
        var pc = new THREE.CylinderGeometry(1.6, 1.8, h0 + 6, 10); pc.translate(wx(p0[0] + nx * hw * sd), (h0 - 3 - 6) / 2, wz(p0[1] + ny * hw * sd)); partsVC.push(paint(pc, '#a8a59e'));
      });
      if (t % 160 === 0 && t > 0) { var sl = new THREE.CylinderGeometry(0.25, 0.3, 22, 6); sl.translate(wx(p0[0] + nx * hw), h0 + 11, wz(p0[1] + ny * hw)); partsVC.push(paint(sl, '#6d7378')); }
    }
    var mid = [a[0] + ux * 700, a[1] + uy * 700], hs = deckH(700), house = new THREE.BoxGeometry(14, 11, 14); // bridge tender's house
    house.translate(wx(mid[0] + nx * (hw + 12)), hs + 5.5, wz(mid[1] + ny * (hw + 12))); partsVC.push(paint(house, '#e8e3d6'));
    var hroof = new THREE.ConeGeometry(11, 6, 4); hroof.rotateY(Math.PI / 4); hroof.translate(wx(mid[0] + nx * (hw + 12)), hs + 14, wz(mid[1] + ny * (hw + 12))); partsVC.push(paint(hroof, '#8e3b2b'));
  })();

  // Trees: the ones on the slip map plus downtown street trees, skipping any that land inside a building
  q('circle').forEach(function (c) { if (c.getAttribute('fill') === '#5f8f4e') treeSpots.push({ x: +c.getAttribute('cx'), y: +c.getAttribute('cy'), r: +c.getAttribute('r') * 1.1 }); });
  var lamps = treeSpots.filter(function (t) { return t.lamp; });
  var trees = treeSpots.filter(function (t) { return !t.lamp && !blocked.concat(allB).some(function (bp) { var b2 = bbox(bp); if (t.x < b2[0] - 30 || t.x > b2[2] + 30 || t.y < b2[1] - 30 || t.y > b2[3] + 30) return false; return polyDist(t.x, t.y, bp) < t.r * 0.6; }); });
  // Leafy trees: a dark inner canopy wrapped in hundreds of see-through leaf-cluster cards, so the crowns have ragged,
  // sun-dappled edges and leaves you can see up close; each tree gets its own size, lean, spin and shade of green.
  var trunkG = new THREE.CylinderGeometry(0.45, 0.9, 1, 8); trunkG.translate(0, 0.5, 0);
  var crownG = new THREE.IcosahedronGeometry(1, 1), leafG = leafCrown(lowPower ? 60 : 110, 1);
  var leafMat = new THREE.MeshStandardMaterial({ map: leafTexture(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.8 });
  var trunks = new THREE.InstancedMesh(trunkG, new THREE.MeshStandardMaterial({ color: 0x4f3d2e, roughness: 1 }), trees.length);
  var crowns = new THREE.InstancedMesh(crownG, new THREE.MeshStandardMaterial({ roughness: 1 }), trees.length);
  var leaves = new THREE.InstancedMesh(leafG, leafMat, trees.length);
  var tc = new THREE.Color(), trr = mulberry32(17);
  trees.forEach(function (t, i) {
    var x = wx(t.x), z = wz(t.y), r = t.r * S * 1.2, h = r * (0.75 + trr() * 0.5), sq = 0.8 + trr() * 0.25;
    m4.compose(v3.set(x, LAND_H, z), qn.identity(), new THREE.Vector3(r * 0.13 + 0.4, h * 1.4, r * 0.13 + 0.4)); trunks.setMatrixAt(i, m4);
    qn.setFromEuler(new THREE.Euler((trr() - 0.5) * 0.15, trr() * 6.28, (trr() - 0.5) * 0.15));
    m4.compose(v3.set(x, LAND_H + h + r * 0.85, z), qn, new THREE.Vector3(r * 0.86, r * 0.86 * sq, r * 0.86)); crowns.setMatrixAt(i, m4);
    var hue = 0.22 + trr() * 0.08, lit = 0.62 + trr() * 0.4;
    crowns.setColorAt(i, tc.setHSL(hue + 0.02, 0.5, 0.06 + trr() * 0.03));
    m4.compose(v3.set(x, LAND_H + h + r * 0.85, z), qn, new THREE.Vector3(r, r * sq, r)); leaves.setMatrixAt(i, m4);
    leaves.setColorAt(i, tc.setHSL(hue, 0.35 + trr() * 0.25, 0.5).multiplyScalar(lit * 1.6));
  });
  trunks.castShadow = crowns.castShadow = leaves.castShadow = true; leaves.receiveShadow = crowns.receiveShadow = true;
  scene.add(trunks, crowns, leaves);
  // old-fashioned black lamp posts along the riverwalk
  var lpG = new THREE.CylinderGeometry(0.18, 0.3, 11, 6); lpG.translate(0, 5.5, 0);
  var lnG = new THREE.CylinderGeometry(0.75, 0.45, 1.6, 6); lnG.translate(0, 11.6, 0);
  var lpM = new THREE.InstancedMesh(lpG, new THREE.MeshStandardMaterial({ color: 0x1d2024, roughness: 0.5, metalness: 0.3 }), lamps.length);
  var lnM = new THREE.InstancedMesh(lnG, new THREE.MeshStandardMaterial({ color: 0xfff3d6, emissive: 0xffe2a0, emissiveIntensity: 0.35 }), lamps.length);
  lamps.forEach(function (t, i) { m4.makeTranslation(wx(t.x), LAND_H, wz(t.y)); lpM.setMatrixAt(i, m4); lnM.setMatrixAt(i, m4); });
  lpM.castShadow = true; scene.add(lpM, lnM);

  // Main docks
  var docks = q('polygon[fill="url(#wood)"]').map(function (p) { return pts(p.getAttribute('points')); });
  docks.forEach(function (poly) { woodParts.push(extrude(poly, DOCK_H - 1.3, DOCK_H)); walk.push(poly); pedWalk.push(poly); });
  // black rubber rub rail around the dock edges (half of the strip hides inside the dock, half sticks out)
  function rubRail(poly, top) {
    for (var i = 0; i < poly.length; i++) {
      var a = poly[i], b = poly[(i + 1) % poly.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 3) continue;
      partsVC.push(paint(extrude(rectPoly(a[0], a[1], b[0], b[1], 0.8), top - 1.05, top - 0.12), '#1d1e20'));
    }
  }
  docks.forEach(function (poly) { rubRail(poly, DOCK_H); });
  // Gangways from each dock head up to the riverwalk
  docks.forEach(function (poly) {
    var srt = poly.slice().sort(function (a, b) { return a[1] - b[1]; }), top = [(srt[0][0] + srt[1][0]) / 2, (srt[0][1] + srt[1][1]) / 2];
    var ys = shoreY(top[0]); if (ys === null || top[1] - ys > 40) return;
    var y1 = top[1] + 2, y0 = ys - 16, gw = 9, gp = [[top[0] - gw / 2, y0], [top[0] + gw / 2, y0], [top[0] + gw / 2, y1], [top[0] - gw / 2, y1]];
    gangways.push({ x: top[0], y0: y0, y1: y1, ys: ys, poly: gp });
    walk.push(gp); pedWalk.push(gp);
    // aluminum gangway (as in the photos): a ridged gray deck, posts and two rails each side
    var len = (y1 - ys) * S, slope = Math.atan2(LAND_H - DOCK_H, len), bx = new THREE.BoxGeometry(gw * S, 0.4, Math.hypot(len, LAND_H - DOCK_H));
    bx.rotateX(-slope); bx.translate(wx(top[0]), (LAND_H + DOCK_H) / 2 - 0.2, wz((y1 + ys) / 2));
    partsVC.push(paint(bx, '#a7adb2'));
    var alu = '#c6cbcf', hAt = function (y) { return LAND_H + (DOCK_H - LAND_H) * (y - ys) / (y1 - ys); };
    for (var cl = ys + 1.5; cl < y1 - 0.5; cl += 1.6) { // anti-slip cleats across the deck
      var ct = new THREE.BoxGeometry(gw * S * 0.96, 0.08, 0.12); ct.rotateX(-slope); ct.translate(wx(top[0]), hAt(cl) + 0.02, wz(cl)); partsVC.push(paint(ct, '#8d9398'));
    }
    [-1, 1].forEach(function (sd) {
      [3.3, 1.7].forEach(function (rh) {
        var rl = new THREE.BoxGeometry(0.16, 0.16, Math.hypot(len, LAND_H - DOCK_H)); rl.rotateX(-slope);
        rl.translate(wx(top[0] + sd * (gw / 2 - 0.3)), (LAND_H + DOCK_H) / 2 + rh, wz((y1 + ys) / 2)); partsVC.push(paint(rl, alu));
      });
      for (var st = ys; st <= y1 + 0.01; st += (y1 - ys) / Math.max(2, Math.round((y1 - ys) * S / 4))) {
        var po = new THREE.BoxGeometry(0.14, 3.3, 0.14); po.translate(wx(top[0] + sd * (gw / 2 - 0.3)), hAt(st) + 1.65, wz(st)); partsVC.push(paint(po, alu));
      }
    });
    // the arched dock gate with a sunburst over it, on the dock at the foot of the gangway (left open)
    var gy = wz(y1 + 2.5), gx = wx(top[0]), hwid = gw * S / 2 - 0.2, postH = 6.6, gcol = '#d3d7da';
    [-1, 1].forEach(function (sd) {
      var gp2 = new THREE.BoxGeometry(0.3, postH, 0.3); gp2.translate(gx + sd * hwid, DOCK_H + postH / 2, gy); partsVC.push(paint(gp2, gcol));
      var side = new THREE.BoxGeometry(2.6, 0.12, 0.12); // short wing panels beside the gate
      [0.4, 3.6].forEach(function (h) { var s2 = side.clone(); s2.translate(gx + sd * (hwid + 1.3), DOCK_H + h, gy); partsVC.push(paint(s2, gcol)); });
      for (var pk = 0.3; pk < 2.6; pk += 0.4) { var pv = new THREE.BoxGeometry(0.08, 3.2, 0.08); pv.translate(gx + sd * (hwid + pk), DOCK_H + 2, gy); partsVC.push(paint(pv, gcol)); }
    });
    var arch = new THREE.TorusGeometry(hwid, 0.13, 6, 20, Math.PI); arch.translate(gx, DOCK_H + postH, gy); partsVC.push(paint(arch, gcol));
    var bar = new THREE.BoxGeometry(hwid * 2, 0.14, 0.14); bar.translate(gx, DOCK_H + postH, gy); partsVC.push(paint(bar, gcol));
    for (var ray = 1; ray < 8; ray++) { // sunburst spokes
      var an = ray / 8 * Math.PI, sp2 = new THREE.BoxGeometry(hwid, 0.06, 0.06); sp2.translate(hwid / 2, 0, 0); sp2.rotateZ(an); sp2.translate(gx, DOCK_H + postH, gy); partsVC.push(paint(sp2, gcol));
    }
    var hub = new THREE.SphereGeometry(0.45, 10, 6); hub.translate(gx, DOCK_H + postH, gy); partsVC.push(paint(hub, gcol));
  });

  // Slips and finger piers
  var sizeColors = {};
  q('g.slip').forEach(function (g) {
    var shp = g.firstElementChild, poly;
    if (shp.tagName === 'rect') { var rx = +shp.getAttribute('x'), ry = +shp.getAttribute('y'), rw = +shp.getAttribute('width'), rh = +shp.getAttribute('height'); poly = [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]]; }
    else poly = pts(shp.getAttribute('points'));
    var color = shp.getAttribute('stroke') || shp.getAttribute('fill') || '#6f9a7a';
    var dock = g.getAttribute('data-dock'), num = g.getAttribute('data-num'), key = dock + num;
    sizeColors[g.getAttribute('data-size')] = color;
    // the slip edge nearest a main dock is where you step aboard
    var best = 0, bd = Infinity;
    for (var i = 0; i < poly.length; i++) {
      var a = poly[i], b = poly[(i + 1) % poly.length], mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      var d = Math.min.apply(null, docks.map(function (dp) { return polyDist(mx, my, dp); }));
      if (d < bd) { bd = d; best = i; }
    }
    var ea = poly[best], eb = poly[(best + 1) % poly.length], edge = [(ea[0] + eb[0]) / 2, (ea[1] + eb[1]) / 2];
    var s = { key: key, dock: dock, num: num, size: g.getAttribute('data-size'), poly: poly, color: color, edge: edge, ea: ea, eb: eb, c: centroid(poly) };
    slips.push(s); slipByKey[key] = s;
    g.querySelectorAll('line.finger').forEach(function (ln) {
      var x1 = +ln.getAttribute('x1'), y1 = +ln.getAttribute('y1'), x2 = +ln.getAttribute('x2'), y2 = +ln.getAttribute('y2');
      var l = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / l, uy = (y2 - y1) / l;
      var fp = rectPoly(x1 - ux * 2, y1 - uy * 2, x2, y2, +ln.getAttribute('stroke-width') || 4);
      woodParts.push(extrude(fp, DOCK_H - 1.1, DOCK_H - 0.02)); walk.push(fp); rubRail(fp, DOCK_H - 0.02);
      s.fingers = (s.fingers || []).concat([[x2, y2]]);
    });
  });

  // Pilings along the docks and at the end of each finger, plus dock lights
  var pil = [];
  docks.forEach(function (poly) {
    for (var i = 0; i < poly.length; i++) {
      var a = poly[i], b = poly[(i + 1) % poly.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l < 30) continue;
      for (var t = 0; t <= l; t += 45) pil.push([a[0] + (b[0] - a[0]) * t / l, a[1] + (b[1] - a[1]) * t / l, 7]);
    }
  });
  slips.forEach(function (s) { (s.fingers || []).forEach(function (f) { pil.push([f[0], f[1], 8]); }); });
  // dark gray steel pipe pilings with black conical caps, as in the photos
  var pilG = new THREE.CylinderGeometry(0.55, 0.58, 1, 12);
  var pilings = new THREE.InstancedMesh(pilG, new THREE.MeshStandardMaterial({ color: 0x45494e, roughness: 0.55, metalness: 0.35 }), pil.length);
  var pcapG = new THREE.ConeGeometry(0.62, 0.9, 12); pcapG.translate(0, 0.45, 0);
  var pcaps = new THREE.InstancedMesh(pcapG, new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.5 }), pil.length);
  pil.forEach(function (p, i) {
    var top = DOCK_H + p[2], bot = -6; m4.compose(v3.set(wx(p[0]), (top + bot) / 2, wz(p[1])), qn.identity(), new THREE.Vector3(1, top - bot, 1)); pilings.setMatrixAt(i, m4);
    m4.makeTranslation(wx(p[0]), top, wz(p[1])); pcaps.setMatrixAt(i, m4);
  });
  pilings.castShadow = pcaps.castShadow = true; scene.add(pilings, pcaps);

  // white power pedestals at each slip, as in the photos: plinth, square column, outlet panel and a hipped cap
  (function () {
    var pp = [];
    box(pp, 1.5, 0.3, 1.5, 0, 0.15, 0, '#e2e4e1');
    box(pp, 1.05, 3.0, 1.05, 0, 1.8, 0, '#eef0ec');
    box(pp, 1.35, 0.12, 1.35, 0, 3.34, 0, '#e8eae6');               // rims above and below the light
    box(pp, 1.35, 0.12, 1.35, 0, 3.78, 0, '#e8eae6');
    box(pp, 0.72, 0.95, 0.06, 0, 2.55, 0.55, '#c9cdcf');            // outlet / meter panel, facing the slip
    box(pp, 0.2, 0.2, 0.05, -0.18, 2.75, 0.59, '#3a3f44'); box(pp, 0.2, 0.2, 0.05, 0.18, 2.75, 0.59, '#3a3f44');
    box(pp, 0.12, 0.12, 0.05, 0, 3.2, 0.59, '#c0392b');              // the little red "power on" badge
    var cp = new THREE.ConeGeometry(1.05, 0.55, 4); cp.rotateY(Math.PI / 4); cp.translate(0, 4.1, 0); pp.push(strip(paint(cp, '#f4f5f2')));
    var knob = new THREE.SphereGeometry(0.14, 8, 6); knob.translate(0, 4.4, 0); pp.push(strip(paint(knob, '#f4f5f2')));
    var pedG = mergeGeometries(pp, false), list = [];
    slips.forEach(function (s) {
      if (!s.ea) return;
      var ex = s.eb[0] - s.ea[0], ey = s.eb[1] - s.ea[1], el = Math.hypot(ex, ey) || 1;
      var dx = s.edge[0] - s.c[0], dy = s.edge[1] - s.c[1], dl = Math.hypot(dx, dy) || 1;
      var px = s.edge[0] + ex / el * el * 0.38 + dx / dl * 2.2, py = s.edge[1] + ey / el * el * 0.38 + dy / dl * 2.2;
      if (surface(px, py) !== DOCK_H) return;                         // only where there is dock under it
      list.push([px, py, Math.atan2(-dx, -dy)]);
    });
    var peds = new THREE.InstancedMesh(pedG, vcMat, list.length);
    list.forEach(function (p, i) { m4.compose(v3.set(wx(p[0]), DOCK_H, wz(p[1])), qn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p[2]), new THREE.Vector3(1, 1, 1)); peds.setMatrixAt(i, m4); });
    peds.castShadow = peds.receiveShadow = true; scene.add(peds);
    // the dock light: a frosted, softly glowing lens band in the pedestal head, all the way around
    var lensG = new THREE.BoxGeometry(1.25, 0.34, 1.25); lensG.translate(0, 3.56, 0);
    var lens = new THREE.InstancedMesh(lensG, new THREE.MeshStandardMaterial({ color: 0xfff8e6, emissive: 0xffe6b0, emissiveIntensity: 0.7, roughness: 0.4 }), list.length);
    list.forEach(function (p, i) { m4.compose(v3.set(wx(p[0]), DOCK_H, wz(p[1])), qn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p[2]), new THREE.Vector3(1, 1, 1)); lens.setMatrixAt(i, m4); });
    scene.add(lens);
  })();

  // (no separate light posts down the middle of the docks: the dock lights are built into the pedestal tops)

  // Riverwalk fence, open where the gangways come up: teal ornamental iron with a band of rings under the top rail,
  // drawn to match the photos. Pickets are a see-through texture on panels; posts are solid.
  var fenceTex = canvasTex(512, 256, function (x, w, h) {
    x.clearRect(0, 0, w, h);
    var col = '#2c5d59', hi = '#3f7a74';
    x.fillStyle = col;
    x.fillRect(0, 8, w, 9); x.fillRect(0, 52, w, 8); x.fillRect(0, h - 26, w, 9);        // top rail, ring rail, bottom rail
    for (var p = 6; p < w; p += 512 / 22) x.fillRect(p, 8, 5, h - 26);                   // pickets
    x.strokeStyle = col; x.lineWidth = 4;
    for (var r = 512 / 44 + 6; r < w; r += 512 / 22) { x.beginPath(); x.arc(r, 34, 9, 0, 7); x.stroke(); } // rings between pickets
    x.fillStyle = hi; x.fillRect(0, 8, w, 2); x.fillRect(0, 52, w, 2);                     // sunlit top edges
  });
  fenceTex.wrapS = THREE.RepeatWrapping;
  var fenceMat = new THREE.MeshStandardMaterial({ map: fenceTex, alphaTest: 0.5, transparent: false, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.2 });
  var fpos = [], fuv = [], FH = 4.2, frun = 0;
  var rail = [];
  for (var r = 0; r < shore.length - 1; r++) {
    var a3 = shore[r], b3 = shore[r + 1], l3 = Math.hypot(b3[0] - a3[0], b3[1] - a3[1]), step = 9;
    for (var tt = 0; tt < l3; tt += step) {
      var x0 = a3[0] + (b3[0] - a3[0]) * tt / l3, y0 = a3[1] + (b3[1] - a3[1]) * tt / l3;
      var t2 = Math.min(l3, tt + step), x1 = a3[0] + (b3[0] - a3[0]) * t2 / l3, y1 = a3[1] + (b3[1] - a3[1]) * t2 / l3;
      var gap = gangways.some(function (gw) { return Math.abs((x0 + x1) / 2 - gw.x) < 9; });
      if (gap) continue;
      var nx2 = -(y1 - y0), ny2 = x1 - x0, nl = Math.hypot(nx2, ny2); x0 -= nx2 / nl * 2; y0 -= ny2 / nl * 2; x1 -= nx2 / nl * 2; y1 -= ny2 / nl * 2;
      var segL = Math.hypot(x1 - x0, y1 - y0) * S, u0 = frun / 7.2, u1 = (frun + segL) / 7.2; frun += segL;
      [[x0, y0, u0, 0], [x1, y1, u1, 0], [x1, y1, u1, 1], [x0, y0, u0, 0], [x1, y1, u1, 1], [x0, y0, u0, 1]].forEach(function (v) {
        fpos.push(wx(v[0]), LAND_H + v[3] * FH, wz(v[1])); fuv.push(v[2], v[3]);
      });
      var po = new THREE.BoxGeometry(0.3, FH + 0.3, 0.3); po.translate(wx(x0), LAND_H + (FH + 0.3) / 2, wz(y0)); rail.push(paint(po, '#28534f'));
      var fin = new THREE.SphereGeometry(0.2, 8, 6); fin.translate(wx(x0), LAND_H + FH + 0.45, wz(y0)); rail.push(paint(fin, '#28534f'));
    }
  }
  scene.add(merged(rail, vcMat));
  var fg = new THREE.BufferGeometry();
  fg.setAttribute('position', new THREE.Float32BufferAttribute(fpos, 3)); fg.setAttribute('uv', new THREE.Float32BufferAttribute(fuv, 2)); fg.computeVertexNormals();
  scene.add(new THREE.Mesh(fg, fenceMat));

  // Slip number signs and dock letters
  slips.forEach(function (s) {
    var dx = s.c[0] - s.edge[0], dy = s.c[1] - s.edge[1], l = Math.hypot(dx, dy) || 1;
    var sp = labelSprite(s.key, s.color, '#fff', 2.4);
    sp.position.set(wx(s.edge[0] - dx / l * 1.5), DOCK_H + 2.2, wz(s.edge[1] - dy / l * 1.5));
    sp.visible = false; scene.add(sp); labels.push(sp);
  });
  q('text.d').forEach(function (t) {
    var x = +t.getAttribute('x'), y = +t.getAttribute('y') - 7.5, onLand = inPoly(x, y, land);
    var sp = labelSprite(t.textContent, '#0e2a4a', '#fff', 7, { round: true, ring: '#e8b648' });
    var base = onLand ? LAND_H : DOCK_H;
    sp.position.set(wx(x), base + 10, wz(y)); scene.add(sp);
    var pole = new THREE.CylinderGeometry(0.18, 0.18, 7, 6); pole.translate(wx(x), base + 3.5, wz(y)); partsVC.push(paint(pole, '#2f3b45'));
  });

  // Boats (decorative): most slips full, mostly white, lots of sailboats on A-C as in the photos; the same every visit
  var rnd = mulberry32(20261120), hulls = ['#ffffff', '#ffffff', '#ffffff', '#ffffff', '#f7f6f2', '#f4f1ea', '#ffffff', '#1d3557', '#ffffff', '#e9e4d4'];
  slips.forEach(function (s) {
    if (rnd() > 0.8) return;
    var p = s.poly, e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1]], e2 = [p[2][0] - p[1][0], p[2][1] - p[1][1]];
    var L1 = Math.hypot(e1[0], e1[1]), L2 = Math.hypot(e2[0], e2[1]);
    var u = L1 > L2 ? e1 : e2, Lu = Math.max(L1, L2), Lv = Math.min(L1, L2);
    var ux = u[0] / Lu, uy = u[1] / Lu;
    var toDock = (s.edge[0] - s.c[0]) * ux + (s.edge[1] - s.c[1]) * uy;
    if (toDock < 0) { ux = -ux; uy = -uy; }          // bow points toward the dock...
    if (rnd() < 0.35) { ux = -ux; uy = -uy; }        // ...unless backed in
    var len = Lu * S * (0.72 + rnd() * 0.16), beam = Math.min(Lv * S * 0.72, len * 0.36);
    var sail = rnd() < ('ABCZ'.indexOf(s.dock) >= 0 ? 0.55 : 0.18);
    occupied.push(s.poly);
    boat(len, beam, sail, hulls[Math.floor(rnd() * hulls.length)], rnd).forEach(function (g) {
      g.rotateY(Math.atan2(-uy, ux)); g.translate(wx(s.c[0]), 0, wz(s.c[1]));
      (g.userData.hull ? hullParts : g.userData.glass ? glassParts : boatParts).push(g);
    });
  });

  // Far shore across the Trent, grassy, with woods and scattered houses
  var farPoly = [[-30000, 2500], [-3000, 2250], [5200, 2050], [32000, 1800], [32000, 32000], [-30000, 32000]];
  var farMesh = new THREE.Mesh(extrude(farPoly, -3, 4), [grassMat, bulkMat]); farMesh.receiveShadow = true; scene.add(farMesh); farShore = farPoly;
  var farY = function (x) { for (var i = 0; i < 3; i++) { var a = farPoly[i], b = farPoly[i + 1]; if (x <= b[0]) return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); } return farPoly[3][1]; };
  var railLine = function (x, y) { return Math.abs(x - (97.5 + (382.5 - 97.5) / 1410 * (y - 90))) < 60; };
  var bridgeLine = function (x, y) { var t = (y - 240) / 1880; return t > -0.2 && t < 1.6 && Math.abs(x - (2330 + t * 720)) < 90; };
  countryside(leafMat, {
    x0: -7000, x1: 9000, y0: 2000, y1: 7500, base: 4, seed: 31, houses: 0.16,
    ok: function (x, y) { return y > farY(x) + 25 && !railLine(x, y) && !bridgeLine(x, y); },
    dense: function (x, y) { return y < farY(x) + 450 ? 1 : 0.55; }       // woods thickest along the riverbank
  });
  // and the rest of New Bern spreading out beyond downtown: neighborhoods under a tree canopy, fading into the haze
  countryside(leafMat, {
    x0: -7000, x1: 9000, y0: -7000, y1: 120, base: LAND_H, seed: 47, houses: 0.4,
    ok: function (x, y) {
      if (x > -560 && x < 2760 && y > -1560) return false;              // downtown (built above)
      if (x > -560 && x < 3100 && y > -200) return false;
      if (railLine(x, y) || !inPoly(x, y, land)) return false;
      var ys = shoreY(x); if (ys === null) ys = x < shore[0][0] ? shore[0][1] : shore[shore.length - 1][1]; return y < ys - 60;
    },
    dense: function () { return 0.75; }
  });

  scene.add(merged(woodParts, woodMat), merged(partsVC, vcMat), merged(boatParts, boatMat), merged(hullParts, hullMat), merged(glassParts, glassMat));
  [[grassParts, grassMat], [pavedParts, pavedMat], [roadParts, roadMat], [flatRoofParts, flatRoofMat], [shingleParts, shingleMat]].forEach(function (p) { if (p[0].length) { var mm = merged(p[0], p[1]); mm.castShadow = false; scene.add(mm); } });
  Object.keys(wallParts).forEach(function (k) { if (wallParts[k].length) scene.add(merged(wallParts[k], wallMats[k])); });

  // Highlight for "Go to slip"
  marker = new THREE.Group();
  var ring = new THREE.Mesh(new THREE.TorusGeometry(2.4, 0.35, 8, 32), new THREE.MeshBasicMaterial({ color: 0xe8b648 }));
  ring.rotation.x = Math.PI / 2; marker.add(ring);
  var pin = new THREE.Mesh(new THREE.ConeGeometry(1.2, 3, 16), new THREE.MeshBasicMaterial({ color: 0xe8483c }));
  pin.rotation.x = Math.PI; pin.position.y = 9; marker.add(pin);
  marker.visible = false; scene.add(marker);
}

// A boat, built in its own frame (bow toward +x, waterline at y = 0). Parts flagged userData.hull use the glossy
// gelcoat material that paints the bottom and the boot stripe by height above the water.
function boat(len, beam, sail, hullHex, rnd) {
  var out = [], half = beam / 2, fb = Math.max(2.2, len * 0.085) * (sail ? 0.85 : 1), deckY = fb - 0.4;
  var kd = sail ? 1.6 : 1.1, NS = 16, NC = 7;
  var hb = function (t) { return t < 0.55 ? half * (0.8 + 0.2 * Math.sin(t / 0.55 * Math.PI / 2)) : half * Math.pow(Math.max(0, Math.cos((t - 0.55) / 0.45 * Math.PI / 2)), 0.72); };
  var sheer = function (t) { return deckY + fb * (sail ? 0.18 : 0.34) * Math.pow(t, 2.2) - (sail ? 0.12 * Math.sin(t * Math.PI) : 0); };
  var keel = function (t) {
    var y = -kd * (t < 0.2 ? 0.7 + 1.5 * t : 1);
    if (t > 0.72) { var k = Math.pow((t - 0.72) / 0.28, 1.6); y = y + (sheer(1) - fb * 0.45 - y) * k; } // raked stem
    return y;
  };
  var sec = function (u) { // (across, up) fractions from the keel (u = 0) to the deck edge (u = 1)
    if (sail) return [Math.pow(Math.sin(u * Math.PI / 2), 0.8), 1 - Math.cos(u * Math.PI / 2)];
    return u < 0.4 ? [u / 0.4 * 0.9, u / 0.4 * 0.2] : [0.9 + 0.1 * (u - 0.4) / 0.6, 0.2 + 0.8 * (u - 0.4) / 0.6]; // hard chine, flared topsides
  };
  var P = [], M = NC * 2 - 1;
  for (var i = 0; i <= NS; i++) {
    var t = i / NS, x = -len / 2 + t * len, b = hb(t), sh = sheer(t), yk = keel(t), row = [];
    for (var k = 0; k < M; k++) {
      var u = Math.abs(k - (NC - 1)) / (NC - 1), sd = k < NC - 1 ? -1 : 1, s = sec(u);
      row.push([x, yk + (sh - yk) * s[1], sd * b * s[0]]);
    }
    P.push(row);
  }
  var pos = [], idx = [];
  P.forEach(function (row) { row.forEach(function (p) { pos.push(p[0], p[1], p[2]); }); });
  for (var i2 = 0; i2 < NS; i2++) for (var k2 = 0; k2 < M - 1; k2++) {
    var a = i2 * M + k2, b2 = (i2 + 1) * M + k2, c = (i2 + 1) * M + k2 + 1, d = i2 * M + k2 + 1;
    idx.push(a, b2, c, a, c, d);
  }
  var hull = new THREE.BufferGeometry();
  hull.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); hull.setIndex(idx); hull.computeVertexNormals();
  var hg = paint(hull, hullHex); hg.userData.hull = true; out.push(hg);
  // flat transom across the stern
  var tp = [], c0 = [P[0][0][0], (P[0][0][1] + P[0][NC - 1][1]) / 2, 0];
  for (var k3 = 0; k3 < M; k3++) { var p1 = P[0][k3], p2 = P[0][(k3 + 1) % M]; tp.push(c0[0], c0[1], c0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]); }
  var tg = new THREE.BufferGeometry(); tg.setAttribute('position', new THREE.Float32BufferAttribute(tp, 3)); tg.computeVertexNormals();
  tg = paint(tg, hullHex); tg.userData.hull = true; out.push(tg);
  // deck (non-skid off-white), with a stainless toe rail along the sheer
  var dp = [];
  for (var i3 = 0; i3 < NS; i3++) {
    var L0 = P[i3][0], R0 = P[i3][M - 1], L1 = P[i3 + 1][0], R1 = P[i3 + 1][M - 1];
    dp.push(L0[0], L0[1], L0[2], R0[0], R0[1], R0[2], R1[0], R1[1], R1[2], L0[0], L0[1], L0[2], R1[0], R1[1], R1[2], L1[0], L1[1], L1[2]);
  }
  var dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.Float32BufferAttribute(dp, 3)); dg.computeVertexNormals();
  out.push(paint(dg, sail && rnd() < 0.5 ? '#c9b48e' : '#ebe7dc'));
  function line(a, b, r, col) { // a thin rod between two points (rails, rigging, stays)
    var dv = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), L = dv.length(); if (L < 0.01) return;
    var g = new THREE.CylinderGeometry(r, r, L, 5);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.normalize()));
    g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2); out.push(paint(g, col));
  }
  var edge = function (t, sd, inset) { var b3 = hb(t) * (1 - (inset || 0)); return [-len / 2 + t * len, sheer(t), sd * b3]; };
  for (var i4 = 0; i4 < NS; i4++) [-1, 1].forEach(function (sd) { line(edge(i4 / NS, sd), edge((i4 + 1) / NS, sd), 0.07, '#cfd3d6'); });
  // bow rail / lifelines on stanchions
  var railFrom = sail ? 0.08 : 0.5, rh = sail ? 2.2 : 2.0, steps = Math.max(3, Math.round(len * (0.97 - railFrom) / 3.5));
  [-1, 1].forEach(function (sd) {
    var prev = null;
    for (var s = 0; s <= steps; s++) {
      var tt = railFrom + (0.96 - railFrom) * s / steps, e = edge(tt, sd, 0.06), top = [e[0], e[1] + rh, e[2]];
      line(e, top, 0.045, '#d7dadd');
      if (prev) line(prev, top, 0.04, '#d7dadd');
      prev = top;
    }
    var bowTip = edge(0.995, 0, 0); line(prev, [bowTip[0] - 0.2, bowTip[1] + rh, 0], 0.04, '#d7dadd');
  });
  // a cabin with a raked windshield: side profile extruded across the boat, then dark glass
  function cabin(x0, length, height, width, y0, rake, body, glass) {
    var p = new THREE.Shape();
    p.moveTo(x0 - length / 2, 0); p.lineTo(x0 - length / 2, height); p.lineTo(x0 + length / 2 - rake, height); p.lineTo(x0 + length / 2, 0); p.closePath();
    var g = new THREE.ExtrudeGeometry(p, { depth: width, bevelEnabled: false });
    g.translate(0, y0, -width / 2); out.push(paint(g, body));
    var w = new THREE.Shape(), lo = height * 0.42, hi = height * 0.86;
    w.moveTo(x0 - length / 2 + 0.6, lo); w.lineTo(x0 - length / 2 + 0.6, hi);
    w.lineTo(x0 + length / 2 - rake * hi / height + 0.06, hi); w.lineTo(x0 + length / 2 - rake * lo / height + 0.06, lo); w.closePath();
    var wg = new THREE.ExtrudeGeometry(w, { depth: width + 0.24, bevelEnabled: false }); wg.translate(0, y0, -(width + 0.24) / 2);
    var gg = paint(wg, glass); gg.userData.glass = true; out.push(gg);
  }
  var cy = sheer(0.45) - 0.05;
  if (sail) {
    cabin(-len * 0.04, len * 0.34, 1.6, beam * 0.56, cy, 1.2, '#f4f1ea', '#141c24');
    var dodger = new THREE.CylinderGeometry(beam * 0.3, beam * 0.3, 1.6, 12, 1, true, 0, Math.PI); dodger.rotateZ(Math.PI / 2); dodger.rotateX(Math.PI / 2);
    dodger.scale(1, 0.75, 1); dodger.translate(-len * 0.23, cy + 1.6, 0); out.push(paint(dodger, rnd() < 0.6 ? '#1d4f7a' : '#6b6f73'));
    var mx = len * 0.08, mh = len * 1.3, mtop = deckY + mh;
    var mast = new THREE.CylinderGeometry(0.14, 0.22, mh, 8); mast.translate(mx, deckY + mh / 2, 0); out.push(paint(mast, '#d5d8dc'));
    [0.42, 0.7].forEach(function (f) { var sp = new THREE.BoxGeometry(0.12, 0.1, beam * (0.95 - f * 0.5)); sp.translate(mx, deckY + mh * f, 0); out.push(paint(sp, '#d5d8dc')); }); // spreaders
    var boom = new THREE.CylinderGeometry(0.12, 0.12, len * 0.42, 6); boom.rotateZ(Math.PI / 2); boom.translate(mx - len * 0.21, deckY + 3.4, 0); out.push(paint(boom, '#d5d8dc'));
    var cover = new THREE.CylinderGeometry(0.5, 0.42, len * 0.4, 10); cover.rotateZ(Math.PI / 2); cover.translate(mx - len * 0.21, deckY + 3.9, 0); out.push(paint(cover, rnd() < 0.6 ? '#1d4f7a' : (rnd() < 0.5 ? '#6b6f73' : '#7a2a2a')));
    line([mx, mtop, 0], [len * 0.49, sheer(1) + 0.2, 0], 0.05, '#e8e6e0');            // forestay with furled jib
    line([mx, mtop * 0.92, 0], [len * 0.47, sheer(0.97) + 0.6, 0], 0.15, rnd() < 0.4 ? '#2a5379' : '#e8e6e0');
    line([mx, mtop, 0], [-len * 0.5, sheer(0) + 0.3, 0], 0.035, '#9aa0a6');           // backstay
    [1, -1].forEach(function (sd) { line([mx, mtop * 0.8, 0], [mx - 0.5, sheer(0.58), sd * half * 0.92], 0.03, '#9aa0a6'); line([mx, mtop * 0.5, 0], [mx + 0.6, sheer(0.58), sd * half * 0.92], 0.03, '#9aa0a6'); }); // shrouds
  } else {
    var ch = 2.4 + len * 0.035, cl = len * (0.38 + rnd() * 0.1);
    cabin(-len * 0.06, cl, ch, beam * 0.74, cy, ch * 0.9, '#f7f5ef', '#141c24');
    if (len > 32) {
      cabin(-len * 0.1, cl * 0.6, ch * 0.75, beam * 0.62, cy + ch, ch * 0.5, '#f7f5ef', '#141c24');   // flybridge
      var top = new THREE.BoxGeometry(cl * 0.5, 0.25, beam * 0.7); top.translate(-len * 0.12, cy + ch * 2.4, 0); out.push(paint(top, rnd() < 0.7 ? '#24384f' : '#e9e6df'));
      [[-1, 1], [1, 1], [-1, -1], [1, -1]].forEach(function (c) { line([-len * 0.12 + c[0] * cl * 0.22, cy + ch * 1.75, c[1] * beam * 0.3], [-len * 0.12 + c[0] * cl * 0.22, cy + ch * 2.4, c[1] * beam * 0.3], 0.05, '#c9ccd0'); });
      if (len > 45) { var radar = new THREE.CylinderGeometry(0.9, 0.9, 0.4, 14); radar.translate(-len * 0.08, cy + ch * 2.6, 0); out.push(paint(radar, '#f1f1ee')); }
    } else {
      var bim = new THREE.BoxGeometry(cl * 0.45, 0.2, beam * 0.72); bim.translate(-len * 0.24, cy + ch + 2.6, 0); out.push(paint(bim, '#24384f'));
      [-1, 1].forEach(function (sd) { line([-len * 0.24 + cl * 0.2, cy + ch, sd * beam * 0.34], [-len * 0.24 + cl * 0.2, cy + ch + 2.6, sd * beam * 0.34], 0.04, '#c9ccd0'); line([-len * 0.24 - cl * 0.2, cy, sd * beam * 0.34], [-len * 0.24 - cl * 0.2, cy + ch + 2.6, sd * beam * 0.34], 0.04, '#c9ccd0'); });
    }
    if (len > 28) { var sw = new THREE.BoxGeometry(2.2, 0.25, beam * 0.8); sw.translate(-len / 2 - 1.0, 0.55, 0); out.push(paint(sw, '#ebe7dc')); } // swim platform
    else { var ob = new THREE.BoxGeometry(1.4, 3.4, 1.0); ob.translate(-len / 2 - 0.6, 0.9, 0); out.push(paint(ob, rnd() < 0.5 ? '#f2f2f0' : '#2b2b2d')); } // outboard
  }
  return out;
}

function shoreY(x) {
  for (var i = 0; i < shore.length - 1; i++) {
    var a = shore[i], b = shore[i + 1];
    if (x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0])) return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0] || 1);
  }
  return null;
}

// ---------- where can you stand, and how high ----------
function surface(x, y) { // height of the walkable surface at an SVG point, or null for water/buildings
  for (var i = 0; i < gangways.length; i++) {
    var g = gangways[i];
    if (inPoly(x, y, g.poly)) { var t = (y - g.ys) / (g.y1 - g.ys); return t <= 0 ? LAND_H : LAND_H + (DOCK_H - LAND_H) * Math.min(1, t); }
  }
  for (var j = 0; j < walk.length; j++) if (inPoly(x, y, walk[j])) return DOCK_H;
  if (inPoly(x, y, land)) {
    for (var k = 0; k < blocked.length; k++) if (inPoly(x, y, blocked[k])) return null;
    var ys = shoreY(x); if (ys !== null && y > ys - 2.5) return null; // stay behind the railing
    if (x < -300 || x > 2300 || y < -100) return null;
    return LAND_H;
  }
  return null;
}
function nearestSlip(x, y, max) {
  var best = null, bd = max;
  slips.forEach(function (s) { var d = Math.hypot(s.edge[0] - x, s.edge[1] - y); if (d < bd) { bd = d; best = s; } });
  return best;
}
function currentDock(x, y) {
  var s = nearestSlip(x, y, 60);
  if (!s) return inPoly(x, y, land) ? 'On the riverwalk' : '';
  return (surface(x, y) === LAND_H ? 'Riverwalk near ' : s.dock + ' Dock · near ') + s.key;
}

// ---------- input ----------
var keys = {}, look = null, stick = null, moveVec = { x: 0, y: 0 };
function bindInput() {
  addEventListener('keydown', function (e) {
    if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
    var k = e.key.toLowerCase();
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift', 'q', 'e', ' ', 'c', 'z', 'pageup', 'pagedown'].indexOf(k) >= 0) {
      if (wrapActive()) e.preventDefault();
      keys[k] = true;
    }
    if (!wrapActive() || e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === 'f' && !e.repeat) setFly(!player.fly);
    else if (k === '+' || k === '=') flySpeed(1.25);
    else if (k === '-' || k === '_') flySpeed(0.8);
  });
  addEventListener('keyup', function (e) { keys[e.key.toLowerCase()] = false; });
  addEventListener('blur', function () { keys = {}; });

  canvas.addEventListener('pointerdown', function (e) {
    canvas.focus && canvas.focus({ preventScroll: true });
    lastActive = performance.now();
    var r = canvas.getBoundingClientRect(), lx = e.clientX - r.left;
    if (e.pointerType === 'touch' && lx < r.width * 0.42 && !stick) {
      stick = { id: e.pointerId, x0: e.clientX, y0: e.clientY };
      var st = $('dwStick'); st.hidden = false; st.style.left = lx + 'px'; st.style.top = (e.clientY - r.top) + 'px';
    } else if (!look) {
      look = { id: e.pointerId, x: e.clientX, y: e.clientY };
      canvas.style.cursor = 'grabbing';
    }
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', function (e) {
    if (stick && e.pointerId === stick.id) {
      var dx = e.clientX - stick.x0, dy = e.clientY - stick.y0, l = Math.hypot(dx, dy), m = 45;
      if (l > m) { dx *= m / l; dy *= m / l; }
      moveVec.x = dx / m; moveVec.y = -dy / m;
      $('dwKnob').style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    } else if (look && e.pointerId === look.id) {
      // touch and mouse alike: drag toward where you want to look (right = look right, up = look up)
      var sens = e.pointerType === 'touch' ? 0.006 : 0.0045;
      player.yaw -= (e.clientX - look.x) * sens;
      player.pitch = Math.max(player.fly ? -1.56 : -1.35, Math.min(player.fly ? 1.45 : 1.1, player.pitch - (e.clientY - look.y) * sens));
      look.x = e.clientX; look.y = e.clientY;
    }
  });
  function end(e) {
    if (stick && e.pointerId === stick.id) { stick = null; moveVec.x = moveVec.y = 0; $('dwStick').hidden = true; $('dwKnob').style.transform = ''; }
    if (look && e.pointerId === look.id) { look = null; canvas.style.cursor = ''; }
  }
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  canvas.tabIndex = 0;
  // in flight the mouse wheel sets your flying speed (walking, it scrolls the page as usual)
  canvas.addEventListener('wheel', function (e) {
    if (!player.fly) return;
    e.preventDefault(); flySpeed(e.deltaY < 0 ? 1.15 : 1 / 1.15);
  }, { passive: false });
  // touch: hold to climb or dive while flying
  [['dwUp', 1], ['dwDown', -1]].forEach(function (b) {
    var el = $(b[0]);
    el.addEventListener('pointerdown', function (e) { e.preventDefault(); e.stopPropagation(); flyUD = b[1]; try { el.setPointerCapture(e.pointerId); } catch (er) {} });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (ev) { el.addEventListener(ev, function () { if (flyUD === b[1]) flyUD = 0; }); });
  });

  $('dwMini').addEventListener('click', function (e) {
    var r = this.getBoundingClientRect(), x = 40 + (e.clientX - r.left) / r.width * 1920, y = 90 + (e.clientY - r.top) / r.height * 1410;
    if (player.fly) { player.x = x; player.y = y; player.h = Math.max(player.h, groundAt(x, y) + FLY_MIN); player.vel.set(0, 0, 0); marker.visible = false; return; }
    var spot = findStand(x, y);
    if (spot) { player.x = spot[0]; player.y = spot[1]; marker.visible = false; }
    else flash('That spot is in the water. Tap a dock or the riverwalk, or fly there.');
  });
  $('dwGo').addEventListener('submit', function (e) { e.preventDefault(); goToSlip($('dwSlip').value); $('dwSlip').blur(); });
  $('dwFly').addEventListener('click', function () { setFly(!player.fly); });
  $('dwFull').addEventListener('click', function () {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (wrap.requestFullscreen) wrap.requestFullscreen().catch(function () {});
    else flash('Full screen isn’t available in this browser.');
  });
  var hqb = $('dwHQ');
  hqb.classList.toggle('on', hq);
  hqb.addEventListener('click', function (e) { // switching the post-processing on/off is simplest with a fresh page
    e.stopPropagation();
    try { localStorage.setItem('dwQuality', hq ? 'low' : 'high'); } catch (er) {}
    location.reload();
  });
  var touched = function () { userTouched = true; if (AU.on) audioStart(); };
  ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) { wrap.addEventListener(ev, touched, { passive: true }); });
  addEventListener('keydown', function (e) { if (wrapActive()) touched(); });
  var sb = $('dwSound');
  var paintSound = function () { sb.innerHTML = AU.on ? '&#128266;<span class="dw-lbl"> Sound</span>' : '&#128263;<span class="dw-lbl"> Muted</span>'; sb.classList.toggle('on', AU.on); };
  paintSound();
  sb.addEventListener('click', function (e) {
    e.stopPropagation(); AU.on = !AU.on; userTouched = true;
    try { localStorage.setItem('dwSound', AU.on ? 'on' : 'off'); } catch (er) {}
    if (AU.on) audioStart();
    if (AU.master) AU.master.gain.setTargetAtTime(AU.on ? 0.9 : 0, AU.ctx.currentTime, 0.05);
    paintSound();
  });
  paintHelp();
}
function paintHelp() {
  $('dwHelp').innerHTML = player.fly
    ? (touchUI ? 'Left thumb: fly where you look &middot; right thumb: look &middot; hold &#9650; &#9660; to climb or dive'
               : 'W A S D: fly where you look &middot; drag to look &middot; Space / E up &middot; C / Q down &middot; Shift: faster &middot; mouse wheel: speed &middot; F: land')
    : (touchUI ? 'Left thumb: walk &middot; right thumb: look around &middot; tap Fly to take off'
               : 'W A S D or arrow keys to walk &middot; drag to look &middot; Shift to jog &middot; F or Fly to take off &middot; click the mini map to jump');
}
var flyUD = 0; // touch climb (+1) / dive (-1) buttons
function flySpeed(k) {
  player.speedMul = Math.max(0.15, Math.min(8, player.speedMul * k));
  if (player.fly) flash('Flying speed ×' + (Math.round(player.speedMul * 100) / 100), 900);
}
function paintFly() {
  var b = $('dwFly'); b.classList.toggle('on', player.fly);
  b.innerHTML = player.fly ? '&#9660;<span class="dw-lbl"> Land</span>' : '&#9650;<span class="dw-lbl"> Fly</span>';
  $('dwUpDown').hidden = !(player.fly && touchUI);
  paintHelp();
}
function setFly(on) {
  if (player.landing) return;
  if (on) { // take off: rise smoothly to a good look-around height, then fly freely
    player.fly = true; player.vel.set(0, 0, 0); player.lift = Math.max(player.h + 45, 70);
    player.pitch = Math.max(player.pitch - 0.35, -0.6);
  } else { // land: glide down to the nearest dock or riverwalk spot below you
    var spot = findStand(player.x, player.y) || findStand(player.x, player.y, 400);
    if (!spot) { var s = nearestSlip(player.x, player.y, Infinity); spot = s && findStand(s.edge[0], s.edge[1]); }
    if (!spot) return;
    var h1 = surface(spot[0], spot[1]) + EYE, dist = Math.hypot((spot[0] - player.x) * S, (spot[1] - player.y) * S, player.h - h1);
    player.landing = { x0: player.x, y0: player.y, h0: player.h, p0: player.pitch, x1: spot[0], y1: spot[1], h1: h1, t: 0, dur: Math.min(4, 1 + dist / 120) };
    player.lift = null;
  }
  paintFly();
}
var lastActive = 0, userTouched = false;
function wrapActive() { var r = wrap.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && performance.now() - lastActive < 600000; }

function findStand(x, y, max) { // nearest walkable point to an SVG point, searching out to max units (default 60)
  if (surface(x, y) !== null) return [x, y];
  for (var r = 2; r < (max || 60); r += Math.max(2, r * 0.08)) for (var a = 0, n = r > 60 ? 32 : 16; a < n; a++) {
    var px = x + r * Math.cos(a / n * 6.283), py = y + r * Math.sin(a / n * 6.283);
    if (surface(px, py) !== null) return [px, py];
  }
  return null;
}
function groundAt(x, y) { // height of the solid top under an SVG point: roof, ground, dock or water (0)
  for (var i = 0; i < buildings.length; i++) {
    var b = buildings[i], bb = b.bb;
    if (x >= bb[0] && x <= bb[2] && y >= bb[1] && y <= bb[3] && inPoly(x, y, b.poly)) return b.top;
  }
  if (inPoly(x, y, land)) return LAND_H;
  for (var j = 0; j < walk.length; j++) if (inPoly(x, y, walk[j])) return DOCK_H;
  if (farShore && inPoly(x, y, farShore)) return 4;
  return 0;
}
function goToSlip(text) {
  var k = String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  var m = k.match(/^([A-GZ])0*([0-9]+[A-Z]?)$/), s = slipByKey[k] || (m && (slipByKey[m[1] + m[2]] || slipByKey[m[1] + '0' + m[2]]));
  if (!s) { flash('No slip "' + (text || '') + '" on the map. Try something like B23 or E0A.'); return false; }
  var dx = s.c[0] - s.edge[0], dy = s.c[1] - s.edge[1], l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
  var spot = null;
  // stand back across the dock and off to one side, so you see the slip at an angle
  var ea = s.poly.reduce(function (b, p) { var t = Math.abs((p[0] - s.edge[0]) * dy - (p[1] - s.edge[1]) * dx); return Math.max(b, t); }, 0);
  var side = Math.min(40, ea + 6);
  [[10, side], [10, -side], [8, side / 2], [8, -side / 2], [6, 4], [4, 0], [1, 0]].some(function (o) {
    var px = s.edge[0] - dx * o[0] - dy * o[1], py = s.edge[1] - dy * o[0] + dx * o[1];
    if (surface(px, py) !== null) { spot = [px, py]; return true; } return false;
  });
  spot = spot || findStand(s.edge[0], s.edge[1]);
  if (!spot) return false;
  player.fly = false; player.landing = null; player.lift = null; paintFly();
  player.x = spot[0]; player.y = spot[1];
  var lx = s.c[0] - spot[0], ly = s.c[1] - spot[1];
  player.yaw = Math.atan2(-lx, -ly); player.pitch = -0.25;
  marker.position.set(wx(s.c[0]), 0.4, wz(s.c[1])); marker.visible = true;
  flash('Slip ' + s.key + (s.size ? ' · ' + s.size + '′' : ''), 2200);
  return true;
}
var flashT;
function flash(text, ms) {
  var m = $('dwMsg'); m.textContent = text; m.hidden = false;
  clearTimeout(flashT); flashT = setTimeout(function () { m.hidden = true; }, ms || 3200);
}

// ---------- frame loop ----------
var clock = new THREE.Clock(), lastWhere = '', frame = 0;
// ============ Life: freight train, gulls, mullet and 3D sound ============
var RAIL_A = 97.5, RAIL_M = (382.5 - 97.5) / 1410, RAIL_K = Math.hypot(1, RAIL_M);  // track centreline x = A + M (y - 90)
var TRESTLE_H = 17, C_SOUND = 1125;                                                  // speed of sound, ft/s
function railX(y) { return RAIL_A + RAIL_M * (y - 90); }
function railH(y) { return y < -350 ? LAND_H + 1.4 : y < 90 ? LAND_H + 1.4 + (TRESTLE_H - LAND_H - 1.4) * (y + 350) / 440 : TRESTLE_H; }
var train = null, gulls = [], fishes = [], drops = null, rings = [], occupied = [], lifeT = 0;

function buildLife() {
  var vc = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
  // --- track: ballast embankment on land, then ties and rails all the way across the river ---
  var parts = [], ties = [];
  for (var y = -2600; y < 90; y += 20) {
    var h = railH(y + 10), half = 9;
    var seg = [[railX(y) - half, y], [railX(y) + half, y], [railX(y + 20) + half, y + 20], [railX(y + 20) - half, y + 20]];
    parts.push(paintBy(extrude(seg, LAND_H - 0.5, h - 0.6), '#857d72', '#6f685f'));
  }
  blocked.push([[railX(-2600) - 22, -2600], [railX(-2600) + 22, -2600], [railX(175) + 22, 175], [railX(175) - 22, 175]]);
  for (var y2 = -2600; y2 < 3600; y2 += 40) {
    [-1, 1].forEach(function (sd) {
      var hA = railH(y2), hB = railH(y2 + 40), xa = railX(y2) + sd * 2.95 / S, xb = railX(y2 + 40) + sd * 2.95 / S;
      var len = Math.hypot((xb - xa) * S, 40 * S, hB - hA), g = new THREE.BoxGeometry(0.3, 0.55, len);
      g.rotateX(-Math.atan2(hB - hA, Math.hypot((xb - xa) * S, 40 * S)));
      g.rotateY(Math.atan2((xb - xa) * S, 40 * S));
      g.translate(wx((xa + xb) / 2), (hA + hB) / 2 + 0.28, wz(y2 + 20)); parts.push(paint(g, '#5e5650'));
    });
  }
  scene.add(merged(parts, vc));
  for (var y3 = -2600; y3 < 3600; y3 += 2.6) ties.push(y3);
  var tieM = new THREE.InstancedMesh(new THREE.BoxGeometry(8.5, 0.5, 0.75), new THREE.MeshStandardMaterial({ color: 0x4a3c30, roughness: 1 }), ties.length);
  var m4 = new THREE.Matrix4(), q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.atan2(RAIL_M, 1), 0)), one = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
  ties.forEach(function (ty, i) { m4.compose(v.set(wx(railX(ty)), railH(ty) - 0.25, wz(ty)), q, one); tieM.setMatrixAt(i, m4); });
  tieM.receiveShadow = true; scene.add(tieM);

  // --- the train: a black six-axle road diesel and up to 15 loaded open-top gravel hoppers ---
  var trainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 });
  var gravelMat = new THREE.MeshStandardMaterial({ roughness: 1, map: speckleTexture('#6f6a63', ['#5a5650', '#8c867c', '#4c4945', '#9a948a', '#625d56', '#7d6f62'], 9000, 2, 2.5) });
  var loco = new THREE.Mesh(locoGeometry(), trainMat); loco.castShadow = true;
  var cols = ['#5b4636', '#6e5a48', '#4d4f52', '#7a4a2f', '#3e3f42'], hopperGeos = cols.map(function (c) { return hopperGeometry(c); });
  var heap = new THREE.ConeGeometry(1, 1, 4, 1); heap.rotateY(Math.PI / 4); heap.scale(17.6 * 1.414, 2.2, 4.75 * 1.414); heap.translate(0, 1.1, 0); // ridged pile of stone
  var fill = new THREE.BoxGeometry(35.6, 0.6, 9.5); fill.translate(0, 0, 0);
  var loadGeo = mergeGeometries([heap.toNonIndexed(), fill.toNonIndexed()], false);
  var cars = [];
  for (var i = 0; i < 15; i++) {
    var g = new THREE.Group(), body = new THREE.Mesh(hopperGeos[i % cols.length], trainMat), load = new THREE.Mesh(loadGeo, gravelMat);
    load.position.y = 11.3; body.castShadow = true; g.add(body, load); g.rotation.order = 'YZX'; g.visible = false; scene.add(g); cars.push(g);
  }
  loco.rotation.order = 'YZX'; loco.visible = false; scene.add(loco);
  train = { loco: loco, cars: cars, n: 12, y: -99999, active: false, next: 9, speed: 44, horns: [], axlesPrev: null };

  // --- gulls circling over the harbour ---
  var gullBody = new THREE.MeshStandardMaterial({ color: 0xf4f4f2, roughness: 0.8 }), gullWing = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
  for (var k = 0; k < 8; k++) {
    var gg = new THREE.Group(), b = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), gullBody); b.scale.set(0.95, 0.32, 0.3); gg.add(b);
    var head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), gullBody); head.position.set(0.85, 0.12, 0); gg.add(head);
    var beak = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.32, 5), new THREE.MeshStandardMaterial({ color: 0xe8b830 })); beak.rotation.z = -Math.PI / 2; beak.position.set(1.15, 0.1, 0); gg.add(beak);
    var tail = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.05, 0.35), gullBody); tail.position.set(-0.95, 0.02, 0); gg.add(tail);
    [1, -1].forEach(function (sd) {
      var piv = new THREE.Group(), wg = paint(new THREE.BoxGeometry(0.55, 0.05, 1.3), '#b9bec4'); wg.translate(0, 0, sd * 0.65);
      var tip = paint(new THREE.BoxGeometry(0.42, 0.04, 0.95), '#c4c8cc'); tip.translate(-0.08, 0, sd * 1.75);
      var tipB = paint(new THREE.BoxGeometry(0.36, 0.045, 0.32), '#1e1f22'); tipB.translate(-0.12, 0, sd * 2.1);
      piv.add(new THREE.Mesh(mergeGeometries([strip(wg), strip(tip), strip(tipB)], false), gullWing)); piv.userData.sd = sd; gg.add(piv); gg.userData['w' + sd] = piv;
    });
    var r0 = 60 + Math.random() * 160;
    gg.userData = Object.assign(gg.userData, { cx: player.x + (Math.random() - 0.5) * 400, cy: player.y + (Math.random() - 0.5) * 400, r: r0, a: Math.random() * 6.28,
      w: (18 + Math.random() * 14) / (r0 * S) * (Math.random() < 0.5 ? 1 : -1), alt: 30 + Math.random() * 80, ph: Math.random() * 6, prev: new THREE.Vector3() });
    scene.add(gg); gulls.push(gg);
  }

  // --- mullet, splash rings and droplets ---
  var fishGeo = new THREE.SphereGeometry(1, 12, 8); fishGeo.scale(0.62, 0.15, 0.17);
  var tailGeo = new THREE.ConeGeometry(0.14, 0.3, 4); tailGeo.rotateZ(Math.PI / 2); tailGeo.scale(1, 1, 0.25); tailGeo.translate(-0.7, 0, 0);
  var fishG = mergeGeometries([strip(paintBy(fishGeo, '#4b5560', '#c9d0d6')), strip(paint(tailGeo, '#6b747c'))], false);
  var fishMat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.55, roughness: 0.3 });
  for (var f = 0; f < 3; f++) { var fm = new THREE.Mesh(fishG, fishMat); fm.visible = false; fm.rotation.order = 'YZX'; scene.add(fm); fishes.push({ mesh: fm, busy: false }); }
  drops = new THREE.InstancedMesh(new THREE.SphereGeometry(0.07, 5, 4), new THREE.MeshBasicMaterial({ color: 0xe6eef2 }), 90);
  drops.userData.list = []; for (var d = 0; d < 90; d++) { drops.userData.list.push({ t: 9, p: new THREE.Vector3(), v: new THREE.Vector3() }); drops.setMatrixAt(d, m4.makeScale(0, 0, 0)); }
  scene.add(drops);
  for (var r = 0; r < 8; r++) {
    var rm = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 32), new THREE.MeshBasicMaterial({ color: 0xdfe9ee, transparent: true, opacity: 0, depthWrite: false }));
    rm.rotation.x = -Math.PI / 2; rm.visible = false; scene.add(rm); rings.push({ mesh: rm, t: 9 });
  }
}

function box(out, w, h, d, x, y, z, col) { var g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); out.push(strip(paint(g, col))); }
function wheelSet(out, x, gauge, r) {
  [1, -1].forEach(function (sd) { var c = new THREE.CylinderGeometry(r, r, 0.45, 14); c.rotateX(Math.PI / 2); c.translate(x, r, sd * gauge / 2); out.push(strip(paint(c, '#2b2826'))); });
}
function locoGeometry() { // generic six-axle road diesel, ~60 ft, short hood forward (+x)
  var o = [], BLK = '#1c1d1f', DK = '#121314';
  [-19, 19].forEach(function (tx) {
    box(o, 13.5, 2.4, 8.4, tx, 2.6, 0, '#2a2a2b');
    [-4.6, 0, 4.6].forEach(function (ax) { wheelSet(o, tx + ax, 4.7, 1.75); });
    box(o, 1.2, 1.2, 9, tx - 6, 2.2, 0, '#333');
  });
  box(o, 18, 3.4, 8.2, 0, 2.9, 0, DK);                                  // fuel tank
  box(o, 61, 1.3, 10, 0, 4.9, 0, BLK);                                  // frame / walkway
  box(o, 61.2, 0.4, 10.15, 0, 4.5, 0, '#d4ae34');                       // safety-yellow stripe
  box(o, 39, 8.6, 7.2, -10.5, 9.85, 0, BLK);                            // long hood
  box(o, 12, 3.2, 7.3, -22, 10.6, 0, '#2b2c2e');                        // radiator grilles
  [-25, -20.5, -16].forEach(function (fx) { var c = new THREE.CylinderGeometry(1.7, 1.7, 0.5, 16); c.translate(fx, 14.4, 0); o.push(strip(paint(c, '#3a3b3d'))); });
  box(o, 1.6, 1.5, 1.2, -4, 14.8, 0, '#2a2a2a');                        // exhaust stack
  box(o, 10, 10.6, 10, 14, 10.9, 0, BLK);                               // cab
  box(o, 10.6, 0.5, 10.4, 14, 16.4, 0, '#232425');
  box(o, 0.2, 2.6, 7.6, 19.05, 13.4, 0, '#1e2a33');                     // windshield
  [1, -1].forEach(function (sd) { box(o, 6, 2.6, 0.12, 14, 13.4, sd * 5.02, '#1e2a33'); });
  box(o, 9, 7, 7.2, 23.5, 9.1, 0, BLK);                                 // short hood / nose
  box(o, 0.3, 1, 3, 28.1, 11.6, 0, '#e8e4d8');                          // number board
  [1, -1].forEach(function (sd) { box(o, 0.3, 0.6, 0.6, 28.15, 10.5, sd * 1.3, '#fff6d5'); });
  box(o, 2.4, 2.2, 9.6, 30, 2.4, 0, '#2e2f31');                         // pilot / plow
  box(o, 2.4, 2.2, 9.6, -30, 2.4, 0, '#2e2f31');
  [1, -1].forEach(function (sd) {                                       // handrails
    box(o, 59, 0.15, 0.15, 0, 8.4, sd * 4.85, '#d4ae34');
    for (var px = -28; px <= 28; px += 7) box(o, 0.15, 3, 0.15, px, 7, sd * 4.85, '#d4ae34');
  });
  return mergeGeometries(o, false);
}
function hopperGeometry(col) { // ~40 ft open-top hopper for crushed stone
  var o = [], dk = '#2c2b2a';
  [-15, 15].forEach(function (tx) { box(o, 8.5, 2, 7.6, tx, 2.3, 0, '#2a2a2b'); wheelSet(o, tx - 2.8, 4.7, 1.4); wheelSet(o, tx + 2.8, 4.7, 1.4); });
  box(o, 41, 1, 2, 0, 3.9, 0, dk);                                      // centre sill
  [1, -1].forEach(function (sd) {
    box(o, 36, 6.2, 0.3, 0, 8.4, sd * 4.95, col);                       // side sheets
    box(o, 36.4, 0.5, 0.6, 0, 11.6, sd * 5, col);                       // top chord
    for (var px = -17; px <= 17; px += 3.4) box(o, 0.3, 6.6, 0.25, px, 8.3, sd * 5.15, col); // side posts
    box(o, 0.15, 7, 0.15, 19.5, 7, sd * 4.2, '#9a8f80'); box(o, 0.15, 7, 0.15, -19.5, 7, sd * 4.2, '#9a8f80');
  });
  [1, -1].forEach(function (e) { var g = new THREE.BoxGeometry(0.3, 7.5, 9.9); g.rotateZ(e * 0.5); g.translate(e * 18.6, 8.6, 0); o.push(strip(paint(g, col))); }); // sloped end sheets
  [-10.5, 0, 10.5].forEach(function (hx) { var c = new THREE.ConeGeometry(5.2, 3.6, 4); c.rotateY(Math.PI / 4); c.rotateX(Math.PI); c.scale(1, 1, 0.95); c.translate(hx, 5.5, 0); o.push(strip(paint(c, col))); });
  box(o, 1.2, 0.5, 9.6, 20.3, 4.2, 0, dk); box(o, 1.2, 0.5, 9.6, -20.3, 4.2, 0, dk);
  box(o, 1.6, 0.8, 0.8, 21.2, 3.4, 0, '#3b3a38'); box(o, 1.6, 0.8, 0.8, -21.2, 3.4, 0, '#3b3a38'); // couplers
  return mergeGeometries(o, false);
}

// ============ People strolling the docks and the riverwalk ============
// Everyone is drawn by one skinned, instanced mesh (and the dogs by another): a smooth body with real joints, posed
// every frame from a small texture of bone matrices and colored per person by region (skin, shirt, shorts, hair...).
// Hair styles, hats, skirts, sunglasses and things people carry are parts of that one mesh, which each person shows
// or hides. People walk alone, as couples and families, and with dogs; they stop to look at the boats or to chat.
var peds = [], dogs = [], pedBox = null, pedBlocked = [], crowd = null, dogCrowd = null, leash = null;
function pedOK(x, y) { // main docks, gangways, or the riverwalk strip along the railing (not the fingers or the street)
  for (var i = 0; i < pedWalk.length; i++) if (inPoly(x, y, pedWalk[i])) return true;
  if (x < pedBox[0] || x > pedBox[2]) return false;
  var ys = shoreY(x); if (ys === null || y > ys - 3 || y < ys - 42) return false;
  for (var k = 0; k < pedBlocked.length; k++) if (inPoly(x, y, pedBlocked[k])) return false;
  return true;
}
function smooth01(a, b, x) { var t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

// ---- GPU side: bone matrices and per-person colors live in float textures that the vertex shader reads ----
var crowdIds = 0;
function skinCrowd(geo, nBones, nInst, nRegions) {
  var id = ++crowdIds, NR = nRegions;
  var boneData = new Float32Array(nBones * 16 * nInst), boneTex = new THREE.DataTexture(boneData, nBones * 4, nInst, THREE.RGBAFormat, THREE.FloatType);
  var colData = new Float32Array((NR + 1) * 4 * nInst), colTex = new THREE.DataTexture(colData, NR + 1, nInst, THREE.RGBAFormat, THREE.FloatType);
  [boneTex, colTex].forEach(function (t) { t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true; });
  var pars = 'uniform highp sampler2D crowdBones;\nuniform highp sampler2D crowdCols;\nattribute vec2 aBone;\nattribute float aW;\nattribute float aRegion;\nattribute float aVar;\n' +
    'mat4 crowdBone(float b) { int x = int(b + 0.5) * 4; return mat4(texelFetch(crowdBones, ivec2(x, gl_InstanceID), 0), texelFetch(crowdBones, ivec2(x + 1, gl_InstanceID), 0),' +
    ' texelFetch(crowdBones, ivec2(x + 2, gl_InstanceID), 0), texelFetch(crowdBones, ivec2(x + 3, gl_InstanceID), 0)); }\n';
  var skin = 'int crowdMask = int(texelFetch(crowdCols, ivec2(' + NR + ', gl_InstanceID), 0).r + 0.5);\n' +
    'bool crowdHide = aVar > 0.5 && ((crowdMask >> int(aVar + 0.5)) & 1) == 0;\n' +
    'mat4 crowdM = mat4(0.0);\n' +
    'if (!crowdHide) { crowdM = crowdBone(aBone.x); if (aW > 0.001) crowdM = crowdM * (1.0 - aW) + crowdBone(aBone.y) * aW; }\n';
  var place = 'transformed = crowdHide ? vec3(0.0, -100000.0, 0.0) : (crowdM * vec4(transformed, 1.0)).xyz;\n';
  function hook(sh, lit) {
    sh.uniforms.crowdBones = { value: boneTex }; sh.uniforms.crowdCols = { value: colTex };
    var v = sh.vertexShader.replace('#include <common>', '#include <common>\n' + pars + (lit ? 'varying vec4 vCrowdCol;\n' : ''));
    if (lit) v = v.replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n' + skin + 'objectNormal = mat3(crowdM) * objectNormal;\n')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + place + 'vCrowdCol = texelFetch(crowdCols, ivec2(int(aRegion + 0.5), gl_InstanceID), 0);\n');
    else v = v.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + skin + place);
    sh.vertexShader = v;
    if (lit) sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vCrowdCol;\n')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * vCrowdCol.rgb, opacity );')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vCrowdCol.a;');
  }
  var mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, side: THREE.DoubleSide });
  mat.onBeforeCompile = function (sh) { hook(sh, true); }; mat.customProgramCacheKey = function () { return 'crowd' + id; };
  var depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  depth.onBeforeCompile = function (sh) { hook(sh, false); }; depth.customProgramCacheKey = function () { return 'crowdDepth' + id; };
  var mesh = new THREE.InstancedMesh(geo, mat, nInst);
  mesh.customDepthMaterial = depth; mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false; mesh.count = 0;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(mesh);
  var col = new THREE.Color();
  return {
    mesh: mesh,
    bone: function (i, b, m) { m.toArray(boneData, (i * nBones + b) * 16); },
    color: function (i, region, hex, rough) { col.set(hex); var o = (i * (NR + 1) + region) * 4; colData[o] = col.r; colData[o + 1] = col.g; colData[o + 2] = col.b; colData[o + 3] = rough; },
    mask: function (i, bits) { colData[(i * (NR + 1) + NR) * 4] = bits; },
    colorsDone: function () { colTex.needsUpdate = true; },
    flush: function () { boneTex.needsUpdate = true; mesh.instanceMatrix.needsUpdate = true; }
  };
}

// ---- geometry for skinned figures: parts that know their bones, color region and variant ----
function cleanGeo(g) { Object.keys(g.attributes).forEach(function (k) { if (k !== 'position') g.deleteAttribute(k); }); return mergeVertices(g, 1e-4); }
function SkinBuilder() { this.P = []; this.N = []; this.B = []; this.W = []; this.R = []; this.V = []; this.I = []; }
SkinBuilder.prototype.add = function (g, region, variant, bones) { // bones: [b0, b1, share of b1] for the whole part, or per vertex in g.userData.bw
  if (!g.index) g = mergeVertices(g);
  g.computeVertexNormals();
  var p = g.attributes.position, n = g.attributes.normal, ix = g.index.array, map = new Int32Array(p.count).fill(-1), bw = g.userData.bw;
  for (var t = 0; t < ix.length; t++) {
    var v = ix[t];
    if (map[v] < 0) { // only vertices a triangle uses
      map[v] = this.P.length / 3;
      this.P.push(p.getX(v), p.getY(v), p.getZ(v)); this.N.push(n.getX(v), n.getY(v), n.getZ(v));
      var b = bw ? bw[v] : bones; this.B.push(b[0], b[1]); this.W.push(b[2] || 0); this.R.push(region); this.V.push(variant || 0);
    }
    this.I.push(map[v]);
  }
  return this;
};
SkinBuilder.prototype.build = function () {
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
  g.setAttribute('aBone', new THREE.Float32BufferAttribute(this.B, 2));
  g.setAttribute('aW', new THREE.Float32BufferAttribute(this.W, 1));
  g.setAttribute('aRegion', new THREE.Float32BufferAttribute(this.R, 1));
  g.setAttribute('aVar', new THREE.Float32BufferAttribute(this.V, 1));
  g.setIndex(this.I);
  return g;
};
// A tube through cross-sections. rings: { c: [x, y, z], a, b, p (squareness: 2 = ellipse), bw }; plane 'xz' = level
// rings (a across, b front to back), 'xy' = upright rings for parts that run front to back. caps: 1 start, 2 end, 3 both.
function loftGeo(rings, seg, plane, caps) {
  var pos = [], bw = [], idx = [], n = seg || 14;
  rings.forEach(function (r) {
    var e = 2 / (r.p || 2);
    for (var k = 0; k < n; k++) {
      var t = k / n * Math.PI * 2, ct = Math.cos(t), st = Math.sin(t);
      var u = r.a * Math.sign(ct) * Math.pow(Math.abs(ct), e), v = r.b * Math.sign(st) * Math.pow(Math.abs(st), e);
      if (plane === 'xy') pos.push(r.c[0] + u, r.c[1] + v, r.c[2]); else pos.push(r.c[0] + u, r.c[1], r.c[2] + v);
      bw.push(r.bw);
    }
  });
  function face(a, b, c, out) { // a triangle wound to face along out
    var ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
    var vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
    var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * out[0] + ny * out[1] + nz * out[2] < 0) idx.push(a, c, b); else idx.push(a, b, c);
  }
  for (var i = 0; i < rings.length - 1; i++) for (var k = 0; k < n; k++) {
    var a = i * n + k, b = i * n + (k + 1) % n, c = (i + 1) * n + k, d = (i + 1) * n + (k + 1) % n, rc = rings[i].c;
    var out = [pos[a * 3] - rc[0], pos[a * 3 + 1] - rc[1], pos[a * 3 + 2] - rc[2]];
    face(a, b, c, out); face(b, d, c, out);
  }
  [[0, caps & 1], [rings.length - 1, caps & 2]].forEach(function (e) {
    if (!e[1]) return;
    var i = e[0], r = rings[i], nb = rings[i === 0 ? 1 : i - 1], ci = pos.length / 3;
    pos.push(r.c[0], r.c[1], r.c[2]); bw.push(r.bw);
    var out = [r.c[0] - nb.c[0], r.c[1] - nb.c[1], r.c[2] - nb.c[2]];
    for (var k = 0; k < n; k++) face(ci, i * n + k, i * n + (k + 1) % n, out);
  });
  var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.userData.bw = bw;
  return g;
}
// A sphere at c with radii r, or reshaped by shape(x, y, z) -> [x, y, z] (unit-sphere point in, offset out), trimmed to
// the triangles where keep(x, y, z) holds for all three corners, and turned by rot [x, y, z].
var BLOB_E = new THREE.Euler(), BLOB_V = new THREE.Vector3();
function blobGeo(c, r, ws, hs, shape, keep, rot) {
  var g = cleanGeo(new THREE.SphereGeometry(1, ws || 14, hs || 10)), p = g.attributes.position;
  if (keep) {
    var ix = g.index.array, out = [], ok = function (v) { return keep(p.getX(v), p.getY(v), p.getZ(v)); };
    for (var t = 0; t < ix.length; t += 3) if (ok(ix[t]) && ok(ix[t + 1]) && ok(ix[t + 2])) out.push(ix[t], ix[t + 1], ix[t + 2]);
    g.setIndex(out);
  }
  if (rot) BLOB_E.set(rot[0], rot[1], rot[2]);
  for (var v = 0; v < p.count; v++) {
    var x = p.getX(v), y = p.getY(v), z = p.getZ(v), q = shape ? shape(x, y, z) : [x * r[0], y * r[1], z * r[2]];
    if (rot) { BLOB_V.set(q[0], q[1], q[2]).applyEuler(BLOB_E); q = [BLOB_V.x, BLOB_V.y, BLOB_V.z]; }
    p.setXYZ(v, c[0] + q[0], c[1] + q[1], c[2] + q[2]);
  }
  return g;
}

// ---- the person: bones, color regions and optional parts ----
var B_P = 0, B_S = 1, B_H = 2, B_LT = 3, B_LS = 4, B_LF = 5, B_RT = 6, B_RS = 7, B_RF = 8, B_LU = 9, B_LA = 10, B_RU = 11, B_RA = 12;
var R_SKIN = 0, R_TOP = 1, R_BOTTOM = 2, R_SHOE = 3, R_HAIR = 4, R_HAT = 5, R_EYEW = 6, R_DARK = 7, R_LIP = 8, R_SLV_UP = 9, R_SLV_LO = 10,
  R_FORE = 11, R_THIGH_LO = 12, R_SHIN = 13, R_GLASS = 14, R_ACC = 15, R_SKIRT = 16, R_ACC2 = 17, NREG = 18;
var V_M = 1, V_F = 2, V_SHORT = 3, V_LONG = 4, V_PONY = 5, V_BUN = 6, V_CURLY = 7, V_BALDING = 8, V_CAP = 9, V_SUNHAT = 10, V_CAPTAIN = 11,
  V_SKIRT = 12, V_GLASSES = 13, V_BAG = 14, V_PACK = 15, V_COOLER = 16, V_BEARD = 17, V_PHONE = 18;
// joints in the rest pose (feet; facing +z, about 5 ft 10 in at scale 1)
var PJ = { P: [0, 3.0, 0], S: [0, 3.45, 0], H: [0, 5.02, -0.02], LT: [-0.27, 2.95, 0], LS: [-0.28, 1.68, 0], LF: [-0.28, 0.33, -0.02],
  RT: [0.27, 2.95, 0], RS: [0.28, 1.68, 0], RF: [0.28, 0.33, -0.02], LU: [-0.62, 4.6, 0], LA: [-0.7, 3.74, 0], RU: [0.62, 4.6, 0], RA: [0.7, 3.74, 0] };
var HC = [0, 5.43, 0]; // middle of the head
function headPoint(x, y, z, grow, dents) { // unit-sphere direction -> point on the head (grow: offset outward for hair and hats)
  var lower = smooth01(0.1, -0.95, y);
  var X = x * (0.315 + grow) * (1 - 0.3 * lower), Y = y * (0.42 + grow), Z = z * (0.365 + grow) * (z > 0 ? 1 - 0.06 * lower : 1 - 0.28 * lower);
  if (dents && Z > 0.15) { // eye sockets and a brow ridge
    var dx = Math.abs(X) - 0.115, dy = Y - 0.04, by = Y - 0.105;
    Z += -0.032 * Math.exp(-(dx * dx + dy * dy) / 0.0025) + 0.014 * Math.exp(-by * by / 0.0009 - dx * dx / 0.012);
  }
  return [X, Y, Z];
}
function hairKeep(f, s, b) { // hairline: how low the hair comes at the front, the sides and the back (unit-sphere height)
  return function (x, y, z) {
    var a = Math.abs(Math.atan2(x, z)), lim = a < 0.9 ? f + (s - f) * smooth01(0.25, 0.9, a) : s + (b - s) * smooth01(1.3, 2.7, a);
    return y > lim;
  };
}
var TORSO_M = { lo: [[2.78, .2, .15, 0, 2], [2.88, .42, .28, -.01, 2.3], [3.05, .5, .32, -.03, 2.6], [3.25, .51, .31, -.02, 2.7], [3.44, .49, .295, 0, 2.7]],
  up: [[3.44, .49, .295, 0, 2.7, .25], [3.62, .48, .29, .005, 2.7, .5], [3.85, .5, .3, .01, 2.8, .8], [4.08, .545, .315, .02, 2.9, 1], [4.32, .58, .325, .02, 3, 1],
    [4.52, .6, .31, 0, 3.2, 1], [4.66, .58, .27, -.01, 3.4, 1], [4.78, .44, .215, -.015, 2.8, 1], [4.87, .21, .155, -.02, 2.2, 1]] };
var TORSO_F = { lo: [[2.78, .2, .15, 0, 2], [2.88, .44, .29, -.02, 2.3], [3.06, .53, .34, -.04, 2.5], [3.26, .5, .31, -.02, 2.5], [3.46, .43, .27, 0, 2.4]],
  up: [[3.46, .43, .27, 0, 2.4, .25], [3.64, .41, .255, 0, 2.3, .5], [3.86, .44, .27, .01, 2.4, .8], [4.06, .48, .33, .05, 2.4, 1], [4.22, .5, .34, .05, 2.4, 1],
    [4.38, .5, .29, .02, 2.6, 1], [4.52, .52, .27, 0, 2.8, 1], [4.64, .5, .24, -.01, 3, 1], [4.75, .38, .2, -.015, 2.6, 1], [4.85, .19, .145, -.02, 2.2, 1]] };
function personGeometry() {
  var G = new SkinBuilder(), Hb = [B_H, B_H, 0], Sb = [B_S, B_S, 0], Pb = [B_P, B_P, 0], H = HC[1];
  function rg(y, a, b, zc, p, bw, x) { return { c: [x || 0, y, zc || 0], a: a, b: b, p: p || 2, bw: bw }; }
  function head(grow, keep, dents, ws, hs, bump) {
    return blobGeo(HC, null, ws || 26, hs || 18, function (x, y, z) {
      var q = headPoint(x, y, z, grow, dents);
      if (bump) { var k = 1 + bump * Math.sin(x * 17 + 1) * Math.sin(y * 15 + 2) * Math.sin(z * 13 + 3); q[0] *= k; q[1] *= k; q[2] *= k; }
      return q;
    }, keep);
  }
  // torso: hips in the trousers below the waistband, the shirt above (a man's and a woman's build)
  [[V_M, TORSO_M], [V_F, TORSO_F]].forEach(function (t) {
    G.add(loftGeo(t[1].lo.map(function (r) { return rg(r[0], r[1], r[2], r[3], r[4], Pb); }), 16, 'xz', 1), R_BOTTOM, t[0]);
    G.add(loftGeo(t[1].up.map(function (r) { return rg(r[0], r[1], r[2], r[3], r[4], r[5] >= 1 ? Sb : [B_P, B_S, r[5]]); }), 18, 'xz', 2), R_TOP, t[0]);
  });
  // neck, head and face
  G.add(loftGeo([rg(4.78, .15, .15, -.02, 2, Sb), rg(4.95, .145, .14, -.02, 2, [B_S, B_H, .5]), rg(5.12, .14, .135, -.02, 2, Hb)], 12, 'xz', 0), R_SKIN, 0);
  G.add(head(0, null, true, 34, 24), R_SKIN, 0, Hb);
  G.add(blobGeo([0, H - .03, .37], [.04, .085, .055], 10, 8, null, null, [-0.25, 0, 0]), R_SKIN, 0, Hb);  // nose
  G.add(blobGeo([0, H - .09, .392], [.045, .035, .035], 10, 8), R_SKIN, 0, Hb);
  G.add(blobGeo([0, H - .183, .328], [.07, .022, .03], 12, 6), R_LIP, 0, Hb);                       // lips
  G.add(blobGeo([0, H - .208, .322], [.06, .02, .028], 12, 6), R_LIP, 0, Hb);
  G.add(blobGeo([0, H + .06, .40], [.05, .012, .012], 8, 4), R_GLASS, V_GLASSES, Hb);                 // glasses bridge
  [-1, 1].forEach(function (sx) {
    G.add(blobGeo([sx * .115, H + .04, .322], [.05, .042, .032], 10, 8), R_EYEW, 0, Hb);             // eye
    G.add(blobGeo([sx * .115, H + .038, .352], [.026, .026, .012], 8, 6), R_DARK, 0, Hb);           // iris
    G.add(blobGeo([sx * .12, H + .11, .338], [.075, .016, .025], 8, 6, null, null, [0, 0, -sx * 0.1]), R_HAIR, 0, Hb); // brow
    G.add(blobGeo([sx * .31, H, -.02], [.035, .085, .06], 8, 6), R_SKIN, 0, Hb);                     // ear
    G.add(blobGeo([sx * .12, H + .04, .392], [.078, .052, .018], 12, 8), R_GLASS, V_GLASSES, Hb);    // sunglasses
    G.add(cleanGeo(new THREE.BoxGeometry(.018, .022, .4).translate(sx * .322, H + .05, .19)), R_GLASS, V_GLASSES, Hb);
  });
  // hair styles
  var shortKeep = hairKeep(.45, .14, -.5), ponyKeep = hairKeep(.45, .1, -.4);
  G.add(head(.035, shortKeep), R_HAIR, V_SHORT, Hb);
  G.add(head(.045, hairKeep(.45, -.25, -1.1)), R_HAIR, V_LONG, Hb);
  G.add(loftGeo([rg(5.47, .34, .2, -.17, 2.2, Hb), rg(5.2, .33, .16, -.22, 2.2, Hb), rg(4.9, .34, .12, -.27, 2.2, [B_H, B_S, .5]), rg(4.62, .3, .07, -.3, 2.2, [B_H, B_S, .8])], 16, 'xz', 2), R_HAIR, V_LONG);
  [-1, 1].forEach(function (sx) { G.add(loftGeo([rg(5.52, .07, .1, .04, 2, Hb, sx * .29), rg(5.2, .06, .09, .03, 2, Hb, sx * .31), rg(4.98, .045, .06, 0, 2, Hb, sx * .3)], 10, 'xz', 2), R_HAIR, V_LONG); });
  G.add(head(.03, ponyKeep), R_HAIR, V_PONY, Hb);
  G.add(loftGeo([rg(5.62, .085, .085, -.36, 2, Hb), rg(5.42, .09, .09, -.47, 2, Hb), rg(5.15, .075, .075, -.5, 2, Hb), rg(4.92, .04, .045, -.47, 2, Hb)], 10, 'xz', 2), R_HAIR, V_PONY);
  G.add(head(.03, ponyKeep), R_HAIR, V_BUN, Hb);
  G.add(blobGeo([0, 5.74, -.26], [.14, .12, .13], 12, 8), R_HAIR, V_BUN, Hb);
  G.add(head(.09, hairKeep(.4, .05, -.45), false, 30, 20, .04), R_HAIR, V_CURLY, Hb);
  G.add(head(.025, function (x, y, z) { return shortKeep(x, y, z) && y < .45; }), R_HAIR, V_BALDING, Hb);
  G.add(head(.03, function (x, y, z) { var mouth = Math.abs(x) < .24 && y > -.6 && y < -.3 && z > 0; return (y < -.2 || (Math.abs(x) > .85 && y < .1)) && z > -.4 && !mouth; }), R_HAIR, V_BEARD, Hb);
  // hats: ball cap, sun hat, yacht captain's cap
  G.add(head(.06, function (x, y, z) { return y > .22 + .13 * z; }), R_HAT, V_CAP, Hb);
  G.add(cleanGeo(new THREE.CylinderGeometry(.3, .3, .022, 16, 1, false, -Math.PI / 2, Math.PI).scale(1, 1, 1.35).rotateX(.2).translate(0, H + .15, .2)), R_HAT, V_CAP, Hb);
  G.add(head(.065, function (x, y) { return y > .12; }), R_HAT, V_SUNHAT, Hb);
  G.add(cleanGeo(new THREE.LatheGeometry([[.33, 0], [.55, -.05], [.7, -.13], [.71, -.15], [.55, -.075], [.33, -.025]].map(function (q) { return new THREE.Vector2(q[0], q[1]); }), 28).translate(0, H + .16, -.01)), R_HAT, V_SUNHAT, Hb);
  G.add(loftGeo([rg(H + .12, .345, .385, -.01, 2, Hb), rg(H + .25, .36, .4, -.01, 2, Hb), rg(H + .35, .42, .46, 0, 2.3, Hb), rg(H + .39, .4, .44, 0, 2.3, Hb), rg(H + .41, .2, .22, 0, 2, Hb)], 24, 'xz', 2), R_HAT, V_CAPTAIN);
  G.add(loftGeo([rg(H + .11, .352, .392, -.01, 2, Hb), rg(H + .21, .358, .398, -.01, 2, Hb)], 24, 'xz', 0), R_DARK, V_CAPTAIN);
  G.add(cleanGeo(new THREE.CylinderGeometry(.27, .27, .02, 16, 1, false, -Math.PI / 2, Math.PI).scale(1, 1, 1.15).rotateX(.35).translate(0, H + .12, .22)), R_DARK, V_CAPTAIN, Hb);
  // arms: sleeve top, sleeve bottom (or bare upper arm), forearm and hand, for each build
  [[V_M, 1, 0], [V_F, .88, -.05]].forEach(function (b) {
    [-1, 1].forEach(function (side) {
      var U = side > 0 ? B_RU : B_LU, A = side > 0 ? B_RA : B_LA, k = b[1], dx = b[2], v = b[0];
      function r(y, x, a, bb, bw, zc) { return { c: [side * (x + dx), y, zc || 0], a: a * k, b: bb * k, p: 2, bw: bw }; }
      G.add(loftGeo([r(4.72, .56, .11, .12, [B_S, U, .15]), r(4.62, .615, .15, .155, [B_S, U, .5]), r(4.47, .655, .152, .155, [U, U, 0]), r(4.25, .675, .14, .145, [U, U, 0])], 12, 'xz', 1), R_SLV_UP, v);
      G.add(loftGeo([r(4.25, .675, .14, .145, [U, U, 0]), r(4.0, .69, .125, .13, [U, U, 0]), r(3.82, .695, .112, .118, [U, A, .2]), r(3.74, .7, .106, .112, [U, A, .5])], 12, 'xz', 0), R_SLV_LO, v);
      G.add(loftGeo([r(3.74, .7, .106, .112, [U, A, .5]), r(3.64, .703, .108, .114, [U, A, .85]), r(3.45, .707, .11, .108, [A, A, 0]), r(3.2, .71, .09, .08, [A, A, 0]), r(2.98, .712, .065, .058, [A, A, 0])], 12, 'xz', 2), R_FORE, v);
      G.add(blobGeo([side * (.716 + dx), 2.84, .015], [.05 * k, .15 * k, .095 * k], 10, 8), R_SKIN, v, [A, A, 0]);
      G.add(blobGeo([side * (.685 + dx), 2.92, .075], [.03 * k, .075 * k, .035 * k], 8, 6), R_SKIN, v, [A, A, 0]);
    });
  });
  // legs: upper thigh (trousers), lower thigh (trousers or bare under shorts), shin, and the shoe
  [-1, 1].forEach(function (side) {
    var T = side > 0 ? B_RT : B_LT, Sh = side > 0 ? B_RS : B_LS, F = side > 0 ? B_RF : B_LF;
    function r(y, x, a, b, bw, zc) { return { c: [side * x, y, zc || 0], a: a, b: b, p: 2, bw: bw }; }
    G.add(loftGeo([r(3.1, .21, .24, .26, [B_P, T, .1]), r(2.92, .255, .25, .265, [B_P, T, .5]), r(2.7, .27, .235, .25, [T, T, 0]), r(2.42, .275, .215, .225, [T, T, 0])], 14, 'xz', 1), R_BOTTOM, 0);
    G.add(loftGeo([r(2.42, .275, .215, .225, [T, T, 0]), r(2.12, .28, .19, .2, [T, T, 0]), r(1.86, .28, .17, .175, [T, Sh, .15]), r(1.7, .28, .162, .168, [T, Sh, .5])], 14, 'xz', 0), R_THIGH_LO, 0);
    G.add(loftGeo([r(1.7, .28, .162, .168, [T, Sh, .5]), r(1.58, .28, .158, .168, [T, Sh, .85]), r(1.36, .28, .162, .185, [Sh, Sh, 0], -.02), r(1.08, .28, .138, .148, [Sh, Sh, 0], -.01),
      r(.74, .28, .1, .105, [Sh, Sh, 0]), r(.5, .28, .085, .09, [Sh, F, .2]), r(.38, .28, .08, .085, [Sh, F, .5])], 14, 'xz', 2), R_SHIN, 0);
    function s(z, y, a, b) { return { c: [side * .28, y, z], a: a, b: b, p: 2.2, bw: [F, F, 0] }; }
    G.add(loftGeo([s(-.19, .1, .06, .08), s(-.15, .15, .095, .14), s(-.04, .17, .105, .17), s(.12, .13, .11, .13), s(.28, .1, .105, .1), s(.42, .08, .085, .08), s(.5, .07, .05, .06)], 14, 'xy', 3), R_SHOE, 0);
  });
  // a sundress's skirt; things people carry
  G.add(loftGeo([rg(3.5, .45, .29, 0, 2.3, Pb), rg(3.25, .54, .35, -.02, 2.3, Pb), rg(2.8, .62, .44, 0, 2, Pb), rg(2.3, .68, .52, .02, 2, Pb), rg(1.98, .72, .56, .02, 2, Pb)], 24, 'xz', 0), R_SKIRT, V_SKIRT);
  var RAb = [B_RA, B_RA, 0], LAb = [B_LA, B_LA, 0];
  G.add(loftGeo([rg(2.7, .075, .2, .02, 4, RAb, .74), rg(2.62, .085, .21, .02, 4, RAb, .74), rg(2.25, .085, .22, .02, 4, RAb, .74), rg(2.2, .075, .2, .02, 4, RAb, .74)], 16, 'xz', 3), R_ACC, V_BAG);
  G.add(loftGeo([rg(2.72, .12, .19, .02, 6, LAb, -.74), rg(2.68, .135, .21, .02, 6, LAb, -.74), rg(2.4, .135, .21, .02, 6, LAb, -.74), rg(2.36, .12, .19, .02, 6, LAb, -.74)], 16, 'xz', 3), R_ACC2, V_COOLER);
  G.add(loftGeo([rg(4.55, .26, .1, -.4, 4, Sb), rg(4.5, .29, .13, -.42, 4, Sb), rg(3.85, .3, .14, -.43, 4, Sb), rg(3.75, .27, .11, -.41, 4, Sb)], 18, 'xz', 3), R_ACC, V_PACK);
  [-1, 1].forEach(function (sx) {
    G.add(loftGeo([rg(4.5, .05, .02, -.33, 4, Sb, sx * .26), rg(4.8, .05, .02, -.15, 4, Sb, sx * .27), rg(4.82, .05, .02, .08, 4, Sb, sx * .27), rg(4.55, .05, .02, .33, 4, Sb, sx * .28), rg(4.1, .05, .02, .36, 4, Sb, sx * .29)], 8, 'xz', 0), R_ACC, V_PACK);
  });
  G.add(cleanGeo(new THREE.BoxGeometry(.11, .21, .025).translate(.7, 2.76, .11)), R_DARK, V_PHONE, RAb);
  return G.build();
}

// ---- the dog: body, head, four legs and a tail ----
var D_FUR = 0, D_FUR2 = 1, D_DARK = 2, D_COLLAR = 3;
var DJ = { body: [0, 1.55, 0], head: [0, 1.78, 0.7], FL: [0.17, 1.45, 0.45], FR: [-0.17, 1.45, 0.45], BL: [0.17, 1.45, -0.72], BR: [-0.17, 1.45, -0.72], tail: [0, 1.7, -0.98] };
function dogGeometry() {
  var G = new SkinBuilder(), Bb = [0, 0, 0], Hb = [1, 1, 0];
  function rz(z, y, a, b, bw) { return { c: [0, y, z], a: a, b: b, p: 2, bw: bw || Bb }; }
  function ry(x, y, z, a, b, bw) { return { c: [x, y, z], a: a, b: b, p: 2, bw: bw }; }
  G.add(loftGeo([rz(-1.02, 1.62, .1, .12), rz(-.95, 1.6, .2, .22), rz(-.75, 1.57, .25, .27), rz(-.4, 1.52, .25, .27), rz(-.05, 1.53, .26, .3), rz(.3, 1.56, .28, .34),
    rz(.55, 1.6, .26, .32), rz(.72, 1.68, .2, .24), rz(.82, 1.74, .12, .15)], 16, 'xy', 3), D_FUR, 0);
  G.add(loftGeo([ry(0, 1.62, .6, .17, .19, Bb), ry(0, 1.9, .8, .15, .16, [0, 1, .5]), ry(0, 2.12, .92, .13, .14, Hb)], 12, 'xz', 0), D_FUR, 0);
  G.add(loftGeo([ry(0, 1.78, .72, .185, .2, [0, 1, .5]), ry(0, 1.86, .76, .18, .195, [0, 1, .5])], 14, 'xz', 0), D_COLLAR, 0);
  G.add(blobGeo([0, 2.27, .98], [.19, .18, .21], 14, 10), D_FUR, 0, Hb);
  G.add(loftGeo([rz(1.0, 2.2, .13, .12, Hb), rz(1.18, 2.16, .1, .095, Hb), rz(1.34, 2.14, .085, .08, Hb), rz(1.42, 2.14, .06, .06, Hb)], 12, 'xy', 2), D_FUR2, 0);
  G.add(blobGeo([0, 2.17, 1.43], [.05, .04, .03], 8, 6), D_DARK, 0, Hb);
  [-1, 1].forEach(function (sx) {
    G.add(blobGeo([sx * .1, 2.33, 1.12], [.03, .03, .02], 8, 6), D_DARK, 0, Hb);
    G.add(blobGeo([sx * .19, 2.2, .95], [.045, .16, .1], 10, 8, null, null, [0, 0, sx * 0.25]), D_FUR, 0, Hb);
  });
  [[.17, .45, 2], [-.17, .45, 3], [.17, -.72, 4], [-.17, -.72, 5]].forEach(function (l) {
    var x = l[0], z = l[1], b = l[2], back = z < 0;
    G.add(loftGeo([ry(x, 1.62, z, back ? .12 : .1, back ? .16 : .12, [0, b, .4]), ry(x, 1.38, z, .095, back ? .13 : .11, [b, b, 0]), ry(x, .95, z, .06, .07, [b, b, 0]),
      ry(x, .5, z, .055, .06, [b, b, 0]), ry(x, .14, z, .05, .055, [b, b, 0])], 10, 'xz', 3), D_FUR, 0);
    G.add(blobGeo([x, .07, z + .04], [.068, .06, .1], 10, 6), D_FUR2, 0, [b, b, 0]);
  });
  G.add(loftGeo([ry(0, 1.7, -.96, .065, .065, [0, 6, .3]), ry(0, 1.9, -1.25, .055, .055, [6, 6, 0]), ry(0, 2.08, -1.5, .03, .03, [6, 6, 0])], 8, 'xz', 2), D_FUR, 0);
  return G.build();
}

function buildPeople() {
  if (!pedWalk.length) return;
  var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  pedWalk.forEach(function (p) { p.forEach(function (q) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }); });
  pedBox = [x0 - 60, y0, x1 + 60, y1];
  pedBlocked = blocked.filter(function (p) { var b = bbox(p); return b[2] > pedBox[0] && b[0] < pedBox[2]; });
  var n = lowPower ? 22 : 44, nd = lowPower ? 2 : 5;
  crowd = skinCrowd(personGeometry(), 13, n, NREG);
  dogCrowd = skinCrowd(dogGeometry(), 7, nd, 4);

  var SHIRT = ['#f4f4f0', '#1f3a5f', '#c0392b', '#2e86c1', '#e8b648', '#5d8a4e', '#7d3c98', '#f0a5a0', '#2a2c30', '#e67e22', '#8fb9d6', '#d9d2c0', '#0e7c7b', '#b03a48', '#ffffff', '#6c8ebf', '#f5e6c8', '#9bc4a8', '#ffd1dc', '#3d5a80'];
  var PANTS = ['#2b3a55', '#3b4a63', '#1c1d21', '#c8b58e', '#6b6f74', '#d8cfba', '#4a5d3a', '#7a5c43', '#f2efe6', '#34495e', '#8a9bb0'];
  var SHORTS = ['#c8b58e', '#2b3a55', '#d8cfba', '#6b8fb5', '#f2efe6', '#4a5d3a', '#b5534a', '#7a8a6e', '#e8dcc0'];
  var DRESS = ['#d94f5c', '#f2c14e', '#4f9bd9', '#ffffff', '#7fbf7f', '#e48fb5', '#1f3a5f', '#f08a4b', '#3c9d9b', '#c9a0dc'];
  var SKIN = ['#f6dcc8', '#f2d3bd', '#e8b896', '#d9a884', '#c68863', '#a86f4c', '#7a4c32', '#5a3825'];
  var HAIR = ['#2a1d14', '#4a3020', '#7a5532', '#b08850', '#d8c08a', '#1a1a1a', '#8a3b1e', '#3a2a20', '#c9a86a'], DARKHAIR = ['#1a1a1a', '#2a1d14', '#241a14'], GREY = ['#cfcfcf', '#a9a9a9', '#e6e6e6', '#bdb8b0'];
  var HATS = ['#1f3a5f', '#c0392b', '#f4f4f0', '#e8b648', '#2d5b3a', '#0e2a4a', '#d9c7a0'], STRAW = ['#e3cf9a', '#d9c08a', '#f2e6c4', '#ffffff'];
  var SHOES = ['#f2f2f2', '#2a2a2a', '#7a5232', '#3b5a8a', '#c9b79c', '#5a5a5a', '#e9e3d6', '#8b5a2b'];
  var BAGS = ['#c0392b', '#1f3a5f', '#e8dcc0', '#2d5b3a', '#e67e22', '#5d6d7e'], COOLERS = ['#d62828', '#1d5fa8', '#f4f4f0'];
  var pick = function (a) { return a[Math.floor(Math.random() * a.length)]; }, chance = function (c) { return Math.random() < c; };
  var area = pedWalk.map(function (p) { var b = bbox(p); return (b[2] - b[0]) * (b[3] - b[1]); }), total = area.reduce(function (a, b) { return a + b; }, 0), nSpot = 0;
  function spot() { // somewhere to start: two thirds on the docks, a third on the riverwalk
    for (var t = 0; t < 80; t++) {
      var x, y;
      if (nSpot % 3 === 2) { x = pedBox[0] + Math.random() * (pedBox[2] - pedBox[0]); var ys = shoreY(x); y = ys === null ? 0 : ys - 5 - Math.random() * 30; }
      else { var r = Math.random() * total, j = 0; while (r > area[j] && j < area.length - 1) r -= area[j++]; var b = bbox(pedWalk[j]); x = b[0] + Math.random() * (b[2] - b[0]); y = b[1] + Math.random() * (b[3] - b[1]); }
      if (pedOK(x, y) && Math.hypot(x - player.x, y - player.y) > 14) { nSpot++; return [x, y]; }
    }
    return null;
  }
  function person(x, y, gid, kind, leader, slot) {
    var i = peds.length, kid = kind === 'kid', fem = kind === 'f' ? true : kind === 'm' ? false : chance(0.5), older = !kid && chance(0.2);
    var si = Math.floor(Math.random() * SKIN.length), skin = SKIN[si], darkSkin = si >= 5;
    var dress = !kid && fem ? chance(older ? 0.12 : 0.28) : kid && fem && chance(0.3);
    var shorts = !dress && chance(kid ? 0.75 : older ? 0.3 : 0.5), shortShorts = shorts && (kid || fem) && chance(0.5);
    var sleeves = chance(older ? 0.45 : 0.2) ? 'long' : fem && !kid && chance(0.3) ? 'none' : 'short';
    var top = dress ? pick(DRESS) : pick(SHIRT), bottom = dress ? top : shorts ? pick(SHORTS) : pick(PANTS);
    var hair = older ? pick(GREY) : darkSkin ? pick(DARKHAIR) : pick(HAIR), mask = 1 << (fem ? V_F : V_M), style;
    if (fem) style = darkSkin && chance(0.35) ? V_CURLY : chance(0.4) ? V_LONG : chance(0.5) ? V_PONY : chance(0.5) ? V_BUN : V_SHORT;
    else style = older && chance(0.45) ? V_BALDING : darkSkin && chance(0.4) ? V_CURLY : older && chance(0.2) ? 0 : V_SHORT;
    if (style) mask |= 1 << style;
    if (style !== V_CURLY && chance(kid ? 0.3 : 0.3)) { // a hat
      var hat = !fem && older && chance(0.4) ? V_CAPTAIN : fem && chance(0.55) ? V_SUNHAT : chance(0.75) ? V_CAP : V_SUNHAT;
      mask |= 1 << hat;
      crowd.color(i, R_HAT, hat === V_CAPTAIN ? '#f6f6f2' : hat === V_SUNHAT ? pick(STRAW) : pick(HATS), 0.8);
      if (style === V_BALDING || style === V_SHORT) mask &= ~(1 << style); // tucked under the hat
    }
    if (!fem && !kid && chance(older ? 0.35 : 0.22)) mask |= 1 << V_BEARD;
    if (chance(kid ? 0.15 : 0.35)) mask |= 1 << V_GLASSES;
    var phone = !kid && !leader && chance(0.12), carryL = !kid && !fem && !phone && chance(0.07), carryR = !kid && !phone && chance(0.08), pack = chance(kid ? 0.3 : 0.08);
    if (phone) mask |= 1 << V_PHONE; if (carryL) mask |= 1 << V_COOLER; if (carryR) mask |= 1 << V_BAG; if (pack) mask |= 1 << V_PACK;
    if (dress) mask |= 1 << V_SKIRT;
    crowd.mask(i, mask);
    var lip = new THREE.Color(skin).multiply(new THREE.Color(0.86, 0.6, 0.58)).getHex();
    [[R_SKIN, skin, 0.55], [R_TOP, top, 0.85], [R_BOTTOM, bottom, 0.85], [R_SHOE, pick(SHOES), 0.5], [R_HAIR, hair, 0.6], [R_EYEW, '#f2efe8', 0.3], [R_DARK, '#1d1714', 0.3],
      [R_LIP, lip, 0.45], [R_SLV_UP, sleeves === 'none' ? skin : top, 0.85], [R_SLV_LO, sleeves === 'long' ? top : skin, 0.85], [R_FORE, sleeves === 'long' ? top : skin, 0.85],
      [R_THIGH_LO, dress || shortShorts ? skin : bottom, 0.85], [R_SHIN, dress || shorts ? skin : bottom, 0.85], [R_GLASS, '#0e1012', 0.08], [R_ACC, pick(BAGS), 0.7],
      [R_SKIRT, top, 0.85], [R_ACC2, pick(COOLERS), 0.4]].forEach(function (c) { crowd.color(i, c[0], c[1], c[2]); });
    if (!(mask & (1 << V_CAP | 1 << V_SUNHAT | 1 << V_CAPTAIN))) crowd.color(i, R_HAT, '#ffffff', 0.8);
    var s = kid ? 0.6 + Math.random() * 0.14 : (fem ? 0.9 : 0.96) + Math.random() * 0.09;
    var p = { x: x, y: y, h: surface(x, y) || LAND_H, dir: Math.random() * 6.283, want: 0, spd: (kid ? 3.4 : older ? 2.6 : 3.0) + Math.random() * 1.2, s: s,
      w: (fem ? 0.96 : 1.02) + Math.random() * (older ? 0.16 : 0.1), ph: Math.random() * 6.283, amp: 0, wander: Math.random() * 4, pause: 0, look: 0, chat: false,
      hy: 0, hyT: 0, hp: 0, glance: Math.random() * 5, gid: gid, leader: leader, slot: slot || 0, kid: kid, phone: phone, carryL: carryL, carryR: carryR, dog: null,
      gestT: 0, gestK: 0, pointT: 0, pointK: 0, sideW: chance(0.5) ? 1 : -1, seed: Math.random() * 100, hand: new THREE.Vector3(), gsize: 1 };
    if (phone) p.spd *= 0.8;
    if (leader) { p.dir = leader.dir; p.spd = leader.spd; leader.gsize++; }
    p.want = p.dir; peds.push(p); return p;
  }
  var gid = 0;
  while (peds.length < n) {
    var at = spot(); if (!at) break;
    var size = Math.min(n - peds.length, chance(0.5) ? 1 : chance(0.7) ? 2 : 3 + (chance(0.4) ? 1 : 0)), family = size > 2 || (size === 2 && chance(0.3));
    var L = person(at[0], at[1], ++gid, size > 1 ? (chance(0.5) ? 'f' : 'm') : 'any', null, 0);
    for (var k = 1; k < size; k++) person(at[0], at[1], gid, family && k >= (size > 2 ? 2 : 1) ? 'kid' : k === 1 ? (L.sideW > 0 ? 'm' : 'f') : 'any', L, k === 1 ? 1 : k === 2 ? -1 : 2);
  }
  // dog walkers: grown-ups walking alone or leading their group, a free right hand
  var DOGS = [['#d8b47a', '#ecd7b0'], ['#1c1a18', '#2e2a27'], ['#5a3a24', '#6e4a30'], ['#c58a3e', '#e2b878'], ['#f1ece2', '#ffffff'], ['#8a6a4a', '#f0e6d6'], ['#6b6b6b', '#d9d9d9']];
  peds.filter(function (p) { return !p.leader && !p.kid && !p.phone && !p.carryR; }).slice(0, nd).forEach(function (o) {
    var i = dogs.length, c = pick(DOGS);
    [[D_FUR, c[0], 0.85], [D_FUR2, c[1], 0.85], [D_DARK, '#141110', 0.3], [D_COLLAR, pick(['#d62828', '#1d5fa8', '#2a9d8f', '#e76f51', '#ff69b4']), 0.5]].forEach(function (q) { dogCrowd.color(i, q[0], q[1], q[2]); });
    var d = { owner: o, x: o.x, y: o.y, h: o.h, dir: o.dir, ph: 0, amp: 0, s: 0.8 + Math.random() * 0.32, hp: 0, hy: 0, wag: 0.4, roam: 0, rx: 0, ry: 0, side: chance(0.5) ? 1 : -1,
      seed: Math.random() * 100, collar: new THREE.Vector3() };
    o.dog = d; o.spd = Math.min(o.spd, 3.3); dogs.push(d);
  });
  crowd.mesh.count = peds.length; dogCrowd.mesh.count = dogs.length; crowd.colorsDone(); dogCrowd.colorsDone();
  var lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(Math.max(1, dogs.length) * 8 * 6), 3));
  leash = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x7a1c1c })); leash.frustumCulled = false; scene.add(leash);
}

// ---- moving about ----
function pedAngle(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }
var GC = {};
function people(dt) {
  if (!crowd) return;
  var la = 5 / S, side = 2.4 / S, i, p;
  GC = {}; // each group's middle, for facing each other while chatting
  for (i = 0; i < peds.length; i++) { p = peds[i]; var g = GC[p.gid] || (GC[p.gid] = { x: 0, y: 0, n: 0 }); g.x += p.x; g.y += p.y; g.n++; }
  for (i = 0; i < peds.length; i++) {
    p = peds[i];
    var slow = 1, fx = Math.sin(p.dir), fy = Math.cos(p.dir), L = p.leader, spd = p.spd, gc = GC[p.gid];
    if (L) { // walking with someone: keep beside them (or behind on a narrow dock), stop when they stop
      spd = L.spd;
      if (L.pause > 0) { p.pause = L.pause; p.chat = L.chat; p.look = L.chat ? Math.atan2(gc.x / gc.n - p.x, gc.y / gc.n - p.y) : L.look; p.want = p.look; }
      else {
        p.pause = 0; p.chat = false;
        var lfx = Math.sin(L.dir), lfy = Math.cos(L.dir), sl = p.slot === 2 ? 0 : p.slot;
        var tx = L.x + lfy * sl * 2.1 / S - (p.slot === 2 ? lfx * 2.4 / S : 0), ty = L.y - lfx * sl * 2.1 / S - (p.slot === 2 ? lfy * 2.4 / S : 0);
        if (!pedOK(tx, ty)) { tx = L.x - lfx * 2.4 * Math.abs(p.slot) / S; ty = L.y - lfy * 2.4 * Math.abs(p.slot) / S; }
        var ex = (tx - p.x) * S, ey = (ty - p.y) * S, ed = Math.hypot(ex, ey);
        if (ed > 14) { p.x = L.x; p.y = L.y; ed = 0; } // got separated: catch up out of sight
        p.want = ed > 0.6 ? Math.atan2(ex, ey) : L.dir;
        slow = ed < 0.3 ? 1 : Math.max(0, Math.min(1.7, 1 + (ex * lfx + ey * lfy) * 0.5));
        if (L.amp < 0.2 && ed < 1) slow = 0;
      }
    } else if (p.pause > 0) {
      p.pause -= dt;
      if (p.chat) p.look = Math.atan2(gc.x / gc.n - p.x, gc.y / gc.n - p.y) || p.look;
      p.want = p.look;
      if (p.pause <= 0) { p.want = p.dir + (Math.random() < 0.5 ? 1.2 : -1.2); p.chat = false; }
    } else {
      p.wander -= dt;
      if (p.wander <= 0) {
        p.wander = 2 + Math.random() * 5; p.want = p.dir + (Math.random() - 0.5) * 1.2;
        if (Math.random() < 0.15 && (p.h < LAND_H - 0.5 || p.gsize > 1)) { // stop to look at the boats, or to chat
          p.chat = p.gsize > 1 && Math.random() < 0.6;
          p.pause = p.chat ? 6 + Math.random() * 10 : 3 + Math.random() * 9;
          p.look = p.chat ? p.dir : p.h > LAND_H - 0.5 ? (Math.random() - 0.5) * 0.8 : p.dir + (Math.random() < 0.5 ? 1.5708 : -1.5708);
          if (!p.chat && !p.phone && !p.dog && Math.random() < 0.3) p.pointT = 1.5 + Math.random() * 1.5;
        }
      }
      if (!pedOK(p.x + fx * la, p.y + fy * la)) { // something ahead: the end of the dock, the railing or a wall
        var offs = [0.5, 1, 1.6, 2.3, 3.1416], sg = Math.random() < 0.5 ? 1 : -1, found = false;
        for (var k = 0; k < offs.length * 2 && !found; k++) {
          var a = p.dir + offs[k >> 1] * (k & 1 ? -sg : sg);
          if (pedOK(p.x + Math.sin(a) * la, p.y + Math.cos(a) * la)) { p.want = a; found = true; }
        }
        if (!found) p.want = p.dir + Math.PI;
        slow = 0.6;
      }
      if (!pedOK(p.x + fy * side, p.y - fx * side)) p.want -= 0.9 * dt; // keep off the edges
      if (!pedOK(p.x - fy * side, p.y + fx * side)) p.want += 0.9 * dt;
    }
    if (p.pause <= 0) { // step around other people (not your own group) and the visitor
      var others = player.fly ? peds.length : peds.length + 1;
      for (var o = 0; o < others; o++) {
        if (o === i || (o < peds.length && peds[o].gid === p.gid)) continue;
        var ox = o < peds.length ? peds[o].x : player.x, oy = o < peds.length ? peds[o].y : player.y;
        var dx = (ox - p.x) * S, dy = (oy - p.y) * S, d2 = dx * dx + dy * dy;
        if (d2 > 36) continue;
        var ahead = dx * fx + dy * fy; if (ahead <= 0) continue;
        p.want += ((dx * fy - dy * fx) > 0 ? -1 : 1) * 1.6 * dt;
        if (d2 < 6) slow = Math.min(slow, ahead < 1.6 ? 0 : 0.4);
      }
    }
    var diff = pedAngle(p.want - p.dir), turn = 2.4 * dt;
    p.dir += Math.max(-turn, Math.min(turn, diff));
    if (p.pause > 0 || Math.abs(diff) > 2) slow = Math.min(slow, p.pause > 0 ? 0 : 0.3); // stop, or turn around nearly on the spot
    var v = spd * slow * dt, nx = p.x + Math.sin(p.dir) * v / S, ny = p.y + Math.cos(p.dir) * v / S;
    if (v > 0 && pedOK(nx, ny)) { p.x = nx; p.y = ny; } else v = 0;
    p.amp += ((v > 0 ? 1 : 0) - p.amp) * Math.min(1, dt * 5);
    p.ph += v / (2.13 * p.s) * Math.PI;
    if (p.amp < 0.05) p.ph = Math.round(p.ph / Math.PI) * Math.PI; // standing: feet together
    var h = surface(p.x, p.y); if (h !== null) p.h += (h - p.h) * Math.min(1, dt * 8);
    // where they look, and talking with their hands
    p.glance -= dt;
    if (p.glance <= 0) { p.glance = 1.5 + Math.random() * 4; p.hyT = p.phone ? 0 : p.chat ? (Math.random() - 0.5) * 0.8 : Math.random() < 0.4 ? (Math.random() - 0.5) * 1.3 : 0; }
    p.hy += (p.hyT - p.hy) * Math.min(1, dt * 3);
    if (p.chat && !p.phone && p.gestT <= 0 && Math.random() < dt * 0.3) p.gestT = 1.2 + Math.random() * 1.8;
    p.gestT -= dt; p.pointT -= dt;
    p.gestK += ((p.gestT > 0 ? 1 : 0) - p.gestK) * Math.min(1, dt * 4);
    p.pointK += ((p.pointT > 0 && p.pause > 0 ? 1 : 0) - p.pointK) * Math.min(1, dt * 4);
    posePerson(i, p);
  }
  for (i = 0; i < dogs.length; i++) { dogUpdate(dogs[i], dt); poseDog(i, dogs[i]); }
  if (leash && dogs.length) { // each leash sags from the hand to the collar
    var lp = leash.geometry.attributes.position, w = 0;
    for (i = 0; i < dogs.length; i++) {
      var A = dogs[i].owner.hand, B = dogs[i].collar, sag = Math.max(0.12, (6.2 - A.distanceTo(B)) * 0.45);
      for (var s = 0; s < 8; s++) for (var e = 0; e < 2; e++) {
        var t = (s + e) / 8; lp.setXYZ(w++, A.x + (B.x - A.x) * t, A.y + (B.y - A.y) * t - sag * 4 * t * (1 - t), A.z + (B.z - A.z) * t);
      }
    }
    lp.needsUpdate = true;
  }
  crowd.flush(); dogCrowd.flush();
}
function dogUpdate(d, dt) {
  var o = d.owner, fx = Math.sin(o.dir), fy = Math.cos(o.dir), moving = o.amp > 0.3, tx, ty;
  if (moving) { // trot a little ahead and to one side
    tx = o.x + (fx * 3.4 + fy * 0.9 * d.side) / S; ty = o.y + (fy * 3.4 - fx * 0.9 * d.side) / S;
    if (!pedOK(tx, ty)) { tx = o.x + fx * 2.6 / S; ty = o.y + fy * 2.6 / S; }
  } else { // owner stopped: potter about nearby with the nose down
    d.roam -= dt;
    if (d.roam <= 0) { d.roam = 2 + Math.random() * 3; var a = Math.random() * 6.283; d.rx = Math.sin(a) * 3; d.ry = Math.cos(a) * 3; }
    tx = o.x + d.rx / S; ty = o.y + d.ry / S; if (!pedOK(tx, ty)) { tx = o.x; ty = o.y; }
  }
  var dx = (tx - d.x) * S, dy = (ty - d.y) * S, dist = Math.hypot(dx, dy), v = 0;
  if (dist > 0.4) {
    var diff = pedAngle(Math.atan2(dx, dy) - d.dir); d.dir += Math.max(-4 * dt, Math.min(4 * dt, diff));
    v = Math.min(dist * 2.2, moving ? o.spd * 1.8 : 3) * dt * (Math.abs(diff) > 1.5 ? 0.3 : 1);
    var nx = d.x + Math.sin(d.dir) * v / S, ny = d.y + Math.cos(d.dir) * v / S;
    if (pedOK(nx, ny)) { d.x = nx; d.y = ny; } else v = 0;
  } else if (moving) d.dir += pedAngle(o.dir - d.dir) * Math.min(1, dt * 3);
  var lx = (d.x - o.x) * S, ly = (d.y - o.y) * S, ld = Math.hypot(lx, ly);
  if (ld > 6) { var kx = o.x + lx / ld * 6 / S, ky = o.y + ly / ld * 6 / S; if (pedOK(kx, ky)) { d.x = kx; d.y = ky; } else { d.x = o.x; d.y = o.y; } } // the leash holds
  d.amp += ((v > 0.001 ? 1 : 0) - d.amp) * Math.min(1, dt * 6);
  d.ph += v / (1.1 * d.s) * Math.PI;
  var h = surface(d.x, d.y); if (h !== null) d.h += (h - d.h) * Math.min(1, dt * 8);
  d.hp += ((moving ? -0.05 : 0.5) - d.hp) * Math.min(1, dt * 2);
  d.hy = Math.sin(lifeT * 0.7 + d.seed) * (moving ? 0.15 : 0.5);
  d.wag = moving ? 0.35 : 0.8;
}

// ---- posing: bone matrices in the figure's own space, the figure placed by its instance matrix ----
var BM = [], DM = []; for (var bi = 0; bi < 13; bi++) { BM.push(new THREE.Matrix4()); if (bi < 7) DM.push(new THREE.Matrix4()); }
var PW = new THREE.Matrix4(), PT = new THREE.Matrix4(), MT = new THREE.Matrix4(), EU = new THREE.Euler(), VJ = new THREE.Vector3(), VK = new THREE.Vector3(),
  PV = new THREE.Vector3(), PQ = new THREE.Quaternion(), PS = new THREE.Vector3(), PY = new THREE.Vector3(0, 1, 0);
function jointMat(out, parent, j, x, y, z, order, k) { // turn about joint j (and scale by k), after the parent bone
  MT.makeRotationFromEuler(EU.set(x, y, z, order || 'XYZ'));
  if (k && k !== 1) MT.scale(VK.set(k, k, k));
  VJ.set(j[0], j[1], j[2]).applyMatrix4(MT);
  MT.setPosition(j[0] - VJ.x, j[1] - VJ.y, j[2] - VJ.z);
  return parent ? out.multiplyMatrices(parent, MT) : out.copy(MT);
}
function posePerson(i, p) {
  var A = p.amp, ph = p.ph, sn = Math.sin(ph), cs = Math.cos(ph), st = 1 - A, sd = p.sideW;
  function knee(f) { var c = Math.max(0, Math.cos(f + 0.6)); return A * (0.05 + c * c); }          // bends most early in the swing
  function ankle(f) { return A * (1.0 * Math.max(0, -Math.sin(f)) * Math.max(0, Math.cos(f)) - 0.18 * Math.pow(Math.max(0, Math.sin(f)), 4)); } // push off, heel strike
  var thL = -sn * 0.42 * A - st * (sd > 0 ? 0.07 : 0), thR = sn * 0.42 * A - st * (sd < 0 ? 0.07 : 0);  // standing: weight on one leg, the other knee soft
  var kL = knee(ph) + st * (sd > 0 ? 0.2 : 0.02), kR = knee(ph + Math.PI) + st * (sd < 0 ? 0.2 : 0.02);
  var aL = -(thL + kL) + ankle(ph), aR = -(thR + kR) + ankle(ph + Math.PI);
  var dy = Math.max(1.27 * Math.cos(thL) + 1.35 * Math.cos(thL + kL), 1.27 * Math.cos(thR) + 1.35 * Math.cos(thR + kR)) - 2.62; // the straighter leg is on the deck
  var pYaw = 0.1 * A * sn, pRoll = st * sd * 0.045, shiftX = 0.035 * A * cs + st * sd * 0.05;
  var sPitch = 0.035 * A + Math.sin(lifeT * 1.7 + p.seed) * 0.012 + (p.phone ? 0.07 : 0), sYaw = -0.17 * A * sn;
  var aLx = sn * 0.36 * A, aRx = -sn * 0.36 * A, aLz = -0.07, aRz = 0.07;
  var eL = -(0.12 + A * (0.18 + 0.35 * Math.max(0, -sn))), eR = -(0.12 + A * (0.18 + 0.35 * Math.max(0, sn)));
  if (p.carryL) { aLx *= 0.25; aLz = -0.2; eL = -0.06; }
  if (p.carryR) { aRx *= 0.3; aRz = 0.16; eR = -0.08; }
  if (p.dog) { aRx = -0.3 + aRx * 0.2; aRz = 0.1; eR = -0.55; }
  if (p.phone) { aRx = -0.42; aRz = 0.14; eR = -1.45; }
  var g = p.gestK, q = p.pointK;
  if (g > 0.01) { var wv = Math.sin(lifeT * 3.1 + p.seed) * 0.18; aRx += (-0.45 + wv - aRx) * g; aRz += (0.2 - aRz) * g; eR += (-1.25 + wv - eR) * g; }
  if (q > 0.01) { aRx += (-1.35 - aRx) * q; aRz += (0.1 - aRz) * q; eR += (-0.05 - eR) * q; }
  var hPitch = (p.phone ? 0.34 : 0.02) + (p.kid ? -0.06 : 0), hYaw = p.hy - sYaw - pYaw;
  PW.compose(PV.set(wx(p.x), p.h, wz(p.y)), PQ.setFromAxisAngle(PY, p.dir), PS.set(p.s * p.w, p.s, p.s * p.w));
  PW.multiply(PT.makeTranslation(shiftX, dy, 0));
  crowd.mesh.setMatrixAt(i, PW);
  jointMat(BM[B_P], null, PJ.P, 0, pYaw, pRoll);
  jointMat(BM[B_S], BM[B_P], PJ.S, sPitch, sYaw, -pRoll * 0.7);
  jointMat(BM[B_H], BM[B_S], PJ.H, hPitch, hYaw, 0, 'YXZ', p.kid ? 1.22 : 1);
  jointMat(BM[B_LT], BM[B_P], PJ.LT, thL, 0, -pRoll); jointMat(BM[B_LS], BM[B_LT], PJ.LS, kL, 0, 0); jointMat(BM[B_LF], BM[B_LS], PJ.LF, aL, 0, 0);
  jointMat(BM[B_RT], BM[B_P], PJ.RT, thR, 0, -pRoll); jointMat(BM[B_RS], BM[B_RT], PJ.RS, kR, 0, 0); jointMat(BM[B_RF], BM[B_RS], PJ.RF, aR, 0, 0);
  jointMat(BM[B_LU], BM[B_S], PJ.LU, aLx, 0, aLz, 'ZXY'); jointMat(BM[B_LA], BM[B_LU], PJ.LA, eL, 0, 0);
  jointMat(BM[B_RU], BM[B_S], PJ.RU, aRx, 0, aRz, 'ZXY'); jointMat(BM[B_RA], BM[B_RU], PJ.RA, eR, 0, 0);
  for (var b = 0; b < 13; b++) crowd.bone(i, b, BM[b]);
  if (p.dog) p.hand.set(0.72, 2.74, 0.06).applyMatrix4(BM[B_RA]).applyMatrix4(PW);
}
function poseDog(i, d) {
  var A = d.amp, sw = Math.sin(d.ph) * 0.55 * A;
  PW.compose(PV.set(wx(d.x), d.h - Math.abs(Math.cos(d.ph)) * 0.035 * A * d.s, wz(d.y)), PQ.setFromAxisAngle(PY, d.dir), PS.setScalar(d.s));
  dogCrowd.mesh.setMatrixAt(i, PW);
  jointMat(DM[0], null, DJ.body, 0.02 * A * Math.cos(d.ph * 2), 0, 0);
  jointMat(DM[1], DM[0], DJ.head, d.hp, d.hy, 0, 'YXZ');
  jointMat(DM[2], DM[0], DJ.FL, -sw, 0, 0); jointMat(DM[3], DM[0], DJ.FR, sw, 0, 0); // a trot: diagonal legs together
  jointMat(DM[4], DM[0], DJ.BL, sw, 0, 0); jointMat(DM[5], DM[0], DJ.BR, -sw, 0, 0);
  jointMat(DM[6], DM[0], DJ.tail, -0.35, Math.sin(lifeT * 11 + d.seed) * 0.5 * d.wag, 0, 'YXZ');
  for (var b = 0; b < 7; b++) dogCrowd.bone(i, b, DM[b]);
  d.collar.set(0, 1.84, 0.8).applyMatrix4(DM[1]).applyMatrix4(PW);
}

// ---------- audio ----------
var AU = { ctx: null, on: true, master: null, noise: null, clicks: [], splash: null, eng: null };
try { AU.on = localStorage.getItem('dwSound') !== 'off'; } catch (e) {}
function audioStart() {
  if (AU.ctx) { if (AU.on && AU.ctx.state === 'suspended') AU.ctx.resume(); return; }
  var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
  var ctx = AU.ctx = new AC();
  var comp = ctx.createDynamicsCompressor(); comp.threshold.value = -10; comp.ratio.value = 4; comp.connect(ctx.destination); // -10: headroom so the louder train isn't squashed back down
  AU.master = ctx.createGain(); AU.master.gain.value = AU.on ? 0.9 : 0; AU.master.connect(comp);
  var len = ctx.sampleRate * 2, nb = ctx.createBuffer(1, len, ctx.sampleRate), nd = nb.getChannelData(0);
  for (var i = 0; i < len; i++) nd[i] = Math.random() * 2 - 1;
  AU.noise = nb;
  // wheel-on-rail-joint clicks: a sharp metallic tick over a low thump
  for (var v = 0; v < 4; v++) {
    var cl = ctx.sampleRate * 0.12, cb = ctx.createBuffer(1, cl, ctx.sampleRate), cd = cb.getChannelData(0), last = 0, pitch = 70 + v * 9;
    for (var j = 0; j < cl; j++) { var t = j / ctx.sampleRate, n = Math.random() * 2 - 1, hp = n - last; last = n;
      cd[j] = Math.sin(6.283 * pitch * t) * Math.exp(-t * 38) * 0.9 + hp * Math.exp(-t * 90) * 0.55 + Math.sin(6.283 * (1900 + v * 260) * t) * Math.exp(-t * 70) * 0.12; }
    AU.clicks.push(cb);
  }
  // water lapping against the docks + a little breeze
  var lap = ctx.createBufferSource(); lap.buffer = nb; lap.loop = true;
  var lf = ctx.createBiquadFilter(); lf.type = 'lowpass'; lf.frequency.value = 420;
  var lg = ctx.createGain(); lg.gain.value = 0.05;
  var lfo = ctx.createOscillator(); lfo.frequency.value = 0.35; var lfoG = ctx.createGain(); lfoG.gain.value = 0.03; lfo.connect(lfoG); lfoG.connect(lg.gain); lfo.start();
  lap.connect(lf); lf.connect(lg); lg.connect(AU.master); lap.start();
  buildEngineSound();
}
function panner(ref, roll, dest) {
  var p = AU.ctx.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'inverse';
  p.refDistance = ref || 25; p.rolloffFactor = roll || 1.1; p.maxDistance = 20000; p.connect(dest || AU.master);
  return p;
}
function setPos(p, x, y, z) {
  if (p.positionX) { var t = AU.ctx.currentTime; p.positionX.setTargetAtTime(x, t, 0.03); p.positionY.setTargetAtTime(y, t, 0.03); p.positionZ.setTargetAtTime(z, t, 0.03); }
  else p.setPosition(x, y, z);
}
function buildEngineSound() { // diesel prime mover, turbo, rolling rumble and horn, all through 3D panners
  var ctx = AU.ctx, e = AU.eng = {};
  e.bus = ctx.createGain(); e.bus.gain.value = 1.5; e.bus.connect(AU.master);  // the whole train (engine, wheels, clicks, horn) 50% louder
  e.pan = panner(45, 1.0, e.bus); e.wheelPan = panner(35, 1.05, e.bus); e.clickPan = panner(30, 1.1, e.bus);
  e.air = ctx.createBiquadFilter(); e.air.type = 'lowpass'; e.air.frequency.value = 1200; e.air.connect(e.pan);  // distance muffles the highs
  e.gain = ctx.createGain(); e.gain.gain.value = 0; e.gain.connect(e.air);
  e.chug = ctx.createGain(); e.chug.gain.value = 0.55; e.chug.connect(e.gain);
  var lfo = ctx.createOscillator(); lfo.frequency.value = 7.5; var lfoG = ctx.createGain(); lfoG.gain.value = 0.3; lfo.connect(lfoG); lfoG.connect(e.chug.gain); lfo.start();
  e.oscs = [];
  [[46, 'sawtooth', 0.5], [92.5, 'square', 0.12], [138, 'sawtooth', 0.1], [23, 'sine', 0.55]].forEach(function (s) {
    var o = ctx.createOscillator(); o.type = s[1]; o.frequency.value = s[0]; var g = ctx.createGain(); g.gain.value = s[2];
    var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520; o.connect(lp); lp.connect(g); g.connect(e.chug); o.start(); e.oscs.push({ o: o, f: s[0] });
  });
  var rum = ctx.createBufferSource(); rum.buffer = AU.noise; rum.loop = true;
  var rb = ctx.createBiquadFilter(); rb.type = 'bandpass'; rb.frequency.value = 110; rb.Q.value = 0.8; var rg = ctx.createGain(); rg.gain.value = 0.9;
  rum.connect(rb); rb.connect(rg); rg.connect(e.chug); rum.start();
  var tur = ctx.createOscillator(); tur.frequency.value = 2150; var tg = ctx.createGain(); tg.gain.value = 0.012; tur.connect(tg); tg.connect(e.gain); tur.start(); e.oscs.push({ o: tur, f: 2150 });
  // steel wheels rolling: low roar plus a hollow boom while on the trestle
  e.wheelGain = ctx.createGain(); e.wheelGain.gain.value = 0; e.wheelGain.connect(e.wheelPan);
  var wn = ctx.createBufferSource(); wn.buffer = AU.noise; wn.loop = true; wn.playbackRate.value = 0.7;
  var wl = ctx.createBiquadFilter(); wl.type = 'lowpass'; wl.frequency.value = 340;
  e.boom = ctx.createBiquadFilter(); e.boom.type = 'peaking'; e.boom.frequency.value = 160; e.boom.Q.value = 1.2; e.boom.gain.value = 0;
  wn.connect(wl); wl.connect(e.boom); e.boom.connect(e.wheelGain); wn.start();
  var sq = ctx.createBufferSource(); sq.buffer = AU.noise; sq.loop = true; var sb = ctx.createBiquadFilter(); sb.type = 'bandpass'; sb.frequency.value = 3800; sb.Q.value = 9;
  var sg = ctx.createGain(); sg.gain.value = 0.05; sq.connect(sb); sb.connect(sg); sg.connect(e.wheelGain); sq.start();
  e.clickGain = ctx.createGain(); e.clickGain.gain.value = 1.4; e.clickGain.connect(e.clickPan);
  // horn: five-chime air horn, bent slightly by the Doppler factor
  e.hornGain = ctx.createGain(); e.hornGain.gain.value = 0;
  var hlp = ctx.createBiquadFilter(); hlp.type = 'lowpass'; hlp.frequency.value = 3200; e.hornGain.connect(hlp); hlp.connect(e.air);
  e.horn = [311.1, 370, 415.3, 493.9, 622.3].map(function (f) {
    var o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; var g = ctx.createGain(); g.gain.value = 0.11; o.connect(g); g.connect(e.hornGain); o.start(); return { o: o, f: f };
  });
}
function hornPattern() { // grade-crossing signal: long, long, short, long
  if (!AU.ctx || !AU.eng) return;
  var g = AU.eng.hornGain.gain, t = AU.ctx.currentTime + 0.05, seq = [1.5, 1.5, 0.6, 2.6];
  g.cancelScheduledValues(t); g.setValueAtTime(0, t);
  seq.forEach(function (d) { g.setTargetAtTime(1, t, 0.03); g.setTargetAtTime(0, t + d, 0.06); t += d + 0.45; });
}
function playClick(x, y, z, vol) {
  var e = AU.eng, s = AU.ctx.createBufferSource(); s.buffer = AU.clicks[Math.floor(Math.random() * AU.clicks.length)];
  s.playbackRate.value = 0.9 + Math.random() * 0.2;
  var g = AU.ctx.createGain(); g.gain.value = vol; s.connect(g); g.connect(e.clickGain);
  setPos(e.clickPan, x, y, z); s.start();
}
function oneShot(x, y, z, build, ref) { // a short positioned sound; build(ctx, dest, t0) wires up its own nodes
  if (!AU.ctx || AU.ctx.state !== 'running') return;
  var p = panner(ref || 20, 1.15);
  if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else p.setPosition(x, y, z);
  var end = build(AU.ctx, p, AU.ctx.currentTime + 0.02);
  setTimeout(function () { try { p.disconnect(); } catch (e) {} }, (end + 0.5) * 1000);
}
function gullCall(x, y, z) { // herring-gull style: a long "kee-ow" or a laughing "ha-ha-ha" run
  oneShot(x, y, z, function (ctx, dest, t0) {
    var laugh = Math.random() < 0.45, notes = laugh ? 4 + Math.floor(Math.random() * 6) : 1 + Math.floor(Math.random() * 2), t = t0, base = 0.85 + Math.random() * 0.35;
    for (var i = 0; i < notes; i++) {
      var dur = laugh ? 0.11 + Math.random() * 0.04 : 0.38 + Math.random() * 0.2;
      var o = ctx.createOscillator(); o.type = 'sawtooth';
      var f0 = (laugh ? 1550 - i * 40 : 1250) * base, fp = (laugh ? 1850 - i * 45 : 2050) * base, f1 = (laugh ? 1250 : 1000) * base;
      o.frequency.setValueAtTime(f0, t); o.frequency.linearRampToValueAtTime(fp, t + dur * 0.18); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
      var vib = ctx.createOscillator(); vib.frequency.value = 26 + Math.random() * 10; var vg = ctx.createGain(); vg.gain.value = 40; vib.connect(vg); vg.connect(o.frequency);
      var b1 = ctx.createBiquadFilter(); b1.type = 'bandpass'; b1.frequency.value = 1900 * base; b1.Q.value = 2.2;
      var b2 = ctx.createBiquadFilter(); b2.type = 'bandpass'; b2.frequency.value = 3300 * base; b2.Q.value = 3;
      var g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.5, t + 0.02); g.gain.setValueAtTime(0.42, t + dur * 0.6); g.gain.linearRampToValueAtTime(0, t + dur);
      o.connect(b1); o.connect(b2); b1.connect(g); b2.connect(g); g.connect(dest);
      o.start(t); vib.start(t); o.stop(t + dur + 0.02); vib.stop(t + dur + 0.02);
      t += dur + (laugh ? 0.06 + Math.random() * 0.05 : 0.18 + Math.random() * 0.2);
    }
    return t - t0;
  }, 30);
}
function splashSound(x, y, z, big) {
  oneShot(x, y, z, function (ctx, dest, t0) {
    var s = ctx.createBufferSource(); s.buffer = AU.noise; s.playbackRate.value = 1.3;
    var bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = big ? 1100 : 1800; bp.Q.value = 0.7;
    var g = ctx.createGain(), L = big ? 0.32 : 0.16; g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(big ? 0.9 : 0.45, t0 + 0.008); g.gain.exponentialRampToValueAtTime(0.001, t0 + L);
    s.connect(bp); bp.connect(g); g.connect(dest); s.start(t0, Math.random()); s.stop(t0 + L + 0.05);
    var o = ctx.createOscillator(); o.frequency.setValueAtTime(big ? 520 : 760, t0); o.frequency.exponentialRampToValueAtTime(110, t0 + 0.07);
    var og = ctx.createGain(); og.gain.setValueAtTime(big ? 0.5 : 0.25, t0); og.gain.exponentialRampToValueAtTime(0.001, t0 + 0.09);
    o.connect(og); og.connect(dest); o.start(t0); o.stop(t0 + 0.1);
    return L;
  }, 12);
}
function listener() {
  if (!AU.ctx) return;
  var L = AU.ctx.listener, p = camera.position, f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), t = AU.ctx.currentTime;
  if (L.positionX) {
    L.positionX.setTargetAtTime(p.x, t, 0.02); L.positionY.setTargetAtTime(p.y, t, 0.02); L.positionZ.setTargetAtTime(p.z, t, 0.02);
    L.forwardX.setTargetAtTime(f.x, t, 0.02); L.forwardY.setTargetAtTime(f.y, t, 0.02); L.forwardZ.setTargetAtTime(f.z, t, 0.02);
    L.upX.value = 0; L.upY.value = 1; L.upZ.value = 0;
  } else { L.setPosition(p.x, p.y, p.z); L.setOrientation(f.x, f.y, f.z, 0, 1, 0); }
}

// ---------- per-frame life ----------
var gullTimer = 2, fishTimer = 4;
function life(dt) {
  lifeT += dt;
  listener();
  var cam = camera.position, au = AU.ctx && AU.ctx.state === 'running';
  // ---- train ----
  if (train) {
    var T = train;
    if (!T.active && lifeT > T.next) {
      T.active = true; T.n = 10 + Math.floor(Math.random() * 6); T.y = T.first === undefined ? -1500 : -2600; T.first = false; T.horns = [-1250, -560, -170]; T.axlesPrev = null;
      T.cars.forEach(function (c, i) { c.visible = i < T.n; }); T.loco.visible = true;
    }
    if (T.active) {
      var dy = T.speed / RAIL_K * dt; T.y += dy;
      var place = function (obj, yc, half) {
        var yf = yc + half / RAIL_K / S, yb = yc - half / RAIL_K / S, hf = railH(yf), hb = railH(yb);
        obj.position.set(wx(railX(yc)), (hf + hb) / 2 + 0.55, wz(yc));
        obj.rotation.set(0, Math.atan2(-1, RAIL_M), Math.atan2(hf - hb, half * 2));
      };
      var locoLen = 61, carLen = 43, yL = T.y - locoLen / 2 / S / RAIL_K;
      place(T.loco, yL, 19);
      var axles = [-23.6, -19, -14.4, 14.4, 19, 23.6].map(function (a) { return yL + a / S / RAIL_K; });
      var tailY = yL;
      for (var i = 0; i < T.n; i++) {
        var yc = T.y - (locoLen + 1 + carLen / 2 + i * (carLen + 1)) / S / RAIL_K;
        place(T.cars[i], yc, 15); tailY = yc - carLen / 2 / S / RAIL_K;
        [-17.8, -12.2, 12.2, 17.8].forEach(function (a) { axles.push(yc + a / S / RAIL_K); });
      }
      if (T.horns.length && T.y > T.horns[0]) { T.horns.shift(); hornPattern(); }
      if (tailY > 3700) { T.active = false; T.loco.visible = false; T.cars.forEach(function (c) { c.visible = false; }); T.next = lifeT + 70 + Math.random() * 90; }
      if (au && AU.eng) {
        var e = AU.eng, lx = T.loco.position.x, ly = T.loco.position.y + 12, lz = T.loco.position.z;
        var d = Math.hypot(lx - cam.x, ly - cam.y, lz - cam.z);
        setPos(e.pan, lx, ly, lz);
        e.gain.gain.setTargetAtTime(1.1, AU.ctx.currentTime, 0.4);
        e.air.frequency.setTargetAtTime(Math.max(250, 6000 * 60 / (60 + d)), AU.ctx.currentTime, 0.2);
        // Doppler: pitch up while approaching, down after it passes
        var vel = T.speed, dirx = RAIL_M / RAIL_K * vel, dirz = 1 / RAIL_K * vel;
        var vr = ((lx - cam.x) * dirx + (lz - cam.z) * dirz) / Math.max(1, d), dop = C_SOUND / (C_SOUND + vr);
        e.oscs.forEach(function (o) { o.o.frequency.setTargetAtTime(o.f * dop, AU.ctx.currentTime, 0.1); });
        e.horn.forEach(function (o) { o.o.frequency.setTargetAtTime(o.f * dop, AU.ctx.currentTime, 0.1); });
        // where the train is closest to you: wheel roar and rail-joint clicks come from there
        var pw = cam.x / S + CX, pz = cam.z / S + CY;
        var yProj = (pz + RAIL_M * (pw - RAIL_A + RAIL_M * 90)) / (1 + RAIL_M * RAIL_M);
        var yNear = Math.max(tailY, Math.min(T.y, yProj)), hN = railH(yNear);
        setPos(e.wheelPan, wx(railX(yNear)), hN + 2, wz(yNear));
        e.wheelGain.gain.setTargetAtTime(0.9, AU.ctx.currentTime, 0.3);
        e.boom.gain.setTargetAtTime(yNear > 170 ? 9 : 0, AU.ctx.currentTime, 0.3);
        if (T.axlesPrev && T.axlesPrev.length === axles.length) {
          var jx = wx(railX(yProj)), jh = railH(yProj) + 1, jz = wz(yProj), nClicks = 0;
          for (var k = 0; k < axles.length && nClicks < 6; k++) if (T.axlesPrev[k] < yProj && axles[k] >= yProj) { playClick(jx, jh, jz, 0.7 + Math.random() * 0.3); nClicks++; }
        }
      }
      T.axlesPrev = axles;
    } else if (au && AU.eng) { AU.eng.gain.gain.setTargetAtTime(0, AU.ctx.currentTime, 0.5); AU.eng.wheelGain.gain.setTargetAtTime(0, AU.ctx.currentTime, 0.5); }
  }
  // ---- gulls ----
  gulls.forEach(function (g, i) {
    var u = g.userData, far = Math.hypot((u.cx - player.x) * S, (u.cy - player.y) * S);
    if (far > 450) { u.cx += (player.x - u.cx) * dt * 0.05; u.cy += (player.y - u.cy) * dt * 0.05; }
    u.a += u.w * dt; u.ph += dt;
    var alt = u.alt + Math.sin(u.ph * 0.3 + i) * 10, gx = u.cx + Math.cos(u.a) * u.r, gy = u.cy + Math.sin(u.a) * u.r;
    var pos = new THREE.Vector3(wx(gx), alt, wz(gy)), vel = pos.clone().sub(u.prev);
    g.position.copy(pos);
    if (vel.lengthSq() > 1e-6) { g.rotation.order = 'YXZ'; g.rotation.y = Math.atan2(-vel.z, vel.x); g.rotation.x = (u.w > 0 ? -1 : 1) * 0.35; }
    u.prev.copy(pos);
    var flap = Math.sin(u.ph * 1.3 + i) > -0.2 ? Math.sin(u.ph * 9) * 0.55 : 0.08;                 // flap, then glide
    g.userData.w1.rotation.x = -flap; g.userData['w-1'].rotation.x = flap;
  });
  gullTimer -= dt;
  if (gullTimer <= 0) {
    gullTimer = 1.5 + Math.random() * 5.5;
    var gg = gulls[Math.floor(Math.random() * gulls.length)];
    if (gg && au) gullCall(gg.position.x, gg.position.y, gg.position.z);
  }
  // ---- mullet ----
  fishTimer -= dt;
  if (fishTimer <= 0) { fishTimer = 2.5 + Math.random() * 6.5; spawnMullet(); }
  fishes.forEach(function (f) {
    if (!f.busy) return;
    f.t += dt;
    var J = f.jumps[f.k];
    if (!J) { f.busy = false; f.mesh.visible = false; return; }
    var tt = (f.t - J.t0) / J.dur;
    if (tt < 0) { f.mesh.visible = false; return; }
    if (!J.out) { J.out = true; splash(J.x0, J.z0, false); }
    if (tt >= 1) { splash(J.x1, J.z1, true); f.k++; f.mesh.visible = false; return; }
    var x = J.x0 + (J.x1 - J.x0) * tt, z = J.z0 + (J.z1 - J.z0) * tt, h = 4 * J.h * tt * (1 - tt) - 0.1;
    f.mesh.visible = true; f.mesh.position.set(x, h, z);
    f.mesh.rotation.set(0, J.yaw, Math.atan(4 * J.h * (1 - 2 * tt) / (Math.hypot(J.x1 - J.x0, J.z1 - J.z0) || 1)) + Math.sin(f.t * 30) * 0.08);
  });
  // ---- splash rings and droplets ----
  rings.forEach(function (r) {
    if (r.t > 1.6) { r.mesh.visible = false; return; }
    r.t += dt; var s = r.size * (0.3 + r.t * 1.6);
    r.mesh.scale.set(s, s, s); r.mesh.material.opacity = Math.max(0, 0.7 * (1 - r.t / 1.6));
  });
  if (drops) {
    var m4 = new THREE.Matrix4(), any = false;
    drops.userData.list.forEach(function (d, i) {
      if (d.t > 1) return;
      d.t += dt; d.v.y -= 32 * dt; d.p.addScaledVector(d.v, dt); any = true;
      drops.setMatrixAt(i, d.p.y < 0 || d.t > 1 ? m4.makeScale(0, 0, 0) : m4.makeTranslation(d.p.x, d.p.y, d.p.z));
      if (d.p.y < 0) d.t = 9;
    });
    if (any) drops.instanceMatrix.needsUpdate = true;
  }
}
function spawnMullet() {
  var f = fishes.find(function (q) { return !q.busy; }); if (!f) return;
  for (var tries = 0; tries < 25; tries++) {
    var a = Math.random() * 6.283, dist = (25 + Math.random() * 230) / S, x = player.x + Math.cos(a) * dist, y = player.y + Math.sin(a) * dist;
    if (surface(x, y) !== null || inPoly(x, y, land)) continue;
    if (walk.some(function (p) { return polyDist(x, y, p) < 4; })) continue;
    if (occupied.some(function (p) { return polyDist(x, y, p) < 3; })) continue;
    var yaw = Math.random() * 6.283, n = Math.random() < 0.45 ? 1 : (Math.random() < 0.6 ? 2 : 3), t0 = 0, X = wx(x), Z = wz(y), jumps = [];
    for (var j = 0; j < n; j++) {
      var len = 2.5 + Math.random() * 2, dur = 0.42 + Math.random() * 0.2, X1 = X + Math.cos(yaw) * len, Z1 = Z - Math.sin(yaw) * len;
      jumps.push({ t0: t0, dur: dur, x0: X, z0: Z, x1: X1, z1: Z1, h: 1.2 + Math.random() * 1.6, yaw: yaw });
      t0 += dur + 0.35 + Math.random() * 0.5; X = X1 + Math.cos(yaw) * 1.5; Z = Z1 - Math.sin(yaw) * 1.5;
    }
    f.busy = true; f.t = 0; f.k = 0; f.jumps = jumps;
    return;
  }
}
function splash(x, z, big) {
  var r = rings.find(function (q) { return q.t > 1.6; }) || rings[0];
  r.t = 0; r.size = big ? 1.6 : 1; r.mesh.position.set(x, 0.15, z); r.mesh.visible = true;
  var n = big ? 14 : 7;
  drops.userData.list.filter(function (d) { return d.t > 1; }).slice(0, n).forEach(function (d) {
    d.t = 0; d.p.set(x, 0.1, z); var a = Math.random() * 6.283, s = 2 + Math.random() * 4; d.v.set(Math.cos(a) * s, 6 + Math.random() * (big ? 9 : 5), Math.sin(a) * s);
  });
  splashSound(x, 0.5, z, big);
}

function moveInput() { // stick / keys -> fx (right), fy (forward), each -1..1
  var fx = 0, fy = 0;
  if (keys.w || keys.arrowup) fy += 1;
  if (keys.s || keys.arrowdown) fy -= 1;
  if (keys.a) fx -= 1;
  if (keys.d) fx += 1;
  fx += moveVec.x; fy += moveVec.y;
  var mag = Math.hypot(fx, fy);
  if (mag > 1) { fx /= mag; fy /= mag; }
  return [fx, fy];
}
function walkUpdate(dt) {
  if (keys.arrowleft || keys.q) player.yaw += 1.8 * dt;
  if (keys.arrowright || keys.e) player.yaw -= 1.8 * dt;
  var mv = moveInput(), fx = mv[0], fy = mv[1];
  var speed = (keys.shift || Math.hypot(moveVec.x, moveVec.y) > 0.95 ? JOG : WALK) / S * dt;
  // yaw 0 looks north (-y); positive yaw turns left
  var sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  var dx = (-sy * fy + cy * fx) * speed, dy = (-cy * fy - sy * fx) * speed;
  if (dx || dy) {
    if (surface(player.x + dx, player.y + dy) !== null) { player.x += dx; player.y += dy; }
    else if (surface(player.x + dx, player.y) !== null) player.x += dx;   // slide along edges
    else if (surface(player.x, player.y + dy) !== null) player.y += dy;
  }
  var target = (surface(player.x, player.y) || DOCK_H) + EYE;
  player.h += (target - player.h) * Math.min(1, dt * 10);
  return dx || dy ? Math.sin(performance.now() / 160) * 0.06 : 0; // a little head bob while walking
}
function flyUpdate(dt) { // free flight: go where you look, climb and dive, with a little momentum
  if (keys.arrowleft) player.yaw += 1.6 * dt;
  if (keys.arrowright) player.yaw -= 1.6 * dt;
  var mv = moveInput(), fx = mv[0], fy = mv[1], fu = flyUD;
  if (keys[' '] || keys.e || keys.pageup) fu += 1;
  if (keys.c || keys.q || keys.z || keys.pagedown) fu -= 1;
  fu = Math.max(-1, Math.min(1, fu));
  var sy = Math.sin(player.yaw), cy = Math.cos(player.yaw), sp = Math.sin(player.pitch), cp = Math.cos(player.pitch);
  // speed grows with height, so skimming the docks is gentle and crossing town from up high is quick
  var base = (16 + Math.max(0, player.h) * 0.5) * player.speedMul * (keys.shift ? 3 : 1);
  var want = new THREE.Vector3(-sy * cp * fy + cy * fx, sp * fy + fu, -cy * cp * fy - sy * fx);
  if (want.lengthSq() > 1) want.normalize();
  want.multiplyScalar(base);
  if (player.lift !== null) { // taking off: keep rising to the lift height unless you steer up or down yourself
    if (fu || Math.abs(sp * fy) > 0.3) player.lift = null;
    else { want.y += Math.max(-40, Math.min(40, (player.lift - player.h) * 1.8)); if (Math.abs(player.lift - player.h) < 1.5) player.lift = null; }
  }
  player.vel.lerp(want, 1 - Math.exp(-dt * 3.5));
  var nx = player.x + player.vel.x * dt / S, ny = player.y + player.vel.z * dt / S, nh = player.h + player.vel.y * dt;
  nx = Math.max(FLY_BOUNDS[0], Math.min(FLY_BOUNDS[2], nx)); ny = Math.max(FLY_BOUNDS[1], Math.min(FLY_BOUNDS[3], ny));
  nh = Math.min(FLY_MAX, nh);
  // can't pass through walls: a step up of a few feet (onto a dock or the riverwalk) is fine, a building isn't
  var ok = function (x, y) { var g = groundAt(x, y); return g + FLY_MIN <= nh + (g <= LAND_H + 0.01 ? 6 : 0.5); };
  if (ok(nx, ny)) { player.x = nx; player.y = ny; }
  else if (ok(nx, player.y)) { player.x = nx; player.vel.z = 0; }
  else if (ok(player.x, ny)) { player.y = ny; player.vel.x = 0; }
  else { player.vel.x = player.vel.z = 0; }
  var floor = groundAt(player.x, player.y) + FLY_MIN;
  if (nh < floor) { nh = floor; if (player.vel.y < 0) player.vel.y = 0; }
  player.h = nh;
  return 0;
}
function landingUpdate(dt) { // the glide down to the dock or riverwalk after Land
  var L = player.landing; L.t += dt;
  var k = Math.min(1, L.t / L.dur), e = k * k * (3 - 2 * k);
  player.x = L.x0 + (L.x1 - L.x0) * e; player.y = L.y0 + (L.y1 - L.y0) * e;
  player.h = L.h0 + (L.h1 - L.h0) * (1 - Math.pow(1 - k, 2.2));
  player.h = Math.max(player.h, groundAt(player.x, player.y) + FLY_MIN);
  player.pitch = L.p0 + (-0.05 - L.p0) * e;
  if (k >= 1) { player.landing = null; player.fly = false; player.vel.set(0, 0, 0); player.h = L.h1; paintFly(); }
  return 0;
}
var shadowHalf = 0;
function update(dt) {
  var bob = player.landing ? landingUpdate(dt) : player.fly ? flyUpdate(dt) : walkUpdate(dt);
  camera.position.set(wx(player.x), player.h + bob, wz(player.y));
  camera.rotation.set(player.pitch, player.yaw, 0);

  // The sun's shadows cover more ground the higher you fly, centered a little ahead of where you're looking.
  // The shadow box is snapped to whole shadow-map texels so edges don't shimmer as you move.
  var alt = Math.max(0, player.h - LAND_H);
  var half = Math.min(1600, Math.max(170, alt * 2.6 + 120));
  half = Math.round(Math.pow(1.12, Math.round(Math.log(half) / Math.log(1.12))));
  var sc = sun.shadow.camera;
  if (half !== shadowHalf) {
    shadowHalf = half; sc.left = sc.bottom = -half; sc.right = sc.top = half; sc.far = half * 2 + 1600; sc.updateProjectionMatrix();
    sun.shadow.normalBias = 0.4 * half / 170;
  }
  var ahead = half * (player.fly ? 0.55 : 0.45), texel = 2 * half / sun.shadow.mapSize.x;
  var scx = Math.round((camera.position.x - Math.sin(player.yaw) * ahead) / texel) * texel;
  var scz = Math.round((camera.position.z - Math.cos(player.yaw) * ahead) / texel) * texel;
  var sd = half + 800;
  sun.position.set(scx + sunDir.x * sd, sunDir.y * sd, scz + sunDir.z * sd);
  sun.target.position.set(scx, 0, scz);
  // haze recedes as you climb, so the whole river shows from up high
  scene.fog.near = 1200 + alt * 3; scene.fog.far = 5200 + alt * 5.5;
  if (skyDome) skyDome.position.set(camera.position.x, 0, camera.position.z); // the sky stays at infinity as you move
  water.material.uniforms.time.value += dt * 0.6;
  if (marker.visible) { marker.children[1].position.y = 9 + Math.sin(performance.now() / 300) * 0.8; marker.rotation.y += dt; }

  if (frame++ % 10 === 0) {
    var cx = camera.position.x, cy2 = camera.position.y, cz = camera.position.z, lim = 140 * 140;
    labels.forEach(function (sp) { var ddx = sp.position.x - cx, ddy = sp.position.y - cy2, ddz = sp.position.z - cz; sp.visible = ddx * ddx + ddy * ddy + ddz * ddz < lim; });
    var where;
    if (player.fly || player.landing) {
      var near = nearestSlip(player.x, player.y, 70);
      where = (player.landing ? 'Landing' : 'Flying') + ' · ' + Math.round(player.h) + ' ft up' + (near ? ' · over ' + near.dock + ' Dock' : '');
    } else where = currentDock(player.x, player.y);
    if (where !== lastWhere) { $('dwWhere').textContent = where || ' '; $('dwWhere').hidden = !where; lastWhere = where; }
    var mi = $('dwMini'), r = mi.getBoundingClientRect(), wr = wrap.getBoundingClientRect(), dot = $('dwDot');
    var px = Math.max(40, Math.min(1960, player.x)), py = Math.max(90, Math.min(1500, player.y));
    dot.style.left = (r.left - wr.left + (px - 40) / 1920 * r.width) + 'px';
    dot.style.top = (r.top - wr.top + (py - 90) / 1410 * r.height) + 'px';
    dot.style.setProperty('--yaw', (-player.yaw * 180 / Math.PI) + 'deg');
  }
  life(dt);
  people(dt);
}
function resize() {
  var w = wrap.clientWidth, h = wrap.clientHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); }
}
// Silence the sound the moment the page is left or hidden. The loop below can't do it:
// browsers stop running it for hidden pages, and some keep a left page's audio going
// (back/forward cache). Coming back resumes it from the loop as usual.
function audioPause() {
  if (AU.master && AU.ctx) AU.master.gain.setValueAtTime(0, AU.ctx.currentTime);
  if (AU.ctx && AU.ctx.state === 'running') AU.ctx.suspend();
}
addEventListener('pagehide', audioPause);
document.addEventListener('visibilitychange', function () {
  if (document.hidden) audioPause();
  else if (AU.master && AU.ctx) AU.master.gain.setTargetAtTime(AU.on ? 0.9 : 0, AU.ctx.currentTime, 0.2);
});
addEventListener('pageshow', function (e) {
  if (e.persisted && AU.master && AU.ctx) AU.master.gain.setTargetAtTime(AU.on ? 0.9 : 0, AU.ctx.currentTime, 0.2);
});

// Adaptive resolution: if frames come slowly, draw at a slightly lower resolution (and back up when there's room),
// so it stays smooth on any computer or phone. Judged over ~1.5 s windows; long gaps (a hidden tab) don't count.
var ar = { base: 1, scale: 1, t: 0, n: 0 };
function adaptResolution(dt) {
  if (dt > 0.25) return;
  ar.t += dt; ar.n++;
  if (ar.t < 1.5) return;
  var avg = ar.t / ar.n, old = ar.scale; ar.t = ar.n = 0;
  if (avg > 1 / 30 && ar.scale > 0.55) ar.scale = Math.max(0.55, ar.scale * 0.85);
  else if (avg < 1 / 50 && ar.scale < 1) ar.scale = Math.min(1, ar.scale * 1.12);
  if (ar.scale !== old) { renderer.setPixelRatio(ar.base * ar.scale); resize(); }
}
function loop() {
  requestAnimationFrame(loop);
  var r = wrap.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight || document.hidden) { clock.getDelta(); if (AU.ctx && AU.ctx.state === 'running') AU.ctx.suspend(); return; }
  if (AU.ctx && AU.on && AU.ctx.state === 'suspended' && userTouched) AU.ctx.resume();
  var dt = clock.getDelta();
  adaptResolution(dt);
  update(Math.min(dt, 0.1));
  if (composer) composer.render(); else renderer.render(scene, camera);
}

function start() {
  try { setup(); } catch (err) {
    $('dwWhere').textContent = 'Your browser can’t show 3D graphics (WebGL is off or unsupported).';
    return;
  }
  var svg = fetch('images/marina-slip-map.svg').then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); });
  Promise.all([svg, preloadPhotos()]).then(function (got) {
    build(got[0]);
    buildLife();
    bindInput();
    resize(); addEventListener('resize', resize); document.addEventListener('fullscreenchange', resize);
    // start on the riverwalk at the head of C Dock, looking down the dock
    var c = gangways.reduce(function (b, g) { return !b || Math.abs(g.x - 890) < Math.abs(b.x - 890) ? g : b; }, null);
    player.x = c ? c.x : 890; player.y = c ? c.ys - 12 : 490; player.yaw = Math.PI; player.h = LAND_H + EYE;
    buildPeople(); // after the start spot is known, so nobody starts in your face
    var want = new URLSearchParams(location.search).get('slip');
    if (want) goToSlip(want);
    $('dwWhere').textContent = '';
    paintFly();
    loop();
    window.dockWalk = { peds: function () { return peds; }, dogs: function () { return dogs; }, crowd: function () { return crowd; }, train: function () { return train; }, AU: AU, gulls: gulls, fishes: fishes, spawnMullet: spawnMullet, player: player, goToSlip: goToSlip, surface: surface, slips: slips, renderer: renderer, scene: scene, camera: camera, update: update, setFly: setFly, groundAt: groundAt };
  }).catch(function () { $('dwWhere').textContent = 'Couldn’t load the marina map. Please refresh to try again.'; });
}
start();
