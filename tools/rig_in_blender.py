# Blender 无头脚本：给无骨骼静态 glb 自动绑 Mixamo 22 骨并导出带 skin 的 glb
#
# 用法：
#   blender -b --python tools/rig_in_blender.py -- <in.glb> <out.glb> [--weld 1e-5] [--no-weld]
#
# 流程：导入 → 焊接重复顶点（Bone Heat 要求连通网格）→ 建骨架 → Bone Heat 自动权重
#      → 限制每顶点 4 权重并归一 → 导出 glb
#
# 骨架定义与 src/game/humanRig.ts 的 SPEC 完全一致（Mixamo 命名，模型空间坐标）。

import bpy
import bmesh
import sys
import json
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
if len(argv) < 2:
    print("RIGERR usage: blender -b --python rig_in_blender.py -- in.glb out.glb")
    sys.exit(1)

SRC, DST = argv[0], argv[1]
WELD = None
DEDUP = True
SPLIT_NONMANIFOLD = False
SCALE = 1.0
# -1 = 只按位置焊接（默认，实测最好）；调高会把袖子/裤腿拆成独立表面，Bone Heat 反而变差
NORMAL_DOT = -1.0
NO_HAND_DEFORM = True
for i, a in enumerate(argv):
    if a == "--no-weld":
        WELD = False
    elif a == "--weld" and i + 1 < len(argv):
        WELD = float(argv[i + 1])
    elif a == "--normal-dot" and i + 1 < len(argv):
        NORMAL_DOT = float(argv[i + 1])
    elif a == "--hand-deform":
        NO_HAND_DEFORM = False
    elif a == "--no-dedup":
        DEDUP = False
    elif a == "--split-nonmanifold":
        SPLIT_NONMANIFOLD = True
    elif a == "--scale" and i + 1 < len(argv):
        SCALE = float(argv[i + 1])
if WELD is None:
    WELD = 1e-5

# 骨架定义：key, Mixamo 名, 父 key, head, tail（模型空间，Y 向上，单位米）
#
# 手臂链的骨位是**实测**出来的，不是估的：
#   躯干半宽只有 0.13，而最初把上臂放在 x≈0.082 —— 整根手臂骨埋在躯干里，
#   Bone Heat 因此把躯干/裤腰的顶点也分给了手臂骨，一抬臂就把裤子拽成两片「翅膀」。
#   实测（按 Bone Heat 分组反推真实几何）：前臂质心 x=±0.133~0.156、手 x=±0.140~0.156、
#   上臂组顶端 y≈0.85。所以手臂轴线在 x≈±0.15，肩关节在 (±0.16, 0.85)。
#   左右略不对称（挎包在左肩一侧），故分别取值。
SPEC = [
    ("hips", "Hips", None, [0, 0.5212, 0], [0, 0.5818, 0]),
    ("spine", "Spine", "hips", [0, 0.5818, 0], [0, 0.6545, 0]),
    ("spine1", "Spine1", "spine", [0, 0.6545, 0], [0, 0.7273, 0]),
    ("spine2", "Spine2", "spine1", [0, 0.7273, 0], [0, 0.7879, 0]),
    ("neck", "Neck", "spine2", [0, 0.7879, 0], [0, 0.8485, 0]),
    ("head", "Head", "neck", [0, 0.8485, 0], [0, 0.9818, 0]),
    ("shoulderL", "LeftShoulder", "spine2", [0.03, 0.80, 0], [0.160, 0.85, 0.03]),
    ("upperArmL", "LeftArm", "shoulderL", [0.160, 0.85, 0.03], [0.155, 0.60, 0.011]),
    ("foreArmL", "LeftForeArm", "upperArmL", [0.155, 0.60, 0.011], [0.156, 0.48, 0.010]),
    ("handL", "LeftHand", "foreArmL", [0.156, 0.48, 0.010], [0.156, 0.33, 0.010]),
    ("shoulderR", "RightShoulder", "spine2", [-0.03, 0.80, 0], [-0.165, 0.85, -0.01]),
    ("upperArmR", "RightArm", "shoulderR", [-0.165, 0.85, -0.01], [-0.133, 0.60, -0.055]),
    ("foreArmR", "RightForeArm", "upperArmR", [-0.133, 0.60, -0.055], [-0.140, 0.48, -0.056]),
    ("handR", "RightHand", "foreArmR", [-0.140, 0.48, -0.056], [-0.140, 0.33, -0.056]),
    ("upLegL", "LeftUpLeg", "hips", [0.0455, 0.5152, 0], [0.0485, 0.2727, 0.002]),
    ("legL", "LeftLeg", "upLegL", [0.0485, 0.2727, 0.002], [0.0515, 0.0515, 0.004]),
    ("footL", "LeftFoot", "legL", [0.0515, 0.0515, 0.004], [0.0515, 0.017, 0.0606]),
    ("toeL", "LeftToeBase", "footL", [0.0515, 0.017, 0.0606], [0.0515, 0.014, 0.095]),
    ("upLegR", "RightUpLeg", "hips", [-0.0455, 0.5152, 0], [-0.0485, 0.2727, 0.002]),
    ("legR", "RightLeg", "upLegR", [-0.0485, 0.2727, 0.002], [-0.0515, 0.0515, 0.004]),
    ("footR", "RightFoot", "legR", [-0.0515, 0.0515, 0.004], [-0.0515, 0.017, 0.0606]),
    ("toeR", "RightToeBase", "footR", [-0.0515, 0.017, 0.0606], [-0.0515, 0.014, 0.095]),
]


