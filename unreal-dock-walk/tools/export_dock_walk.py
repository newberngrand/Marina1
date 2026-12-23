"""Export the website's 3D dock walk for Unreal Engine.

    python export_dock_walk.py [output folder]

Runs the real dock-walk.js in a hidden Edge/Chrome window (so it always matches the website), captures the pieces as
they are built and saves them as .glb meshes, .png/.jpg textures and layout.json. The website files are only read:
the capture hooks below are added to a copy in memory. Needs an internet connection (three.js loads from its CDN).
"""
import functools, http.server, json, os, re, shutil, subprocess, sys, tempfile, threading, time, urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(os.path.expanduser('~'), 'NewBernMarinaUE', 'Import')

# (text in dock-walk.js, replacement). Each must be found exactly once, so a website change that breaks the export
# stops it with a clear message instead of quietly exporting something wrong.
HOOKS = [
    ("var lowPower = touchUI || Math.min(screen.width, screen.height) < 700;", "var lowPower = false;"),
    ("function paint(g, hex) {", "function paint(g, hex) { var u = g.userData, r = paint0(g, hex); r.userData = Object.assign({}, u, { hex: '#' + new THREE.Color(hex).getHexString() }); return r; }\nfunction paint0(g, hex) {"),
    ("partsVC = [], boatParts", "partsVC = __X.tagged(), boatParts"),
    ("    opts = opts || {};\n    var f = FACADES[style], base = LAND_H", "    opts = opts || {}; __X.sec = 'building_trim';\n    var f = FACADES[style], base = LAND_H"),
    ("else if (f === '#f4ecdc') { // gazebo", "else if (f === '#f4ecdc') { __X.sec = 'gazebo';"),
    ("else if (f === 'url(#ties)') { // railroad", "else if (f === 'url(#ties)') { __X.sec = 'trestle'; // railroad"),
    ("  q('ellipse').forEach(function (el) {", "  __X.sec = 'pool';\n  q('ellipse').forEach(function (el) {"),
    ("  cars.forEach(function (c) {\n", "  __X.cars = cars; __X.sec = 'cars';\n  cars.forEach(function (c) {\n"),
    ("  [[905, -380, 70],", "  __X.sec = 'steeples';\n  [[905, -380, 70],"),
    ("    var a = [2330, 240], b = [3050, 2120]", "    __X.sec = 'road_bridge';\n    var a = [2330, 240], b = [3050, 2120]"),
    ("  function rubRail(poly, top) {", "  function rubRail(poly, top) { __X.sec = 'dock_edges';"),
    ("    gangways.push({ x: top[0]", "    __X.sec = 'gangways'; gangways.push({ x: top[0]"),
    ("  q('text.d').forEach(function (t) {", "  __X.sec = 'sign_poles'; __X.docks = docks;\n  q('text.d').forEach(function (t) {"),
    ("labelSprite(t.textContent, '#0e2a4a'", "labelSprite((__X.letters.push([t.textContent, x, y, onLand]), t.textContent), '#0e2a4a'"),
    ("  scene.add(trunks, crowns, leaves);", "  trunks.name = 'tree_trunk'; crowns.name = 'tree_core'; leaves.name = 'tree_leaves';\n  scene.add(trunks, crowns, leaves);"),
    ("  lpM.castShadow = true;", "  lpM.name = 'lamp_post'; lnM.name = 'lamp_glass'; lpM.castShadow = true;"),
    ("  pilings.castShadow = pcaps", "  pilings.name = 'piling'; pcaps.name = 'piling_cap'; pilings.castShadow = pcaps"),
    ("      list.push([px, py, Math.atan2(-dx, -dy)]);", "      list.push([px, py, Math.atan2(-dx, -dy)]); __X.pedestals.push([s.key, px, py, Math.atan2(-dx, -dy)]);"),
    ("    peds.castShadow = peds.receiveShadow", "    peds.name = 'pedestal'; peds.castShadow = peds.receiveShadow"),
    ("    scene.add(lens);", "    lens.name = 'pedestal_light'; scene.add(lens);"),
    ("      put(core); put(leaf);", "      core.name = 'far_tree_core'; leaf.name = 'far_tree_leaves'; put(core); put(leaf);"),
    ("      put(walls); put(rf);", "      walls.name = 'far_house_walls'; rf.name = 'far_house_roof'; put(walls); put(rf);"),
    ("landMesh.receiveShadow = true;", "landMesh.name = 'land'; landMesh.receiveShadow = true;"),
    ("farMesh.receiveShadow = true;", "farMesh.name = 'far_shore'; farMesh.receiveShadow = true;"),
    ("    m.receiveShadow = true; scene.add(m);\n  })();", "    m.name = 'seawall'; m.receiveShadow = true; scene.add(m);\n  })();"),
    ("  scene.add(new THREE.Mesh(fg, fenceMat));", "  var fm0 = new THREE.Mesh(fg, fenceMat); fm0.name = 'fence_panels'; scene.add(fm0); __X.tex.fence = fenceTex;"),
    ("  scene.add(merged(rail, vcMat));", "  __X.rail = rail.slice(); scene.add(merged(rail, vcMat));"),
    ("    boat(len, beam, sail, hulls[Math.floor(rnd() * hulls.length)], rnd).forEach(", "    __X.boat(s, len, beam, sail, Math.atan2(-uy, ux), boat(len, beam, sail, hulls[Math.floor(rnd() * hulls.length)], rnd)).forEach("),
    ("  scene.add(merged(woodParts, woodMat), merged(partsVC, vcMat)", "  __X.parts = { vc: Array.from(partsVC), paved: pavedParts, road: roadParts, flatRoof: flatRoofParts, shingle: shingleParts, walls: wallParts };\n  scene.add(merged(woodParts, woodMat), merged(partsVC, vcMat)"),
    ("  scene.add(merged(parts, vc));", "  __X.track = parts.slice(); scene.add(merged(parts, vc));"),
    ("  tieM.receiveShadow = true;", "  tieM.name = 'railroad_tie'; tieM.receiveShadow = true;"),
    # on the website the gangway decks and handrails tilt the wrong way (low at the shore, high at the dock); it does not
    # affect walking there, but in Unreal you walk on the real shape, so the export turns them the right way round
    ("    bx.rotateX(-slope);", "    bx.rotateX(slope);"), ("ct.rotateX(-slope);", "ct.rotateX(slope);"), ("rl.rotateX(-slope);", "rl.rotateX(slope);"),
    # drawings redrawn larger, so windows and railings stay crisp up close
    ("canvasTex(T * 2, T * 2, function (x) { // drawn at double resolution\n    x.scale(2, 2);", "canvasTex(T * 8, T * 8, function (x) {\n    x.scale(8, 8);"),
    ("canvasTex(512, 256, function (x, w, h) {", "canvasTex(2048, 1024, function (x, w, h) { x.scale(4, 4); w /= 4; h /= 4;"),
    ("    loop();\n    window.dockWalk = {", "    window.__E = { THREE: THREE, scene: scene, S: S, LAND_H: LAND_H, DOCK_H: DOCK_H, wx: wx, wz: wz, slips: slips, gangways: gangways, walk: walk, shore: shore, land: land, inPoly: inPoly, bbox: bbox, surface: surface, FACADES: FACADES, PHOTO_WALL: PHOTO_WALL, photoCache: photoCache, facadeTexture: facadeTexture, leafTexture: leafTexture, locoGeometry: locoGeometry, hopperGeometry: hopperGeometry, railX: railX, railH: railH, sunDir: sunDir, player: player, mulberry32: mulberry32, canvasTex: canvasTex, train: train };\n    import('/__tools/capture.js').then(function (m) { return m.run(window.__E, __X); }).catch(__X.fail);\n    window.dockWalk = {"),
]
PREFIX = """
var __X = window.__X = { sec: 'misc', letters: [], pedestals: [], boats: [], tex: {},
  tagged: function () { var a = []; a.push = function () { for (var i = 0; i < arguments.length; i++) { arguments[i].userData = Object.assign({}, arguments[i].userData, { sec: __X.sec }); Array.prototype.push.call(a, arguments[i]); } return a.length; }; return a; },
  boat: function (s, len, beam, sail, yaw, parts) { __X.boats.push({ slip: s.key, c: s.c, len: len, beam: beam, sail: sail, yaw: yaw, parts: parts.map(function (g) { var c = g.clone(); c.userData = Object.assign({}, g.userData); return c; }) }); return parts; },
  fail: function (e) { fetch('/__fail', { method: 'POST', body: String(e && e.stack || e) }); } };
window.addEventListener('error', function (e) { __X.fail(e.error || e.message); });
"""


