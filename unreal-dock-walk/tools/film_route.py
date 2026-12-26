"""Plans the camera path of the fly-through video:  python film_route.py <layout.json> <folder>
Writes one route per time of day (golden.txt, dusk.txt), one line per 1/60 second:
  shot x y z pitch yaw fov train   then for each gull filmed up close:  x y z pitch yaw roll flap
(train is how far along the track the engine is, in cm; flap is 0 for gliding, 1 for beating its wings)"""
import json, math, os, sys
LAY = json.load(open(sys.argv[1], encoding='utf8')); OUT = sys.argv[2]; HZ = 60; SPEED = 1340   # the train's speed, cm a second
P = LAY['start']['at']
O = min((d['outline'] for d in LAY['docks']), key=lambda q: min(math.hypot(v[0] - P[0], v[1] - P[1]) for v in q))   # C Dock
o = sorted(O, key=lambda v: v[1]); A = [(o[0][i] + o[1][i]) / 2 for i in range(2)]; B = [(o[2][i] + o[3][i]) / 2 for i in range(2)]; L = math.dist(A, B)
G = min(LAY['gangways'], key=lambda q: abs(q['top'][0] - P[0]))
def on(d, z, side=0):  # a point d cm along C Dock, z above the water
    ux, uy = (B[0] - A[0]) / L, (B[1] - A[1]) / L; return (A[0] + ux * d - uy * side, A[1] + uy * d + ux * side, z)
top, foot = G['top'], G['foot']

TRACK = LAY['train_track']
def engine(y):  # how far along the track the engine is when it passes this far south
    d = 0
    for a, b in zip(TRACK, TRACK[1:]):
        if a[1] <= y <= b[1]: return d + math.dist(a, b) * (y - a[1]) / (b[1] - a[1])
        d += math.dist(a, b)
def bridge(y, z=560): d = next((a, b) for a, b in zip(TRACK, TRACK[1:]) if a[1] <= y <= b[1]); return (d[0][0] + (d[1][0] - d[0][0]) * (y - d[0][1]) / (d[1][1] - d[0][1]), y, z)
E = LAY['docks'][0]['outline']; E = ((E[1][0] + E[2][0]) / 2, (E[1][1] + E[2][1]) / 2, E[1][2])   # river end of A Dock

U = LAY['instances']['urinal'][0]; UA = 2 * math.atan2(U[5], U[6]) + math.pi / 2   # the urinal at slip A30, and the way it faces
def by_urinal(far, turn, z): return (U[0] + far * math.cos(UA + turn), U[1] + far * math.sin(UA + turn), z)

# gulls that fly along with the camera: position and how hard they flap at a time in seconds
def flock(x, y, z, side, ahead, up, k):
    ease = lambda t, a, b: max(0, min(1, (t - a) / (b - a))) ** 2 * (3 - 2 * max(0, min(1, (t - a) / (b - a))))
    flap = lambda t: 1 - ease(t, 1.6 + k, 2.4 + k) + ease(t, 4.4 + k, 5.0 + k) - ease(t, 7.4 + k, 8.1 + k)
    return lambda t: (x + side + 45 * math.sin(t * 0.8 + k * 3), y + 1000 * t + ahead + 60 * math.sin(t * 0.6 + k), z + up + 22 * math.sin(t * 1.1 + k * 2) + 14 * flap(t), flap(t))

