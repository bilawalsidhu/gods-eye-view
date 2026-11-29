"""Bake shaded satellite and space station sprites for the satellite view sheet.

    blender -b --factory-startup --python scripts/build-satellite-view-sheet.py -- --out <dir> [--only iss,imaging]

Writes satellite-views.png and satellite-views.json in --out. The npm script
build:satellite-views encodes the PNG as lossless WebP and writes the manifest
to src/data/satelliteViews.json, which the app imports.

Subjects are framed in LVLH: forward along velocity (-X in Blender), starboard
right (+Y), zenith radial up (+Z), matching src/data/viewSheet.js and
src/layers/satellites/stationModel.js (glTF +Z forward, +X port, +Y zenith).
All 18 rings (0 deg to 170 deg in 10 deg steps, 226 frames per subject) cover
both orbital views from above and sky views looking up from the ground.
"""

import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

# Sheet layout (single source of truth; written into the manifest).
RING_STEP_DEG = 10
# 18 rings (0..170 deg) = VIEW_RINGS_MAX; 226 frames per subject.
RINGS = [1, 4, 7, 10, 13, 15, 17, 18, 19, 19, 19, 18, 17, 15, 13, 10, 7, 4]
FRAMES = sum(RINGS)
COLUMNS = 64
CELL_PX = 64
SUPERSAMPLE = 3
SAMPLES = 24
# Fraction of the cell diameter spanned by the subject's bounding sphere.
# Leaves room for BOLD_PX (1.0) + EDGE_PX (2.4) inside CLEAR_EDGE_PX (4).
FILL = 0.78

# Every satellite subject is thickened by 1.0 cell px before its dark edge so
# solar arrays and thin booms survive down to 16 CSS px.
BOLD_PX = 1.0
# Clear border in cell pixels: protects mip level 2 down to 16 CSS px on 1x screens.
CLEAR_EDGE_PX = 4
# Stronger dark edge than aircraft (2.4 cell px @ 0.65) so cream/white sprites
# stay legible against bright sunlit cloud decks.
EDGE_PX = 2.4
EDGE_RGB = np.array([0.045, 0.045, 0.045], dtype=np.float32)
EDGE_ALPHA = 0.65

# Lighting: zenith sun (anti-Earth), strong even sky (earthshine), and eye fill
# so both globe cameras and ground/Cockpit sky cameras read 3D form clearly.
SUN_STRENGTH = 1.2
SKY_STRENGTH = 0.55
FILL_STRENGTH = 0.9

# Neutral luminance stops: apertures 0.15, arrays 0.45, radiators 0.75, body 0.92.
GLB_PAINT_RAMP = [(0.02, 0.15), (0.16, 0.45), (0.50, 0.75), (0.85, 0.93)]

# Subjects in sheet order: (name, glb_rel_path_or_None, nominal_span_m).
SUBJECTS = [
    ("iss", "iss.glb", 109.0),
    ("tiangong", "tiangong.glb", 57.2),
    ("imaging", None, 12.0),
    ("telecom", None, 40.0),
    ("starlink", None, 30.0),
    ("probes", None, 3.0),
    ("debrisRB", None, 12.0),
    ("debrisFrag", None, 1.0),
]

FORWARD = Vector((-1.0, 0.0, 0.0))
RIGHT = Vector((0.0, 1.0, 0.0))
UP = Vector((0.0, 0.0, 1.0))

GREY_TOLERANCE = 1.5 / 255


def frame_directions():
    """Every frame's (ring, index, d) with d in the model's axes."""
    out = []
    for ring, count in enumerate(RINGS):
        alpha = math.radians(ring * RING_STEP_DEG)
        for i in range(count):
            phi = 0.0 if count == 1 else math.pi * i / (count - 1)
            d = (
                FORWARD * (math.sin(alpha) * math.cos(phi))
                + RIGHT * (math.sin(alpha) * math.sin(phi))
                + UP * math.cos(alpha)
            )
            out.append((ring, i, d.normalized()))
    return out


def frame_up(d):
    """A frame's image up: forward, turned as UP turns onto d."""
    return (UP.rotation_difference(d) @ FORWARD).normalized()