def patched():
    with open(os.path.join(SITE, 'dock-walk.js'), encoding='utf-8') as f:
        s = f.read().replace('\r\n', '\n')
    for old, new in HOOKS:
        n = s.count(old)
        if n != 1:
            sys.exit('dock-walk.js has changed: expected one copy of this line, found %d. Update HOOKS in export_dock_walk.py:\n  %s' % (n, old))
        s = s.replace(old, new)
    at = s.index('\n', s.index("ShaderPass.js';")) + 1
    s = s[:at] + PREFIX + s[at:]
    return s.replace("}).catch(function () { $('dwWhere')", "}).catch(function (e) { __X.fail(e); $('dwWhere')")


state = {'done': False, 'error': None, 'files': 0, 'bytes': 0}


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send_text(self, text, kind):
        b = text.encode('utf-8')
        self.send_response(200); self.send_header('Content-Type', kind); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/__export':
            with open(os.path.join(SITE, 'dock-walk.html'), encoding='utf-8') as f:
                h = f.read()
            h = re.sub(r'<script src="(site-look|member-login)\.js[^>]*></script>', '', h)
            h = re.sub(r'src="dock-walk\.js[^"]*"', 'src="/__patched/dock-walk.js"', h)
            return self.send_text(h.replace('<head>', '<head><base href="/">'), 'text/html; charset=utf-8')
        if path == '/__patched/dock-walk.js':
            return self.send_text(self.server.js, 'text/javascript; charset=utf-8')
        if path == '/__tools/capture.js':
            with open(os.path.join(HERE, 'capture.js'), encoding='utf-8') as f:
                return self.send_text(f.read(), 'text/javascript; charset=utf-8')
        return super().do_GET()

    def do_POST(self):
        data = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        path = urllib.parse.unquote(self.path)
        if path == '/__done': state['done'] = True
        elif path == '/__fail': state['error'] = data.decode('utf-8', 'replace')
        elif path.startswith('/__save/'):
            name = path[8:]
            if not re.fullmatch(r'(meshes|textures)?/?[A-Za-z0-9_]+\.(glb|png|json)', name):
                self.send_error(400); return
            p = os.path.join(OUT, name); os.makedirs(os.path.dirname(p), exist_ok=True)
            old = open(p, 'rb').read() if os.path.exists(p) else None
            if old != data:  # unchanged pieces keep their date, so Unreal only re-imports what really changed
                with open(p, 'wb') as f: f.write(data)
            state['files'] += 1; state['bytes'] += len(data)
        self.send_text('ok', 'text/plain')