# each shot: field of view, how gently to smooth (seconds), where along the track the engine is as it starts, the gulls,
# then (time, camera position, point it looks at)
SHOTS = {
  'golden': [
    ('1_arrival', 64, 1.6, engine(-2000), [], [(0, (9000, 25000, 5600), (-4500, -1500, 0)), (10, (1200, 14000, 1900), (-3600, -5000, 500))]),
    ('2_dock', 78, 0.7, engine(-20000), [], [(0, (top[0], P[1] - 900, 325), on(3000, 190)), (4.2, (top[0], top[1], 318), on(4200, 190)), (6.2, (foot[0], foot[1], 222), on(6000, 190)),
                         (7.4, on(700, 212), on(7000, 195)), (15, on(7600, 212), on(15000, 210))]),
    ('3_gulls', 50, 0.8, engine(11200), [flock(-7500, 15500, 520, 0, 0, 0, 0), flock(-7500, 15500, 520, -190, -260, 45, 0.7), flock(-7500, 15500, 520, -330, 190, 25, 1.3)],
                        [(0, (-7170, 15730, 505), (-7680, 15440, 545)), (9, (-7180, 24790, 520), (-7690, 24450, 548))]),
    ('4_perch', 38, 1.0, engine(8300), [], [(0, (E[0] + 215, E[1] + 60, 88), (E[0] - 10, E[1] - 55, 96)), (8, (E[0] + 165, E[1] + 105, 84), (E[0] - 14, E[1] - 58, 98))]),
    ('4b_urinal', 50, 1.0, engine(9500), [], [(0, by_urinal(560, -1.15, 215), by_urinal(20, 0, 150)), (7, by_urinal(215, -0.55, 175), by_urinal(20, 0, 142))]),
    ('5_train', 52, 1.0, engine(9300), [], [(0, (bridge(15500)[0] - 2300, 15200, 330), bridge(11000, 540)), (9, (bridge(17000)[0] - 2100, 17000, 400), bridge(20600, 560))]),
    ('6_reveal', 72, 1.5, engine(4000), [], [(0, on(L - 900, 330), on(1000, 330)), (3, on(L + 900, 520), on(0, 420)), (11, on(L + 9500, 3400), (-6500, -1500, 300))]),
  ],
  'dusk': [('7_dusk', 72, 1.0, engine(-20000), [], [(0, on(900, 175), on(7000, 185)), (8, on(4300, 185), on(11000, 260))]),
           ('8_dusk_train', 45, 1.2, engine(5500), [], [(0, (-3200, 15500, 330), bridge(12500, 520)), (9, (-3600, 17000, 420), bridge(14500, 560))])],
}

def smooth(v, s):  # soft average; the ends are carried on in a straight line so the camera keeps moving through the cuts
    r = int(3 * s * HZ); k = [math.exp(-.5 * (i / (s * HZ)) ** 2) for i in range(-r, r + 1)]; t = sum(k); n = len(v)
    at = lambda i: v[0] + (v[1] - v[0]) * i if i < 0 else v[-1] + (v[-1] - v[-2]) * (i - n + 1) if i >= n else v[i]
    p = [at(i) for i in range(-r, n + r)]; return [sum(a * b for a, b in zip(k, p[i:i + 2 * r + 1])) / t for i in range(n)]

os.makedirs(OUT, exist_ok=True)
for when, shots in SHOTS.items():
    lines = []
    for name, fov, soft, train, gulls, keys in shots:
        n = int(keys[-1][0] * HZ); cols = [[] for _ in range(6)]
        for i in range(n):
            t = i / HZ; j = max(q for q in range(len(keys) - 1) if keys[q][0] <= t); f = (t - keys[j][0]) / (keys[j + 1][0] - keys[j][0])
            a, b = keys[j][1] + keys[j][2], keys[j + 1][1] + keys[j + 1][2]
            for c in range(6): cols[c].append(a[c] + (b[c] - a[c]) * f)
        cols = [smooth(c, soft) for c in cols]
        for i, (x, y, z, u, v, w) in enumerate(zip(*cols)):
            line = '%s %.2f %.2f %.2f %.4f %.4f %g %.1f' % (name, x, y, z, math.degrees(math.atan2(w - z, math.hypot(u - x, v - y))), math.degrees(math.atan2(v - y, u - x)), fov, train + SPEED * i / HZ)
            for g in gulls:
                t, h = i / HZ, 0.05; a, b, c = g(t - h), g(t), g(t + h); go = [(c[k] - a[k]) / (2 * h) for k in range(3)]; turn = [(c[k] + a[k] - 2 * b[k]) / h / h for k in range(3)]
                fast = math.hypot(go[0], go[1]); side = (go[0] * turn[1] - go[1] * turn[0]) / fast   # leans into its turns
                line += ' %.2f %.2f %.2f %.3f %.3f %.3f %.3f' % (b[0], b[1], b[2], math.degrees(math.atan2(go[2], fast)) * 0.7 + 3 * b[3], math.degrees(math.atan2(go[1], go[0])), math.degrees(math.atan(side / 981 * 2.2)), b[3])
            lines.append(line)
    open(os.path.join(OUT, when + '.txt'), 'w').write('\n'.join(lines)); print(when, len(lines) / HZ, 'seconds')
