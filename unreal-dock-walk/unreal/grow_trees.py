"""Grow realistic trees with the Procedural Vegetation Editor that ships with Unreal, and save them as Static Meshes
in /Game/Marina/Trees. Runs inside the editor (see build_marina.ps1). If anything here fails, setup_marina.py falls
back to the simple trees exported from the website."""
import time, traceback
import unreal

FOLDER = '/Game/Marina/Trees'
WANT = ['Deciduous_Tree']                             # which of the engine's sample plants to grow (part of the name)
LIMIT = 600                                            # seconds before giving up on one step


def log(*a): unreal.log('TREES ' + ' '.join(str(x) for x in a))


def wait(result, what):
    t0 = time.time()
    while not result.is_complete:
        if time.time() - t0 > LIMIT: raise RuntimeError(what + ' took too long')
        yield
    if result.error: raise RuntimeError('%s: %s' % (what, result.error))
    log(what, 'finished in %.0f s' % (time.time() - t0))


def steps():
    sub = unreal.get_editor_subsystem(unreal.ProceduralVegetationEditorSubsystem)
    samples = [str(a) for a in sub.list_assets('/ProceduralVegetationEditor')]
    log('samples:', samples)
    log('support:', sub.get_export_support())
    for want in WANT:
        path = next((a for a in samples if want in a.split('.')[-1]), None)
        if not path: log('no sample for', want); continue
        name = 'SM_Tree_' + want.replace('_Tree', '')
        if unreal.EditorAssetLibrary.does_asset_exist(FOLDER + '/' + name): log(name, 'already grown'); continue
        try:
            graph = sub.create_graph('PVE_' + want, FOLDER + '/Graphs', unreal.load_asset(path))
            yield from wait(sub.execute_graph(graph), 'growing ' + want)
            nodes = sub.get_export_settings(graph)
            node = nodes[0]
            st = node.settings.copy()
            st.set_editor_property('content_browser_folder', unreal.DirectoryPath(path=FOLDER))
            st.set_editor_property('mesh_name', name)
            st.set_editor_property('export_mesh_type', unreal.PVExportMeshType.STATIC_MESH)
            st.set_editor_property('replace_policy', unreal.PVAssetReplacePolicy.REPLACE)
            log('exporting', want, 'from', node)
            yield from wait(sub.export_with_settings(graph, node.node_name if hasattr(node, 'node_name') else '', st, True, True), 'exporting ' + want)
        except Exception:
            unreal.log_warning('TREES ' + want + ' failed: ' + traceback.format_exc())
    log('assets:', list(unreal.EditorAssetLibrary.list_assets(FOLDER, True)))


gen = steps()
handle = None


def tick(_):
    try:
        next(gen)
    except StopIteration:
        finish()
    except Exception:
        unreal.log_error('TREES ' + traceback.format_exc()); finish()


def finish():
    unreal.unregister_slate_post_tick_callback(handle)
    log('DONE')
    unreal.SystemLibrary.quit_editor()


handle = unreal.register_slate_post_tick_callback(tick)