def g2b(p):
    """glTF(Y 向上) -> Blender(Z 向上)"""
    return Vector((p[0] * SCALE, -p[2] * SCALE, p[1] * SCALE))


# ---- 清空场景 ----
bpy.ops.wm.read_factory_settings(use_empty=True)

# ---- 导入 ----
bpy.ops.import_scene.gltf(filepath=SRC)
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
if len(meshes) != 1:
    print("RIGERR expected 1 mesh, got", len(meshes))
    sys.exit(1)
mesh_obj = meshes[0]
print("RIGINFO mesh", mesh_obj.name, "verts", len(mesh_obj.data.vertices))

# ---- 缩放：Bone Heat 对模型尺寸敏感，过小的模型会解算失败 ----
if SCALE != 1.0:
    mesh_obj.data.transform(__import__("mathutils").Matrix.Scale(SCALE, 4))
    mesh_obj.data.update()
    print("RIGINFO scaled", SCALE)

# ---- 焊接：Bone Heat 要求网格连通，否则直接 failed to find solution ----
#
# 不能用 bmesh.ops.remove_doubles：它只按位置合并，会把「袖子外表面」和「裤腿表面」
# 这类位置相邻但朝向完全不同的独立表面焊成一张网。Bone Heat 的热量顺着这条焊缝
# 从手臂流进裤腿，结果一抬臂就把整条裤子拽起来（实测：大招姿态下裤子被拉成两片翅膀）。
# 这里改成「位置 + 法线」聚类焊接：同位置但法线夹角大的顶点分属不同表面单元，不合并。
if WELD:
    bm = bmesh.new()
    bm.from_mesh(mesh_obj.data)
    before = len(bm.verts)
    bm.normal_update()
    q = 1.0 / WELD
    groups = {}
    for v in bm.verts:
        key = (round(v.co.x * q), round(v.co.y * q), round(v.co.z * q))
        groups.setdefault(key, []).append(v)
    targetmap = {}
    merged = 0
    for key, vs in groups.items():
        if len(vs) < 2:
            continue
        # 按法线贪心聚类
        clusters = []
        for v in vs:
            placed = False
            for c in clusters:
                if v.normal.dot(c[0].normal) > NORMAL_DOT:
                    c.append(v)
                    placed = True
                    break
            if not placed:
                clusters.append([v])
        for c in clusters:
            if len(c) < 2:
                continue
            head = c[0]
            for v in c[1:]:
                targetmap[v] = head
                merged += 1
    if targetmap:
        bmesh.ops.weld_verts(bm, targetmap=targetmap)
    # 焊接后可能留下退化面/孤立点，清掉
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=WELD * 0.1)
    loose = [v for v in bm.verts if not v.link_faces]
    if loose:
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
    # 诊断：非流形边 / 重叠面 / 零面积面都会让 Bone Heat 解算失败
    nonmanifold = sum(1 for e in bm.edges if not e.is_manifold)
    wire = sum(1 for e in bm.edges if e.is_wire)
    boundary = sum(1 for e in bm.edges if e.is_boundary)
    zero_area = sum(1 for f in bm.faces if f.calc_area() < 1e-10)
    # 重叠面：同一组顶点被两个以上面共用
    fkey = {}
    dup_faces = 0
    for f in bm.faces:
        k = tuple(sorted(v.index for v in f.verts))
        fkey[k] = fkey.get(k, 0) + 1
    dup_faces = sum(c - 1 for c in fkey.values() if c > 1)
    print(
        "RIGINFO meshdiag nonmanifold_edges",
        nonmanifold,
        "wire",
        wire,
        "boundary",
        boundary,
        "zero_area_faces",
        zero_area,
        "dup_faces",
        dup_faces,
        "faces",
        len(bm.faces),
    )
    # 清理：删掉重叠面（保留一个）与零面积面
    if DEDUP:
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-7)
        seen_f = {}
        kill = []
        for f in bm.faces:
            k = tuple(sorted(v.index for v in f.verts))
            if k in seen_f:
                kill.append(f)
            else:
                seen_f[k] = f
        if kill:
            bmesh.ops.delete(bm, geom=kill, context="FACES")
            print("RIGINFO removed dup faces", len(kill))
    # 非流形边拆开：Bone Heat 要求每条边最多被两个面共用
    if SPLIT_NONMANIFOLD and nonmanifold:
        bmesh.ops.split_edges(bm, edges=[e for e in bm.edges if not e.is_manifold])
        print("RIGINFO split nonmanifold edges")
    bm.normal_update()
    bm.to_mesh(mesh_obj.data)
    bm.free()
    mesh_obj.data.update()
    print("RIGINFO welded", before, "->", len(mesh_obj.data.vertices))

