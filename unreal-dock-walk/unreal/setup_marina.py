"""Build the New Bern Grand Marina level from the dock walk export. Runs inside the Unreal editor.

Run it through build_marina.ps1, or in the editor: Tools > Execute Python Script... > this file.
Running it again rebuilds the level from scratch, so do hand-made changes in a copy of the level (File > Save Current
Level As...), or list your better models in SWAP below and they will be used every time.
"""
import json, math, os, sys, traceback
import unreal

# ------------------------------------------------------------------ settings you might like to change
TIME_OF_DAY = os.environ.get('MARINA_TIME', 'golden')      # 'golden' (late sun), 'afternoon' (as on the website) or 'dusk'

# Better models from Fab: put the model's path here (right-click it > Copy Reference, keep what is between the quotes).
# 'fit' scales it to the same length as the one it replaces; 'size' gives its length, width and height in cm instead;
# 'turn' spins it if it faces the wrong way (degrees). If a model is missing, the simple one is used.
SWAP = {
    # the photo-scanned six-axle diesel, brought to the real engine's proportions (it comes 30 m long and 9 m tall)
    'train_loco': {'mesh': '/Game/PhotoScan_Train_10/Meshes/Train_10/SM_Train_10.SM_Train_10', 'turn': 180, 'size': (1980, 318, 472)},
    # 'boat_sail_36ft_a':  {'mesh': '/Game/Fab/Sailboat/SM_Sailboat.SM_Sailboat', 'turn': 0},
    # 'boat_motor_36ft_a': {'mesh': '/Game/Fab/Yacht/SM_Yacht.SM_Yacht', 'turn': 90},
    # 'car':               {'mesh': '/Game/Fab/Car/SM_Car.SM_Car', 'turn': 0},
}

ROOT = '/Game/Marina'
IMPORT = os.path.join(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()), 'Import')
FT = 30.48
MEL, EAL = unreal.MaterialEditingLibrary, unreal.EditorAssetLibrary
TOOLS = unreal.AssetToolsHelpers.get_asset_tools()
LAY = json.load(open(os.path.join(IMPORT, 'layout.json')))
warnings = []


def log(*a): unreal.log('MARINA ' + ' '.join(str(x) for x in a))
def warn(*a): warnings.append(' '.join(str(x) for x in a)); unreal.log_warning('MARINA ' + warnings[-1])


# ------------------------------------------------------------------ import
def import_files(files, folder, options=None):
    tasks = []
    for f in files:
        t = unreal.AssetImportTask()
        for k, v in dict(filename=f, destination_path=folder, automated=True, replace_existing=True, save=False).items(): t.set_editor_property(k, v)
        if options: t.set_editor_property('options', options)
        tasks.append(t)
    TOOLS.import_asset_tasks(tasks)


REUSE = bool(os.environ.get('MARINA_REUSE'))   # keep pictures and meshes imported last time (much faster)


def stale(files, folder):  # which files are not in the project yet, or are newer than their imported copy
    if not REUSE: return files
    disk = os.path.join(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_content_dir()), folder.replace('/Game/', ''))
    have = {f[:-7]: os.path.getmtime(os.path.join(r, f)) for r, _, fs in os.walk(disk) for f in fs if f.endswith('.uasset')}
    key = lambda f: os.path.splitext(os.path.basename(f))[0]
    return [f for f in files if max(have.get(key(f), 0), have.get(key(f).replace('-', '_'), 0)) < os.path.getmtime(f)]


def import_textures():
    d = os.path.join(IMPORT, 'textures'); names = sorted(os.listdir(d)); new = stale([os.path.join(d, n) for n in names], ROOT + '/Textures')
    if new: import_files(new, ROOT + '/Textures')
    fresh = {os.path.basename(f) for f in new}; log('new pictures', len(fresh))
    tex = {}
    for n in names:
        key = os.path.splitext(n)[0]
        t = unreal.load_asset('%s/Textures/%s' % (ROOT, key.replace('-', '_'))) or unreal.load_asset('%s/Textures/%s' % (ROOT, key))
        if not t: warn('texture did not import:', n); continue
        tex[key] = t
        if not isinstance(t, unreal.Texture2D) or n not in fresh: continue
        if key.endswith('_nor') or key.endswith('_n'):
            t.set_editor_property('compression_settings', unreal.TextureCompressionSettings.TC_NORMALMAP); t.set_editor_property('srgb', False)
            t.set_editor_property('flip_green_channel', key.endswith('_nor'))   # these scans are OpenGL style, Unreal is DirectX style
            t.set_editor_property('lod_group', unreal.TextureGroup.TEXTUREGROUP_WORLD_NORMAL_MAP)
        elif key.endswith('_rough'):
            t.set_editor_property('compression_settings', unreal.TextureCompressionSettings.TC_MASKS); t.set_editor_property('srgb', False)
        if key == 'seawall': t.set_editor_property('address_y', unreal.TextureAddress.TA_CLAMP)
        if key in ('fence', 'leaves'):
            t.set_editor_property('alpha_coverage_thresholds', unreal.Vector4(0, 0, 0, 0.45)); t.set_editor_property('do_scale_mips_for_alpha_coverage', True)
        EAL.save_loaded_asset(t, False)
    log('textures', len(tex)); return tex


def import_meshes():
    p = unreal.InterchangeGenericAssetsPipeline()
    p.set_editor_property('use_source_name_for_asset', True)
    m = p.get_editor_property('mesh_pipeline')
    for k, v in dict(import_static_meshes=True, collision=False, build_nanite=True, generate_lightmap_u_vs=False).items():
        try: m.set_editor_property(k, v)
        except Exception as e: warn('import option', k, e)
    p.get_editor_property('common_meshes_properties').set_editor_property('recompute_normals', False)   # keep round things round
    p.get_editor_property('material_pipeline').set_editor_property('import_materials', False)
    stack = unreal.InterchangePipelineStackOverride(); stack.add_pipeline(p)
    d = os.path.join(IMPORT, 'meshes')
    new = stale([os.path.join(d, n + '.glb') for n in LAY['meshes']], ROOT + '/Meshes'); log('new meshes', len(new))
    if new: import_files(new, ROOT + '/Meshes', stack)
    out = {}
    found = {str(a).split('.')[-1]: str(a) for a in EAL.list_assets(ROOT + '/Meshes', True)}
    for n in LAY['meshes']:
        a = unreal.load_asset(found[n]) if n in found else None
        if isinstance(a, unreal.StaticMesh): out[n] = a
        else: warn('mesh did not import:', n)
    log('meshes', len(out), 'of', len(LAY['meshes'])); return out


# ------------------------------------------------------------------ materials
MP = unreal.MaterialProperty
F1, F2, F3 = (getattr(unreal.CustomMaterialOutputType, 'CMOT_FLOAT%d' % i) for i in (1, 2, 3))


