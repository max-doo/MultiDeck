export const BLEND_EXTRACT_SCRIPT_VERSION = 2

/**
 * 由主进程写入临时脚本目录后调用 Blender `--python` 执行。
 * 只使用固定代码路径，不信任 `.blend` 内嵌脚本（调用方必须传 `--disable-autoexec` 且 open_mainfile(use_scripts=False)）。
 */
export const BLEND_EXTRACT_PYTHON_SOURCE = String.raw`
import collections
import json
import os
import struct
import sys
import traceback

import bpy
import numpy as np

MAGIC = b"MDPB"
FORMAT_VERSION = 1
SCRIPT_FORMAT_REVISION = ${BLEND_EXTRACT_SCRIPT_VERSION}
MAX_INSTANCES = 120000
MAX_MESHES = 60000
MAX_UNIQUE_TRIANGLES = 3000000
MAX_DRAWN_TRIANGLES = 24000000
MAX_PICK_BOXES = 40000
UNASSIGNED_LAYER = 65535
MAX_COLLECTIONS = 300


def write_u32(f, *values):
    f.write(struct.pack("<" + "I" * len(values), *values))


def read_text(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def emit_progress(message, percent):
    line = "MDPROG " + json.dumps({"message": message, "percent": percent}, ensure_ascii=False)
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def arg_after(flag):
    if flag not in sys.argv:
        raise RuntimeError("缺少参数 " + flag)
    return sys.argv[sys.argv.index(flag) + 1]


def world_matrix_values(matrix):
    # Blender mathutils.Matrix 迭代为行序列；按行展平后用 C 顺序还原即为原 4x4 矩阵。
    return [float(value) for row in matrix for value in row]


def matrix_to_column_major_values(matrix):
    # 输出 Three.js 期望的列主序 16 元素数组
    arr = np.asarray(matrix, dtype=np.float64)
    return [float(v) for v in arr.flatten(order="F")]


def collection_tree(scene):
    result = []
    by_name = {}
    used = set()

    def visit(collection, depth, parent_path):
        name = collection.name or "Collection"
        label = name
        suffix = 2
        while label in used and label != parent_path:
            label = name + " (" + str(suffix) + ")"
            suffix += 1
        used.add(label)
        item = {
            "name": label,
            "rawName": name,
            "parent": parent_path,
            "depth": min(12, depth),
            "hide": bool(collection.hide_viewport),
            "ptr": collection.as_pointer(),
        }
        result.append(item)
        by_name[collection.as_pointer()] = item
        for child in collection.children:
            visit(child, depth + 1, label)

    for child in scene.collection.children:
        visit(child, 0, None)
    return result, by_name


def find_collection_item(pointer, by_pointer):
    item = by_pointer.get(pointer)
    return item["name"] if item else None


def collection_names_for_object(original, by_pointer, parent_chain):
    cols = [c for c in original.users_collection]
    for item in cols:
        name = find_collection_item(item.as_pointer(), by_pointer)
        if name:
            return name
    for entry in parent_chain:
        for c in entry.users_collection:
            name = find_collection_item(c.as_pointer(), by_pointer)
            if name:
                return name
    return None


def parent_collection_chain(obj, scene, by_pointer):
    chain = []
    parent = obj.parent
    seen = set()
    steps = 0
    while parent is not None and steps < 64:
        ptr = parent.original.as_pointer() if hasattr(parent, "original") else parent.as_pointer()
        if ptr in seen:
            break
        seen.add(ptr)
        chain.append(parent.original if hasattr(parent, "original") else parent)
        parent = parent.parent
        steps += 1
    inst = None
    try:
        inst = obj.instance_collection
    except Exception:
        inst = None
    if inst is not None and inst.as_pointer() in by_pointer:
        return [inst] + chain
    return chain


def effective_collection_visibility(col_item, by_name):
    visited = set()
    current = col_item
    while current is not None:
        name = current["name"]
        if name in visited:
            break
        visited.add(name)
        if current["hide"]:
            return False
        parent = current["parent"]
        current = by_name.get(parent) if parent else None
    return True


def material_style(slot_material, object_material):
    candidates = []
    for mat in (object_material, slot_material):
        if mat is not None:
            candidates.append(mat)
            evaluated = mat.evaluated_get if hasattr(mat, "evaluated_get") else None
            if evaluated is not None:
                try:
                    ev = evaluated(bpy.context.evaluated_depsgraph_get())
                    if ev is not None:
                        candidates.insert(0, ev)
                except Exception:
                    pass
            break
    for mat in candidates:
        alpha = float(getattr(mat, "alpha", 1.0) or 1.0)
        try:
            if mat.use_nodes and mat.node_tree:
                bsdf = next((node for node in mat.node_tree.nodes if node.type == "BSDF_PRINCIPLED"), None)
                if bsdf is not None and "Alpha" in bsdf.inputs:
                    sock = bsdf.inputs["Alpha"]
                    if not sock.is_linked:
                        alpha = float(sock.default_value)
        except Exception:
            pass
        diffuse = getattr(mat, "diffuse_color", None)
        if diffuse is not None and len(diffuse) >= 3:
            rgb = [max(0.0, min(1.0, float(diffuse[0]))), max(0.0, min(1.0, float(diffuse[1]))), max(0.0, min(1.0, float(diffuse[2])))]
            is_adaptive = rgb == [0.0, 0.0, 0.0] or rgb == [1.0, 1.0, 1.0]
            return {
                "color": rgb,
                "adaptive": is_adaptive,
                "opacity": max(0.15, min(1.0, alpha if alpha > 0.0 else 1.0)),
            }
    return {"color": [0.72, 0.75, 0.8], "adaptive": False, "opacity": 1.0}


def object_material_overrides(ob):
    try:
        return [s.material for s in ob.material_slots if s.link == "OBJECT" and s.material is not None]
    except Exception:
        return []


def extract_mesh_resource(mesh, slots_override):
    vcount = int(len(mesh.vertices))
    tcount = int(len(mesh.loop_triangles))
    if vcount == 0 or tcount == 0 or tcount > MAX_UNIQUE_TRIANGLES:
        return None
    mesh.calc_loop_triangles()
    tcount = int(len(mesh.loop_triangles))
    if tcount == 0:
        return None
    co = np.empty(vcount * 3, dtype="<f4")
    mesh.vertices.foreach_get("co", co)
    loops = np.empty(tcount * 3, dtype="<i4")
    mesh.loop_triangles.foreach_get("loops", loops)
    loop_vertex = np.empty(len(mesh.loops), dtype="<i4")
    mesh.loops.foreach_get("vertex_index", loop_vertex)
    vi = loop_vertex[loops].astype("<u4")
    poly_idx = np.empty(tcount, dtype="<i4")
    mesh.loop_triangles.foreach_get("polygon_index", poly_idx)
    poly_mi = np.empty(len(mesh.polygons), dtype="<i4")
    mesh.polygons.foreach_get("material_index", poly_mi)
    tmi = poly_mi[poly_idx].astype("<i4")
    slot_count = max(1, len(mesh.materials), len(slots_override), int(tmi.max()) + 1 if len(tmi) else 1)
    if slot_count > 256:
        tmi = np.zeros_like(tmi)
        slot_count = 1
    tmi = np.clip(tmi, 0, slot_count - 1).astype("<u4")
    order = np.argsort(tmi, kind="stable")
    sorted_idx = vi.reshape(-1, 3)[order].reshape(-1).astype("<u4")
    sorted_tmi = tmi[order]
    group_keys = sorted(set(int(k) for k in sorted_tmi.tolist()))
    groups = []
    running = 0
    for key in group_keys:
        count = int(np.sum(sorted_tmi == key)) * 3
        if count > 0:
            groups.append((running, count, key))
            running += count
    return {
        "vcount": vcount,
        "tcount": tcount,
        "co": co,
        "idx": sorted_idx,
        "groups": groups,
        "slots": slots_override,
        "mesh_mats": [m for m in mesh.materials],
        "style_cache": {},
        "bbox_min": (float(co[0::3].min()), float(co[1::3].min()), float(co[2::3].min())),
        "bbox_max": (float(co[0::3].max()), float(co[1::3].max()), float(co[2::3].max())),
        "id": -1,
    }


def transform_aabb(m, bmin, bmax):
    corners = [
        (x, y, z)
        for x in (bmin[0], bmax[0])
        for y in (bmin[1], bmax[1])
        for z in (bmin[2], bmax[2])
    ]
    # m 为行主序展平的 16 元素列表
    mat = np.asarray(m, dtype=np.float64).reshape(4, 4)
    pts = np.array(corners, dtype=np.float64) @ mat[:3, :3].T + mat[:3, 3]
    return (
        float(pts[:, 0].min()), float(pts[:, 1].min()), float(pts[:, 2].min()),
        float(pts[:, 0].max()), float(pts[:, 1].max()), float(pts[:, 2].max()),
    )


def main():
    source_path = os.path.abspath(arg_after("--md-input"))
    output_path = os.path.abspath(arg_after("--md-output"))
    emit_progress("正在读取 Blender 场景…", 10)
    bpy.ops.wm.open_mainfile(filepath=source_path, load_ui=False, use_scripts=False)
    scene = bpy.context.scene
    bpy.context.preferences.filepaths.use_scripts_auto_execute = False
    depsgraph = bpy.context.evaluated_depsgraph_get()
    emit_progress("正在计算修改器与几何节点…", 25)
    depsgraph.update()
    cols, by_pointer = collection_tree(scene)
    by_name = {c["name"]: c for c in cols}
    col_index_by_name = {c["name"]: idx for idx, c in enumerate(cols)}

    scale = float(getattr(scene.unit_settings, "scale_length", 1.0) or 1.0)
    if not np.isfinite(scale) or scale <= 0:
        scale = 1.0
    scale_m = np.diag([scale, scale, scale, 1.0]).astype(np.float64)

    emit_progress("正在提取网格实例…", 40)
    resources = {}
    unique_triangles = 0
    instances = []
    warnings = []
    truncated_instances = False
    truncated_unique = False
    truncated_picks = False
    seen_objects = set()

    for inst in depsgraph.object_instances:
        if len(instances) >= MAX_INSTANCES:
            truncated_instances = True
            break
        ob = inst.object
        if ob.type not in ("MESH", "CURVE", "SURFACE", "FONT", "META"):
            continue
        if not inst.show_self:
            continue
        original = ob.original if hasattr(ob, "original") else ob
        if original.as_pointer() in seen_objects and not inst.is_instance:
            continue
        seen_objects.add(original.as_pointer())

        mesh = None
        temp_mesh = False
        if ob.type == "MESH":
            mesh = ob.data
        else:
            try:
                mesh = ob.to_mesh(preserve_all_data_layers=False, depsgraph=depsgraph)
                temp_mesh = mesh is not None
            except Exception:
                mesh = None
        if mesh is None:
            continue

        try:
            overrides = object_material_overrides(ob)
            if ob.type == "MESH":
                mesh_key = ("data", mesh.as_pointer())
            else:
                # to_mesh_clear() 后临时 mesh 地址可能被后续对象复用，非 MESH 必须以原对象身份区分
                data_ptr = original.data.as_pointer() if getattr(original, "data", None) else 0
                mesh_key = ("nonmesh", data_ptr, original.name)
            key = (mesh_key, tuple(m.as_pointer() if m else 0 for m in overrides))
            res = resources.get(key)
            if res is None:
                if len(resources) >= MAX_MESHES or unique_triangles >= MAX_UNIQUE_TRIANGLES:
                    truncated_unique = True
                    continue
                mesh.calc_loop_triangles()
                res = extract_mesh_resource(mesh, overrides)
                if res is None:
                    resources[key] = False
                    continue
                res["id"] = len([r for r in resources.values() if r])
                resources[key] = res
                unique_triangles += res["tcount"]
            elif res is False:
                continue
        finally:
            if temp_mesh:
                try:
                    ob.to_mesh_clear()
                except Exception:
                    pass

        world_4x4 = scale_m @ np.asarray(inst.matrix_world, dtype=np.float64)
        row_major_list = [float(v) for v in world_4x4.flatten(order="C")]
        world_list = [float(v) for v in world_4x4.astype("<f4").flatten(order="F")]
        aabb = transform_aabb(row_major_list, res["bbox_min"], res["bbox_max"])
        vals = list(aabb) + row_major_list
        if not all(np.isfinite(v) for v in vals):
            continue
        chain = parent_collection_chain(original, scene, by_pointer)
        col_name = collection_names_for_object(original, by_pointer, chain)
        layer_index = col_index_by_name.get(col_name, UNASSIGNED_LAYER)
        instances.append((res, world_list, layer_index, aabb, row_major_list))

    if not instances:
        raise RuntimeError("场景中没有可预览的网格几何（可能全部为隐藏对象或纯灯光/相机场景）")

    drawn_triangles = sum(item[0]["tcount"] for item in instances)
    emit_progress("正在整理材质与场景包围盒…", 65)

    layer_counts = [0] * max(1, len(cols))
    min_v = [float("inf"), float("inf"), float("inf")]
    max_v = [float("-inf"), float("-inf"), float("-inf")]
    pick_boxes = []
    pick_layers = []

    material_table = []
    material_key_map = {}
    for res in resources.values():
        if not res:
            continue
        mat_map = {}
        for start, count, slot_index in res["groups"]:
            style = material_style(
                res["mesh_mats"][slot_index] if slot_index < len(res["mesh_mats"]) else None,
                res["slots"][slot_index] if slot_index < len(res["slots"]) else None,
            )
            mkey = (tuple(round(c, 3) for c in style["color"]), round(style["opacity"], 3), bool(style["adaptive"]))
            mat_index = material_key_map.get(mkey)
            if mat_index is None:
                mat_index = len(material_table)
                material_table.append(style)
                material_key_map[mkey] = mat_index
            mat_map[slot_index] = mat_index
        res["mat_map"] = mat_map
        res["ordered_groups"] = [
            (start, count, res["mat_map"][slot_index]) for start, count, slot_index in res["groups"]
        ]

    valid_instances = []
    for res, m, layer_index, aabb, row_major_list in instances:
        valid_instances.append((res, m, layer_index, aabb, row_major_list))
        for i in range(3):
            if aabb[i] < min_v[i]:
                min_v[i] = aabb[i]
            if aabb[i + 3] > max_v[i]:
                max_v[i] = aabb[i + 3]
        if layer_index != UNASSIGNED_LAYER and layer_index < len(layer_counts):
            layer_counts[layer_index] += 1
        if len(pick_boxes) < MAX_PICK_BOXES:
            pick_boxes.extend(aabb)
            pick_layers.append(layer_index)
        else:
            truncated_picks = True

    if not valid_instances:
        raise RuntimeError("场景几何坐标超出有效范围")

    emit_progress("正在写入预览数据…", 80)
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    tmp_output = output_path + ".tmp"
    used_resources = {}
    ordered_resources = []
    for item in valid_instances:
        res = item[0]
        key = id(res)
        if key not in used_resources:
            used_resources[key] = len(ordered_resources)
            ordered_resources.append(res)
    flags = (1 if truncated_instances else 0) | (2 if truncated_unique else 0) | (4 if truncated_picks else 0)
    with open(tmp_output, "wb") as f:
        f.write(MAGIC)
        write_u32(f, FORMAT_VERSION, SCRIPT_FORMAT_REVISION)
        write_u32(
            f,
            72,
            struct.unpack("<I", struct.pack("<f", scale))[0],
            len(cols),
            len(material_table),
            len(ordered_resources),
            len(valid_instances),
            len(pick_boxes) // 6,
            unique_triangles,
            flags,
            0,
            0,
            0,
            0,
            0,
            0,
        )

        for col in cols:
            raw = col["name"].encode("utf-8")[:1024]
            write_u32(f, len(raw), col["depth"], 1 if col["hide"] else 0, 0)
            f.write(raw)
            if len(raw) % 4:
                f.write(b"\0" * (4 - len(raw) % 4))

        for mat in material_table:
            c = mat["color"]
            r = struct.pack("<4fI", c[0], c[1], c[2], mat["opacity"], 1 if mat["adaptive"] else 0)
            f.write(r)
            f.write(b"\0" * 4)

        for idx, res in enumerate(ordered_resources):
            write_u32(f, res["vcount"], res["tcount"], len(res["ordered_groups"]), 0)
            f.write(struct.pack("<6f", *(res["bbox_min"] + res["bbox_max"])))
            f.write(res["co"].astype("<f4").tobytes())
            f.write(res["idx"].astype("<u4").tobytes())
            for start, count, mat_index in res["ordered_groups"]:
                write_u32(f, start, count, mat_index, 0)
            emit_progress("正在写入预览数据…", min(94, 80 + int((idx + 1) * 14 / max(1, len(ordered_resources)))))

        for res, m, layer_index, _, _ in valid_instances:
            write_u32(f, used_resources[id(res)], layer_index, 0, 0)
            f.write(struct.pack("<16f", *m))

        if pick_boxes:
            f.write(np.asarray(pick_boxes, dtype="<f4").tobytes())
        if pick_layers:
            f.write(np.asarray(pick_layers, dtype="<u4").tobytes())
        f.write(b"MDEND")

    os.replace(tmp_output, output_path)
    lib_deps = []
    try:
        for lib in bpy.data.libraries:
            path = bpy.path.abspath(lib.filepath)
            if path and os.path.isfile(path):
                st = os.stat(path)
                lib_deps.append({"path": path, "size": st.st_size, "mtimeMs": st.st_mtime * 1000.0})
        with open(os.path.join(os.path.dirname(output_path), "deps.json"), "w", encoding="utf-8") as df:
            json.dump({"deps": lib_deps, "warnings": []}, df, ensure_ascii=False)
    except Exception:
        pass
    bounds = {"min": [round(v, 6) for v in min_v], "max": [round(v, 6) for v in max_v]}
    summary = {
        "version": bpy.app.version_string,
        "meshInstances": len(valid_instances),
        "uniqueMeshes": len(ordered_resources),
        "uniqueTriangles": unique_triangles,
        "drawnTriangles": int(sum(r["tcount"] for r, _, _, _, _ in valid_instances)),
        "collections": len(cols),
        "lengthUnit": "m",
        "bounds": bounds,
        "warnings": [
            w for w, cond in [
                ("部分实例数量超出预览上限，已截断", truncated_instances),
                ("独立网格规模超出预览上限，部分网格已省略", truncated_unique),
                ("实例拾取范围超出上限，超出部分按图层与网格显示", truncated_picks),
                ("部分材质使用了节点贴图或自定义着色，预览仅显示基础颜色", any(m.get("use_nodes") for m in bpy.data.materials)),
            ] if cond
        ],
    }
    if lib_deps:
        summary["warnings"].append("部分网格引用了外部 .blend 库，仅显示已链接进当前文件的数据")
    emit_progress("预览数据已就绪", 100)
    print("MDSUMMARY " + json.dumps(summary, ensure_ascii=False))
    sys.stdout.flush()


try:
    main()
except Exception as exc:
    traceback.print_exc(file=sys.stderr)
    print("MDERROR " + str(exc).replace("\n", " ")[:600], file=sys.stderr)
    sys.stderr.flush()
    sys.exit(2)
`