# 统计连通块（Bone Heat 的连通性前提）
bm = bmesh.new()
bm.from_mesh(mesh_obj.data)
bm.verts.ensure_lookup_table()
seen = set()
comps = 0
for v in bm.verts:
    if v.index in seen:
        continue
    comps += 1
    stack = [v]
    seen.add(v.index)
    while stack:
        cur = stack.pop()
        for e in cur.link_edges:
            o = e.other_vert(cur)
            if o.index not in seen:
                seen.add(o.index)
                stack.append(o)
bm.free()
print("RIGINFO components", comps)

# ---- 建骨架 ----
arm_data = bpy.data.armatures.new("Armature")
arm_obj = bpy.data.objects.new("Armature", arm_data)
bpy.context.scene.collection.objects.link(arm_obj)
bpy.context.view_layer.objects.active = arm_obj
bpy.ops.object.mode_set(mode="EDIT")
for key, name, parent, head, tail in SPEC:
    eb = arm_data.edit_bones.new(name)
    eb.head = g2b(head)
    eb.tail = g2b(tail)
    # 手骨默认不参与形变：宽腿裤在 y0.32-0.52 展开到 |x|≈0.18，而手正好垂在这里，
    # 手骨被包进裤子轮廓，Bone Heat 会把整片裤腰分给手骨（实测手骨贡献了裤子区
    # 388/410 的手臂权重），一抬臂就把裤子拽成两片翅膀。关掉后手的顶点归前臂。
    eb.use_deform = not (NO_HAND_DEFORM and key in ("handL", "handR"))
    if parent:
        eb.parent = arm_data.edit_bones[dict((s[0], s[1]) for s in SPEC)[parent]]
        eb.use_connect = False
bpy.ops.object.mode_set(mode="OBJECT")
print("RIGINFO bones", len(arm_data.bones))

# ---- Bone Heat 自动权重 ----
bpy.ops.object.select_all(action="DESELECT")
mesh_obj.select_set(True)
arm_obj.select_set(True)
bpy.context.view_layer.objects.active = arm_obj
bpy.ops.object.parent_set(type="ARMATURE_AUTO")

groups = {g.name for g in mesh_obj.vertex_groups}
missing = [s[1] for s in SPEC if s[1] not in groups]
print("RIGINFO groups", len(groups), "missing", missing)

# ---- 统计并清理权重：限 4 个、归一、清掉极小值 ----
me = mesh_obj.data
n = len(me.vertices)
unweighted = 0
max_inf = 0
sum_hist = [0, 0, 0, 0, 0, 0]
for v in me.vertices:
    # 先把 (组索引, 权重) 收成普通列表再改 —— 边遍历 v.groups 边 remove 会让后续索引失效
    ws = [(g.group, g.weight) for g in v.groups if g.weight > 1e-4]
    if not ws:
        unweighted += 1
    max_inf = max(max_inf, len(ws))
    ws.sort(key=lambda t: -t[1])
    keep = ws[:4]
    tot = sum(w for _, w in keep)
    if tot <= 0:
        unweighted += 1
        continue
    keepset = {gi for gi, _ in keep}
    for gi, gw in ws:
        if gi not in keepset:
            mesh_obj.vertex_groups[gi].remove([v.index])
    for gi, gw in keep:
        mesh_obj.vertex_groups[gi].add([v.index], gw / tot, "REPLACE")
    sum_hist[min(5, len(keep))] += 1
print("RIGINFO unweighted", unweighted, "maxInfluences", max_inf, "hist", sum_hist)

# ---- 缩回原始尺寸（Bone Heat 需要放大才能解算，但交付物必须是原尺寸）----
if SCALE != 1.0:
    inv = 1.0 / SCALE
    from mathutils import Matrix

    # 网格顶点缩回
    me.transform(Matrix.Scale(inv, 4))
    # 骨架骨骼位置缩回（编辑模式）
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    for eb in arm_data.edit_bones:
        eb.head = eb.head * inv
        eb.tail = eb.tail * inv
    bpy.ops.object.mode_set(mode="OBJECT")
    me.update()
    print("RIGINFO scaled back", inv)

# ---- 导出 ----
bpy.ops.object.select_all(action="DESELECT")
mesh_obj.select_set(True)
arm_obj.select_set(True)
bpy.ops.export_scene.gltf(
    filepath=DST,
    export_format="GLB",
    use_selection=True,
    export_skins=True,
    export_animations=False,
    export_yup=True,
    export_apply=False,
    export_all_influences=False,
    export_def_bones=False,
    export_materials="EXPORT",
)
print("RIGOK wrote", DST)