class Mat:
    """A small helper for building material graphs. Numbers and colors become named knobs on the material."""
    def __init__(self, name, **props):
        path = ROOT + '/Materials/' + name
        self.m = unreal.load_asset(path) if EAL.does_asset_exist(path) else TOOLS.create_asset(name, ROOT + '/Materials', unreal.Material, unreal.MaterialFactoryNew())
        MEL.delete_all_material_expressions(self.m)
        for k, v in props.items(): self.m.set_editor_property(k, v)
        for u in (unreal.MaterialUsage.MATUSAGE_NANITE, unreal.MaterialUsage.MATUSAGE_INSTANCED_STATIC_MESHES): MEL.set_base_material_usage(self.m, u)
        self.y = 0; self.name = name

    def node(self, cls, **props):
        e = MEL.create_material_expression(self.m, getattr(unreal, 'MaterialExpression' + cls), -900, self.y); self.y += 160
        for k, v in props.items(): e.set_editor_property(k, v)
        return e

    def num(self, name, v): return self.node('ScalarParameter', parameter_name=name, default_value=v)
    def color(self, name, c): return self.node('VectorParameter', parameter_name=name, default_value=unreal.LinearColor(c[0], c[1], c[2], 1))

    def link(self, a, b, pin=''):
        a, out = a if isinstance(a, tuple) else (a, '')
        if not MEL.connect_material_expressions(a, out, b, pin): warn(self.name, 'could not connect', a.get_name(), out, '->', b.get_name(), pin)

    def hlsl(self, out, code, **ins):
        e = self.node('Custom', code=code, output_type=out)
        for k, v in ins.items(): MEL.add_custom_input(e, k); self.link(v, e, k)
        return e

    def tex(self, name, t, uv=None, kind='COLOR'):
        e = self.node('TextureSampleParameter2D', parameter_name=name, texture=t, sampler_type=getattr(unreal.MaterialSamplerType, 'SAMPLERTYPE_' + kind))
        if uv: self.link(uv, e, 'UVs')
        return e

    def uv(self): return self.node('TextureCoordinate')
    def wpos(self): return self.node('WorldPosition', world_position_shader_offset=unreal.WorldPositionIncludedOffsets.WPT_EXCLUDE_ALL_SHADER_OFFSETS)
    def vc(self): return self.hlsl(F3, 'return pow(max(C, 0), 2.2);', C=self.node('VertexColor'))       # vertex colors arrive sRGB-encoded
    def inst(self): return self.node('PerInstanceCustomData3Vector', data_index=0)

    def axis(self, x, y, z):  # a direction of this copy (boat, board...) in the world
        c = self.node('Constant3Vector', constant=unreal.LinearColor(x, y, z, 0))
        t = self.node('Transform', transform_source_type=unreal.MaterialVectorCoordTransformSource.TRANSFORMSOURCE_INSTANCE, transform_type=unreal.MaterialVectorCoordTransform.TRANSFORM_WORLD)
        self.link(c, t); return t

    def origin(self):
        c = self.node('Constant3Vector', constant=unreal.LinearColor(0, 0, 0, 0))
        t = self.node('TransformPosition', transform_source_type=unreal.MaterialPositionTransformSource.TRANSFORMPOSSOURCE_INSTANCE, transform_type=unreal.MaterialPositionTransformSource.TRANSFORMPOSSOURCE_WORLD)
        self.link(c, t); return t

    def bob(self):  # afloat: a slow heave, roll and pitch, different for every boat
        self.out(WORLD_POSITION_OFFSET=self.hlsl(F3, '''
float ph = R * 6.2832; float3 rel = WP - O; float3 f = normalize(FwdV), s = normalize(SideV);
float roll = (sin(T * 0.95 + ph) + 0.4 * sin(T * 1.63 + ph * 2.3)) * 0.011 * Sway;
float pitch = sin(T * 0.71 + ph * 1.7) * 0.004 * Sway;
return cross(f, rel) * roll + cross(s, rel) * pitch + float3(0, 0, sin(T * 0.6 + ph) * 1.8 * Sway);''',
            WP=self.wpos(), O=self.origin(), T=self.node('Time'), R=self.node('PerInstanceRandom'), FwdV=self.axis(1, 0, 0), SideV=self.axis(0, 1, 0), Sway=self.num('Sway', 1.0)))

    def out(self, **links):
        for k, v in links.items():
            if isinstance(v, (int, float)): v = self.num(k.title().replace('_', ''), v)
            a, o = v if isinstance(v, tuple) else (v, '')
            if not MEL.connect_material_property(a, o, getattr(MP, 'MP_' + k)): warn(self.name, 'could not connect', k)

    def done(self):
        MEL.layout_material_expressions(self.m)
        for e in (MEL.recompile_material(self.m) or []): warn(self.name, 'error:', e)
        EAL.save_loaded_asset(self.m, False); return self.m