def args_after_dashes():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    opts = {"out": "public/sprites", "only": None, "models": None}
    i = 0
    while i < len(argv):
        key = argv[i].lstrip("-")
        if key not in opts:
            raise SystemExit(f"unknown option {argv[i]}")
        opts[key] = argv[i + 1]
        i += 2
    return opts


def setup_scene(render_px, samples):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 2
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 1
    scene.cycles.pixel_filter_type = "BOX"
    scene.cycles.filter_width = 1.0
    scene.render.film_transparent = True
    scene.render.resolution_x = render_px
    scene.render.resolution_y = render_px
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.color_depth = "8"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.display_settings.display_device = "sRGB"

    world = bpy.data.worlds.new("sky")
    world.use_nodes = True
    background = world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = (1.0, 1.0, 1.0, 1.0)
    background.inputs["Strength"].default_value = SKY_STRENGTH
    scene.world = world

    # Zenith sun (anti-Earth, symmetric across the centre plane).
    sun_data = bpy.data.lights.new("sun", "SUN")
    sun_data.energy = SUN_STRENGTH
    sun_data.angle = math.radians(22)
    sun = bpy.data.objects.new("sun", sun_data)
    scene.collection.objects.link(sun)
    sun.rotation_euler = UP.to_track_quat("Z", "Y").to_euler()

    # Soft eye fill so rounded/faceted bodies read from every viewing direction.
    fill_data = bpy.data.lights.new("fill", "SUN")
    fill_data.energy = FILL_STRENGTH
    fill_data.angle = math.radians(30)
    fill = bpy.data.objects.new("fill", fill_data)
    scene.collection.objects.link(fill)

    camera_data = bpy.data.cameras.new("camera")
    camera_data.type = "ORTHO"
    camera_data.clip_start = 0.05
    camera_data.clip_end = 10000
    camera = bpy.data.objects.new("camera", camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    return scene, camera, fill


def solid_material(name, grey, roughness=0.6):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (grey, grey, grey, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.25
    return mat


def ramp_grey(lum):
    """Map linear luminance through GLB_PAINT_RAMP."""
    if lum <= GLB_PAINT_RAMP[0][0]:
        return GLB_PAINT_RAMP[0][1]
    for (x0, y0), (x1, y1) in zip(GLB_PAINT_RAMP, GLB_PAINT_RAMP[1:]):
        if lum <= x1:
            t = (lum - x0) / max(x1 - x0, 1e-6)
            return y0 + t * (y1 - y0)
    return GLB_PAINT_RAMP[-1][1]


def neutralize_glb_materials(meshes):
    """Convert imported GLB materials to strictly neutral grey preserving contrast."""
    done = set()
    for mesh in meshes:
        if not mesh.data.materials:
            mesh.data.materials.append(solid_material("glb_default", 0.85))
            continue
        for idx, mat in enumerate(mesh.data.materials):
            if mat is None:
                mesh.data.materials[idx] = solid_material("glb_none", 0.85)
                continue
            if mat.name in done:
                continue
            done.add(mat.name)
            mat.use_nodes = True
            nt = mat.node_tree
            nodes = nt.nodes
            links = nt.links
            bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf is None:
                continue
            # Preserve any base-color texture luminance, else convert solid colour.
            base_in = bsdf.inputs["Base Color"]
            tex_socket = None
            if base_in.is_linked:
                src = base_in.links[0].from_node
                # Walk up one level if wrapped in a Mix/Multiply node.
                if src.type == "TEX_IMAGE":
                    tex_socket = base_in.links[0].from_socket
                else:
                    for inp in src.inputs:
                        if inp.is_linked and inp.links[0].from_node.type == "TEX_IMAGE":
                            tex_socket = inp.links[0].from_socket
                            break
            # Clear Metallic/Emission/Specular color tint so output is strictly grey.
            for k in ("Metallic", "Emission Strength", "Coat Weight", "Sheen Weight"):
                if k in bsdf.inputs:
                    for l in list(bsdf.inputs[k].links):
                        links.remove(l)
                    bsdf.inputs[k].default_value = 0.0
            for k in ("Emission Color", "Specular Tint"):
                if k in bsdf.inputs:
                    for l in list(bsdf.inputs[k].links):
                        links.remove(l)
                    bsdf.inputs[k].default_value = (1.0, 1.0, 1.0, 1.0)
            for l in list(bsdf.inputs["Roughness"].links):
                links.remove(l)
            bsdf.inputs["Roughness"].default_value = 0.6
            if "Specular IOR Level" in bsdf.inputs:
                for l in list(bsdf.inputs["Specular IOR Level"].links):
                    links.remove(l)
                bsdf.inputs["Specular IOR Level"].default_value = 0.25

            # Named solar arrays on Tiangong/ISS get the clean 0.45 array tone
            # so panels read distinctly darker than white hull modules.
            upper = mat.name.upper()
            if (
                "ARRAY" in upper
                or "SOLAR" in upper
                or "SAW" in upper
                or "ROSA" in upper
                or "WING" in upper
            ):
                for l in list(base_in.links):
                    links.remove(l)
                base_in.default_value = (0.45, 0.45, 0.45, 1.0)
                continue
            if "RADIATOR" in upper:
                for l in list(base_in.links):
                    links.remove(l)
                base_in.default_value = (0.76, 0.76, 0.76, 1.0)
                continue

            if tex_socket is not None:
                for l in list(base_in.links):
                    links.remove(l)
                bw = nodes.new("ShaderNodeRGBToBW")
                links.new(tex_socket, bw.inputs["Color"])
                ramp = nodes.new("ShaderNodeValToRGB")
                elems = ramp.color_ramp.elements
                while len(elems) < len(GLB_PAINT_RAMP):
                    elems.new(0.5)
                for elem, (pos, g) in zip(elems, GLB_PAINT_RAMP):
                    elem.position = pos
                    elem.color = (g, g, g, 1.0)
                links.new(bw.outputs["Val"], ramp.inputs["Fac"])
                links.new(ramp.outputs["Color"], base_in)
            else:
                c = base_in.default_value
                lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
                g = ramp_grey(lum)
                base_in.default_value = (g, g, g, 1.0)


def measure_meshes(meshes):
    """Return (vertex_radius_from_origin, bbox_half_diagonal) across meshes."""
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    radius = 0.0
    for mesh in meshes:
        to_world = mesh.matrix_world
        for v in mesh.data.vertices:
            w = to_world @ v.co
            radius = max(radius, w.length)
            for i in range(3):
                mn[i] = min(mn[i], w[i])
                mx[i] = max(mx[i], w[i])
    size = mx - mn
    render_radius = 0.5 * size.length
    return radius, render_radius


# ISS BGA pivots in glTF axes (meters: X port, Y zenith, Z forward), matching
# ISS_BETA_JOINTS in src/layers/satellites/issArticulation.js.
# In the raw file the 8 solar wings stand edge-on to zenith; turning them 65 deg
# into a sunlit operational pose keeps the iconic wide H-ladder solid from 0..170 deg.
ISS_BETA_POSE_DEG = 65.0
ISS_BETA_JOINTS = [
    ("PORT_BETA_ROT_2A", (36.7319, 0.7256, -3.0077), -1),
    ("PORT_BETA_ROT_4A", (36.7319, -0.7258, 2.2332), -1),
    ("PORT_BETA_ROT_2B", (53.223, -0.7196, 2.2335), -1),
    ("PORT_BETA_ROT_4B", (53.2219, 0.7294, -3.0076), -1),
    ("STBD_BETA_ROT_1A", (-36.6608, 0.7257, 3.0224), 1),
    ("STBD_BETA_ROT_3A", (-36.6608, -0.7257, -2.2408), 1),
    ("STBD_BETA_ROT_1B", (-53.2219, -0.7294, -2.2408), 1),
    ("STBD_BETA_ROT_3B", (-53.2232, 0.722, 3.0223), 1),
]


def gltf_to_blender(v):
    return Vector((v[0], -v[2], v[1]))


def pose_iss_arrays(objects):
    """Turn ISS beta joints so solar wings face 65 deg toward zenith symmetrically."""
    by_name = {o.name: o for o in objects}
    mast_axis = gltf_to_blender((0.0, 0.0, 1.0)).normalized()
    angle = math.radians(ISS_BETA_POSE_DEG)
    for node_name, pivot_gltf, face in ISS_BETA_JOINTS:
        obj = by_name.get(node_name)
        if obj is None:
            continue
        pivot = gltf_to_blender(pivot_gltf)
        # Rotate symmetrically about each mast so port and starboard wings tilt
        # together (exact mirror symmetry across the centre plane).
        turn = Matrix.Rotation(face * angle, 4, mast_axis)
        obj.matrix_basis = (
            Matrix.Translation(pivot) @ turn @ Matrix.Translation(-pivot) @ obj.matrix_basis
        )


def load_station_glb(path, name):
    """Import ISS or Tiangong GLB and rotate -90 deg about Z to LVLH frame."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    objects = [o for o in bpy.data.objects if o not in before]
    if name == "iss":
        pose_iss_arrays(objects)
    roots = [o for o in objects if o.parent is None]
    # glTF +Z forward, +X port, +Y zenith -> Blender (-X forward, +Y starboard, +Z zenith).
    rot = Matrix.Rotation(-math.pi / 2.0, 4, "Z")
    for root in roots:
        root.matrix_world = rot @ root.matrix_world
    bpy.context.view_layer.update()
    meshes = [o for o in objects if o.type == "MESH"]
    neutralize_glb_materials(meshes)
    radius, render_radius = measure_meshes(meshes)
    return objects, radius, render_radius


def add_part(name, bm, material, transform=None):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(material)
    if transform is not None:
        obj.matrix_world = transform
    return obj


def make_box(name, size, center, mat, rot_euler=(0.0, 0.0, 0.0)):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    scale = Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    bmesh.ops.transform(bm, matrix=scale, verts=bm.verts)
    xf = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    return add_part(name, bm, mat, xf)


def make_cyl(name, r1, r2, depth, center, mat, segs=24, rot_euler=(0.0, 0.0, 0.0)):
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segs,
        radius1=r1,
        radius2=r2,
        depth=depth,
    )
    xf = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    return add_part(name, bm, mat, xf)


def make_dish(name, radius, depth, center, mat, rot_euler=(0.0, 0.0, 0.0)):
    """Shallow parabolic reflector dish facing +Z in local frame."""
    bm = bmesh.new()
    rings = 5
    segs = 20
    verts_rings = []
    center_v = bm.verts.new((0.0, 0.0, 0.0))
    for r_i in range(1, rings + 1):
        t = r_i / rings
        rr = radius * t
        zz = depth * (t * t)
        ring = []
        for s_i in range(segs):
            a = 2.0 * math.pi * s_i / segs
            ring.append(bm.verts.new((rr * math.cos(a), rr * math.sin(a), zz)))
        verts_rings.append(ring)
    for s_i in range(segs):
        s_next = (s_i + 1) % segs
        bm.faces.new((center_v, verts_rings[0][s_i], verts_rings[0][s_next]))
    for r_i in range(len(verts_rings) - 1):
        r0, r1 = verts_rings[r_i], verts_rings[r_i + 1]
        for s_i in range(segs):
            s_next = (s_i + 1) % segs
            bm.faces.new((r0[s_i], r1[s_i], r1[s_next], r0[s_next]))
    bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=radius * 0.14)
    xf = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    return add_part(name, bm, mat, xf)


def build_procedural(kind):
    """Build procedural micro-sat mesh symmetric about Y=0 in LVLH frame."""
    bus_mat = solid_material(f"{kind}_bus", 0.92)
    rad_mat = solid_material(f"{kind}_rad", 0.75)
    arr_mat = solid_material(f"{kind}_arr", 0.45)
    dark_mat = solid_material(f"{kind}_dark", 0.15)
    mid_mat = solid_material(f"{kind}_mid", 0.30)
    objs = []

    if kind == "imaging":
        # Box bus 1:1:1.3 (long axis along-track -X/+X), short 30 deg swept wings
        # (span ~3x bus), dark nadir optical telescope barrel (grey 0.15, 0.6x bus).
        objs.append(make_box("img_bus", (1.30, 1.00, 0.95), (0.0, 0.0, 0.10), bus_mat))
        # Forward sensor fairing cap (bright).
        objs.append(make_box("img_cap", (0.28, 0.80, 0.72), (-0.74, 0.0, 0.12), rad_mat))
        # Dark nadir optical barrel + sunshield hood pointing -Z toward Earth.
        objs.append(make_cyl("img_barrel", 0.38, 0.34, 0.65, (-0.15, 0.0, -0.58), dark_mat))
        objs.append(make_cyl("img_ring", 0.44, 0.44, 0.14, (-0.15, 0.0, -0.34), rad_mat))
        # Short symmetric swept solar wings (30 deg aft, slight 18 deg roll tilt so
        # wings show width both from zenith and horizon).
        sweep = math.radians(30)
        for sign in (-1.0, 1.0):
            objs.append(
                make_box(
                    f"img_wing_{sign}",
                    (0.58, 1.25, 0.10),
                    (0.28, sign * 1.02, 0.20),
                    arr_mat,
                    rot_euler=(sign * math.radians(16), math.radians(14), -sign * sweep),
                )
            )
            objs.append(
                make_box(
                    f"img_boom_{sign}",
                    (0.12, 0.40, 0.10),
                    (0.05, sign * 0.58, 0.16),
                    rad_mat,
                )
            )

    elif kind == "telecom":
        # Cube bus + very long cross-track wings (span ~7x bus) + two prominent
        # round dishes (1.25x bus) on fore (-X) and aft (+X) faces so the
        # long bar + twin disc bulges read clearly down to 22 px.
        objs.append(make_box("tel_bus", (1.35, 1.35, 1.35), (0.0, 0.0, 0.0), bus_mat))
        objs.append(
            make_dish(
                "tel_dish_fwd",
                0.82,
                0.24,
                (-0.92, 0.0, 0.06),
                rad_mat,
                rot_euler=(0.0, -math.pi / 2.0, 0.0),
            )
        )
        objs.append(
            make_dish(
                "tel_dish_aft",
                0.82,
                0.24,
                (0.92, 0.0, 0.06),
                rad_mat,
                rot_euler=(0.0, math.pi / 2.0, 0.0),
            )
        )
        objs.append(make_cyl("tel_feed_fwd", 0.13, 0.10, 0.30, (-1.08, 0.0, 0.06), dark_mat, rot_euler=(0, math.pi / 2, 0)))
        objs.append(make_cyl("tel_feed_aft", 0.13, 0.10, 0.30, (1.08, 0.0, 0.06), dark_mat, rot_euler=(0, math.pi / 2, 0)))
        for sign in (-1.0, 1.0):
            objs.append(
                make_box(
                    f"tel_yoke_{sign}",
                    (0.28, 0.60, 0.22),
                    (0.0, sign * 0.90, 0.0),
                    rad_mat,
                )
            )
            objs.append(
                make_box(
                    f"tel_wing_{sign}",
                    (1.18, 3.60, 0.22),
                    (0.0, sign * 2.95, 0.0),
                    arr_mat,
                    rot_euler=(0.0, math.radians(32), 0.0),
                )
            )

    elif kind == "starlink":
        # v2-mini flat slab + two coplanar arrays cross-track. Slightly brighter
        # grey (0.95 bus / 0.62 arrays) so its deliberately dim #54697f tint
        # remains legible over black space at 16 px; >=5% span thickness survives edge-on.
        sl_bus = solid_material("starlink_bus_hi", 0.95)
        sl_arr = solid_material("starlink_arr_hi", 0.62)
        objs.append(make_box("sl_slab", (3.2, 4.0, 0.72), (0.0, 0.0, 0.0), sl_bus))
        objs.append(make_box("sl_ant", (2.6, 3.3, 0.18), (0.0, 0.0, -0.38), dark_mat))
        for sign in (-1.0, 1.0):
            objs.append(
                make_box(
                    f"sl_arr_{sign}",
                    (2.6, 4.1, 0.66),
                    (0.0, sign * 4.05, 0.06),
                    sl_arr,
                )
            )

    elif kind == "probes":
        # Science cube bus + 4 solar paddles arranged in an X at +-45 deg, tilted up 22 deg.
        objs.append(make_box("prb_bus", (1.05, 1.05, 0.95), (0.0, 0.0, 0.0), bus_mat))
        # Zenith high-gain dish + aft thruster bell.
        objs.append(make_dish("prb_dish", 0.52, 0.16, (0.0, 0.0, 0.55), rad_mat))
        objs.append(make_cyl("prb_nozzle", 0.28, 0.14, 0.34, (0.0, 0.0, -0.60), dark_mat))
        tilt = math.radians(22)
        for sx in (-1.0, 1.0):
            for sy in (-1.0, 1.0):
                yaw = math.atan2(sy, sx)
                # Center out along the 45 deg diagonal, tilted upward by 22 deg.
                dist = 1.55
                cx = math.cos(yaw) * dist
                cy = math.sin(yaw) * dist
                cz = math.sin(tilt) * (dist - 0.5)
                # Build transform: rotate Z by yaw, then pitch Y by -tilt.
                rot = Matrix.Rotation(yaw, 4, "Z") @ Matrix.Rotation(-tilt, 4, "Y")
                bm = bmesh.new()
                bmesh.ops.create_cube(bm, size=1.0)
                bmesh.ops.transform(bm, matrix=Matrix.Diagonal((1.65, 0.62, 0.13, 1.0)), verts=bm.verts)
                objs.append(add_part(f"prb_vane_{sx}_{sy}", bm, arr_mat, Matrix.Translation((cx, cy, cz)) @ rot))

    elif kind == "debrisRB":
        # 3:1 cylinder along-track (-X/+X) + dark mid band + aft engine bell. No wings!
        rot_x = (0.0, math.pi / 2.0, 0.0)
        objs.append(make_cyl("rb_tank", 0.54, 0.54, 2.55, (-0.18, 0.0, 0.0), bus_mat, segs=28, rot_euler=rot_x))
        # Rounded forward dome cap.
        objs.append(make_cyl("rb_dome", 0.54, 0.30, 0.36, (-1.62, 0.0, 0.0), rad_mat, segs=28, rot_euler=rot_x))
        # Dark interstage roll band.
        objs.append(make_cyl("rb_band", 0.57, 0.57, 0.42, (0.25, 0.0, 0.0), dark_mat, segs=28, rot_euler=rot_x))
        # Aft engine skirt + flared nozzle bell at +X.
        objs.append(make_cyl("rb_skirt", 0.52, 0.36, 0.34, (1.24, 0.0, 0.0), rad_mat, segs=24, rot_euler=rot_x))
        objs.append(make_cyl("rb_bell", 0.20, 0.44, 0.62, (1.68, 0.0, 0.0), mid_mat, segs=24, rot_euler=rot_x))

    elif kind == "debrisFrag":
        # Faceted symmetric arrowhead hull shard (~1.0 x 0.65 x 0.35), symmetric about Y=0.
        bm = bmesh.new()
        coords = [
            # Top ridge / outer arrowhead vertices (symmetric in Y)
            (-1.10, 0.0, 0.14),    # 0: sharp nose tip
            (-0.20, 0.62, 0.24),   # 1: right wing jag
            (-0.20, -0.62, 0.24),  # 2: left wing jag
            (0.45, 0.42, 0.06),    # 3: right rear shoulder
            (0.45, -0.42, 0.06),   # 4: left rear shoulder
            (0.95, 0.18, -0.10),   # 5: right aft tail prong
            (0.95, -0.18, -0.10),  # 6: left aft tail prong
            (0.28, 0.0, 0.30),     # 7: raised central crease
            # Bottom face (gives crisp 3D thickness from edge-on angles)
            (-0.98, 0.0, -0.10),   # 8
            (-0.18, 0.54, -0.14),  # 9
            (-0.18, -0.54, -0.14), # 10
            (0.40, 0.38, -0.24),   # 11
            (0.40, -0.38, -0.24),  # 12
            (0.86, 0.14, -0.28),   # 13
            (0.86, -0.14, -0.28),  # 14
            (0.22, 0.0, -0.18),    # 15
        ]
        vs = [bm.verts.new(c) for c in coords]
        faces = [
            # Top facets
            (0, 1, 7), (0, 7, 2), (1, 3, 7), (7, 4, 2), (3, 5, 7), (7, 6, 4), (7, 5, 6),
            # Bottom facets
            (8, 15, 9), (8, 10, 15), (9, 15, 11), (15, 10, 12), (11, 15, 13), (15, 12, 14), (15, 14, 13),
            # Perimeter edges
            (0, 8, 9, 1), (1, 9, 11, 3), (3, 11, 13, 5), (5, 13, 14, 6),
            (6, 14, 12, 4), (4, 12, 10, 2), (2, 10, 8, 0),
        ]
        for f in faces:
            bm.faces.new([vs[i] for i in f])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        objs.append(add_part("frag_shard", bm, solid_material("frag_hull", 0.80)))
        # Dark scorch rib along center spine for texture contrast.
        objs.append(make_box("frag_rib", (0.95, 0.16, 0.22), (0.05, 0.0, 0.12), mid_mat, rot_euler=(0.0, math.radians(-10), 0.0)))

    else:
        raise ValueError(f"Unknown procedural satellite kind: {kind}")

    bpy.context.view_layer.update()
    radius, render_radius = measure_meshes(objs)
    return objs, radius, render_radius


def aim(camera, fill, d, radius):
    fill.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
    up = frame_up(d)
    right = up.cross(d).normalized()
    rotation = Matrix((right, up, d)).transposed()
    camera.matrix_world = Matrix.Translation(d * (radius * 4 + 10)) @ rotation.to_4x4()
    camera.data.ortho_scale = 2 * radius / FILL


def read_pixels(path):
    image = bpy.data.images.load(path)
    width, height = image.size
    pixels = np.array(image.pixels[:], dtype=np.float32).reshape(height, width, 4)
    bpy.data.images.remove(image)
    return pixels[::-1]


def disk_shifts(shape, radius):
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            if dx * dx + dy * dy > radius * radius or (dx == 0 and dy == 0):
                continue
            ys = slice(max(dy, 0), shape[0] + min(dy, 0))
            xs = slice(max(dx, 0), shape[1] + min(dx, 0))
            yd = slice(max(-dy, 0), shape[0] + min(-dy, 0))
            xd = slice(max(-dx, 0), shape[1] + min(-dx, 0))
            yield (ys, xs), (yd, xd)


def dilate(alpha, radius):
    out = alpha.copy()
    for dst, src in disk_shifts(alpha.shape, radius):
        np.maximum(out[dst], alpha[src], out=out[dst])
    return out


def disk_sum(values, radius):
    out = values.copy()
    for dst, src in disk_shifts(values.shape, radius):
        out[dst] += values[src]
    return out


def inside_mask(size, supersample):
    cell = size / supersample
    centre = size / 2
    y, x = np.mgrid[0:size, 0:size] + 0.5
    r = np.hypot(x - centre, y - centre) / supersample
    outer = cell / 2 - CLEAR_EDGE_PX
    return np.clip((outer - r) / 0.5, 0, 1).astype(np.float32)


def finish(pixels, supersample, bold_px=BOLD_PX):
    rgb = pixels[..., :3]
    alpha = pixels[..., 3]
    premultiplied = rgb * alpha[..., None]
    mask = inside_mask(pixels.shape[0], supersample)
    radius = round(supersample * bold_px)
    if radius > 0:
        grown = dilate(alpha, radius) * mask
        weight = disk_sum(alpha, radius)
        spread = disk_sum(premultiplied, radius) / np.maximum(weight, 1e-6)[..., None]
        under = grown * (1 - alpha)
        premultiplied = premultiplied + spread * under[..., None]
        alpha = alpha + under
    halo = dilate(alpha, max(1, round(supersample * EDGE_PX))) * EDGE_ALPHA * mask
    out_alpha = alpha + halo * (1 - alpha)
    premultiplied = premultiplied + EDGE_RGB * (halo * (1 - alpha))[..., None]
    size = pixels.shape[0] // supersample

    def area(a):
        return a.reshape(size, supersample, size, supersample, -1).mean(axis=(1, 3))

    small_alpha = area(out_alpha[..., None])[..., 0]
    small = area(premultiplied)
    colour = np.where(
        small_alpha[..., None] > 1e-4, small / np.maximum(small_alpha[..., None], 1e-4), 0
    )
    return np.dstack([np.clip(colour, 0, 1), np.clip(small_alpha, 0, 1)])


def to_grey(frame, name, n):
    rgb = frame[..., :3]
    lit = frame[..., 3] > 0
    spread = (rgb.max(axis=2) - rgb.min(axis=2))[lit]
    if spread.size and spread.max() > GREY_TOLERANCE:
        raise SystemExit(
            f"{name} frame {n}: not grey (channels differ by {spread.max() * 255:.1f}/255)"
        )
    grey = rgb.mean(axis=2, keepdims=True)
    return np.dstack([np.repeat(grey, 3, axis=2), frame[..., 3:]])


def check_clear_edge(frame, name, n):
    e = CLEAR_EDGE_PX
    alpha = frame[..., 3]
    band = np.concatenate(
        [alpha[:e].ravel(), alpha[-e:].ravel(), alpha[:, :e].ravel(), alpha[:, -e:].ravel()]
    )
    if band.max() >= 0.5 / 255:
        raise SystemExit(
            f"{name} frame {n}: pixels within {e} px of cell edge (alpha {band.max():.3f})"
        )


def save_png(path, pixels):
    height, width = pixels.shape[:2]
    image = bpy.data.images.new("out", width, height, alpha=True)
    image.alpha_mode = "STRAIGHT"
    image.pixels.foreach_set(pixels[::-1].astype(np.float32).ravel())
    image.filepath_raw = path
    image.file_format = "PNG"
    image.save()
    bpy.data.images.remove(image)


def main():
    opts = args_after_dashes()
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    models_dir = (
        opts["models"]
        if opts["models"]
        else os.path.join(root, "public", "models")
    )
    only = set(opts["only"].split(",")) if opts["only"] else None
    if only:
        known = [name for name, _, _ in SUBJECTS]
        unknown = sorted(only - set(known))
        if unknown:
            raise SystemExit(
                f"unknown --only subjects: {', '.join(unknown)} (known: {', '.join(known)})"
            )

    scene, camera, fill = setup_scene(CELL_PX * SUPERSAMPLE, SAMPLES)
    directions = frame_directions()
    tmp = os.path.join(bpy.app.tempdir, "sat-view-frame.png")

    rows = math.ceil(len(SUBJECTS) * FRAMES / COLUMNS)
    sheet = np.zeros((rows * CELL_PX, COLUMNS * CELL_PX, 4), dtype=np.float32)
    manifest = {
        "image": "satellite-views.webp",
        "cellPx": CELL_PX,
        "columns": COLUMNS,
        "rows": rows,
        "ringStepDeg": RING_STEP_DEG,
        "rings": RINGS,
        "fill": FILL,
        "subjects": {},
    }

    for index, (name, glb_rel, nominal_span_m) in enumerate(SUBJECTS):
        first = index * FRAMES
        entry = {"first": first, "spanM": nominal_span_m}
        if glb_rel:
            entry["model"] = glb_rel
        manifest["subjects"][name] = entry
        if only and name not in only:
            continue

        if glb_rel:
            objects, radius, render_radius = load_station_glb(
                os.path.join(models_dir, glb_rel), name
            )
        else:
            objects, radius, render_radius = build_procedural(name)

        entry["radiusM"] = round(radius, 3)
        entry["renderRadiusM"] = round(render_radius, 3)

        for n, (_, _, d) in enumerate(directions):
            aim(camera, fill, d, radius)
            scene.render.filepath = tmp
            bpy.ops.render.render(write_still=True)
            frame = finish(read_pixels(tmp), SUPERSAMPLE, BOLD_PX)
            check_clear_edge(frame, name, n)
            frame = to_grey(frame, name, n)
            at = first + n
            y = (at // COLUMNS) * CELL_PX
            x = (at % COLUMNS) * CELL_PX
            sheet[y : y + CELL_PX, x : x + CELL_PX] = frame

        for obj in objects:
            bpy.data.objects.remove(obj, do_unlink=True)
        for data_coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images):
            for item in list(data_coll):
                if item.users == 0:
                    data_coll.remove(item)
        print(
            f"baked {name}: {FRAMES} frames, radius {radius:.2f} m, renderRadius {render_radius:.2f} m",
            flush=True,
        )

    out = os.path.join(root, opts["out"]) if not os.path.isabs(opts["out"]) else opts["out"]
    os.makedirs(out, exist_ok=True)
    save_png(os.path.join(out, "satellite-views.png"), sheet)
    with open(os.path.join(out, "satellite-views.json"), "w") as f:
        json.dump(manifest, f, indent=1)
        f.write("\n")
    print(f"wrote {out}/satellite-views.png ({COLUMNS * CELL_PX}x{rows * CELL_PX})", flush=True)


main()
