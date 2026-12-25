// The marina's "Lighthouse" power pedestal, modelled from the maker's photos and drawing: 44 in tall on a 13.67 x 13.75 in
// base with bolts 11.75 in apart. The widths and heights in between were measured off the front photo.
// Everything here is in inches: x across, y up, z toward the slip. Loaded by capture.js.
// An outlet door (two outlets each) faces each way along the dock; the hose hooks and water taps face the slip and the dock.
export function lighthouse(T, put) {
  const WHITE = '#eceeea', STEEL = '#c4c6c8', G = {}, L = {}, IN = 1 / 12;
  let way = 0; // which way the part being made is turned
  const add = (g, mat, color) => { g.rotateY(way); g.scale(IN, IN, IN); put(G, g, mat, color); };
  const moved = (g, x, y, z) => (g.translate(x, y, z), g);
  const box = (w, h, d, x, y, z) => moved(new T.BoxGeometry(w, h, d), x, y, z);

  // a molded shell: square rings with cut corners, stacked up; every edge is softened a little, as in molded plastic
  const ring = ([y, w, d, c]) => {
    const P = [[w - c, d], [w, d - c], [w, -d + c], [w - c, -d], [-w + c, -d], [-w, -d + c], [-w, d - c], [-w + c, d]], out = [];
    P.forEach((p, i) => [P[(i + 7) % 8], P[(i + 1) % 8]].forEach(q => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]), k = Math.min(0.16, l * 0.3) / l; out.push([p[0] + (q[0] - p[0]) * k, y, p[1] + (q[1] - p[1]) * k]); }));
    return out;
  };
  const shell = (secs, capLow, capTop) => {
    const S = [];
    secs.forEach((s, i) => {
      if (!i || i === secs.length - 1) return S.push(s);
      [secs[i - 1], secs[i + 1]].forEach(q => { const l = Math.hypot(q[0] - s[0], q[1] - s[1]), k = Math.min(0.14, l * 0.3) / l; S.push(s.map((v, j) => v + (q[j] - v) * k)); });
    });
    const R = S.map(ring), n = 16, pos = [], idx = [];
    R.forEach(r => r.forEach(p => pos.push(...p)));
    for (let i = 0; i + 1 < R.length; i++) for (let j = 0; j < n; j++) { const a = i * n + j, b = i * n + (j + 1) % n, c = a + n, d = b + n; idx.push(a, b, c, b, d, c); }
    [[capLow, 0, 1], [capTop, R.length - 1, -1]].forEach(([on, r, s]) => { if (!on) return; const o = pos.length / 3; R[r].forEach(p => pos.push(...p)); for (let j = 1; j + 1 < n; j++) idx.push(o, ...(s < 0 ? [o + j, o + j + 1] : [o + j + 1, o + j])); });
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
  };
  const slab = (pts, thick) => { const s = new T.Shape(); pts.forEach((p, i) => i ? s.lineTo(...p) : s.moveTo(...p)); s.closePath(); const b = 0.1, g = new T.ExtrudeGeometry(s, { depth: thick - 2 * b, bevelEnabled: true, bevelSize: b, bevelOffset: -b, bevelThickness: b, bevelSegments: 2 }); g.translate(0, 0, b - thick / 2); return g; };
  const rod = (r, len, axis, n = 16) => { const g = new T.CylinderGeometry(r, r, len, n); if (axis === 'x') g.rotateZ(Math.PI / 2); if (axis === 'z') g.rotateX(Math.PI / 2); return g; };

  // foot, lower body, seam band, tapered body, neck, and the head up to the light
  add(shell([[0, 6.835, 6.875, 1.0], [0.75, 6.835, 6.875, 1.0], [0.95, 6.2, 6.24, 1.7], [8.5, 5.04, 5.06, 1.65], [8.65, 5.32, 5.34, 1.7], [9.95, 5.18, 5.2, 1.7], [10.1, 4.78, 4.8, 1.6],
    [18.1, 3.85, 3.87, 1.35], [19.3, 2.95, 2.95, 1.0], [24.2, 2.95, 2.95, 1.0], [25.9, 4.85, 4.85, 1.45], [37.45, 5.2, 5.2, 1.5]], true, true), 'Pedestal', WHITE);
  // roof and its little cap
  add(shell([[39.2, 6.835, 6.835, 1.7], [39.5, 6.835, 6.835, 1.7], [41.9, 1.85, 1.85, 0.6], [43.45, 1.72, 1.72, 0.6], [44, 1.15, 1.15, 0.4]], true, true), 'Pedestal', WHITE);
  // the amber light, wider at the top
  const lens = shell([[37.4, 5.12, 5.12, 1.5], [39.25, 6.55, 6.55, 1.65]]); lens.scale(IN, IN, IN); put(L, lens, 'DockLight', '#ffffff');

  // bolted feet
  [-1, 1].forEach(a => [-1, 1].forEach(b => { add(moved(new T.CylinderGeometry(0.72, 0.85, 1.25, 8), a * 5.65, 0.63, b * 5.65), 'Pedestal', WHITE); add(moved(new T.CylinderGeometry(0.34, 0.34, 0.3, 6), a * 5.65, 1.38, b * 5.65), 'Aluminum', STEEL); }));

  // screwed-on cover plates low on all four sides, and the screws in the seam band above them
  const lean = Math.atan2(6.2 - 5.04, 8.5 - 0.95);
  for (let k = 0; k < 4; k++) {
    const place = g => { g.rotateX(-lean); g.translate(0, 4.85, 5.62); g.rotateY(k * Math.PI / 2); return g; };
    add(place(box(5.5, 6.7, 0.2, 0, 0, 0)), 'Pedestal', '#e4e6e2');
    [-1, 1].forEach(a => [-1, 1].forEach(b => add(place(moved(rod(0.17, 0.1, 'z', 12), a * 2.4, b * 2.95, 0.13)), 'Aluminum', STEEL)));
    [-1, 1].forEach(a => { const s = moved(rod(0.17, 0.1, 'z', 12), a * 2, 9.3, 5.28); s.rotateY(k * Math.PI / 2); add(s, 'Aluminum', STEEL); });
  }

  // outlet doors, on two opposite sides: each slopes out from its hinge, with two cord openings and a latch underneath
  for (way of [Math.PI / 2, -Math.PI / 2]) {
    const door = slab([[-4.6, 25.2], [-6.62, 27.15], [-6.87, 27.65], [-5.42, 33.3], [-4.6, 33.3]], 9.3); door.rotateY(Math.PI / 2); add(door, 'Pedestal', WHITE);
    add(box(9.9, 0.32, 0.5, 0, 34.0, 5.25), 'Pedestal', WHITE);
    add(moved(rod(0.15, 8.7, 'x'), 0, 33.6, 5.48), 'Aluminum', STEEL); [-1, 1].forEach(s => add(box(0.3, 0.7, 0.55, s * 4.4, 33.6, 5.35), 'Aluminum', STEEL));
    add(box(1.5, 0.72, 0.06, 0, 35.2, 5.15), 'Pedestal', '#d3d6d3');
    const under = (g, x, s) => { g.rotateX(Math.atan2(2.02, 1.95)); g.translate(x, 26.18 - s * 0.7, 5.62 + s * 0.72); return g; };
    [-1, 1].forEach(s => { const o = new T.Shape(); o.moveTo(-1.35, -0.95); o.lineTo(1.35, -0.95); o.lineTo(1.35, 0.3); o.absarc(0.7, 0.3, 0.65, 0, Math.PI / 2); o.absarc(-0.7, 0.3, 0.65, Math.PI / 2, Math.PI); o.closePath(); add(under(new T.ShapeGeometry(o), s * 2.15, 0.06), 'Rubber', '#0c0d0e'); });
    add(under(box(0.75, 1.5, 0.4, 0, 0, 0), 0, 0.1), 'Pedestal', WHITE); add(under(box(0.3, 0.7, 0.25, 0, 0, 0), 0, 0.4), 'Aluminum', STEEL);
    [-1, 1].forEach(s => add(moved(rod(0.17, 0.1, 'z', 12), s * 3.3, 36.75, 5.2), 'Aluminum', STEEL));

    // name plate on the neck
    const plate = new T.PlaneGeometry(3.1, 3.8); plate.translate(0, 21.9, 3.03); add(plate, 'Sign_lighthouse', '#ffffff'); add(box(3.2, 3.9, 0.08, 0, 21.9, 2.97), 'Aluminum', STEEL);
  }

  // cord and hose hooks, and a water tap with a yellow lever, on the other two sides
  way = Math.PI / 2;
  [-1, 1].forEach(s => {
    const turn = g => { if (s < 0) g.rotateY(Math.PI); return g; };
    add(turn(slab([[3.2, 16.6], [4.5, 17.1], [6.35, 18.7], [6.75, 24.2], [6.05, 24.3], [5.65, 19.85], [5.1, 19.3], [2.6, 19.3]], 1.5)), 'Pedestal', WHITE);
    const y = 6.6, X = 5.35;
    add(turn(moved(rod(0.95, 0.35, 'x', 24), X + 0.15, y, 0)), 'Aluminum', '#b9b4a6');
    add(turn(moved(rod(0.42, 1.7, 'x'), X + 0.9, y, 0)), 'Aluminum', '#b9b4a6'); add(turn(moved(rod(0.62, 0.7, 'x', 6), X + 1.1, y, 0)), 'Aluminum', '#b9b4a6');
    const out = rod(0.52, 1.0, 'x', 20); out.rotateZ(-0.45); add(turn(moved(out, X + 2.05, y - 0.15, 0)), 'Aluminum', '#b9b4a6');
    add(turn(box(0.4, 1.9, 0.14, X + 1.1, y - 1.05, 0.72)), 'Pedestal', '#e6a800'); add(turn(moved(rod(0.16, 0.5, 'z'), X + 1.1, y, 0.6)), 'Aluminum', STEEL);
  });
  return { pedestal: G, light: L };
}

export function lighthousePlate() { // the grey name plate, 3.1 x 3.8 in
  const c = document.createElement('canvas'); c.width = 512; c.height = 628; const x = c.getContext('2d');
  x.fillStyle = '#b9bcbe'; x.fillRect(0, 0, 512, 628); x.strokeStyle = '#8d9194'; x.lineWidth = 6; x.strokeRect(10, 10, 492, 608);
  x.fillStyle = '#17191b'; x.textAlign = 'center'; x.font = 'bold 72px Arial'; x.fillText('LIGHTHOUSE', 256, 150, 440); x.fillRect(36, 172, 440, 6);
  x.font = 'bold 26px Arial'; ['MARINA POWER PEDESTAL', 'WEATHERPROOF WHEN CLOSED', '', 'WARNING', 'HAZARD OF ELECTRICAL', 'SHOCK OR BURN.', 'DISCONNECT POWER', 'BEFORE SERVICING.'].forEach((t, i) => x.fillText(t, 256, 232 + i * 42, 430));
  [[256, 50], [256, 585]].forEach(p => { x.beginPath(); x.arc(p[0], p[1], 13, 0, 7); x.fillStyle = '#6b6f72'; x.fill(); });
  return c;
}