def variant(name, parent, scalars=None, colors=None, textures=None):
    path = ROOT + '/Materials/' + name
    i = unreal.load_asset(path) if EAL.does_asset_exist(path) else TOOLS.create_asset(name, ROOT + '/Materials', unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
    MEL.set_material_instance_parent(i, parent)
    for k, v in (scalars or {}).items(): MEL.set_material_instance_scalar_parameter_value(i, k, v)
    for k, v in (colors or {}).items(): MEL.set_material_instance_vector_parameter_value(i, k, unreal.LinearColor(v[0], v[1], v[2], 1))
    for k, v in (textures or {}).items(): MEL.set_material_instance_texture_parameter_value(i, k, v)
    MEL.update_material_instance(i); EAL.save_loaded_asset(i, False); return i


NOISE = '''
float2 p = P.xy / Size; float v = 0, a = 0.5;
for (int i = 0; i < 4; i++) {
  float2 c = floor(p), f = frac(p); f = f * f * (3 - 2 * f);
  #define H(q) frac(sin(dot(q, float2(127.1, 311.7))) * 43758.5453)
  v += a * lerp(lerp(H(c), H(c + float2(1, 0)), f.x), lerp(H(c + float2(0, 1)), H(c + float2(1, 1)), f.x), f.y);
  #undef H
  p = p * 2.03 + 17.1; a *= 0.5; }
return v / 0.94;'''


def materials(T):
    M = {}
    # -- photographed surfaces laid by real-world size: lawn, riverwalk, streets
    m = Mat('M_Ground')
    w = m.wpos(); tile = m.num('TileFeet', 6.56); far = m.hlsl(F1, NOISE, P=w, Size=m.num('PatchSize', 1800))
    uv = m.hlsl(F2, 'return P.xy / (30.48 * Tile);', P=w, Tile=tile); uv2 = m.hlsl(F2, 'return float2(P.x * 0.8 - P.y * 0.6, P.x * 0.6 + P.y * 0.8) / (30.48 * Tile * 3.7);', P=w, Tile=tile)
    a, b = m.tex('Color', T['leafy_grass_diff'], uv), m.tex('Color', T['leafy_grass_diff'], uv2)
    m.out(BASE_COLOR=m.hlsl(F3, 'float3 c = lerp(A, B, 0.35) * Tint; return c * lerp(1 - Patchy, 1 + Patchy, N);', A=(a, 'RGB'), B=(b, 'RGB'), Tint=m.color('Tint', (1, 1, 1)), N=far, Patchy=m.num('Patchy', 0.35)),
          ROUGHNESS=m.hlsl(F1, 'return saturate(R * Scale - Wet * smoothstep(0.55, 0.75, N));', R=(m.tex('Rough', T['leafy_grass_rough'], uv, 'MASKS'), 'R'), Scale=m.num('RoughScale', 1), N=far, Wet=m.num('Damp', 0)),
          NORMAL=(m.tex('Normal', T['leafy_grass_nor'], uv, 'NORMAL'), 'RGB'))
    ground = m.done()
    M['Grass'] = variant('MI_Grass', ground, dict(TileFeet=6.56, Patchy=0.4, PatchSize=2600), dict(Tint=(0.34, 0.5, 0.24)))
    t = lambda n: dict(Color=T[n + '_diff'], Normal=T[n + '_nor'], Rough=T[n + '_rough'])
    M['Riverwalk'] = variant('MI_Riverwalk', ground, dict(TileFeet=8.2, Patchy=0.12, PatchSize=700, Damp=0.12), dict(Tint=(1.4, 1.36, 1.28)), t('brushed_concrete'))
    M['Asphalt'] = variant('MI_Asphalt', ground, dict(TileFeet=9.84, Patchy=0.2, PatchSize=900), dict(Tint=(0.9, 0.9, 0.92)), t('asphalt_02'))

    # -- concrete and gravel seen from any side, tinted by the colors from the website
    m = Mat('M_Solid')
    code = 'float3 n = abs(N); float2 p = n.z > max(n.x, n.y) ? P.xy : (n.x > n.y ? P.yz : P.xz); return p / (30.48 * Tile);'
    w = m.wpos(); uv = m.hlsl(F2, code, P=w, N=m.node('VertexNormalWS'), Tile=m.num('TileFeet', 8.2)); n = m.hlsl(F1, NOISE, P=w, Size=m.num('PatchSize', 500))
    m.out(BASE_COLOR=m.hlsl(F3, 'float g = dot(A, float3(0.3, 0.59, 0.11)) / Avg; float wet = saturate(1 - (P.z - 5) / 40); return C * Tint * lerp(1, g, 0.8) * lerp(0.8, 1.15, N) * lerp(1, float3(0.32, 0.36, 0.26), wet * Tide);',
                             A=(m.tex('Color', T['brushed_concrete_diff'], uv), 'RGB'), C=m.vc(), Tint=m.color('Tint', (1, 1, 1)), Avg=m.num('PhotoAverage', 0.3), N=n, P=w, Tide=m.num('TideStain', 1)),
          ROUGHNESS=0.85)
    solid = m.done(); M['ConcretePainted'] = solid
    M['Bulkhead'] = variant('MI_Bulkhead', solid, colors=dict(Tint=(0.27, 0.24, 0.2)))
    M['Ballast'] = variant('MI_Ballast', solid, dict(TileFeet=5, PhotoAverage=0.12, TideStain=0), textures=dict(Color=T['asphalt_02_diff']))
    M['RoofFlat'] = variant('MI_RoofFlat', solid, dict(TileFeet=12, TideStain=0))

    # -- plain painted things, colored by the website's own colors
    m = Mat('M_Plain')
    n = m.hlsl(F1, NOISE, P=m.wpos(), Size=m.num('PatchSize', 60))
    m.out(BASE_COLOR=m.hlsl(F3, 'return C * Tint * lerp(1 - Worn, 1 + Worn * 0.4, N);', C=m.vc(), Tint=m.color('Tint', (1, 1, 1)), N=n, Worn=m.num('Worn', 0.12)),
          METALLIC=0.0, SPECULAR=0.5, ROUGHNESS=m.hlsl(F1, 'return saturate(R + (N - 0.5) * 0.2);', R=m.num('Rough', 0.6), N=n))
    plain = m.done(); M['Painted'] = plain
    for k, r, metal, tint, worn in [('Rubber', 0.75, 0, (1, 1, 1), 0.2), ('Aluminum', 0.34, 1, (1.05, 1.05, 1.05), 0.12), ('SteelPainted', 0.5, 0, (1, 1, 1), 0.2), ('FenceIron', 0.42, 0, (1, 1, 1), 0.1),
                              ('RailSteel', 0.4, 1, (1.6, 1.5, 1.4), 0.3), ('Pedestal', 0.38, 0, (1, 1, 1), 0.06), ('TrainPaint', 0.5, 0, (1, 1, 1), 0.35), ('DockFrame', 0.9, 0, (0.6, 0.57, 0.52), 0.4),
                              ('CarTail', 0.15, 0, (1, 1, 1), 0), ('China', 0.12, 0, (0.94, 0.94, 0.94), 0.02), ('Chrome', 0.12, 1, (0.78, 0.79, 0.8), 0.02)]:
        M[k] = variant('MI_' + k, plain, dict(Rough=r, Metallic=metal, Worn=worn), dict(Tint=tint))
    for k, c, r, metal in [('Piling', (0.06, 0.066, 0.074), 0.5, 0.4), ('PilingCap', (0.012, 0.012, 0.013), 0.45, 0), ('LampIron', (0.014, 0.016, 0.018), 0.4, 0.5), ('RailTie', (0.065, 0.045, 0.03), 0.95, 0), ('Bark', (0.09, 0.055, 0.035), 0.95, 0)]:
        M[k] = variant('MI_' + k, plain, dict(Rough=r, Metallic=metal, Worn=0.35), dict(Tint=c))

    # -- deck boards: each of the thousands of boards shows its own plank of the photographed wood, silvered by the sun
    m = Mat('M_DeckBoards')
    r = m.node('PerInstanceRandom')
    uv = m.hlsl(F2, 'float i = floor(R * 5 * 0.9999), q = frac(R * 57.31); float al = dot(P, normalize(Along)) / 30.48; return float2((i + 0.5 + UV.x / 0.45 * 0.86) / 5, al / 4.92 + q);', R=r, UV=m.uv(), P=m.wpos(), Along=m.axis(0, 1, 0))
    m.out(BASE_COLOR=m.hlsl(F3, 'float v = frac(R * 91.7); float g = dot(A, float3(0.3, 0.59, 0.11)); float3 c = lerp(A, g.xxx, 0.6) * Tint * lerp(0.72, 1.25, v); return c * lerp(0.75, 1.1, N);', R=r, A=(m.tex('Color', T['wood_planks_grey_diff'], uv), 'RGB'),
                             Tint=m.color('Tint', (3.2, 3.15, 3.05)), N=m.hlsl(F1, NOISE, P=m.wpos(), Size=m.num('PatchSize', 260))),
          ROUGHNESS=m.hlsl(F1, 'return saturate(A * 1.05 - Damp);', A=(m.tex('Rough', T['wood_planks_grey_rough'], uv, 'MASKS'), 'R'), Damp=m.num('Damp', 0.05)), SPECULAR=0.35,
          NORMAL=m.hlsl(F3, 'return normalize(float3(N.xy * S, N.z));', N=(m.tex('Normal', T['wood_planks_grey_nor'], uv, 'NORMAL'), 'RGB'), S=m.num('NormalStrength', 1.6)))
    M['DeckBoards'] = m.done()

    # -- boats: glossy gelcoat hulls with bottom paint and a boot stripe, all gently moving
    for name, cc, base, rough, metal in [
        ('BoatHull', True, 'float l = dot(C, float3(0.3, 0.59, 0.11)); float3 st = l < 0.25 ? 0.8 : float3(0.012, 0.035, 0.1); float z = P.z / 30.48; float3 c = lerp(st, C * 0.86, step(0.42, z)); return lerp(float3(0.02, 0.025, 0.035), c, step(0.1, z));', 0.28, 0),
        ('BoatGelcoat', True, 'return C * 0.88;', 0.35, 0), ('BoatTeak', False, 'float3 q = P / 5.0; return float3(0.33, 0.22, 0.13) * (frac(dot(q, normalize(Side))) < 0.08 ? 0.15 : 1.0);', 0.6, 0),
        ('BoatCanvas', False, 'return C * 1.7;', 0.92, 0), ('Stainless', False, 'return float3(0.72, 0.73, 0.75);', 0.16, 1), ('BoatSpar', False, 'return float3(0.6, 0.62, 0.64);', 0.4, 1), ('BoatGlass', False, 'return float3(0.008, 0.011, 0.014);', 0.03, 0)]:
        m = Mat('M_' + name, **(dict(shading_model=unreal.MaterialShadingModel.MSM_CLEAR_COAT) if cc else {}))
        m.out(BASE_COLOR=m.hlsl(F3, base, C=m.vc(), P=m.wpos(), Side=m.axis(0, 1, 0)), ROUGHNESS=rough, METALLIC=metal, SPECULAR={'BoatGlass': 1.0, 'BoatCanvas': 0.12}.get(name, 0.5))
        if cc: m.out(CUSTOM_DATA0=0.9, CUSTOM_DATA1=0.05)
        m.bob(); M[name] = m.done()
    # the Dufour 36 in slip A19: blue bottom, navy boot stripe, a thin line below the deck edge and the "36 Classic" lettering
    m = Mat('M_DufourHull', shading_model=unreal.MaterialShadingModel.MSM_CLEAR_COAT); u = m.uv(); side = m.node('VertexColor')
    mark = m.tex('Mark', T['sign_dufour'], m.hlsl(F2, 'float2 q = float2((U.x + 2.0) / 1.7, (U.y - 0.28) / 1.7); return saturate(float2(C.r > 0.5 ? q.x + 0.5 : 0.5 - q.x, q.y));', U=u, C=side))
    logo = m.tex('Logo', T['logo_a19'], m.hlsl(F2, 'float2 q = float2((U.x + 7.75) / 4.4, (U.y - 0.86) / 2.07); return saturate(float2(C.r > 0.5 ? q.x + 0.5 : 0.5 - q.x, q.y));', U=u, C=side))   # the owner's logo, near the stern
    m.out(BASE_COLOR=m.hlsl(F3, '''
float z = P.z / 30.48; float3 white = 0.84, navy = float3(0.012, 0.03, 0.14);
if (z < 0.1) return float3(0.012, 0.10, 0.30);
if (z > 0.24 && z < 0.55) return navy;
float a = abs(U.x + 2.0), line_ = step(abs(U.y - 0.72), 0.024) * step(-9.0, U.x) * step(U.x, 16.4) * step(1.15, a);
float ink = (1 - Mk.r) * step(a, 0.84) * step(0.29, U.y) * step(U.y, 1.97);
float art = smoothstep(0.35, 0.65, 1 - sqrt(Lg.r)) * step(abs(U.x + 7.75), 2.2) * step(0.86, U.y) * step(U.y, 2.93);
return lerp(lerp(white, navy, saturate(max(line_, ink))), float3(0.014, 0.078, 0.35), art);''', P=m.wpos(), U=u, Lg=(logo, 'RGB'), Mk=(mark, 'RGB')), ROUGHNESS=0.25, SPECULAR=0.5, CUSTOM_DATA0=0.9, CUSTOM_DATA1=0.05)
    m.bob(); M['DufourHull'] = m.done()
    m = Mat('M_BoatName', blend_mode=unreal.BlendMode.BLEND_MASKED); x = m.tex('Name', T['name_a19'], m.uv())
    m.out(BASE_COLOR=m.hlsl(F3, 'return X * 0 + float3(0.014, 0.078, 0.35);', X=(x, 'RGB')), OPACITY_MASK=m.hlsl(F1, 'return 1 - sqrt(X.r);', X=(x, 'RGB')), ROUGHNESS=0.35)
    m.bob(); M['BoatName'] = m.done()
    # the Hunter 49 in slip A40: navy boot stripe with a fine line above, her lettering and emblem, and the ensign
    m = Mat('M_HunterHull', shading_model=unreal.MaterialShadingModel.MSM_CLEAR_COAT)
    m.out(BASE_COLOR=m.hlsl(F3, '''
float z = P.z / 30.48; float3 white = 0.79, navy = float3(0.010, 0.022, 0.095);
if (z < 0.12) return float3(0.012, 0.045, 0.16);
return (z > 0.3 && z < 0.98) || (z > 1.06 && z < 1.14) ? navy : white;''', P=m.wpos()), ROUGHNESS=0.35, SPECULAR=0.5, CUSTOM_DATA0=0.9, CUSTOM_DATA1=0.05)
    m.bob(); M['HunterHull'] = m.done()
    for name, base in (('BoatDecal', '0.79'), ('SternDecal', 'C * 0.88')):   # navy ink on the white of the hull, and on the white of the molding
        m = Mat('M_' + name, shading_model=unreal.MaterialShadingModel.MSM_CLEAR_COAT); x = m.tex('Mark', T['sign_hunter'], m.uv())
        m.out(BASE_COLOR=m.hlsl(F3, 'return lerp(float3(0.010, 0.022, 0.095), %s, X.r);' % base, X=(x, 'RGB'), C=m.vc()), ROUGHNESS=0.35, SPECULAR=0.5, CUSTOM_DATA0=0.9, CUSTOM_DATA1=0.05)
        m.bob(); M[name] = m.done()
    for name, pic in (('BagPrint', 'sign_hunter'), ('Flag', 'sign_flag')):
        m = Mat('M_' + name); m.out(BASE_COLOR=m.hlsl(F3, 'return X * 0.85;', X=(m.tex('Picture', T[pic], m.uv()), 'RGB')), ROUGHNESS=0.85, SPECULAR=0.2); m.bob(); M[name] = m.done()
    m = Mat('M_ClearVinyl', blend_mode=unreal.BlendMode.BLEND_TRANSLUCENT, translucency_lighting_mode=unreal.TranslucencyLightingMode.TLM_SURFACE_PER_PIXEL_LIGHTING)
    m.out(BASE_COLOR=m.hlsl(F3, 'return float3(0.75, 0.8, 0.82);'), ROUGHNESS=0.08, SPECULAR=0.6, OPACITY=0.22)
    m.bob(); M['ClearVinyl'] = m.done()

    # -- seagulls: the wings are modelled flat, and this bends them; each bird sets its own rate, phase and how hard it flaps
    m = Mat('M_Gull', tangent_space_normal=False, shading_model=unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    knob = lambda name, i, v: m.node('ScalarParameter', parameter_name=name, default_value=v, use_custom_primitive_data=True, primitive_data_index=i)
    bird = dict(P=m.node('PreSkinnedPosition'), N=m.node('PreSkinnedNormal'), UV=m.uv(), T=m.node('Time'), Rate=knob('FlapRate', 0, 18), Phase=knob('FlapPhase', 1, 0), Amp=knob('Flapping', 2, 0))
    BEND = """
float a = T * Rate + Phase, up = sin(a), rise = cos(a), sd = P.y < 0 ? -1 : 1, s = max(0, abs(P.y) - 3.5), th = 0; float3 p = P, n = N;
if (UV.y > 0.5) {
  float arm = lerp(0.13, 0.14 + 0.56 * up, Amp), hand = lerp(-0.16, -0.14 - 0.42 * rise, Amp), Y = 3.5, Z = 0;
  for (int q = 0; q < 16; q++) { float m = (q + 0.5) / 16 * s; th = arm * min(1, m / 5) + hand * smoothstep(14, 34, m); Y += cos(th) * s / 16; Z += sin(th) * s / 16; }
  float h = P.z + (P.x - 7) * 0.2 * rise * Amp * s / 55;
  p = float3(P.x - max(0, s - 18) * 0.26 * Amp * saturate(rise), sd * (Y - h * sin(th)), Z + h * cos(th));
  n = float3(N.x, sd * (N.y * sd * cos(th) - N.z * sin(th)), N.y * sd * sin(th) + N.z * cos(th)); }
p.z -= 1.6 * up * Amp;
"""
    def world(v):
        t = m.node('Transform', transform_source_type=unreal.MaterialVectorCoordTransformSource.TRANSFORMSOURCE_LOCAL, transform_type=unreal.MaterialVectorCoordTransform.TRANSFORM_WORLD); m.link(v, t); return t
    vi = m.node('VertexInterpolator'); m.link(world(m.hlsl(F3, BEND + 'return n;', **bird)), vi)
    m.out(BASE_COLOR=m.vc(), ROUGHNESS=0.75, SPECULAR=0.35, NORMAL=vi, WORLD_POSITION_OFFSET=world(m.hlsl(F3, BEND + 'return p - P;', **bird)),
          SUBSURFACE_COLOR=m.hlsl(F3, 'return C * 0.22 * step(0.5, UV.y);', C=m.vc(), UV=m.uv()))
    M['Gull'] = m.done()

    # -- cars
    m = Mat('M_CarPaint', shading_model=unreal.MaterialShadingModel.MSM_CLEAR_COAT)
    m.out(BASE_COLOR=m.inst(), ROUGHNESS=0.35, METALLIC=0.2, CUSTOM_DATA0=1.0, CUSTOM_DATA1=0.03); M['CarPaint'] = m.done()
    M['CarGlass'] = variant('MI_CarGlass', plain, dict(Rough=0.03, Specular=1, Worn=0), dict(Tint=(0.6, 0.6, 0.6)))

    # -- building walls: the website's window drawings over photographed brick, with real reflections in the glass
    m = Mat('M_Facade')
    u = m.uv(); fc = m.tex('Facade', T['facade_brick'], u); rep = m.color('PhotoRepeat', (6, 6, 1))
    uv = m.hlsl(F2, 'return U * Rep.xy;', U=u, Rep=rep); ph = m.tex('Photo', T['red_brick_03_diff'], uv); nor = m.tex('PhotoNormal', T['red_brick_03_nor'], uv, 'NORMAL'); use = m.num('UsePhoto', 1)
    glass = m.hlsl(F1, 'float mx = max(F.r, max(F.g, F.b)); float blue = saturate((F.b - F.r) * 14 - 0.05); return A * max(blue, step(mx, 0.035)) * step(mx, 0.6);', F=(fc, 'RGB'), A=(fc, 'A'))
    m.out(BASE_COLOR=m.hlsl(F3, 'float a = lerp(1, A, Use); float3 c = lerp(Ph * Tint, F, a) * lerp(1, C, 1 - G); c = lerp(c, dot(c, float3(0.3, 0.59, 0.11)), 0.22) * 0.88; return lerp(c, c * 0.35, G);', F=(fc, 'RGB'), A=(fc, 'A'), Ph=(ph, 'RGB'), Tint=m.color('PhotoTint', (1, 1, 1)), C=m.vc(), Use=use, G=glass),
          ROUGHNESS=m.hlsl(F1, 'return lerp(0.88, 0.06, G);', G=glass), SPECULAR=m.hlsl(F1, 'return lerp(0.4, 1, G);', G=glass),
          NORMAL=m.hlsl(F3, 'return normalize(float3(N.xy * (1 - lerp(1, A, Use)), 1));', N=(nor, 'RGB'), A=(fc, 'A'), Use=use),
          EMISSIVE_COLOR=m.hlsl(F3, 'float2 cell = floor(U * 2) + floor(P.xy / 900); float h = frac(sin(dot(cell, float2(12.99, 78.23))) * 43758.5); return G * step(h, 0.38) * Lit * float3(1, 0.62, 0.3);', U=u, P=m.wpos(), G=glass, Lit=m.num('LitWindows', 0)))
    facade = m.done()
    lit = dict(golden=0.35, afternoon=0, dusk=2.5)[TIME_OF_DAY]
    for k, f in LAY['facades'].items():
        s, c, tx = dict(UsePhoto=1 if f['photo'] else 0, LitWindows=lit), {}, dict(Facade=T['facade_' + k])
        if f['photo']: c = dict(PhotoRepeat=f['repeat'] + [1], PhotoTint=f['tint']); tx.update(Photo=T[f['photo'] + '_diff'], PhotoNormal=T[f['photo'] + '_nor'])
        M['Facade_' + k] = variant('MI_Facade_' + k, facade, s, c, tx)

    # -- shingled roofs
    m = Mat('M_RoofShingle')
    uv = m.hlsl(F2, 'return U / 9.0;', U=m.uv())
    m.out(BASE_COLOR=m.hlsl(F3, 'return A * Gain * C;', A=(m.tex('Color', T['roof_slates_02_diff'], uv), 'RGB'), Gain=m.color('Gain', [g * 1.2 for g in LAY['shingle_gain']]), C=m.vc()), ROUGHNESS=0.85, NORMAL=(m.tex('Normal', T['roof_slates_02_nor'], uv, 'NORMAL'), 'RGB'))
    M['RoofShingle'] = m.done()
    m = Mat('M_HouseRoof'); m.out(BASE_COLOR=m.inst(), ROUGHNESS=0.9); M['HouseRoof'] = m.done()

    # -- the seawall photo, the fence, the simple trees
    m = Mat('M_Seawall', two_sided=True)
    m.out(BASE_COLOR=(m.tex('Color', T['seawall'], m.uv()), 'RGB'), ROUGHNESS=m.hlsl(F1, 'return lerp(0.25, 0.9, saturate((P.z - 10) / 60));', P=m.wpos())); M['Seawall'] = m.done()
    m = Mat('M_FencePanel', two_sided=True, blend_mode=unreal.BlendMode.BLEND_MASKED, opacity_mask_clip_value=0.45)
    x = m.tex('Color', T['fence'], m.uv()); m.out(BASE_COLOR=(x, 'RGB'), OPACITY_MASK=(x, 'A'), ROUGHNESS=0.42); M['FencePanel'] = m.done()
    m = Mat('M_Leaves', two_sided=True, blend_mode=unreal.BlendMode.BLEND_MASKED, opacity_mask_clip_value=0.4, shading_model=unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    x = m.tex('Color', T['leaves'], m.uv()); c = m.hlsl(F3, 'return A * I * 0.55;', A=(x, 'RGB'), I=m.inst())
    m.out(BASE_COLOR=c, SUBSURFACE_COLOR=c, OPACITY_MASK=(x, 'A'), ROUGHNESS=0.7); M['Leaves'] = m.done()
    m = Mat('M_TreeCore'); m.out(BASE_COLOR=m.inst(), ROUGHNESS=1.0, SPECULAR=0.1); M['TreeCore'] = m.done()

    # -- lights and signs
    m = Mat('M_Glow'); m.out(BASE_COLOR=m.color('Tint', (1, 0.95, 0.85)), EMISSIVE_COLOR=m.hlsl(F3, 'return C * B;', C=m.color('Glow', (1, 0.72, 0.4)), B=m.num('Brightness', 5)), ROUGHNESS=0.3); glow = m.done()
    b = dict(golden=6, afternoon=1.5, dusk=22)[TIME_OF_DAY]
    M['DockLight'] = variant('MI_DockLight', glow, dict(Brightness=dict(golden=1500, afternoon=2500, dusk=30)[TIME_OF_DAY]), dict(Glow=(1, 0.5, 0.05), Tint=(0.9, 0.5, 0.05))); M['LampGlow'] = variant('MI_LampGlow', glow, dict(Brightness=b * 1.4))
    m = Mat('M_Sign'); x = m.tex('Color', T['sign_slips'], m.uv()); m.out(BASE_COLOR=m.hlsl(F3, 'return A * 0.8;', A=(x, 'RGB')), ROUGHNESS=0.35); sign = m.done()
    M['Sign_slips'] = sign; M['Sign_lighthouse'] = variant('MI_Sign_lighthouse', sign, textures=dict(Color=T['sign_lighthouse'])); M['Sign_letters'] = variant('MI_Sign_letters', sign, textures=dict(Color=T['sign_letters']))
    M['PoolWater'] = variant('MI_PoolWater', plain, dict(Rough=0.04, Worn=0), dict(Tint=(0.35, 0.8, 0.9)))

    # -- the river: Unreal's single-layer water, so light really enters it, with Lumen reflections and drifting ripples
    m = Mat('M_River', shading_model=unreal.MaterialShadingModel.MSM_SINGLE_LAYER_WATER)
    w, tm = m.wpos(), m.node('Time')
    pan = lambda size, dx, dy: m.hlsl(F2, 'return P.xy / Size + float2(DX, DY) * T;', P=w, T=tm, Size=m.num('Size%d' % size, size), DX=m.num('DriftX%d' % size, dx), DY=m.num('DriftY%d' % size, dy))
    n1 = m.tex('Ripples', T['water_ripples_n'], pan(620, 0.021, 0.012), 'NORMAL'); n2 = m.tex('Ripples', T['water_ripples_n'], pan(1730, -0.008, 0.011), 'NORMAL')
    n3 = m.tex('Swell', T['water_swell_n'], pan(5200, 0.004, 0.0025), 'NORMAL'); n4 = m.tex('Swell', T['water_swell_n'], pan(23000, 0.0006, 0.0011), 'NORMAL')
    gust = m.hlsl(F1, NOISE, P=m.hlsl(F3, 'return P + float3(T * 60, T * 35, 0);', P=w, T=tm), Size=m.num('GustSize', 9000))
    m.out(BASE_COLOR=m.color('Surface', (0, 0, 0)), METALLIC=0.0, SPECULAR=0.255,
          ROUGHNESS=m.hlsl(F1, 'return lerp(0.03, 0.12, saturate(D / 60000)) + 0.03 * G;', D=m.node('PixelDepth'), G=gust),
          NORMAL=m.hlsl(F3, 'float f = 1 / (1 + D / 9000); float g = lerp(0.35, 1.25, smoothstep(0.35, 0.7, G)); float2 n = (A.xy * 0.55 * f + B.xy * 0.75 * lerp(0.4, 1, f)) * g + C.xy * 0.6 + E.xy * 0.35; return normalize(float3(n * Chop, 1));',
                        A=(n1, 'RGB'), B=(n2, 'RGB'), C=(n3, 'RGB'), E=(n4, 'RGB'), D=m.node('PixelDepth'), G=gust, Chop=m.num('Chop', 0.55)))
    s = m.node('SingleLayerWaterMaterialOutput')   # the tea-brown green of the Trent and Neuse
    m.link(m.color('Scatter', (0.0011, 0.0016, 0.0013)), s, 'ScatteringCoefficients'); m.link(m.color('Absorb', (0.0105, 0.0062, 0.0088)), s, 'AbsorptionCoefficients'); m.link(m.num('PhaseG', 0.3), s, 'PhaseG')
    M['River'] = m.done()
    m = Mat('M_RiverBed'); m.out(BASE_COLOR=m.color('Tint', (0.05, 0.042, 0.03)), ROUGHNESS=0.95); M['RiverBed'] = m.done()
    log('materials', len(M)); return M


# ------------------------------------------------------------------ the level
actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)


def spawn(cls, label, folder, loc=(0, 0, 0), rot=(0, 0, 0)):  # rot = pitch, yaw, roll
    a = actors.spawn_actor_from_class(cls, unreal.Vector(*loc), unreal.Rotator(pitch=rot[0], yaw=rot[1], roll=rot[2]))
    a.set_actor_label(label); a.set_folder_path('Marina/' + folder); return a


def dress(mesh, name, M):
    for i, want in enumerate(mesh.get_editor_property('static_materials')):
        slot = str(want.get_editor_property('imported_material_slot_name')); key = slot if slot in M else str(want.get_editor_property('material_slot_name'))
        if key in M: mesh.set_material(i, M[key])
        else: warn('no material for', name, slot)


SOLID = {'dock_walkable', 'gangways', 'land', 'far_shore', 'fence_panels', 'pedestal', 'piling', 'riverwalk', 'streets', 'gazebo', 'trestle', 'road_bridge', 'lamp_post', 'car', 'urinal'}
FLAT = {'land', 'far_shore', 'riverwalk', 'streets', 'dock_walkable', 'signs_slips', 'signs_letters', 'seawall', 'piling', 'piling_cap', 'lamp_post', 'lamp_glass', 'pedestal_light', 'railroad_tie', 'gull_fly', 'gull_stand', 'gull_head', 'boat_dufour_36', 'boat_hunter_49'}   # few triangles: Nanite would not help (and the Dufour and the Hunter have see-through windows)
FOLDERS = [('boat_', 'Boats'), ('tree_', 'Trees'), ('far_', 'Distance'), ('walls_', 'Downtown'), ('roofs_', 'Downtown'), ('building', 'Downtown'), ('steeples', 'Downtown'), ('car', 'Downtown'), ('streets', 'Downtown'),
           ('rail', 'Railroad'), ('trestle', 'Railroad'), ('land', 'Ground'), ('riverwalk', 'Ground'), ('seawall', 'Ground'), ('fence', 'Ground'), ('lamp', 'Ground'), ('gazebo', 'Ground'), ('pool', 'Ground')]
folder_of = lambda n: next((f for p, f in FOLDERS if n.startswith(p)), 'Docks')


def prepare(meshes, M):
    sm = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
    for n, mesh in meshes.items():
        dress(mesh, n, M)
        solid = n in SOLID or n.startswith('walls_')
        body = mesh.get_editor_property('body_setup')
        if body: body.set_editor_property('collision_trace_flag', unreal.CollisionTraceFlag.CTF_USE_COMPLEX_AS_SIMPLE if solid else unreal.CollisionTraceFlag.CTF_USE_DEFAULT)
        elif solid: warn('no collision body on', n)
        ns = sm.get_nanite_settings(mesh); want = n not in FLAT
        if ns.get_editor_property('enabled') != want:
            ns.set_editor_property('enabled', want); sm.set_nanite_settings(mesh, ns, True)
        EAL.save_loaded_asset(mesh, False)


def collide(comp, on):
    comp.set_collision_profile_name('BlockAll' if on else 'NoCollision')


def transforms(rows, extra=None):
    out = []
    for r in rows:
        t = unreal.Transform(); t.translation = unreal.Vector(*r[0:3]); t.rotation = unreal.Quat(*r[3:7]); t.scale3d = unreal.Vector(*r[7:10])
        out.append(extra.multiply(t) if extra else t)
    return out


def copies(name, mesh, rows, colors=None, solid=False, label=None, extra=None):
    a = spawn(unreal.MarinaCopies, label or name, folder_of(name))
    a.fill(mesh, transforms(rows, extra), [unreal.LinearColor(c[0], c[1], c[2], 1) for c in (colors or [])])
    c = a.get_editor_property('copies'); collide(c, solid); return c


def swap_for(name, mesh):
    s = SWAP.get(name)
    if not s: return mesh, None
    new = unreal.load_asset(s['mesh'])
    if not isinstance(new, unreal.StaticMesh): warn('SWAP: no Static Mesh at', s['mesh'], '- keeping', name); return mesh, None
    a, b = mesh.get_bounding_box(), new.get_bounding_box(); turn = s.get('turn', 0); q = round(turn / 90) % 2
    size = lambda x: [x.max.x - x.min.x, x.max.y - x.min.y, x.max.z - x.min.z]
    k = max(size(a)[0:2]) / max(1, max(size(b)[0:2])) if s.get('fit', True) else 1
    k = [w / o for w, o in zip(s['size'], size(b))] if 'size' in s else [k] * 3
    t = unreal.Transform(); t.rotation = unreal.Rotator(yaw=turn).quaternion(); t.scale3d = unreal.Vector(*k); t.translation = unreal.Vector(0, 0, s.get('lift', 0) - (b.min.z * k[2] if 'size' in s else 0))
    log('SWAP', name, '->', s['mesh'], 'scale %.2f %.2f %.2f' % tuple(k)); return new, t


def grown_trees():
    d = ROOT + '/Trees'
    if not EAL.does_directory_exist(d): return []
    found = [unreal.load_asset(str(a)) for a in EAL.list_assets(d, False)]
    return [t for t in found if isinstance(t, unreal.StaticMesh) and t.get_name().startswith('SM_Tree_')]


def place_trees(meshes, grown):
    I, C = LAY['instances'], LAY['instance_colors']
    if not grown:
        warn('realistic trees are not available, using the simple ones')
        for n in ('tree_trunk', 'tree_core', 'tree_leaves', 'far_tree_core', 'far_tree_leaves'): copies(n, meshes[n], I[n], C.get(n))
        return
    log('trees:', [t.get_name() for t in grown])
    import random; rng = random.Random(7)
    for src, base, tall in (('tree_leaves', 5 * FT, 1.3), ('far_tree_leaves', None, 1.25)):
        lots = [[] for _ in grown]
        for r in I[src]:
            ground = base if base is not None else (4 * FT if r[1] > 0 else 5 * FT)
            k = rng.randrange(len(grown)); box = grown[k].get_bounding_box(); high = box.max.z
            s = (r[2] + r[9] * FT - ground) * tall / max(1, high) * rng.uniform(0.9, 1.15); a = rng.uniform(0, math.pi)
            lots[k].append([r[0], r[1], ground - 6, 0, 0, math.sin(a), math.cos(a), s, s, s * rng.uniform(0.92, 1.08)])
        for k, rows in enumerate(lots):
            if rows: copies(src, grown[k], rows, label='%s_%s' % ('trees' if base else 'distant_trees', grown[k].get_name()[8:]))


LOOK = {  # sun height and warmth, exposure, how bright the dock lights are
    'golden':    dict(elev=9.0, lux=60000, temp=4700, haze=0.012, lamp=60, ev=(8.5, 12.5), bias=0.35, clouds=True),
    'afternoon': dict(elev=35.0, lux=100000, temp=5800, haze=0.008, lamp=0, ev=(11, 14.5), bias=0.2, clouds=True),
    'dusk':      dict(elev=-2.2, lux=100000, temp=5000, haze=0.02, lamp=1300, ev=(2.0, 8.0), bias=-0.4, clouds=True),
}


def sky():
    L = LOOK[TIME_OF_DAY]; ts = LAY['sun']['to_sun']; az = math.degrees(math.atan2(ts[1], ts[0]))
    sun = spawn(unreal.DirectionalLight, 'Sun', 'Sky', (0, 0, 5000), (-L['elev'], az + 180, 0)); c = sun.get_component_by_class(unreal.DirectionalLightComponent)
    for k, v in dict(mobility=unreal.ComponentMobility.MOVABLE, intensity=L['lux'], use_temperature=True, temperature=L['temp'], atmosphere_sun_light=True, light_source_angle=0.6, cast_cloud_shadows=False,
                     enable_light_shaft_bloom=True, bloom_scale=0.06).items(): c.set_editor_property(k, v)
    spawn(unreal.SkyAtmosphere, 'Sky Atmosphere', 'Sky')
    s = spawn(unreal.SkyLight, 'Sky Light', 'Sky', (0, 0, 3000)).get_component_by_class(unreal.SkyLightComponent)
    s.set_editor_property('mobility', unreal.ComponentMobility.MOVABLE); s.set_editor_property('real_time_capture', True); s.set_editor_property('intensity', 1.25); s.set_editor_property('lower_hemisphere_is_black', False)
    f = spawn(unreal.ExponentialHeightFog, 'Haze', 'Sky').get_component_by_class(unreal.ExponentialHeightFogComponent)
    for k, v in dict(fog_density=L['haze'], fog_height_falloff=0.12, start_distance=3000, enable_volumetric_fog=True, volumetric_fog_scattering_distribution=0.7).items(): f.set_editor_property(k, v)
    if L['clouds']:
        cl = spawn(unreal.VolumetricCloud, 'Clouds', 'Sky').get_component_by_class(unreal.VolumetricCloudComponent)
        mat = unreal.load_asset('/Engine/EngineSky/VolumetricClouds/m_SimpleVolumetricCloud_Inst')
        if mat: cl.set_editor_property('material', mat)
    pp = spawn(unreal.PostProcessVolume, 'Camera Look', 'Sky'); pp.set_editor_property('unbound', True); st = pp.get_editor_property('settings')
    for k, v in dict(auto_exposure_min_brightness=L['ev'][0], auto_exposure_max_brightness=L['ev'][1], auto_exposure_bias=L['bias'], bloom_intensity=0.45, vignette_intensity=0.35, film_slope=0.9, film_toe=0.52,
                     lumen_scene_detail=2.0, lumen_final_gather_quality=2.0, lumen_reflection_quality=2.0, lumen_max_trace_distance=60000.0, lumen_scene_view_distance=60000.0, lumen_max_reflection_bounces=2,
                     motion_blur_amount=0.15, color_saturation=unreal.Vector4(1.04, 1.04, 1.04, 1)).items():
        try: st.set_editor_property(k, v); st.set_editor_property('override_' + k, True)
        except Exception as e: warn('camera setting', k, e)
    pp.set_editor_property('settings', st)
    return L


def lights(L):
    if not L['lamp']: return
    spots = [(r[0], r[1], r[2] + 3.2 * FT, 1.0) for r in LAY['instances']['pedestal']] + [(r[0], r[1], r[2] + 11.6 * FT, 3.0) for r in LAY['instances']['lamp_glass']]
    for i, (x, y, z, k) in enumerate(spots):
        c = spawn(unreal.PointLight, 'Light_%03d' % i, 'Lights', (x, y, z + 14)).get_component_by_class(unreal.PointLightComponent)
        for p, v in dict(mobility=unreal.ComponentMobility.MOVABLE, intensity_units=unreal.LightUnits.CANDELAS, intensity=L['lamp'] * k * 0.12, attenuation_radius=650 * math.sqrt(k), use_temperature=True, temperature=2900,
                         cast_shadows=k > 1, source_radius=12, volumetric_scattering_intensity=0.5).items(): c.set_editor_property(p, v)


def build(meshes, M):
    lvl = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem); path = ROOT + '/Marina'
    if EAL.does_asset_exist(path):
        lvl.load_level(path); actors.destroy_actors([a for a in actors.get_all_level_actors() if isinstance(a, unreal.Volume) or not isinstance(a, (unreal.WorldSettings, unreal.Brush))])
    else: lvl.new_level(path)
    L = sky(); I, C = LAY['instances'], LAY['instance_colors']; grown = grown_trees()
    for n, mesh in meshes.items():
        if n in I or n.startswith(('train_', 'gull_')): continue
        a = spawn(unreal.StaticMeshActor, n, folder_of(n)); c = a.static_mesh_component; c.set_static_mesh(mesh)
        collide(c, n in SOLID or n.startswith('walls_'))
        if n == 'dock_walkable': a.set_actor_hidden_in_game(True); c.set_editor_property('cast_shadow', False); c.set_visibility(False)
        if n in ('land', 'far_shore', 'riverwalk', 'streets'): c.set_editor_property('cast_shadow', False)
    for n in I:
        if n.startswith(('tree_', 'far_tree_')): continue
        mesh, extra = swap_for(n, meshes[n]); copies(n, mesh, I[n], C.get(n), solid=n in SOLID, extra=extra)
    place_trees(meshes, grown)
    # river and river bed
    for label, mat, z in (('river', 'River', 0), ('river_bed', 'RiverBed', -13 * FT)):
        a = spawn(unreal.StaticMeshActor, label, 'River', (0, 0, z)); c = a.static_mesh_component; c.set_static_mesh(unreal.load_asset('/Engine/BasicShapes/Plane')); c.set_material(0, M[mat])
        a.set_actor_scale3d(unreal.Vector(21000, 21000, 1)); collide(c, False); c.set_editor_property('cast_shadow', False)
        try: c.set_editor_property('affect_distance_field_lighting', False)
        except Exception: pass
    lights(L)
    t = spawn(unreal.MarinaTrain, 'Freight Train', 'Railroad')
    loco, fit = swap_for('train_loco', meshes['train_loco']); t.set_editor_property('loco', loco)
    if fit: t.set_editor_property('loco_fit', fit)
    t.set_editor_property('cars', [meshes['train_hopper_' + k] for k in 'abcd']); t.set_editor_property('track', [unreal.Vector(*p) for p in LAY['train_track']])
    gulls(meshes)
    i = spawn(unreal.MarinaInfo, 'Slip Names', 'Docks'); i.set_editor_property('slip_keys', [s['key'] for s in LAY['slips']]); i.set_editor_property('slip_spots', [unreal.Vector(*s['stand']) for s in LAY['slips']])
    s = LAY['start']; p = s['at']; spawn(unreal.PlayerStart, 'Start (head of C Dock)', 'Docks', (p[0], p[1], p[2] + 95), (0, start_dock()[0], 0))
    cameras()
    world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world(); world.get_world_settings().set_editor_property('default_game_mode', unreal.MarinaGameMode)
    lvl.save_current_level(); EAL.save_directory(ROOT, True, True)
    log('level saved with', len(actors.get_all_level_actors()), 'actors')


def gulls(meshes):  # circling over the river and the docks, standing on the boards and the pedestals, and resting on the water
    import random; rng = random.Random(5); yaw, on, L = start_dock(); V = unreal.Vector
    g = spawn(unreal.MarinaGulls, 'Seagulls', 'Gulls')
    for k, n in (('fly_mesh', 'gull_fly'), ('stand_mesh', 'gull_stand'), ('head_mesh', 'gull_head')): g.set_editor_property(k, meshes[n])
    g.set_editor_property('neck', V(*LAY['gull_head']))
    g.set_editor_property('circles', [V(*on(L * f, a)[:2], z) for f, a, z in ((0.12, 500, 2300), (0.2, -900, 2600), (0.45, 1500, 2100), (0.5, -1200, 2500), (0.8, 0, 2300), (1.0, 900, 1500), (1.08, -700, 1000), (1.15, 1800, 1300),
                                          (1.2, -2500, 1800), (0.9, 5200, 1700), (0.6, 6500, 2200), (0.35, -4200, 2400), (1.35, 300, 900), (0.0, 3200, 2600))])
    e = LAY['docks'][0]['outline']; e = ((e[1][0] + e[2][0]) / 2, (e[1][1] + e[2][1]) / 2, e[1][2] + 1.5)   # the river end of A Dock, close to the railroad bridge
    spots = [(e[0], e[1] - 60, e[2], 118), (e[0] - 5, e[1] - 150, e[2], 98)]
    for f, a in ((0.33, 70), (0.335, -40), (0.62, 85), (0.86, -80), (0.9, 60), (0.965, 45), (0.972, -30), (0.985, 80)): p = on(L * f, a); spots.append((p[0], p[1], p[2] + 1.5, rng.uniform(0, 360)))
    for i in (12, 47, 73, 88, 109, 131, 150, 171, 196): p = LAY['instances']['pedestal'][i]; spots.append((p[0], p[1], p[2] + 111.6, rng.uniform(0, 360)))
    for f, a in ((1.03, 500), (1.04, 640), (1.035, 760), (1.1, -900), (0.9, 5400), (0.88, 5600), (1.2, 1500), (1.21, 1720)): p = on(L * f, a); spots.append((p[0], p[1], -10.5, rng.uniform(0, 360)))   # afloat, legs under water
    g.set_editor_property('perches', [unreal.Transform(V(x, y, z), unreal.Rotator(yaw=q), V(1, 1, 1)) for x, y, z, q in spots])


def start_dock():  # the dock below the starting gangway: its yaw, and a function giving points along its middle
    p = LAY['start']['at']; o = min((d['outline'] for d in LAY['docks']), key=lambda q: min(math.hypot(v[0] - p[0], v[1] - p[1]) for v in q))
    a, b = max(((o[i], o[(i + 1) % len(o)]) for i in range(len(o))), key=lambda e: math.dist(e[0], e[1]))
    if a[1] > b[1]: a, b = b, a
    L = math.dist(a, b); ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L; side = [(v[0] - a[0]) * -uy + (v[1] - a[1]) * ux for v in o]; mid = (min(side) + max(side)) / 2
    return math.degrees(math.atan2(uy, ux)), (lambda d, across=0: (a[0] + ux * d - uy * (mid + across), a[1] + uy * d + ux * (mid + across), a[2])), L


def cameras():  # viewpoints for stills; the -MarinaShots option photographs each one
    slip = {s['key']: s for s in LAY['slips']}; p = LAY['start']['at']; g = min(LAY['gangways'], key=lambda q: abs(q['top'][0] - p[0]))
    yaw, on, L = start_dock(); b = slip.get('B23', LAY['slips'][60])['stand']; up = lambda q, h: (q[0], q[1], q[2] + h)
    views = [('01_riverwalk', (p[0], p[1] - 500, p[2] + 200), (-4, yaw), 80), ('02_gangway', (g['top'][0], g['top'][1] - 120, g['top'][2] + 165), (-8, yaw), 85), ('03_c_dock', up(on(900), 160), (-3, yaw), 80),
             ('04_west_from_c', up(on(L * 0.45), 160), (0, 165), 75), ('05_boards', up(on(1500, 30), 40), (-8, yaw + 6), 65), ('06_slip', up(b, 160), (-4, 205), 80),
             ('07_downtown', up(on(L * 0.8), 170), (3, yaw - 180), 70), ('08_aerial', (p[0] + 9000, p[1] + 24000, 5200), (-15, -112), 65), ('09_high', (p[0] - 2000, p[1] + 14000, 11000), (-38, -80), 70)]
    # the train where it is when this picture is taken (about 35 seconds after the start), and a power pedestal from its slip and from the dock
    t = min(LAY['train_track'], key=lambda q: abs(q[1] - 23000)); views.append(('04b_train', (t[0] + 4200, t[1] + 3000, 420), (3, 205), 75))
    q = LAY['instances']['pedestal'][60]; turn = 2 * math.atan2(q[5], q[6])
    for name, a in (('10_pedestal', turn + math.radians(35)), ('11_pedestal_dock', turn - math.radians(35))):
        views.append((name, (q[0] + 185 * math.cos(a), q[1] + 185 * math.sin(a), q[2] + 115), (-17, math.degrees(a) + 180), 55))
    u = LAY['instances']['urinal'][0]; turn = 2 * math.atan2(u[5], u[6]) + math.pi / 2   # its front
    for name, a, far, h, fov in (('12_urinal', turn - 0.6, 210, 125, 50), ('13_urinal_dock', turn - 1.1, 520, 165, 60)):
        views.append((name, (u[0] + far * math.cos(a), u[1] + far * math.sin(a), u[2] + h), (math.degrees(math.atan2(92 - h, far)), math.degrees(a) + 180), fov))
    b = LAY['instances']['boat_dufour_36'][0]; fore = 2 * math.atan2(b[5], b[6])   # the Dufour: from the dock, over its stern, and from its cockpit rail
    for name, a, far, h, look, fov in (('14_dufour_bow', 0.4, 1000, 330, 170, 62), ('15_dufour_stern', math.pi - 0.38, 1080, 430, 150, 58), ('16_dufour_cockpit', math.pi - 0.3, 720, 330, 190, 55)):
        views.append((name, (b[0] + far * math.cos(fore + a), b[1] + far * math.sin(fore + a), h), (math.degrees(math.atan2(look - h, far)), math.degrees(fore + a) + 180), fov))
    spot = lambda x, y, z: (b[0] + x * math.cos(fore) - y * math.sin(fore), b[1] + x * math.sin(fore) + y * math.cos(fore), z)   # cm ahead of and to the right of the middle of the boat
    for name, eye, look, fov in (('17_dufour_logo', spot(-300, 560, 150), spot(-225, 175, 60), 48), ('18_dufour_logo_port', spot(-270, -440, 130), spot(-225, -175, 60), 70), ('19_dufour_name', spot(-900, 30, 230), spot(-385, 0, 80), 45)):
        views.append((name, eye, (math.degrees(math.atan2(look[2] - eye[2], math.dist(look[:2], eye[:2]))), math.degrees(math.atan2(look[1] - eye[1], look[0] - eye[0]))), fov))
    h = LAY['instances']['boat_hunter_49'][0]; fore = 2 * math.atan2(h[5], h[6])   # the Hunter: places in feet ahead of, to the right of and above her middle
    spot = lambda x, y, z: (h[0] + (x * math.cos(fore) - y * math.sin(fore)) * FT, h[1] + (x * math.sin(fore) + y * math.cos(fore)) * FT, z * FT)
    for name, eye, look, fov in (('20_hunter_stern', spot(-46, 9, 12), spot(-20, 0, 6.5), 50), ('21_hunter_dock', spot(-36, -14, 7.6), spot(-14, 0, 6.5), 78), ('22_hunter_quarter', spot(-44, 34, 20), spot(-6, 0, 7), 50),
                                 ('23_hunter_river', spot(56, 34, 14), spot(0, 0, 10), 60), ('24_hunter_cockpit', spot(-24, 1.5, 10.2), spot(-8, -0.5, 6.5), 80), ('25_hunter_port', spot(2, -62, 14), spot(0, 0, 12), 62), ('26_hunter_letters', spot(-12, 26, 5.5), spot(-9, 6, 4.2), 62)):
        views.append((name, eye, (math.degrees(math.atan2(look[2] - eye[2], math.dist(look[:2], eye[:2]))), math.degrees(math.atan2(look[1] - eye[1], look[0] - eye[0]))), fov))
    for name, loc, (pitch, yaw), fov in views:
        a = spawn(unreal.CameraActor, name, 'Cameras', loc, (pitch, yaw, 0)); c = a.camera_component; c.set_editor_property('field_of_view', fov); c.set_editor_property('constrain_aspect_ratio', False)
        a.set_editor_property('tags', ['Shot', name])


def check(meshes):  # does Unreal agree with the export about size and position?
    d = os.path.join(IMPORT, 'meshes'); import struct
    for n, mesh in meshes.items():
        raw = open(os.path.join(d, n + '.glb'), 'rb').read(); k = struct.unpack_from('<I', raw, 12)[0]; j = json.loads(raw[20:20 + k])
        acc = [j['accessors'][q['attributes']['POSITION']] for q in j['meshes'][0]['primitives']]
        lo = [min(a['min'][i] for a in acc) * 100 for i in (0, 2, 1)]; hi = [max(a['max'][i] for a in acc) * 100 for i in (0, 2, 1)]; b = mesh.get_bounding_box()
        off = max(abs(x - y) for x, y in zip(lo + hi, [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z]))
        if off > max(1.0, 1e-4 * max(map(abs, lo + hi))): warn('size check: %s is off by %.1f cm' % (n, off))
    log('size check done')


def main():
    if TIME_OF_DAY not in LOOK: raise RuntimeError('TIME_OF_DAY must be one of ' + ', '.join(LOOK))
    T = import_textures(); meshes = import_meshes(); check(meshes); M = materials(T); prepare(meshes, M); build(meshes, M)
    log('FINISHED with %d warnings' % len(warnings))
    for w in warnings: log('  warning:', w)


try: main()
except Exception:
    unreal.log_error('MARINA FAILED ' + traceback.format_exc())
if os.environ.get('MARINA_QUIT'): unreal.SystemLibrary.quit_editor()
