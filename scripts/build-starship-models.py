"""Build the fleet set's three Starship V3 (Block 3) models in Blender and export them as GLB.

Run headless with Blender 5.3, from the repository root:
    blender -b --python scripts/build-starship-models.py -- [out_dir]
out_dir defaults to starship-models/ under the system's temporary directory; copy
starship.glb, super_heavy.glb and starship_ship.glb from there to public/models/fleet/rockets/.

Writes, in the fleet model frame (metres, glTF +Y up, nose toward -X, heat shield toward -Y,
origin at the centre of the length):
    starship_ship.glb  the upper stage, 52.1 m
    super_heavy.glb    the booster, 72.3 m
    starship.glb       both stacked, 124.4 m
The parts are first built standing (long axis along +Y from the base, heat-shield side toward
-Z, flaps along +/-X) and then turned into that frame (`to_fleet_frame`).

All geometry is made here from simple solids; nothing is imported, and there are no textures.
Dimensions marked WIKI are from English Wikipedia's Starship articles (read 2026-11-16); those
marked EST are estimates from photographs, as Wikipedia gives no figure.
"""

import json
import math
import os
import sys
import tempfile

import bmesh
import bpy

# ---------------------------------------------------------------- dimensions, metres
R = 4.5  # WIKI: 9 m diameter, both stages
BOOSTER_H = 72.3  # WIKI: Block 3 Super Heavy
SHIP_H = 52.1  # WIKI: Block 2 and Block 3 ship (stack 124.4 = 72.3 + 52.1)
SHIP_SPAN = 17.0  # WIKI: ship "span" over the aft flaps
SL_EXIT_R = 0.65  # WIKI: sea-level Raptor nozzle exit 1.3 m
VAC_EXIT_R = 1.15  # EST: Raptor Vacuum nozzle exit about 2.3 m
NOSE_L = 14.0  # EST: ogive nose length
INTERSTAGE_H = 3.0  # EST: integrated vented hot-stage section at the booster's top
GRID_FIN_LEN = 4.8  # EST: radial reach of a Block 3 grid fin
GRID_FIN_WIDTH = 3.7  # EST
GRID_FIN_Y = 63.5  # EST: fins sit lower on Block 3

SEG = 32  # sides of the round bodies
STEEL, TILES, ENGINE = 0, 1, 2
MATERIALS = [
    # name, base colour, metallic, roughness. Metallic is kept moderate: a renderer without
    # an environment map draws a fully metallic surface nearly black.
    ("stainless_steel", (0.72, 0.74, 0.77, 1.0), 0.55, 0.38),
    ("heat_shield_tiles", (0.035, 0.035, 0.04, 1.0), 0.0, 0.85),
    ("engine_dark", (0.11, 0.11, 0.12, 1.0), 0.5, 0.5),
]


class Mesh:
    """Vertices (glTF frame, +Y up) and faces with a material index each."""

    def __init__(self):
        self.verts = []
        self.faces = []
        self.mats = []

    def add(self, verts, faces, mats):
        base = len(self.verts)
        self.verts.extend(verts)
        self.faces.extend([tuple(base + i for i in f) for f in faces])
        self.mats.extend(mats)

    def merged(self, other, dy=0.0):
        out = Mesh()
        out.add(self.verts, self.faces, self.mats)
        out.add([(x, y + dy, z) for x, y, z in other.verts], other.faces, other.mats)
        return out


def lathe(mesh, profile, mat_of, seg=SEG):
    """Revolve `profile` [(r, y), ...] about Y. Points with r == 0 become single vertices, so
    a profile running from the axis to the axis is a closed surface. `mat_of(i, cx, cy, cz)`
    gives the material of a face of profile segment i with centroid (cx, cy, cz)."""
    verts, rings = [], []
    for r, y in profile:
        if r == 0:
            rings.append([len(verts)])
            verts.append((0.0, y, 0.0))
        else:
            start = len(verts)
            for k in range(seg):
                a = 2 * math.pi * k / seg
                verts.append((r * math.cos(a), y, r * math.sin(a)))
            rings.append([start + k for k in range(seg)])
    faces, mats = [], []
    for i in range(len(profile) - 1):
        a, b = rings[i], rings[i + 1]
        for k in range(seg):
            k2 = (k + 1) % seg
            if len(a) == 1 and len(b) == 1:
                continue
            if len(a) == 1:
                face = (a[0], b[k2], b[k])
            elif len(b) == 1:
                face = (a[k], a[k2], b[0])
            else:
                face = (a[k], a[k2], b[k2], b[k])
            cx = sum(verts[v][0] for v in face) / len(face)
            cy = sum(verts[v][1] for v in face) / len(face)
            cz = sum(verts[v][2] for v in face) / len(face)
            faces.append(face)
            mats.append(mat_of(i, cx, cy, cz))
    mesh.add(verts, faces, mats)


