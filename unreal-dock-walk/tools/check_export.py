"""Load every exported file and check it: valid glTF, finite numbers, normals agreeing with the faces, sane sizes.

    python check_export.py [export folder]
"""
import array, json, math, os, struct, sys

OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(os.path.expanduser('~'), 'NewBernMarinaUE', 'Import')
bad = []


def load(path):
    b = open(path, 'rb').read()
    magic, ver, total = struct.unpack_from('<4sII', b, 0)
    assert magic == b'glTF' and ver == 2 and total == len(b), 'bad header'
    n, kind = struct.unpack_from('<I4s', b, 12); assert kind == b'JSON'
    j = json.loads(b[20:20 + n]); m, kind = struct.unpack_from('<I4s', b, 20 + n); assert kind == b'BIN\0' and m == j['buffers'][0]['byteLength']
    base = 28 + n
    def acc(i):
        a = j['accessors'][i]; v = j['bufferViews'][a['bufferView']]; k = {'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
        f = array.array('f'); f.frombytes(b[base + v['byteOffset']:base + v['byteOffset'] + a['count'] * k * 4]); return f
    return j, acc


def main():
    lay = json.load(open(os.path.join(OUT, 'layout.json')))
    tot = 0
    print('%-26s %9s %9s  size in feet (E-W x N-S x up)      materials' % ('mesh', 'triangles', 'copies'))
    for name in sorted(lay['meshes']):
        j, acc = load(os.path.join(OUT, 'meshes', name + '.glb')); lo, hi, flips, tris = [1e9] * 3, [-1e9] * 3, 0, 0
        for p in j['meshes'][0]['primitives']:
            P, N = acc(p['attributes']['POSITION']), acc(p['attributes']['NORMAL'])
            if not all(map(math.isfinite, P)) or not all(map(math.isfinite, N)): bad.append(name + ': not-a-number values')
            for a in range(3): lo[a] = min(lo[a], min(P[a::3])); hi[a] = max(hi[a], max(P[a::3]))
            tris += len(P) // 9
            step = 9 * max(1, len(P) // 9 // 4000)  # a sample of the triangles is plenty
            for i in range(0, len(P), step):
                e = [P[i + 3 + k] - P[i + k] for k in range(3)]; f = [P[i + 6 + k] - P[i + k] for k in range(3)]
                c = (e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0])
                # slivers under 5 square cm (the very tip of a bow) are ignored: their shared normals point ahead, not sideways
                if math.hypot(*c) > 1e-3 and sum(c[k] * (N[i + k] + N[i + 3 + k] + N[i + 6 + k]) for k in range(3)) < 0: flips += 1
        inst = lay['instances'].get(name); tot += tris * (len(inst) if inst is not None else 1)
        if tris != lay['meshes'][name]['triangles']: bad.append(name + ': triangle count differs')
        if flips and 'leaves' not in name: bad.append('%s: %d inside-out faces in the sample' % (name, flips))
        s = [(hi[a] - lo[a]) / 0.3048 for a in range(3)]
        print('%-26s %9d %9s  %8.1f x %8.1f x %6.1f  %s' % (name, tris, len(inst) if inst is not None else '-', s[0], s[2], s[1], ', '.join(lay['meshes'][name]['materials'])))
    for k, v in lay['instances'].items():
        if k not in lay['meshes']: bad.append('no mesh for ' + k)
        for t in v:
            if abs(sum(q * q for q in t[3:7]) - 1) > 1e-3 or not all(map(math.isfinite, t)): bad.append(k + ': bad placement'); break
    print('\n%s\ntriangles with all copies: %.1f million\nstart %s  sun %s' % (lay['counts'], tot / 1e6, lay['start'], lay['sun']))
    c = [g for g in lay['gangways']]; print('gangways', len(c), ' docks', len(lay['docks']))
    print('\nPROBLEMS:\n  ' + '\n  '.join(bad) if bad else '\nAll files load and check out.')
    sys.exit(1 if bad else 0)


main()
