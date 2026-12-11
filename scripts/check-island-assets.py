"""Verify the geometry and animation contracts used by the playable board."""
import json
import math
import struct
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "public/assets/island"
TERRAIN = {"wood": "forest", "wool": "pasture", "grain": "wheat",
           "brick": "clay", "ore": "ore", "desert": "desert"}
POINT_NORMALS = ((0, 1, 0), (1, 0, 0), (0, 0, 1), (0, 0, -1), (-1, 0, 0), (0, -1, 0))


class Glb:
    def __init__(self, name):
        data = (ASSETS / "glb" / (name + ".glb")).read_bytes()
        size = struct.unpack_from("<I", data, 12)[0]
        self.doc = json.loads(data[20:20 + size])
        self.binary = memoryview(data)[28 + size:]

    def values(self, index):
        accessor = self.doc["accessors"][index]
        view = self.doc["bufferViews"][accessor["bufferView"]]
        count = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[accessor["type"]]
        char = {5121: "B", 5123: "H", 5125: "I", 5126: "f"}[accessor["componentType"]]
        entry = struct.Struct("<" + char * count)
        start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        stride = view.get("byteStride", entry.size)
        return [entry.unpack_from(self.binary, start + stride * i) for i in range(accessor["count"])]

    def elevated_triangles(self, threshold):
        result = []
        for mesh in self.doc["meshes"]:
            for primitive in mesh["primitives"]:
                positions = self.values(primitive["attributes"]["POSITION"])
                indices = self.values(primitive["indices"])
                for i in range(0, len(indices), 3):
                    tri = [positions[row[0]] for row in indices[i:i + 3]]
                    if max(v[1] for v in tri) > threshold:
                        result.append([(v[0], v[2]) for v in tri])
        return result


def segment_distance(point, a, b):
    dx, dz = b[0] - a[0], b[1] - a[1]
    length = dx * dx + dz * dz
    if length == 0:
        return math.dist(point, a)
    t = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / length
    t = max(0, min(1, t))
    return math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dz)


def triangle_distance(point, tri):
    crosses = []
    distances = []
    for a, b in zip(tri, tri[1:] + tri[:1]):
        crosses.append((b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]))
        distances.append(segment_distance(point, a, b))
    if min(crosses) > 0 or max(crosses) < 0:
        return 0
    return min(distances)


def terrain_checks():
    anchors = json.loads((ASSETS / "anchors.json").read_text())
    assert anchors["terrainBaseY"] == .10
    rim = [(math.sin(i * math.pi / 3), math.cos(i * math.pi / 3)) for i in range(6)]
    for resource, asset in TERRAIN.items():
        model = Glb("terrain_" + asset)
        nodes = {n["name"]: n.get("translation", [0, 0, 0]) for n in model.doc["nodes"]}
        for key, val in anchors["terrains"][resource].items():
            assert key in nodes and math.dist(nodes[key], val) < 1e-5, (resource, key)
        x, y, z = nodes["robber_anchor"]
        assert .012 <= y <= .021
        assert math.hypot(x, z) >= .20 + .153, (resource, "number token")
        rim_distance = min(segment_distance((x, z), a, b) for a, b in zip(rim, rim[1:] + rim[:1]))
        assert rim_distance >= .153 + .12, (resource, "road margin", rim_distance)
        obstacles = model.elevated_triangles(y + .005)
        separation = min(triangle_distance((x, z), tri) for tri in obstacles)
        assert separation >= .153, (resource, "traveler intersects scenery", separation)
        tx, ty, tz = nodes["token_center"]
        assert math.hypot(tx, tz) < 1e-5
        token_space = min(triangle_distance((tx, tz), tri) for tri in model.elevated_triangles(ty + .005))
        assert token_space >= .199, (resource, "token intersects scenery", token_space)
        print(f"{resource:7s}  scenery {separation:.3f}  edge {rim_distance:.3f}  number space {token_space:.3f}")


def up_component(vector, quat):
    x, y, z, w = quat
    return (2 * (x*y + z*w) * vector[0] + (1 - 2*(x*x + z*z)) * vector[1]
            + 2 * (y*z - x*w) * vector[2])


def dice_checks():
    die, tray = Glb("die"), Glb("dice_tray")
    clips = {a["name"]: a for a in die.doc["animations"]}
    anchors = {n["name"]: n["translation"] for n in tray.doc["nodes"] if n["name"] in ("dice_left", "dice_right")}
    centers = [anchors["dice_left"], anchors["dice_right"]]
    assert len(clips) == 6
    poses = {}
    for face, normal in enumerate(POINT_NORMALS, start=1):
        clip = clips[f"roll_to_{face}"]
        values = {c["target"]["path"]: die.values(clip["samplers"][c["sampler"]]["output"]) for c in clip["channels"]}
        times = die.values(clip["samplers"][0]["input"])
        assert abs(times[-1][0] - 44/60) < .001
        assert up_component(normal, values["rotation"][-1]) > .999
        poses[face] = values["translation"]
        assert abs(poses[face][-1][1] - .16) < .002
    for left in range(1, 7):
        for right in range(1, 7):
            for a, b in zip(poses[left], poses[right], strict=True):
                relative_x = abs(centers[1][0] + b[0] - centers[0][0] - a[0])
                assert relative_x > 2 * math.sqrt(3) * .16, (left, right)
                for center, pos in zip(centers, (a,b), strict=True):
                    assert abs(center[0]+pos[0]) < 1.315 and abs(center[2]+pos[2]) < .626
    print("36 dice pairs, six final face normals and both tray anchors verified.")


if __name__ == "__main__":
    terrain_checks()
    dice_checks()