def ring(mesh, r_in, r_out, y0, y1, mat, seg=SEG):
    """A ring of rectangular section (a closed surface)."""
    section = [(r_in, y0), (r_out, y0), (r_out, y1), (r_in, y1)]
    verts = []
    for r, y in section:
        for k in range(seg):
            a = 2 * math.pi * k / seg
            verts.append((r * math.cos(a), y, r * math.sin(a)))
    faces = []
    for i in range(4):
        j = (i + 1) % 4
        for k in range(seg):
            k2 = (k + 1) % seg
            faces.append((i * seg + k, i * seg + k2, j * seg + k2, j * seg + k))
    mesh.add(verts, faces, [mat] * len(faces))


def box(mesh, centre, axes, half, mat):
    """A box about `centre` with half sizes `half` along the three unit vectors `axes`."""
    verts = []
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                verts.append(
                    tuple(
                        centre[c]
                        + sx * half[0] * axes[0][c]
                        + sy * half[1] * axes[1][c]
                        + sz * half[2] * axes[2][c]
                        for c in range(3)
                    )
                )
    faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    mesh.add(verts, faces, [mat] * 6)


def radial_box(mesh, azimuth_deg, r0, r1, width, y0, y1, mat):
    """A box reaching from radius r0 to r1 at an azimuth (0 = +X, 90 = +Z), `width` across."""
    a = math.radians(azimuth_deg)
    rad = (math.cos(a), 0.0, math.sin(a))
    tan = (-math.sin(a), 0.0, math.cos(a))
    mid = (r0 + r1) / 2
    centre = (rad[0] * mid, (y0 + y1) / 2, rad[2] * mid)
    box(mesh, centre, (rad, (0, 1, 0), tan), ((r1 - r0) / 2, (y1 - y0) / 2, width / 2), mat)


def bell(mesh, cx, cz, y_top, y_exit, r_top, r_exit, seg=10):
    """An engine bell: a closed frustum, wide end down."""
    verts = [(cx, y_top, cz), (cx, y_exit, cz)]
    for r, y in ((r_top, y_top), (r_exit, y_exit)):
        for k in range(seg):
            a = 2 * math.pi * k / seg
            verts.append((cx + r * math.cos(a), y, cz + r * math.sin(a)))
    faces = []
    for k in range(seg):
        k2 = (k + 1) % seg
        top, bottom = 2, 2 + seg
        faces.append((0, top + k2, top + k))
        faces.append((top + k, top + k2, bottom + k2, bottom + k))
        faces.append((1, bottom + k, bottom + k2))
    mesh.add(verts, faces, [ENGINE] * len(faces))


def flap(mesh, azimuth_deg, outline, thickness, windward_mat):
    """A flat flap in the plane through the body axis at an azimuth. `outline` is four
    (radius, y) corners. The face looking toward -Z takes `windward_mat`."""
    a = math.radians(azimuth_deg)
    rad = (math.cos(a), 0.0, math.sin(a))
    tan = (-math.sin(a), 0.0, math.cos(a))
    verts = []
    for sign in (-1, 1):
        for u, y in outline:
            verts.append(
                (
                    rad[0] * u + sign * tan[0] * thickness / 2,
                    y,
                    rad[2] * u + sign * tan[2] * thickness / 2,
                )
            )
    n = len(outline)
    faces = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))]
    # The face on the side whose offset points toward -Z is the windward one.
    mats = [windward_mat if -tan[2] < 0 else STEEL, windward_mat if tan[2] < 0 else STEEL]
    for k in range(n):
        k2 = (k + 1) % n
        faces.append((k, k2, n + k2, n + k))
        mats.append(STEEL)
    mesh.add(verts, faces, mats)


def ogive(radius, length, y_base, steps):
    """Tangent-ogive profile points above the base, apex last."""
    rho = (radius * radius + length * length) / (2 * radius)
    points = []
    for i in range(1, steps):
        y = length * math.sin(math.pi / 2 * i / steps)
        points.append((math.sqrt(rho * rho - y * y) - (rho - radius), y_base + y))
    points.append((0.0, y_base + length))
    return points


