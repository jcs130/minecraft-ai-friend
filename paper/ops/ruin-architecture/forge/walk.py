"""Test all walkable exits, alternate routes, target tiles and authored spawn elevations."""

import itertools
from collections import deque
from functools import lru_cache

from .model import AIR, CARDINAL, RECESSED, includes, require


class Walk:
    def __init__(self, scene):
        self.scene = scene
        self.stand = lru_cache(maxsize=100000)(self._standing)
        self.routes = []

    def _standing(self, x, y, z):
        m = self.scene.name(x, y, z)
        return (
            (m in AIR or m in RECESSED or m.endswith("_stairs"))
            and self.scene.blocks.solid(self.scene.name(x, y - 1, z))
            and self.scene.name(x, y + 1, z) in AIR
        )

    def step(self, t):
        x, y, z = t
        for i, j in CARDINAL:
            for dy in (0, 1, -1):
                f = (x + i, y + dy, z + j)
                if self.stand(*f):
                    # A jump onto a one-block ledge needs headroom over the lower square.
                    if (
                        dy
                        and self.scene.name(
                            x + (i if dy < 0 else 0),
                            min(y, y + dy) + 2,
                            z + (j if dy < 0 else 0),
                        )
                        not in AIR
                    ):
                        continue
                    yield f
                    break

    def traverse(self, start, box, goal=None):
        if not self.stand(*start):
            x, y, z = start
            raise ValueError(
                f"{self.scene.id}: invalid start {start}: {self.column(x, y, z)}"
            )
        paths = {start: None}
        todo = deque([start])
        while todo:
            p = todo.popleft()
            if p == goal:
                break
            for q in self.step(p):
                if q not in paths and includes(box, q):
                    paths[q] = p
                    todo.append(q)
        return paths

    def column(self, x, y, z):
        return "/".join(self.scene.name(x, y + d, z) for d in (-1, 0, 1, 2))

    def route(self, label, p, q, margin=7):
        if p == q:
            return
        b = (
            min(p[0], q[0]) - margin,
            min(p[1], q[1]) - 3,
            min(p[2], q[2]) - margin,
            max(p[0], q[0]) + margin,
            max(p[1], q[1]) + 3,
            max(p[2], q[2]) + margin,
        )
        paths = self.traverse(p, b, q)
        dist = lambda a: sum(abs(x - y) for x, y in zip(a, q))
        require(
            q in paths,
            f"{self.scene.id} route {label} {p} -> {q} broken near {min(paths, key=dist)}, goal {self.column(*q)}",
        )
        trace = [q]
        while trace[-1] != p:
            trace.append(paths[trace[-1]])
        stairs = sum(1 for t in trace if self.scene.name(*t).endswith("_stairs"))
        self.routes.append(
            {
                "name": label,
                "steps": len(trace) - 1,
                "stairs": stairs,
                "points": trace[::-1],
            }
        )
        return trace

    def exit_path(self, bounds):
        """Keep the return ticket on verified corridors, never on an unrelated surface above them."""
        trail = {q for leg in self.routes for q in leg["points"]}
        for _ in range(2):
            trail.update({cell for point in trail for cell in self.step(point)})
        low = min(room["center"][1] for room in self.scene.rooms)
        # Site.contains uses an exclusive upper edge for the centre of a full block.
        points = [
            list(p)
            for p in sorted(trail)
            if includes(bounds, p)
            and p[1] >= low
            and p[0] < bounds[3]
            and p[2] < bounds[5]
        ]
        require(
            0 < len(points) <= 4096,
            f"{self.scene.id}: unsafe exit coverage size ({len(points)})",
        )
        return points

    def safe_spawn(self, p):
        a = self.scene
        x, y, z = p
        return (
            self.stand(*p)
            and not a.name(x, y - 1, z).endswith(("_leaves", "_stairs", "_slab"))
            and a.name(x, y, z) in AIR
            and a.name(x, y + 2, z) in AIR
        )

    def encounter(self, r, original=False):
        origin = tuple(r["center"])
        x, y, z = origin
        d = r["radius"]
        paths = self.traverse(
            origin, (x - d - 1, y - 3, z - d - 1, x + d + 1, y + 3, z + d + 1)
        )
        flat = {}
        for q in paths:
            i, j, k = q
            if (
                abs(i - x) <= d
                and abs(k - z) <= d
                and abs(j - y) <= 2
                and (i - x) ** 2 + (k - z) ** 2 >= 16
                and self.safe_spawn(q)
            ):
                # Prefer wide platforms over isolated peaks, and never select a railing as a spawn.
                headroom = sum(self.safe_spawn((i + a, j, k + b)) for a, b in CARDINAL)
                if headroom >= 3:
                    flat[q] = headroom
        if original:
            spots = list(map(tuple, r["spawn-points"]))
            n = sum(p in paths and self.safe_spawn(p) for p in spots)
            require(
                n == len(spots) and n >= sum(e.get("count", 1) for e in r["mobs"]),
                f"{self.scene.id} unsafe public spawn points",
            )
            return {"room": r["name"], "accessible": len(paths), "existingSpawns": n}
        require(
            len(flat) >= 16,
            f"{self.scene.id} {origin} only {len(flat)} safe spread points",
        )
        chosen = []
        for i in range(16):

            def score(p):
                space = min(
                    [sum((a - b) ** 2 for a, b in zip(p, q)) for q in chosen] or [12]
                )
                return (
                    min(space, 16)
                    + flat[p]
                    + (p[1] != y) * 1.5
                    - 0.4 * max(abs(x - p[0]), abs(z - p[2]))
                )

            pos = max(sorted(flat), key=score)
            del flat[pos]
            chosen.append(pos)
        r["spawn-points"] = [list(t) for t in chosen]
        return {
            "room": r["name"],
            "accessible": len(paths),
            "floorHeights": sorted({p[1] for p in paths if self.safe_spawn(p)}),
            "spawns": len(chosen),
            "raisedSpawns": sum(t[1] != y for t in chosen),
        }

    def check(self):
        a = self.scene
        results = [self.encounter(room, a.id == "illager_camp") for room in a.rooms]
        for room in a.spares:
            results.append(self.encounter(room))
        for label, (x, y, z), material in a.signatures:
            require(
                a.name(x, y - 1, z) == material and self.stand(x, y, z),
                f"{a.id} marker {label} at {x, y, z} lost: {self.column(x, y, z)}",
            )
        for label, points in a.paths:
            for u, v in itertools.pairwise(points):
                self.route(
                    label,
                    a.anchors[u] if isinstance(u, str) else tuple(u),
                    a.anchors[v] if isinstance(v, str) else tuple(v),
                )
        for name, point in a.anchors.items():
            require(
                self.stand(*point),
                f"{a.id} inaccessible {name} {point} {self.column(*point)}",
            )
        require(results and self.routes, "route proof required")
        return results
