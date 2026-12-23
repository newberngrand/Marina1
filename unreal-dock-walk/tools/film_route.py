"""Plans the camera path of the fly-through video:  python film_route.py <layout.json> <folder>
Writes one route per time of day (golden.txt, dusk.txt), one line per 1/60 second:  shot x y z pitch yaw fov"""
import json, math, os, sys
LAY = json.load(open(sys.argv[1], encoding='utf8')); OUT = sys.argv[2]; HZ = 60
P = LAY['start']['at']
O = min((d['outline'] for d in LAY['docks']), key=lambda q: min(math.hypot(v[0] - P[0], v[1] - P[1]) for v in q))   # C Dock
o = sorted(O, key=lambda v: v[1]); A = [(o[0][i] + o[1][i]) / 2 for i in range(2)]; B = [(o[2][i] + o[3][i]) / 2 for i in range(2)]; L = math.dist(A, B)
G = min(LAY['gangways'], key=lambda q: abs(q['top'][0] - P[0]))
def on(d, z, side=0):  # a point d cm along C Dock, z above the water
    ux, uy = (B[0] - A[0]) / L, (B[1] - A[1]) / L; return (A[0] + ux * d - uy * side, A[1] + uy * d + ux * side, z)
top, foot = G['top'], G['foot']

# each shot: field of view, how gently to smooth (seconds), then (time, camera position, point it looks at)
SHOTS = {
  'golden': [
    ('1_arrival', 62, 1.6, [(0, (11000, 25000, 5600), (-1500, -3000, 0)), (11, (1500, 13500, 1900), (-2600, -7000, 500))]),
    ('2_dock', 78, 0.7, [(0, (top[0], P[1] - 900, 325), on(3000, 190)), (4.2, (top[0], top[1], 318), on(4200, 190)), (6.2, (foot[0], foot[1], 222), on(6000, 190)),
                         (7.4, on(700, 212), on(7000, 195)), (18, on(9600, 212), on(17000, 210))]),
    ('3_water', 68, 1.2, [(0, (-4050, 8200, 260), (-5600, 3500, 260)), (10, (-4680, -800, 170), (-6500, -5200, 330))]),
    ('4_reveal', 70, 1.5, [(0, on(L - 900, 330), on(1000, 330)), (3, on(L + 900, 520), on(0, 420)), (11, on(L + 9500, 3400), on(-1500, 300))]),
  ],
  'dusk': [('5_dusk', 72, 1.0, [(0, on(900, 175), on(7000, 185)), (8, on(4300, 185), on(11000, 260)), (11, on(5300, 200), on(12000, 700))])],
}

def smooth(v, s):  # soft average; the ends are carried on in a straight line so the camera keeps moving through the cuts
    r = int(3 * s * HZ); k = [math.exp(-.5 * (i / (s * HZ)) ** 2) for i in range(-r, r + 1)]; t = sum(k); n = len(v)
    at = lambda i: v[0] + (v[1] - v[0]) * i if i < 0 else v[-1] + (v[-1] - v[-2]) * (i - n + 1) if i >= n else v[i]
    p = [at(i) for i in range(-r, n + r)]; return [sum(a * b for a, b in zip(k, p[i:i + 2 * r + 1])) / t for i in range(n)]

os.makedirs(OUT, exist_ok=True)
for when, shots in SHOTS.items():
    lines = []
    for name, fov, soft, keys in shots:
        n = int(keys[-1][0] * HZ); cols = [[] for _ in range(6)]
        for i in range(n):
            t = i / HZ; j = max(q for q in range(len(keys) - 1) if keys[q][0] <= t); f = (t - keys[j][0]) / (keys[j + 1][0] - keys[j][0])
            a, b = keys[j][1] + keys[j][2], keys[j + 1][1] + keys[j + 1][2]
            for c in range(6): cols[c].append(a[c] + (b[c] - a[c]) * f)
        cols = [smooth(c, soft) for c in cols]
        for x, y, z, u, v, w in zip(*cols):
            lines.append('%s %.2f %.2f %.2f %.4f %.4f %g' % (name, x, y, z, math.degrees(math.atan2(w - z, math.hypot(u - x, v - y))), math.degrees(math.atan2(v - y, u - x)), fov))
    open(os.path.join(OUT, when + '.txt'), 'w').write('\n'.join(lines)); print(when, len(lines) / HZ, 'seconds')