def build_ship():
    mesh = Mesh()
    recess = 1.5  # engine bay floor above the skirt's lower edge
    barrel_top = SHIP_H - NOSE_L
    profile = [(0.0, recess), (R - 0.08, recess), (R - 0.08, 0.0), (R, 0.0), (R, barrel_top)]
    profile += ogive(R, NOSE_L, barrel_top, 10)

    def body_mat(i, cx, cy, cz):
        if i < 2:
            return ENGINE
        return TILES if cz < 0 else STEEL

    lathe(mesh, profile, body_mat)
    # Three sea-level Raptors in the centre, three Raptor Vacuums around them.
    for k in range(3):
        a = math.radians(90 + 120 * k)
        bell(mesh, 0.95 * math.cos(a), 0.95 * math.sin(a), recess + 0.1, 0.0, 0.22, SL_EXIT_R)
        a = math.radians(30 + 120 * k)
        bell(mesh, 2.95 * math.cos(a), 2.95 * math.sin(a), recess + 0.1, 0.0, 0.35, VAC_EXIT_R)
    # Aft flaps along +/-X, reaching the 17 m span.
    tip = SHIP_SPAN / 2
    aft = [(R - 0.4, 0.8), (tip, 0.8), (tip, 6.6), (R - 0.4, 11.6)]
    flap(mesh, 0, aft, 0.6, TILES)
    flap(mesh, 180, aft, 0.6, TILES)
    # Forward flaps: smaller and swung 20 degrees toward the leeward (+Z) side, so the two
    # stand about 140 degrees apart (Block 2 onward).
    forward = [(3.0, barrel_top - 0.6), (7.6, barrel_top - 0.1), (6.6, barrel_top + 4.9), (3.0, barrel_top + 6.4)]
    flap(mesh, 20, forward, 0.45, TILES)
    flap(mesh, 160, forward, 0.45, TILES)
    # Leeward raceway.
    radial_box(mesh, 90, R - 0.05, R + 0.25, 0.7, 2.0, barrel_top - 2.0, STEEL)
    return mesh


def build_booster():
    mesh = Mesh()
    skirt = 1.5  # the engine bells reach this far below the aft end
    tank_top = BOOSTER_H - INTERSTAGE_H
    profile = [
        (0.0, skirt),
        (R, skirt),
        (R, tank_top),
        (3.9, tank_top + 0.7),
        (2.5, tank_top + 1.3),
        (0.0, tank_top + 1.6),
    ]
    lathe(mesh, profile, lambda i, cx, cy, cz: ENGINE if i == 0 else STEEL)
    # Vented hot-stage section: crossed struts up to a ring the ship stands on.
    ring_h = 0.5
    ring(mesh, R - 0.25, R, BOOSTER_H - ring_h, BOOSTER_H, STEEL)
    bays = 16
    r_strut = R - 0.15
    for k in range(bays):
        for direction in (1, -1):
            a0 = 2 * math.pi * k / bays
            a1 = 2 * math.pi * (k + direction) / bays
            p0 = (r_strut * math.cos(a0), tank_top - 0.1, r_strut * math.sin(a0))
            p1 = (r_strut * math.cos(a1), BOOSTER_H - ring_h + 0.1, r_strut * math.sin(a1))
            along = tuple(p1[c] - p0[c] for c in range(3))
            length = math.sqrt(sum(v * v for v in along))
            along = tuple(v / length for v in along)
            mid_a = (a0 + a1) / 2
            rad = (math.cos(mid_a), 0.0, math.sin(mid_a))
            side = (
                along[1] * rad[2] - along[2] * rad[1],
                along[2] * rad[0] - along[0] * rad[2],
                along[0] * rad[1] - along[1] * rad[0],
            )
            side_len = math.sqrt(sum(v * v for v in side))
            side = tuple(v / side_len for v in side)
            centre = tuple((p0[c] + p1[c]) / 2 for c in range(3))
            box(mesh, centre, (along, rad, side), (length / 2, 0.1, 0.1), STEEL)
    # 33 engines in rings of 3, 10 and 20. The bells are drawn 1.2 m across so the outer ring
    # stays inside the 9 m body.
    for count, radius, phase in ((3, 0.95, 90.0), (10, 2.35, 0.0), (20, 3.88, 9.0)):
        for k in range(count):
            a = math.radians(phase + 360.0 * k / count)
            bell(mesh, radius * math.cos(a), radius * math.sin(a), skirt + 0.1, 0.0, 0.22, 0.6, seg=8)
    # Three grid fins, 90/90/180 degrees apart: two opposite on +/-X, one on +Z.
    for azimuth in (0, 180, 90):
        r0, r1 = R - 0.2, R + GRID_FIN_LEN
        y0, y1 = GRID_FIN_Y - 0.2, GRID_FIN_Y + 0.2
        a = math.radians(azimuth)
        rad = (math.cos(a), 0.0, math.sin(a))
        tan = (-math.sin(a), 0.0, math.cos(a))

        def bar(r_a, r_b, t_a, t_b):
            centre = tuple(
                rad[c] * (r_a + r_b) / 2 + tan[c] * (t_a + t_b) / 2 + (0, GRID_FIN_Y, 0)[c]
                for c in range(3)
            )
            half = ((r_b - r_a) / 2, (y1 - y0) / 2, (t_b - t_a) / 2)
            box(mesh, centre, (rad, (0, 1, 0), tan), half, STEEL)

        w = GRID_FIN_WIDTH / 2
        edge = 0.3
        bar(r0, r1, -w, -w + edge)
        bar(r0, r1, w - edge, w)
        bar(r0, r0 + edge + 0.2, -w + edge, w - edge)
        bar(r1 - edge, r1, -w + edge, w - edge)
        for t in (-w / 3, w / 3):
            bar(r0 + edge + 0.2, r1 - edge, t - 0.07, t + 0.07)
        inner = r1 - edge - (r0 + edge + 0.2)
        for i in (1, 2, 3):
            r_mid = r0 + edge + 0.2 + inner * i / 4
            for t_a, t_b in ((-w + edge, -w / 3 - 0.07), (-w / 3 + 0.07, w / 3 - 0.07), (w / 3 + 0.07, w - edge)):
                bar(r_mid - 0.07, r_mid + 0.07, t_a, t_b)
    # Four aft chines and one raceway.
    for azimuth in (45, 135, 225, 315):
        radial_box(mesh, azimuth, R - 0.05, R + 0.6, 1.8, skirt + 0.3, 19.5, STEEL)
    radial_box(mesh, 270, R - 0.05, R + 0.25, 0.8, 20.0, tank_top - 8.0, STEEL)
    return mesh


