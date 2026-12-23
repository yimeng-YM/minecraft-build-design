"""`mcb selftest`: offline end-to-end check of the kit, needing nothing but Python + numpy + Pillow.

Builds the starter project on flat ground in Chinese and in English (design -> export -> verify -> materials ->
release), re-reads the schematic independently, writes the site into a vanilla save and reads it back with the
world reader, and parses F3 text. Prints one line per check; exit code 0 when everything passed.
"""
from __future__ import annotations
import shutil, tempfile, time, traceback
from pathlib import Path
from .util import log


def selftest(keep=False, shots=False):
    import importlib.util, sys
    missing = [m for m in ('numpy', 'PIL') if importlib.util.find_spec(m) is None]
    if missing:
        req = Path(__file__).resolve().parent.parent / 'requirements.txt'
        log(f'SELFTEST NOT RUN - missing {", ".join(missing)}: "{sys.executable}" -m pip install -r "{req}"')
        return False
    results = []
    tmp = Path(tempfile.mkdtemp(prefix='mcbuild-selftest-'))

    def check(name, fn):
        t0 = time.time()
        try:
            info = fn()
            results.append((name, True, info))
            log(f'[ok] {name}  {info or ""}  ({time.time() - t0:.1f}s)')
        except BaseException as e:                                   # noqa: BLE001 - report everything
            results.append((name, False, repr(e)))
            log(f'[FAIL] {name}: {e!r}')
            traceback.print_exc()

    def data():
        from .registry import parse, facts, display_name, set_version
        from .util import default_version
        set_version(default_version())
        st = parse('oak_stairs[facing=east,half=top]')
        f = facts(st)
        assert f.boxes and display_name('oak_stairs', 'en') == 'Oak Stairs' and display_name('oak_stairs', 'zh') != 'oak_stairs'
        return f'{default_version()} data, {st.key()}'
    check('bundled block data', data)

    def soil():
        from .build import Build
        from .terrain import make_flat
        site = make_flat((0, 60, 0, 16, 80, 16), 63)
        B = Build(site)
        blocked = ('stone', 'glass', 'water', 'snow[layers=2]', 'snow_block', 'grass_block', 'torch', 'oak_log')
        allowed = ('air', 'cave_air', 'void_air', 'poppy', 'snow', 'tall_grass', 'short_grass', 'fern',
                   'oak_sapling', 'bamboo', 'sugar_cane', 'pink_petals', 'azalea', 'sweet_berry_bush')
        for x, cover in enumerate(blocked):
            B.putw((x, 64, 0), 'grass_block', 'lawn')
            B.putw((x, 65, 0), cover)
        for x, cover in enumerate(allowed):
            B.putw((x, 64, 1), 'grass_block[snowy=true]', 'lawn')
            B.putw((x, 65, 1), cover)
            B.putw((x, 64, 2), cover)  # the same cover directly on existing site grass
        B.putw((0, 66, 1), 'stone')
        B.putw((9, 62, 0), 'grass_block')
        B.putw((10, 62, 0), 'grass_block')
        B.putw((10, 63, 0), 'air')
        B.resolve()
        assert all(B.getw((x, 64, 0)).short == 'dirt' for x in range(len(blocked)))
        for x, cover in enumerate(allowed):
            soil = B.getw((x, 64, 1))
            assert soil.short == 'grass_block' and (soil.get('snowy') == 'true') == (cover == 'snow'), cover
        assert B.getw((5, 65, 0)).short == 'grass_block' and B.part[0, 64, 0] == 'lawn'
        assert B.getw((9, 62, 0)).short == 'dirt' and B.getw((10, 62, 0)).short == 'grass_block'
        assert (0, 63, 0) not in B.cells and B.resolve() == 0
        B.resolve(site_soil=True)
        assert all((x, 63, 2) not in B.cells for x in range(len(allowed)))
        assert B.getw((0, 63, 0)).short == 'dirt' and B.part[0, 63, 0] == 'lawn'
        assert site.world(0, 63, 0).short == 'grass_block' and B.resolve(site_soil=True) == 0
    check('covered grass, air gaps, site and portable soil', soil)

    def soil_export():
        from . import cli
        from .scaffold import init_project
        from .schematic import litematic_cells, read_schem
        from .util import read_json
        d = init_project(tmp / 'soil', name='Soil', pid='Soil', source='flat', lang='en')
        config = d / 'project.toml'
        config.write_text(config.read_text(encoding='utf-8').replace('schem = false', 'schem = true'), encoding='utf-8')
        (d / 'design.py').write_text(
            "from mcbuild import Build, get_project\nB = Build(get_project().site())\n"
            "F = B.frame((0, 65, 0))\nF.fill((0,0,0), (4,0,0), 'grass_block')\n"
            "F.put(0,1,0,'glass')\nF.put(1,1,0,'lantern')\n"
            "F.put(3,1,0,'poppy')\nF.put(4,1,0,'snow[layers=1]')\n", encoding='utf-8')
        for command in ('design', 'export', 'verify', 'materials'):
            cli.main(['-p', str(d), command])
        lit = d / 'release' / read_json(d / 'artifacts/litematic-report.json')['file']
        for cells in (litematic_cells(lit), read_schem(lit.with_suffix('.schem'))):
            assert [cells[x, 0, 0].short for x in range(5)] == ['dirt'] * 2 + ['grass_block'] * 3
            assert [cells[x, 0, 0].get('snowy') for x in range(2, 5)] == ['false', 'false', 'true']
        counts = {m['item']: m['count'] for m in read_json(d / 'artifacts/materials.json')}
        assert counts['dirt'] == 2 and counts['grass_block'] == 3
    check('covered grass in .litematic, .schem and materials', soil_export)

    def project(lang):
        from .scaffold import init_project
        from .project import Project
        from . import cli
        d = tmp / f'cottage-{lang}'
        init_project(d, name='Selftest' if lang == 'en' else '自检小屋', pid=f'Selftest{lang.upper()}', source='flat', lang=lang)
        for cmd in (['design'], ['export'], ['verify'], ['materials'], ['release']):
            cli.main(['-p', str(d)] + cmd)
        P = Project(d)
        from .util import read_json
        ver = read_json(P.art / 'verification.json')
        assert ver['status'] == 'PASS', ver.get('errors')
        rep = read_json(P.art / 'litematic-report.json')
        from .schematic import litematic_cells
        from .registry import AIR
        cells = {k: v for k, v in litematic_cells(P.release_dir / rep['file']).items() if v != AIR}
        assert len(cells) == rep['totalBlocks'], (len(cells), rep['totalBlocks'])
        guide = 'README.md' if lang == 'en' else '使用说明.md'
        assert (P.release_dir / guide).exists(), guide
        csvname = 'materials.csv' if lang == 'en' else '材料清单.csv'
        assert (P.release_dir / csvname).exists(), csvname
        if shots:
            cli.main(['-p', str(d), 'preview', '--shots'])
        return f'{len(cells)} blocks, verify PASS, {guide}'
    check('starter project (zh)', lambda: project('zh'))
    check('starter project (en)', lambda: project('en'))

    def world_roundtrip():
        from .terrain import make_flat, extract_anvil
        from .world import write_world
        from .registry import parse
        site = make_flat((0, 48, 0, 48, 96, 48), 63, water_y=None)
        site.IDS[70 - 48, 10, 20] = 0
        ids = dict(site._pal)
        ids[str(len(ids))] = parse('oak_log[axis=y]').nbt()
        site._pal = ids
        site.IDS[66 - 48, 5, 7] = len(ids) - 1
        write_world(tmp / 'world', site, None, 'selftest')
        back = extract_anvil(tmp / 'world', (0, 48, 0, 48, 96, 48))
        diff = sum(1 for y in range(50, 90) for z in range(0, 48, 3) for x in range(0, 48, 3)
                   if back.world(x, y, z) != site.world(x, y, z))
        assert diff == 0 and back.world(7, 66, 5).short == 'oak_log', diff
        return 'save written and read back identically'
    check('world writer + reader', world_roundtrip)

    def f3():
        from .camera import from_f3, points_in_polygon
        cam, f = from_f3('/execute in minecraft:overworld run tp @s 10.5 64 -3.5 450 30', 1920, 1080, 70)
        assert abs(cam.yaw - 90) < 1e-6 and abs(cam.eye[1] - 65.62) < 1e-6
        assert points_in_polygon([(0.5, 0.5), (2, 2)], [(0, 0), (1, 0), (1, 1), (0, 1)]).tolist() == [True, False]
        return 'F3+C text -> camera'
    check('F3 parsing', f3)

    ok = all(r[1] for r in results)
    log(('SELFTEST PASSED' if ok else 'SELFTEST FAILED') + f' - {sum(r[1] for r in results)}/{len(results)} checks; files: {tmp}')
    if not keep and ok:
        shutil.rmtree(tmp, ignore_errors=True)
    return ok