def main():
    js = patched()
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=SITE)); srv.js = js
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    tex = os.path.join(OUT, 'textures'); os.makedirs(tex, exist_ok=True)
    for d in ('images/pbr', 'images/photo-tex'):
        for f in os.listdir(os.path.join(SITE, d)):
            shutil.copy2(os.path.join(SITE, d, f), tex)
    shutil.copy2(os.path.join(SITE, 'images', 'sky-env-1k.hdr'), tex)
    pf = [os.environ.get('ProgramFiles(x86)', ''), os.environ.get('ProgramFiles', ''), os.environ.get('LOCALAPPDATA', '')]
    exe = next((p for sub in (r'Microsoft\Edge\Application\msedge.exe', r'Google\Chrome\Application\chrome.exe') for r in pf for p in [os.path.join(r, sub)] if os.path.exists(p)), None)
    if not exe: sys.exit('Microsoft Edge or Google Chrome is needed for the export.')
    prof = tempfile.mkdtemp(prefix='dockwalk-'); t0 = time.time()
    p = subprocess.Popen([exe, '--headless=new', '--no-first-run', '--user-data-dir=' + prof, '--window-size=1280,900', '--enable-unsafe-swiftshader',
                          'http://127.0.0.1:%d/__export' % srv.server_address[1]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        while not state['done'] and not state['error'] and time.time() - t0 < 240: time.sleep(0.3)
    finally:
        subprocess.run(['taskkill', '/T', '/F', '/PID', str(p.pid)], capture_output=True)
        time.sleep(1); shutil.rmtree(prof, ignore_errors=True)
    if state['error']: sys.exit('The export failed:\n' + state['error'])
    if not state['done']: sys.exit('The export timed out (is this computer online?).')
    print('Exported %d files (%.1f MB) in %.0f s to %s' % (state['files'], state['bytes'] / 1e6, time.time() - t0, OUT))


if __name__ == '__main__':
    main()