def to_fleet_frame(mesh, length):
    """Standing frame -> fleet frame: nose (+Y) to -X, heat shield (-Z) to -Y, origin at the
    centre of the length."""
    out = Mesh()
    out.add([(-y + length / 2, z, -x) for x, y, z in mesh.verts], mesh.faces, mesh.mats)
    return out


def make_materials():
    made = []
    for name, colour, metallic, roughness in MATERIALS:
        material = bpy.data.materials.new(name)
        material.use_nodes = True
        bsdf = next(n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        bsdf.inputs["Base Color"].default_value = colour
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        made.append(material)
    return made


def make_object(name, mesh, materials):
    data = bpy.data.meshes.new(name)
    # glTF (x, y, z) is Blender (x, -z, y); the exporter's +Y up option turns it back.
    data.from_pydata([(x, -z, y) for x, y, z in mesh.verts], [], mesh.faces)
    for material in materials:
        data.materials.append(material)
    for polygon, mat in zip(data.polygons, mesh.mats):
        polygon.material_index = mat
    data.update()
    # Every part is a closed surface: face each one outward.
    bm = bmesh.new()
    bm.from_mesh(data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(data)
    bm.free()
    # Round bodies shade smooth, edges sharper than 35 degrees stay hard.
    data.shade_smooth()
    data.set_sharp_from_angle(angle=math.radians(35))
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def export(obj, path):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_texcoords=False,
        export_normals=True,
        export_materials="EXPORT",
        export_animations=False,
        export_cameras=False,
        export_lights=False,
        export_extras=False,
    )


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    out_dir = os.path.abspath(argv[0]) if argv else os.path.join(tempfile.gettempdir(), "starship-models")
    os.makedirs(out_dir, exist_ok=True)
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    materials = make_materials()

    ship = build_ship()
    booster = build_booster()
    stack = booster.merged(ship, dy=BOOSTER_H)
    built = {
        "starship_ship": (ship, SHIP_H),
        "super_heavy": (booster, BOOSTER_H),
        "starship": (stack, BOOSTER_H + SHIP_H),
    }
    summary = {}
    for name, (mesh, length) in built.items():
        obj = make_object(name, to_fleet_frame(mesh, length), materials)
        export(obj, os.path.join(out_dir, name + ".glb"))
        summary[name] = {"length_m": length, "source_faces": len(mesh.faces)}
    print("BUILD_SUMMARY " + json.dumps(summary))


main()
