#!/usr/bin/env python3
"""Modular Ouranix v1.5.3 architectural builder for Qiandeng Cloud City v3 (MC 1.21.1).

Follows the 7-zone construction blueprint (S-00 through S-06) at ~1.35x spacious scale
with a unified European x SAO x Arcane Mage palette using 100% pure vanilla 1.21.1 blocks.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import pathlib
import shutil
import sys
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

SCRIPTS_DIR = pathlib.Path(__file__).resolve().parent
OURANIX_ROOT = SCRIPTS_DIR.parent
OUT_DIR = OURANIX_ROOT / "outputs"
RENDER_DIR = OUT_DIR / "renders"

sys.path.insert(0, str(SCRIPTS_DIR))
from ouranix_mcp_client import OuranixMCP  # noqa: E402

WORLD_ID = "qiandeng_v3"
WORLD_TITLE = "Qiandeng_Cloud_City_v3"
MC_VERSION = "1.21.1"
BASE_Y = 96

# Pure vanilla MC 1.21.1 Palette A: Ivory stone, dark-oak half-timbering, copper-teal roofs, warm + arcane lighting
PAL = {
    "cliff": "andesite",
    "deep": "cobbled_deepslate",
    "rock": "stone",
    "plinth": "tuff_bricks",
    "foundation": "deepslate_bricks",
    "wall_light": "calcite",
    "wall_warm": "smooth_sandstone",
    "wall_stone": "stone_bricks",
    "pillar": "dark_oak_log",
    "trim": "stripped_spruce_log",
    "floor": "spruce_planks",
    "roof_copper": "dark_prismarine",
    "roof_copper_trim": "polished_deepslate",
    "roof_slate": "deepslate_tiles",
    "roof_slate_trim": "polished_deepslate",
    "roof_ridge": "weathered_cut_copper",
    "roof_accent": "prismarine_bricks",
    "ridge_gold": "gold_block",
    "glow_warm": "ochre_froglight",
    "glow_arcane": "sea_lantern",
    "glow_astral": "pearlescent_froglight",
    "crystal": "amethyst_block",
    "arcane_dark": "crying_obsidian",
    "glass_warm": "brown_stained_glass",
    "glass_arcane": "cyan_stained_glass",
    "glass_sky": "light_blue_stained_glass",
    "glass_royal": "purple_stained_glass",
}


def call(mcp: OuranixMCP, tool: str, args: Dict[str, Any], save_img: str | None = None) -> Dict[str, Any]:
    """Invoke an Ouranix MCP tool scoped to WORLD_ID unless creating a world."""
    payload = dict(args)
    if tool != "ouranix_new_world" and "world_id" not in payload:
        payload["world_id"] = WORLD_ID
    return mcp.call(tool, payload, save_image_to=save_img)


def rhai(mcp: OuranixMCP, code: str, label: str = "rhai_step") -> None:
    """Execute a Rhai voxel sculpting script in WORLD_ID."""
    call(mcp, "ouranix_eval_sculpt", {"code": code, "label": label})


def capture(
    mcp: OuranixMCP,
    filename: str,
    cam: List[float],
    look_at: List[float],
    *,
    quality: str = "vanilla",
    time_of_day: str = "day",
    fov_deg: float = 55.0,
    width: int = 1280,
    height: int = 800,
    bloom_strength: Optional[float] = None,
    projection: Optional[str] = None,
    ortho_scale: Optional[float] = None,
) -> str:
    """Render a camera view via Ouranix GPU/CPU raycaster and save to RENDER_DIR."""
    out_path = str(RENDER_DIR / filename)
    bloom = bloom_strength if bloom_strength is not None else (0.45 if quality == "cinematic" else 0.0)
    args: Dict[str, Any] = {
        "cam": cam,
        "look_at": look_at,
        "quality": quality,
        "time_of_day": time_of_day,
        "fov_deg": fov_deg,
        "width": width,
        "height": height,
        "bloom_strength": bloom,
        "water_reflections": quality == "cinematic",
        "soft_shadows": quality == "cinematic",
    }
    if projection is not None:
        args["projection"] = projection
    if ortho_scale is not None:
        args["ortho_scale"] = ortho_scale
    res = call(mcp, "ouranix_capture_camera", args, save_img=out_path)
    print(f"[capture] {filename} saved={res['saved_images']} text={res['text'][:180]}")
    return out_path


@dataclass(frozen=True)
class IslandSpec:
    name: str
    cx: float
    cz: float
    top_y: int
    rx: float
    rz: float
    depth: int
    seed: int


@dataclass(frozen=True)
class StructureFootprint:
    name: str
    group: str
    island: str
    cx: float
    cz: float
    w: float
    d: float
    overhang: float = 0.0
    is_circle: bool = False
    is_ellipse: bool = False

    def half_extents(self, include_overhang: bool = True) -> Tuple[float, float]:
        pad = self.overhang if include_overhang else 0.0
        return (self.w / 2.0 + pad, self.d / 2.0 + pad)

    def aabb(self, include_overhang: bool = True) -> Tuple[float, float, float, float]:
        hx, hz = self.half_extents(include_overhang=include_overhang)
        return (self.cx - hx, self.cz - hz, self.cx + hx, self.cz + hz)


ISLANDS: Dict[str, IslandSpec] = {
    "main": IslandSpec("main", 0.0, 4.0, BASE_Y, 82.0, 58.0, 44, 1205),
    "nw_tower": IslandSpec("nw_tower", -66.0, -70.0, 108, 18.0, 18.0, 42, 2209),
}

ARENA_CENTER = (50, BASE_Y - 1, 4)  # Combat sand floor at Y=95
ARENA_OUTER_RADII = (23.5, 27.5)

STRUCTURES: Tuple[StructureFootprint, ...] = (
    # Zone 1: Horizontal 3-Bay Gatehouse (X[-23..+23], Z[43..53])
    StructureFootprint("gatehouse_main", "gatehouse", "main", 0.0, 48.0, 47.0, 11.0, overhang=1.0),
    # Zone 3: North Open 3-Arch Colonnade (X[-11..+11], Z[-45..-39])
    StructureFootprint("north_colonnade", "north_colonnade", "main", 0.0, -42.0, 23.0, 7.0, overhang=1.0),
    # Zone 4: East Elliptical Maid Arena Colosseum (outer 47 x 55)
    StructureFootprint("maid_arena", "maid_arena", "main", 50.0, 4.0, 47.0, 55.0, overhang=0.0, is_ellipse=True),
    # Zone 7: West 3-Arch Achievement Gallery & SW Cliff Gazebo
    StructureFootprint("west_gallery", "west_gallery", "main", -53.0, -2.0, 29.0, 21.0, overhang=1.0),
    StructureFootprint("sw_gazebo", "sw_gazebo", "main", -63.0, 22.0, 9.0, 9.0, overhang=1.0),
    # Zone 6: NW Tower Sanctuary Spire
    StructureFootprint("nw_spire", "nw_spire", "nw_tower", -66.0, -70.0, 19.0, 19.0, overhang=0.0, is_circle=True),
    # Zone 2 & 5: Four Focused Boutique European Townhouses & Living Services Pavilion
    StructureFootprint("west_shop_south", "west_shop_south", "main", -18.0, 29.0, 14.0, 10.0, overhang=1.0),
    StructureFootprint("west_shop_mid", "west_shop_mid", "main", -19.0, 15.0, 12.0, 10.0, overhang=1.0),
    StructureFootprint("west_living_pavilion", "west_living_pavilion", "main", -20.0, -1.0, 9.0, 5.0, overhang=1.0),
    StructureFootprint("east_shop_south", "east_shop_south", "main", 17.0, 29.0, 12.0, 10.0, overhang=1.0),
    StructureFootprint("east_shop_mid", "east_shop_mid", "main", 16.0, 16.0, 11.0, 8.0, overhang=1.0),
)

# Verified accent trees planted in dedicated soil beds clear of structures and corridors
TREES: Tuple[Tuple[str, int, int, int, int, int, str], ...] = (
    ("cypress", -19, 102, -44, 10, 501, "main"),
    ("cypress", 19, 102, -44, 10, 502, "main"),
    ("cherry", -52, 97, -21, 9, 503, "main"),
    ("cherry", -65, 97, -19, 8, 504, "main"),
    ("cherry", -35, 97, 46, 9, 505, "main"),
    ("cherry", 35, 97, 46, 9, 506, "main"),
    ("oak", 42, 97, -34, 9, 507, "main"),
    ("cherry", 56, 97, 38, 8, 508, "main"),
    ("cypress", 56, 97, -30, 9, 509, "main"),
    ("cherry", -23, 97, -25, 8, 510, "main"),
    ("cypress", -23, 97, -12, 9, 511, "main"),
    ("cherry", 20, 97, -25, 8, 512, "main"),
    ("cypress", 20, 97, -12, 9, 513, "main"),
    ("cherry", -38, 97, -26, 8, 514, "main"),
    ("cherry", -79, 109, -70, 8, 601, "nw_tower"),
    ("cypress", -66, 109, -83, 9, 602, "nw_tower"),
)


def _aabb_gap(a: Tuple[float, float, float, float], b: Tuple[float, float, float, float]) -> float:
    dx = max(0.0, max(a[0] - b[2], b[0] - a[2]))
    dz = max(0.0, max(a[1] - b[3], b[1] - a[3]))
    if dx > 0.0 or dz > 0.0:
        return math.hypot(dx, dz)
    ox = min(a[2], b[2]) - max(a[0], b[0])
    oz = min(a[3], b[3]) - max(a[1], b[1])
    return -min(ox, oz)


def _point_to_aabb_dist(px: float, pz: float, box: Tuple[float, float, float, float]) -> float:
    dx = max(0.0, max(box[0] - px, px - box[2]))
    dz = max(0.0, max(box[1] - pz, pz - box[3]))
    return math.hypot(dx, dz)


def _ellipse_ratio_xy(x: float, z: float, cx: float, cz: float, rx: float, rz: float) -> float:
    return ((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2


def _aabb_vs_ellipse_gap(box: Tuple[float, float, float, float], ecx: float, ecz: float, rx: float, rz: float) -> float:
    """Return signed approximate minimum clearance from AABB to an axis-aligned ellipse."""
    min_d = 999.0
    for deg in range(0, 360, 2):
        rad = math.radians(deg)
        px = ecx + rx * math.cos(rad)
        pz = ecz + rz * math.sin(rad)
        d = _point_to_aabb_dist(px, pz, box)
        if d <= 0.0:
            return -1.0
        if d < min_d:
            min_d = d
    return min_d


def validate_layout() -> Dict[str, Any]:
    """Verify zero building/tree/corridor collisions, solid footings, and 21x21 Arena containment."""
    min_pair_gap = 999.0
    min_pair_names = ("", "")
    min_arena_gap = 999.0

    for i in range(len(STRUCTURES)):
        sa = STRUCTURES[i]
        ba = sa.aabb(include_overhang=True)
        for j in range(i + 1, len(STRUCTURES)):
            sb = STRUCTURES[j]
            if sa.group == sb.group:
                continue
            bb = sb.aabb(include_overhang=True)
            if sa.is_ellipse or sb.is_ellipse:
                ell = sa if sa.is_ellipse else sb
                rect = sb if sa.is_ellipse else sa
                gap = _aabb_vs_ellipse_gap(rect.aabb(include_overhang=True), ell.cx, ell.cz, ell.w / 2.0, ell.d / 2.0)
                if gap < 3.0:
                    raise AssertionError(
                        f"Arena ellipse collision/cramping between {rect.name} and {ell.name}: gap={gap:.2f} < 3.0"
                    )
                min_arena_gap = min(min_arena_gap, gap)
            else:
                gap = _aabb_gap(ba, bb)
                if gap < 2.0:
                    raise AssertionError(
                        f"Layout collision/cramping between {sa.name} {ba} and {sb.name} {bb}: gap={gap:.2f} < 2.0"
                    )
            if gap < min_pair_gap:
                min_pair_gap = gap
                min_pair_names = (sa.name, sb.name)

    reserved_corridors = [
        ("main_street", (-5.5, 12.0, 5.5, 41.4), {"gatehouse"}),
        ("north_avenue", (-5.5, -38.4, 5.5, -12.0), {"north_colonnade"}),
        ("plaza_to_arena_east", (11.0, -1.0, 26.4, 7.0), {"maid_arena"}),
        ("plaza_to_gallery_west", (-29.0, 4.0, -11.0, 8.0), set()),
        ("sw_cross_alley", (-54.0, 35.1, -5.0, 39.0), set()),
        ("se_cross_alley", (5.0, 35.1, 44.0, 39.0), set()),
        ("west_long_alley", (-33.0, -34.0, -29.0, 39.0), set()),
        ("nw_viaduct_road", (-34.0, -36.0, -5.5, -32.0), set()),
    ]
    for cname, cbox, exempt_groups in reserved_corridors:
        for s in STRUCTURES:
            if s.group in exempt_groups or s.is_ellipse:
                continue
            sb = s.aabb(include_overhang=True)
            gap = _aabb_gap(sb, cbox)
            if gap < 0.0:
                raise AssertionError(f"Structure {s.name} intrudes into corridor {cname}: box={sb} corridor={cbox}")

    # Central octagonal plaza clearance (circle r <= 10.5 around (0, 0))
    for s in STRUCTURES:
        if s.is_ellipse:
            continue
        sb = s.aabb(include_overhang=True)
        if _point_to_aabb_dist(0.0, 0.0, sb) < 10.0:
            raise AssertionError(f"Structure {s.name} intrudes into Central Lantern Plaza (0,0): {sb}")

    # Verify 21x21 Arena combat square X[40..60], Z[-6..14] sits well inside sand semi-axes (14.2, 18.2)
    for ax in (40, 60):
        for az in (-6, 14):
            er = _ellipse_ratio_xy(ax, az, 50.0, 4.0, 14.2, 18.2)
            if er >= 0.96:
                raise AssertionError(f"21x21 combat corner ({ax},{az}) too close to sand edge: ratio={er:.3f}")

    # Solid island footing check for base structure perimeters
    for s in STRUCTURES:
        isl = ISLANDS[s.island]
        hx, hz = s.half_extents(include_overhang=False)
        if s.is_circle or s.is_ellipse:
            rx_s, rz_s = s.w / 2.0, s.d / 2.0
            pts = [
                (s.cx + rx_s * math.cos(math.radians(a)), s.cz + rz_s * math.sin(math.radians(a)))
                for a in range(0, 360, 30)
            ]
        else:
            pts = [
                (s.cx - hx, s.cz - hz),
                (s.cx + hx, s.cz - hz),
                (s.cx - hx, s.cz + hz),
                (s.cx + hx, s.cz + hz),
            ]
        for px, pz in pts:
            ratio = _ellipse_ratio_xy(px, pz, isl.cx, isl.cz, isl.rx, isl.rz)
            if ratio > 0.88:
                raise AssertionError(f"Structure {s.name} point ({px:.1f},{pz:.1f}) overhangs {s.island}: ratio={ratio:.3f}")

    # Tree clearance against host island & all structures
    min_tree_gap = 999.0
    for sp, tx, _ty, tz, _th, _seed, host in TREES:
        isl = ISLANDS[host]
        ratio = _ellipse_ratio_xy(float(tx), float(tz), isl.cx, isl.cz, isl.rx, isl.rz)
        if ratio > 0.85:
            raise AssertionError(f"Tree {sp}@({tx},{tz}) overhangs {host}: ratio={ratio:.3f}")
        for s in STRUCTURES:
            if s.is_ellipse:
                d_ell = math.sqrt(_ellipse_ratio_xy(float(tx), float(tz), s.cx, s.cz, 1.0, 1.0))
                dist = _aabb_vs_ellipse_gap((tx - 0.5, tz - 0.5, tx + 0.5, tz + 0.5), s.cx, s.cz, s.w / 2.0, s.d / 2.0)
                if dist < 3.0:
                    raise AssertionError(f"Tree {sp}@({tx},{tz}) crowds {s.name}: dist={dist:.2f}")
            else:
                dist = _point_to_aabb_dist(float(tx), float(tz), s.aabb(include_overhang=True))
                if dist < 3.0:
                    raise AssertionError(f"Tree {sp}@({tx},{tz}) collides with {s.name}: dist={dist:.2f} < 3.0")
            min_tree_gap = min(min_tree_gap, dist)

    print("  [Layout Footprints & Closest Neighbor Eave Gaps]")
    for s in STRUCTURES:
        sb = s.aabb(include_overhang=True)
        nearest = 999.0
        nearest_name = "-"
        for other in STRUCTURES:
            if other.group == s.group:
                continue
            if s.is_ellipse:
                g = _aabb_vs_ellipse_gap(other.aabb(include_overhang=True), s.cx, s.cz, s.w / 2.0, s.d / 2.0)
            elif other.is_ellipse:
                g = _aabb_vs_ellipse_gap(sb, other.cx, other.cz, other.w / 2.0, other.d / 2.0)
            else:
                g = _aabb_gap(sb, other.aabb(include_overhang=True))
            if g < nearest:
                nearest = g
                nearest_name = other.name
        print(
            f"    - {s.name:<22} isl={s.island:<8} eave=[{sb[0]:.1f},{sb[1]:.1f}..{sb[2]:.1f},{sb[3]:.1f}] "
            f"min_gap={nearest:.2f} (to {nearest_name})"
        )

    summary = {
        "structures_checked": len(STRUCTURES),
        "trees_checked": len(TREES),
        "min_structure_eave_gap": round(min_pair_gap, 2),
        "closest_pair": list(min_pair_names),
        "min_arena_ellipse_gap": round(min_arena_gap, 2),
        "min_tree_eave_gap": round(min_tree_gap, 2),
    }
    print(f"[LAYOUT_VALIDATION_PASSED] {json.dumps(summary, ensure_ascii=False)}")
    return summary


def stage_a_terrain(mcp: OuranixMCP, capture_previews: bool = False) -> None:
    """Stage A: Two sky islands, full paved street/plaza fabric, South Dual-Arch Bridge, NW Viaduct & Waterfall Chute."""
    print("=== STAGE A: Two Floating Islands, Paved Streets/Terraces, Dual Bridges & Waterfall Chute ===")
    call(
        mcp,
        "ouranix_new_world",
        {"world_id": WORLD_ID, "name": WORLD_TITLE, "mc_version": MC_VERSION, "activate": True},
    )

    # Build and level Main Island first so Main's surface trim never clips the closer NW Spire Island
    isl_main = ISLANDS["main"]
    call(
        mcp,
        "ouranix_sky_island",
        {
            "cx": int(isl_main.cx),
            "cz": int(isl_main.cz),
            "top_y": isl_main.top_y,
            "rx": isl_main.rx,
            "rz": isl_main.rz,
            "depth": isl_main.depth,
            "top": "grass_block",
            "top_alt": "moss_block",
            "sub": "dirt",
            "rock": PAL["rock"],
            "cliff": PAL["cliff"],
            "deep": PAL["deep"],
            "crystals": False,
            "seed": isl_main.seed,
        },
    )
    call(mcp, "ouranix_fill_box", {"x0": -98, "y0": 97, "z0": -72, "x1": 98, "y1": 103, "z1": 80, "block": "air"})

    # Backfill any inward Perlin noise notches inside Main Island rim (er2 <= 0.945) with naturally tapered rock strata
    rhai(
        mcp,
        """
        let base_y = 96;
        for wx in -84..=84 {
            for wz in -58..=66 {
                let er2 = ((wx * 1.0) / 82.0) * ((wx * 1.0) / 82.0) + (((wz - 4) * 1.0) / 58.0) * (((wz - 4) * 1.0) / 58.0);
                if er2 > 0.945 { continue; }
                if get(wx, base_y, wz) != "air" || get(wx, base_y - 1, wz) != "air" { continue; }
                let rib = (wx * 0.23).sin() * (wz * 0.21).cos() + ((wx + wz) * 0.14).sin();
                let depth_fill = if er2 >= 0.88 {
                    ((0.96 - er2) * 70.0 + 2.0 + rib).round().to_int()
                } else {
                    ((0.92 - er2) * 32.0 + 6.0 + rib * 1.5).round().to_int()
                };
                if depth_fill < 2 { depth_fill = 2; }
                if depth_fill > 24 { depth_fill = 24; }
                for fy in (base_y - depth_fill)..=(base_y - 1) {
                    if get(wx, fy, wz) == "air" {
                        let mat = if fy <= base_y - depth_fill + 1 { "tuff" } else if (wx + fy + wz).abs() % 4 == 0 { "cobblestone" } else if (wx + fy + wz).abs() % 3 == 0 { "andesite" } else { "stone" };
                        set(wx, fy, wz, mat);
                    }
                }
                set(wx, base_y, wz, "stone_bricks");
            }
        }
        """,
        label="stage_a_void_backfill",
    )

    # Full paved city deck (streets, plazas, courtyards, retaining walls, cliff parapets & waterfall spillway)
    rhai(
        mcp,
        """
        let base_y = 96;

        // 1. Replace raw grass/dirt interior inside Main Island with intentional stone cobble base + perimeter cliff parapet
        // Also trim stray Perlin sky_island lobes outside er2 > 0.985 so no flat green shelf protrudes outside the cliff parapet
        for wx in -98..=98 {
            for wz in -72..=80 {
                let er2 = ((wx * 1.0) / 82.0) * ((wx * 1.0) / 82.0) + (((wz - 4) * 1.0) / 58.0) * (((wz - 4) * 1.0) / 58.0);
                let has_soil = get(wx, base_y, wz) != "air" || get(wx, base_y - 1, wz) != "air";
                if er2 > 0.985 {
                    // Taper outer cliff rim smoothly into sloped rocky crags instead of sheer flat ledges
                    if er2 <= 1.12 {
                        let rib = (wx * 0.23).sin() * (wz * 0.21).cos() + ((wx + wz) * 0.14).sin();
                        let top_cap_y = (95.0 - (er2 - 0.985) * 210.0 + rib * 2.5).round().to_int();
                        let check_y = if top_cap_y < 86 { 86 } else { top_cap_y };
                        if has_soil || get(wx, 92, wz) != "air" || get(wx, check_y, wz) != "air" {
                            for cy in (top_cap_y + 1)..=97 {
                                if get(wx, cy, wz) != "air" { set(wx, cy, wz, "air"); }
                            }
                            if top_cap_y >= 68 {
                                set(wx, top_cap_y, wz, if (wx + wz).abs() % 7 == 0 && top_cap_y < 82 { "cobbled_deepslate" } else if (wx - wz).abs() % 3 == 0 { "stone" } else { "andesite" });
                            }
                        }
                    } else if has_soil || get(wx, 92, wz) != "air" || get(wx, 80, wz) != "air" {
                        for cy in 64..=96 {
                            if get(wx, cy, wz) != "air" { set(wx, cy, wz, "air"); }
                        }
                    }
                    continue;
                }
                if er2 <= 0.94 && has_soil {
                    // Garden beds keep grass/moss cleanly framed; everything else becomes European stone cobble fabric
                    let in_west_garden = wx <= -69 && wz >= -15 && wz <= 15;
                    let in_gallery_back_garden = wx >= -69 && wx <= -37 && wz >= -30 && wz <= -13;
                    let in_ne_park = wx >= 30 && wx <= 48 && wz >= -42 && wz <= -28;
                    let in_se_park = wx >= 50 && wx <= 64 && wz >= 34 && wz <= 42;
                    let in_ne_rim = wx >= 50 && wx <= 64 && wz >= -34 && wz <= -25;
                    let in_gate_beds = wx.abs() >= 29 && wx.abs() <= 40 && wz >= 42 && wz <= 50;
                    let in_nw_overlook = wx >= -44 && wx <= -32 && wz >= -31 && wz <= -21;
                    if !(in_west_garden || in_gallery_back_garden || in_ne_park || in_se_park || in_ne_rim || in_gate_beds || in_nw_overlook) {
                        let paver = if (wx + wz) % 5 == 0 {
                            "mossy_stone_bricks"
                        } else if (wx - wz) % 3 == 0 {
                            "polished_andesite"
                        } else {
                            "stone_bricks"
                        };
                        set(wx, base_y, wz, paver);
                        set(wx, base_y - 1, wz, "tuff_bricks");
                    } else {
                        set(wx, base_y, wz, if (wx + wz) % 4 == 0 { "moss_block" } else { "grass_block" });
                    }
                }

                // Perimeter stone retaining curb + classical pier-and-fence parapet around Main Island rim (0.91 <= er2 <= 0.985)
                if er2 >= 0.91 && er2 <= 0.985 && has_soil {
                    let skip_bridge = wx >= -7 && wx <= 7 && wz >= 46;
                    let skip_waterfall = wx >= -56 && wx <= -49 && wz >= 40;
                    if !skip_bridge && !skip_waterfall {
                        set(wx, base_y, wz, "tuff_bricks");
                        set(wx, base_y - 1, wz, "tuff_bricks");
                        if er2 >= 0.935 {
                            if (wx + wz).abs() % 8 == 0 {
                                set(wx, base_y + 1, wz, "tuff_bricks");
                                set(wx, base_y + 2, wz, "lantern");
                            } else if wx < -28 && wz > 10 {
                                // West cliff sunlit terrace parapet uses timber fence + stone piers (matching reference design)
                                set(wx, base_y + 1, wz, if (wx + wz).abs() % 4 == 0 { "tuff_bricks" } else { "dark_oak_fence" });
                                if (wx + wz).abs() % 4 == 0 {
                                    set(wx, base_y + 2, wz, "dark_prismarine_slab[type=bottom]");
                                }
                            } else {
                                set(wx, base_y + 1, wz, "stone_brick_wall");
                            }
                        }
                    }
                }
            }
        }

        // 2. Central Octagonal Lantern Plaza centered at (0, 96, 0), radius <= 11
        for dx in -11..=11 {
            for dz in -12..=12 {
                if dx.abs() + dz.abs() <= 16 {
                    let maxd = if dx.abs() > dz.abs() { dx.abs() } else { dz.abs() };
                    let sumd = dx.abs() + dz.abs();
                    let pmat = if sumd == 16 || maxd == 11 {
                        "tuff_bricks"
                    } else if (dx * dx + dz * dz) >= 28 && (dx * dx + dz * dz) <= 44 {
                        "polished_andesite"
                    } else if (dx + dz) % 2 == 0 {
                        "stone_bricks"
                    } else {
                        "smooth_stone"
                    };
                    set(dx, base_y, dz, pmat);
                    set(dx, base_y - 1, dz, "tuff_bricks");
                }
            }
        }
        // Plaza diagonal garden planters & warm streetlamp posts
        for p in [[-8, -7], [8, -7], [-8, 7], [8, 7]] {
            let px = p[0];
            let pz = p[1];
            set(px, base_y + 1, pz, "tuff_bricks");
            set(px, base_y + 2, pz, "stone_brick_wall");
            set(px, base_y + 3, pz, "tuff_bricks");
            set(px, base_y + 4, pz, "lantern");
            let bx = px + (if px < 0 { 1 } else { -1 });
            set(bx, base_y + 1, pz, "flowering_azalea_leaves[persistent=true]");
        }
        """,
        label="stage_a_deck_island",
    )

    rhai(
        mcp,
        """
        let base_y = 96;
        // 3. Paved Arterial Boulevards & Connecting Alleys (Y=96)
        // Main Street (X=-5..5, Z=12..44) & North Boulevard Approach (X=-5..5, Z=-28..-12)
        for wz in -28..=44 {
            if wz >= -11 && wz <= 11 { continue; }
            for wx in -5..=5 {
                let is_curb = wx.abs() == 5;
                let mat = if is_curb { "tuff_bricks" } else if wx.abs() == 3 { "polished_andesite" } else { "stone_bricks" };
                set(wx, base_y, wz, mat);
            }
        }
        // North Boulevard West & East Bypass Connectors (clearing North Grand Staircase balustrades X=±6)
        for wx in -12..=-7 {
            for wz in -36..=-25 {
                let is_curb = wx == -12 || wx == -7 || wz == -25;
                set(wx, base_y, wz, if is_curb && !(wx == -7 && wz <= -32 && wz >= -36) && !(wx == -12 && wz <= -32 && wz >= -36) && !(wz == -25 && wx >= -11 && wx <= -8) { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        for wx in -12..=-5 {
            for wz in -28..=-25 {
                let is_curb = wz == -28 || wz == -25;
                set(wx, base_y, wz, if is_curb && wx <= -8 { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        for wx in 7..=14 {
            for wz in -37..=-20 {
                let is_curb = wx == 7 || wx == 14;
                set(wx, base_y, wz, if is_curb && !(wx == 14 && (wz >= -23 && wz <= -19 || wz <= -35)) { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        for wx in 5..=14 {
            for wz in -28..=-25 {
                set(wx, base_y, wz, if (wz == -28 || wz == -25) && wx >= 8 { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        // East Mid-North Avenue (X=5..36, Z=-23..-19 between east_north_hall & east_ne_cottage)
        for wx in 5..=36 {
            for wz in -23..=-19 {
                let is_curb = wz == -23 || wz == -19;
                set(wx, base_y, wz, if is_curb && !(wx >= 25 && wx <= 33) { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        // North Cottage Front Footpath (X=14..30, Z=-37..-35) & NE Scholars' Park Avenue (X=30..48, Z=-40..-36)
        for wx in 14..=30 {
            for wz in -37..=-35 {
                set(wx, base_y, wz, "polished_andesite");
            }
        }
        for wx in 30..=48 {
            for wz in -40..=-36 {
                let is_curb = wz == -40 || wz == -36;
                set(wx, base_y, wz, if is_curb && !(wx >= 45) && !(wx <= 33) { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        for wx in 30..=33 {
            for wz in -39..=-21 {
                set(wx, base_y, wz, if wx == 33 && wz < -23 { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        for wx in 45..=48 {
            for wz in -37..=-24 {
                set(wx, base_y, wz, "polished_andesite");
            }
        }
        // East Arena Promenade (X=11..26, Z=-1..7) & East Longitudinal Promenade (X=25..28, Z=-20..36)
        for wx in 11..=26 {
            for wz in -1..=7 {
                let is_curb = wz == -1 || wz == 7;
                set(wx, base_y, wz, if is_curb { "tuff_bricks" } else if wz == 3 { "polished_andesite" } else { "stone_bricks" });
            }
        }
        for wx in 25..=28 {
            for wz in -20..=36 {
                let ex = (wx - 50.0) / 23.8;
                let ez = (wz - 4.0) / 27.8;
                if ex * ex + ez * ez >= 1.0 {
                    set(wx, base_y, wz, if wx == 25 && !(wz >= -1 && wz <= 7) && !(wz >= 21 && wz <= 22) && !(wz >= 35) { "tuff_bricks" } else { "polished_andesite" });
                }
            }
        }
        // West Gallery Passage (X=-33..-11, Z=4..8) & West Longitudinal Alley (X=-33..-29, Z=-44..39)
        for wx in -33..=-11 {
            for wz in 4..=8 {
                set(wx, base_y, wz, if wz == 4 || wz == 8 { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        for wz in -44..=39 {
            for wx in -33..=-29 {
                let is_curb = wx == -33 || wx == -29;
                let keep_open = (wz >= 4 && wz <= 8) || (wz >= 21 && wz <= 22) || (wz >= 27 && wz <= 30) || (wz >= 35 && wz <= 39) || (wz >= -6 && wz <= -4) || (wz >= -19 && wz <= -16) || (wz >= -36 && wz <= -32) || (wz >= -43 && wz <= -40);
                set(wx, base_y, wz, if is_curb && !keep_open { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        // Interstitial Cross-Lanes linking Main Street <-> East/West Alleys & Central Plaza
        for wz in 21..=22 {
            for wx in -29..=-5 { set(wx, base_y, wz, "polished_andesite"); }
            for wx in 5..=26 { set(wx, base_y, wz, "polished_andesite"); }
        }
        for wz in -6..=-5 {
            for wx in -29..=-11 { set(wx, base_y, wz, "polished_andesite"); }
        }
        for wz in -19..=-18 {
            for wx in -29..=-5 { set(wx, base_y, wz, "polished_andesite"); }
        }
        // Extended SW Cross Alley (X=-62..-5, Z=35..38) & SE Cross Alley (X=5..54, Z=35..39)
        for wx in -62..=54 {
            if wx.abs() < 5 { continue; }
            let er2 = ((wx * 1.0) / 82.0) * ((wx * 1.0) / 82.0) + ((37.0 - 4.0) / 58.0) * ((37.0 - 4.0) / 58.0);
            if er2 > 0.905 { continue; }
            for wz in 35..=38 {
                let open_sw = wx >= -61 && wx <= -57 && wz == 35;
                let open_se = wx >= 34 && wz == 38;
                set(wx, base_y, wz, if (wz == 35 && !open_sw) || (wz == 38 && !open_se && wx < 26) { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        // SW Courtyard Connector (X=-61..-57, Z=19..36), Gazebo West Link & West Canal-to-Alley Walk (Z=28..30)
        for wx in -61..=-57 {
            for wz in 19..=36 {
                set(wx, base_y, wz, if (wx == -61 || wx == -57) && !(wz >= 20 && wz <= 24) && !(wz >= 28 && wz <= 30) { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        for wx in -49..=-33 {
            for wz in 28..=30 {
                set(wx, base_y, wz, "polished_andesite");
            }
        }
        for wx in -74..=-67 {
            for wz in 21..=23 {
                set(wx, base_y, wz, "polished_andesite");
            }
        }
        // West Cliff Garden Promenade (X=-75..-72 inside rim, Z=-18..24) & Back Cherry Orchard Garden Walk
        for wx in -77..=-68 {
            for wz in -19..=25 {
                let er2 = ((wx * 1.0) / 82.0) * ((wx * 1.0) / 82.0) + (((wz - 4) * 1.0) / 58.0) * (((wz - 4) * 1.0) / 58.0);
                if er2 >= 0.80 && er2 <= 0.905 {
                    set(wx, base_y, wz, "polished_andesite");
                }
            }
        }
        for wx in -73..=-33 {
            for wz in -18..=-16 {
                if ((wx + 52).abs() <= 1 && (wz + 21).abs() <= 1) || ((wx + 65).abs() <= 1 && (wz + 19).abs() <= 1) { continue; }
                set(wx, base_y, wz, "polished_andesite");
            }
        }
        for wx in -44..=-42 {
            for wz in -32..=-13 {
                set(wx, base_y, wz, "polished_andesite");
            }
        }
        // NW Direct Bridge Connector Road (X=-44..-7, Z=-36..-32) meeting West Bypass at X=-7 and NW Bridge mouth at (-40,-34)
        for wx in -44..=-7 {
            for wz in -36..=-32 {
                let open_side = (wz == -32 && wx >= -44 && wx <= -38) || (wz == -36 && wx <= -37) || (wx >= -33 && wx <= -29) || (wx >= -12 && wx <= -7);
                set(wx, base_y, wz, if (wz == -36 || wz == -32) && !open_side { "tuff_bricks" } else { "polished_andesite" });
            }
        }
        // Arena Outer Perimeter Walkway Loop (widened 360 loop clear of tree beds and island rim)
        for wx in 24..=77 {
            for wz in -28..=38 {
                let ex = (wx - 50.0) / 23.8;
                let ez = (wz - 4.0) / 27.8;
                let er = ex * ex + ez * ez;
                let er2_main = ((wx * 1.0) / 82.0) * ((wx * 1.0) / 82.0) + (((wz - 4) * 1.0) / 58.0) * (((wz - 4) * 1.0) / 58.0);
                let in_tree = ((wx - 42).abs() <= 1 && (wz + 34).abs() <= 1) || ((wx - 56).abs() <= 1 && (wz - 38).abs() <= 1) || ((wx - 56).abs() <= 1 && (wz + 30).abs() <= 1);
                if er >= 1.0 && er <= 1.28 && er2_main <= 0.905 && !in_tree {
                    set(wx, base_y, wz, if er > 1.22 { "tuff_bricks" } else { "polished_andesite" });
                }
            }
        }
        // Scenic North Rear Cliff Promenade wrapping behind North Terrace to West & East Flanking Stair Landings
        for wx in -31..=31 {
            for wz in -52..=-43 {
                if wx.abs() <= 24 && wz >= -47 { continue; }
                let er2 = ((wx * 1.0) / 82.0) * ((wx * 1.0) / 82.0) + (((wz - 4) * 1.0) / 58.0) * (((wz - 4) * 1.0) / 58.0);
                if er2 >= 0.78 && er2 <= 0.905 {
                    set(wx, base_y, wz, "polished_andesite");
                }
            }
        }

        // 4. North Grand Staircase (Z=-28..-38, X=-6..6) -> Upper North Terrace (X=-24..24, Z=-46..-38, Y=101)
        for wx in -24..=24 {
            for wz in -46..=-38 {
                for sy in 97..=101 {
                    let is_rim = wz == -38 || wx == -24 || wx == 24 || wz == -46;
                    let blk = if sy == 101 {
                        if is_rim { "tuff_bricks" } else if (wx + wz) % 2 == 0 { "polished_andesite" } else { "stone_bricks" }
                    } else if sy == 97 || sy == 100 {
                        "tuff_bricks"
                    } else {
                        "stone_bricks"
                    };
                    set(wx, sy, wz, blk);
                }
                let in_side_portal = wx.abs() == 24 && wz >= -43 && wz <= -40;
                if wz == -46 {
                    set(wx, 102, wz, if wx.abs() % 6 == 0 { "tuff_bricks" } else { "stone_brick_wall" });
                } else if ((wz == -38 && wx.abs() >= 7) || (wx.abs() == 24 && wz > -46)) && !in_side_portal {
                    set(wx, 102, wz, if (wx + wz) % 6 == 0 { "tuff_bricks" } else { "stone_brick_wall" });
                    if (wx + wz) % 6 == 0 { set(wx, 103, wz, "lantern"); }
                }
            }
        }
        // Flanking North Terrace West & East Descending Stone Staircases (Z=-43..-40, Y=101 -> Y=96; well clear of West NW Bridge)
        for side in [-1, 1] {
            for k in 0..=4 {
                let wx = side * (25 + k);
                let sy = 101 - k;
                let dir = if side < 0 { "east" } else { "west" };
                for wz in -43..=-40 {
                    for fy in 96..(sy) { set(wx, fy, wz, "stone_bricks"); }
                    set(wx, sy, wz, "stone_brick_stairs[facing=" + dir + "]");
                }
                for wz in [-44, -39] {
                    for fy in 96..=sy { set(wx, fy, wz, "tuff_bricks"); }
                    set(wx, sy + 1, wz, if k == 0 || k == 4 { "tuff_bricks" } else { "stone_brick_wall" });
                    if k == 0 || k == 4 { set(wx, sy + 2, wz, "lantern"); }
                }
            }
        }
        // Protruding 3D retaining buttresses & planter alcoves breaking up flat North Terrace retaining walls
        for bx in [-24, -20, -16, -12, -8, 8, 12, 16, 20, 24] {
            for sy in 97..=101 {
                set(bx, sy, -37, "tuff_bricks");
                set(bx, sy, -47, "tuff_bricks");
            }
            set(bx, 101, -37, "stone_brick_stairs[facing=north]");
            set(bx, 101, -47, "stone_brick_stairs[facing=south]");
            if bx.abs() == 12 || bx.abs() == 20 {
                set(bx, 102, -37, "lantern");
                set(bx - 1, 97, -37, "flowering_azalea_leaves[persistent=true]");
                set(bx + 1, 97, -37, "azalea_leaves[persistent=true]");
            }
        }
        // Central North Terrace back-wall buttresses at X=-4, 0, +4 (Z=-47 only, clear of South Staircase at Z=-37)
        for bx in [-4, 0, 4] {
            for sy in 97..=100 { set(bx, sy, -47, "tuff_bricks"); }
            set(bx, 101, -47, "stone_brick_stairs[facing=south]");
        }
        // Tree beds on North Terrace for twin flanking cypresses (-19, 101, -44) and (+19, 101, -44), clear of Z=-42..-40 flanking stair corridor
        for tx in [-19, 19] {
            for dx in -1..=1 {
                for dz in -1..=1 {
                    set(tx + dx, 101, -44 + dz, "grass_block");
                }
            }
        }
        // North Grand Staircase itself (steps at Z=-29,-31,-33,-35,-37 rising 97..101 across X=-5..5)
        for k in 0..=4 {
            let z_s = -29 - k * 2;
            let sy = 97 + k;
            for bz in [z_s, z_s - 1] {
                for bx in -5..=5 {
                    for fy in 96..(sy) { set(bx, fy, bz, "stone_bricks"); }
                    set(bx, sy, bz, if bz == z_s { "stone_brick_stairs[facing=north]" } else { "stone_bricks" });
                }
                for bx in [-6, 6] {
                    for fy in 96..=sy { set(bx, fy, bz, "tuff_bricks"); }
                    set(bx, sy + 1, bz, if bz == z_s { "stone_brick_wall" } else { "tuff_bricks" });
                    if bz == z_s - 1 && k % 2 == 0 {
                        set(bx, sy + 2, bz, "lantern");
                    }
                }
            }
        }

        """,
        label="stage_a_deck",
    )

    # Clear South Bridge corridor strictly along bridge deck width (preserving flanking south cliff soil X=±7..±10)
    call(mcp, "ouranix_fill_box", {"x0": -6, "y0": 66, "z0": 54, "x1": 6, "y1": 104, "z1": 94, "block": "air"})
    call(mcp, "ouranix_fill_box", {"x0": -10, "y0": 66, "z0": 95, "x1": 10, "y1": 106, "z1": 112, "block": "air"})
    call(mcp, "ouranix_fill_box", {"x0": -56, "y0": 42, "z0": 47, "x1": -49, "y1": 99, "z1": 56, "block": "air"})

    rhai(
        mcp,
        """
        let base_y = 96;
        // 5. South Dual-Arch Bridge & Bridgehead Spawn Platform (X=-6..6, Z=53..106, Y=96)
        // Bridge deck X=-6..6, Z=53..95
        for wz in 53..=95 {
            for wx in -6..=6 {
                let is_curb = wx.abs() == 6;
                let mat = if is_curb { "tuff_bricks" } else if wx.abs() == 4 { "polished_andesite" } else if (wx + wz) % 7 == 0 { "mossy_stone_bricks" } else { "stone_bricks" };
                set(wx, base_y, wz, mat);
                set(wx, base_y - 1, wz, "tuff_bricks");
                if is_curb {
                    if wz % 6 == 0 {
                        set(wx, base_y + 1, wz, "tuff_bricks");
                        set(wx, base_y + 2, wz, "stone_brick_wall");
                        set(wx, base_y + 3, wz, "tuff_bricks");
                        set(wx, base_y + 4, wz, "dark_prismarine_slab[type=bottom]");
                        let arm_x = if wx < 0 { wx + 1 } else { wx - 1 };
                        set(arm_x, base_y + 3, wz, "dark_oak_fence");
                        set(arm_x, base_y + 2, wz, "lantern[hanging=true]");
                    } else {
                        set(wx, base_y + 1, wz, "dark_oak_fence");
                    }
                }
                if wx.abs() == 5 && wz % 6 == 3 && wz >= 56 && wz <= 93 {
                    set(wx, base_y + 1, wz, "flowering_azalea_leaves[persistent=true]");
                }
            }
        }
        // Two clean semicircular arches: Span 1 Z=55..73, Central Pier Z=74..77, Span 2 Z=78..96
        for span_z in [64, 87] {
            for wz in (span_z - 9)..=(span_z + 9) {
                let dz = (wz - span_z).abs();
                let arch_drop = if dz <= 3 { 1 } else if dz <= 5 { 3 } else if dz <= 7 { 6 } else { 11 };
                for wx in -5..=5 {
                    for wy in (95 - arch_drop)..=94 {
                        set(wx, wy, wz, if wy <= 88 { "tuff_bricks" } else { "stone_bricks" });
                    }
                }
            }
        }
        // Sculpted inverted-spire Bridge Anchor Piers (Z=74..77 and Z=97..101)
        for pz in [75, 99] {
            let base_d = if pz == 75 { 24 } else { 18 };
            for dz in -1..=2 {
                let wz = pz + dz;
                let z_tap = if dz == 0 { 0 } else if dz == 1 { 3 } else { 6 };
                for wx in -5..=5 {
                    let col_depth = base_d - wx.abs() * 2 - z_tap;
                    if col_depth >= 1 {
                        for k in 0..=col_depth {
                            set(wx, 95 - k, wz, if k > col_depth - 4 { "cobbled_deepslate" } else { "tuff_bricks" });
                        }
                    }
                }
            }
            let tip_y = 95 - base_d;
            set(0, tip_y - 1, pz, "amethyst_block");
            set(0, tip_y - 2, pz, "pearlescent_froglight");
            set(0, tip_y - 3, pz, "end_rod[facing=down]");
        }
        // Flush Center Medallion Inlays along South Bridge deck (placed after piers so never overwritten)
        for wz in [63, 71, 79, 87] {
            set(0, base_y - 1, wz, "ochre_froglight");
            set(0, base_y, wz, "light_gray_stained_glass");
        }
        // Twin Ceremonial Arrival Beacon Obelisks at Bridgehead Corners (X=±8, Z=105)
        for ox in [-8, 8] {
            set(ox, 97, 105, "tuff_bricks");
            set(ox, 98, 105, "tuff_bricks");
            set(ox, 99, 105, "calcite");
            set(ox, 100, 105, "smooth_quartz");
            set(ox, 101, 105, "calcite");
            set(ox, 102, 105, "ochre_froglight");
            set(ox, 103, 105, "tuff_bricks");
            set(ox, 104, 105, "dark_prismarine");
            set(ox, 105, 105, "lantern");
        }
        // Bridgehead Spawn Platform (X=-9..9, Z=96..106, Y=96) + South Entry Steps (Z=107..110)
        for wz in 96..=106 {
            for wx in -9..=9 {
                let is_rim = wx.abs() == 9 || wz == 106;
                let mat = if is_rim { "tuff_bricks" } else if (wx + wz) % 2 == 0 { "polished_andesite" } else { "stone_bricks" };
                set(wx, base_y, wz, mat);
                set(wx, base_y - 1, wz, "tuff_bricks");
                for hy in 92..=94 {
                    if wx.abs() <= 7 && wz <= 104 { set(wx, hy, wz, "stone_bricks"); }
                }
                if is_rim && !(wz == 106 && wx.abs() <= 4) {
                    if wx.abs() == 9 && (wz == 96 || wz == 101 || wz == 106) {
                        set(wx, base_y + 1, wz, "tuff_bricks");
                        set(wx, base_y + 2, wz, "stone_brick_wall");
                        set(wx, base_y + 3, wz, "lantern");
                    } else {
                        set(wx, base_y + 1, wz, "dark_oak_fence");
                    }
                }
            }
        }
        for k in 0..=3 {
            let sz = 107 + k;
            let sy = 95 - k;
            for wx in -5..=5 {
                if wx.abs() <= 4 {
                    set(wx, sy, sz, "stone_brick_stairs[facing=north]");
                    set(wx, sy - 1, sz, "tuff_bricks");
                } else {
                    set(wx, sy + 1, sz, "tuff_bricks");
                    set(wx, sy + 2, sz, "stone_brick_wall");
                }
            }
        }
        for bx in [-4, 4] {
            set(bx, 96, 106, "tuff_bricks");
            set(bx, 97, 106, "lantern");
        }
        """,
        label="stage_a_south_bridge",
    )

    # Generate moved NW Tower Island (-66, -70) after Main Island trimming is finalized, then level its upper mounds
    isl_nw = ISLANDS["nw_tower"]
    call(
        mcp,
        "ouranix_sky_island",
        {
            "cx": int(isl_nw.cx),
            "cz": int(isl_nw.cz),
            "top_y": isl_nw.top_y,
            "rx": isl_nw.rx,
            "rz": isl_nw.rz,
            "depth": isl_nw.depth,
            "top": "grass_block",
            "top_alt": "moss_block",
            "sub": "dirt",
            "rock": PAL["rock"],
            "cliff": PAL["cliff"],
            "deep": PAL["deep"],
            "crystals": False,
            "seed": isl_nw.seed,
        },
    )
    call(mcp, "ouranix_fill_box", {"x0": -92, "y0": 109, "z0": -96, "x1": -40, "y1": 115, "z1": -44, "block": "air"})

    rhai(
        mcp,
        """
        // 6. Fast Direct NW Sky-Lit Stone Viaduct: Smooth Graded Half-Slab Deck (-40,96,-34) -> (-56,108,-57)
        let x1 = -40.0;
        let y1 = 96.0;
        let z1 = -34.0;
        let x2 = -56.0;
        let y2 = 108.0;
        let z2 = -57.0;
        let dx_v = x2 - x1;
        let dz_v = z2 - z1;
        let len2 = dx_v * dx_v + dz_v * dz_v;
        let len_v = len2.sqrt();
        let nx_v = -dz_v / len_v;
        let nz_v = dx_v / len_v;

        for wx in -62..=-35 {
            for wz in -62..=-30 {
                let t = ((wx - x1) * dx_v + (wz - z1) * dz_v) / len2;
                let u = (wx - x1) * nx_v + (wz - z1) * nz_v;
                if t < -0.02 || t > 1.02 || u.abs() > 4.35 { continue; }
                let tc = if t < 0.0 { 0.0 } else if t > 1.0 { 1.0 } else { t };
                let fy = if tc <= 0.03 {
                    y1
                } else if tc >= 0.97 {
                    y2
                } else {
                    y1 + (y2 - y1) * (tc - 0.03) / 0.94
                };
                let h_half = (fy * 2.0).round().to_int();
                let wy_base = h_half / 2;
                let is_half = (h_half % 2) == 1;
                let wy_top = if is_half { wy_base + 1 } else { wy_base };

                let phase = (tc * 2.0) - (tc * 2.0).floor();
                let arch_dist = (phase - 0.5).abs() * 2.0;
                let arch_drop = arch_dist * arch_dist * 9.0;
                let bottom_y = (fy.round() - 2.0 - arch_drop).round().to_int();

                let is_edge = u.abs() > 3.35 && tc >= 0.04;
                for cy in (wy_top + 1)..=(wy_top + 10) {
                    set(wx, cy, wz, "air");
                }
                let er_main = ((wx * 1.0) / 82.0) * ((wx * 1.0) / 82.0) + (((wz - 4) * 1.0) / 58.0) * (((wz - 4) * 1.0) / 58.0);
                let d2_nw = (wx + 66) * (wx + 66) + (wz + 70) * (wz + 70);
                if tc >= 0.28 && tc <= 0.86 && er_main > 0.93 && d2_nw > 265 {
                    for cy in 66..bottom_y {
                        set(wx, cy, wz, "air");
                    }
                }
                let fill_bot = if er_main <= 0.93 && bottom_y > 95 {
                    95
                } else if d2_nw <= 296 && bottom_y > 107 {
                    107
                } else {
                    bottom_y
                };
                for sy in fill_bot..=wy_base {
                    set(wx, sy, wz, if sy == fill_bot { "tuff_bricks" } else { "stone_bricks" });
                }
                if is_edge {
                    let parapet_y = wy_top;
                    set(wx, parapet_y, wz, "tuff_bricks");
                    let post_band = ((tc * 24.0).round().to_int()) % 4 == 0;
                    set(wx, parapet_y + 1, wz, if post_band { "tuff_bricks" } else { "stone_brick_wall" });
                    let lamp_band = ((tc * 12.0).round().to_int()) % 3 == 1 && (u.abs() >= 3.55);
                    if post_band && lamp_band {
                        set(wx, parapet_y + 2, wz, "stone_brick_wall");
                        set(wx, parapet_y + 3, wz, "lantern");
                    }
                } else if is_half {
                    set(wx, wy_base, wz, "stone_bricks");
                    set(wx, wy_base + 1, wz, if ((tc * 20.0).round().to_int()) % 6 == 0 { "stone_brick_slab[type=bottom]" } else { "polished_andesite_slab[type=bottom]" });
                } else {
                    set(wx, wy_base, wz, if ((tc * 20.0).round().to_int()) % 6 == 0 { "stone_bricks" } else { "polished_andesite" });
                }

                // Sky-arch crystal anchor pier below middle spandrel
                if (phase < 0.08 || phase > 0.92) && tc > 0.35 && tc < 0.80 && u.abs() <= 3.35 {
                    let y_pier = fy.round().to_int() - (20 - (u.abs().round().to_int()) * 3);
                    for py in y_pier..bottom_y {
                        set(wx, py, wz, if py < y_pier + 2 { "cobbled_deepslate" } else { "tuff_bricks" });
                    }
                    if u.abs() < 0.55 {
                        set(wx, y_pier - 1, wz, "amethyst_block");
                        set(wx, y_pier - 2, wz, "pearlescent_froglight");
                        set(wx, y_pier - 3, wz, "end_rod[facing=down]");
                    }
                }
            }
        }
        // Grounded symmetrical stone lantern piers anchored along the direct NW Bridge parapets
        for tb in [0.24, 0.52, 0.80] {
            let fx = x1 + dx_v * tb;
            let fz = z1 + dz_v * tb;
            let deck_t = (y1 + (y2 - y1) * (tb - 0.03) / 0.94).round().to_int();
            for side_u in [-3.7, 3.7] {
                let px = (fx + nx_v * side_u).round().to_int();
                let pz = (fz + nz_v * side_u).round().to_int();
                set(px, deck_t - 1, pz, "stone_bricks");
                set(px, deck_t, pz, "tuff_bricks");
                set(px, deck_t + 1, pz, "tuff_bricks");
                set(px, deck_t + 2, pz, "stone_brick_wall");
                set(px, deck_t + 3, pz, "stone_brick_wall");
                set(px, deck_t + 4, pz, "lantern");
            }
        }
        """,
        label="stage_a_nw_viaduct",
    )

    rhai(
        mcp,
        """
        // 7a. NW Tower Island Paving (cx=-66, cz=-70, Y=108), Tapered Spire-Rock Cone & Parapet
        for dx in -26..=26 {
            for dz in -26..=26 {
                let d2 = dx * dx + dz * dz;
                let wx = -66 + dx;
                let wz = -70 + dz;
                if d2 > 296 {
                    if !(dx >= 5 && dz >= 8) {
                        for cy in 108..=109 {
                            if get(wx, cy, wz) != "air" { set(wx, cy, wz, "air"); }
                        }
                    }
                } else {
                    let is_tree_bed = ((wx + 79).abs() <= 1 && (wz + 70).abs() <= 1) || ((wx + 66).abs() <= 1 && (wz + 83).abs() <= 1);
                    if !is_tree_bed {
                        let mat = if d2 >= 230 { "tuff_bricks" } else if (dx + dz) % 2 == 0 { "polished_andesite" } else { "stone_bricks" };
                        set(wx, 108, wz, mat);
                    } else {
                        set(wx, 108, wz, "grass_block");
                    }
                    let on_viaduct_gate = dx >= 6 && dx <= 15 && dz >= 9 && dz <= 17;
                    if d2 >= 264 && d2 <= 296 && !on_viaduct_gate {
                        set(wx, 109, wz, "stone_brick_wall");
                    }
                }
            }
        }
        // Seamless stone approach apron clipped cleanly inside NW Island rim linking Bridge head (-56,-57) to South Door (-66,-60)
        for dx in -17..=17 {
            for dz in -17..=17 {
                if dx * dx + dz * dz > 296 { continue; }
                let wx = -66 + dx;
                let wz = -70 + dz;
                if wx >= -68 && wx <= -54 && wz >= -63 && wz <= -55 {
                    let is_tree = (wx + 79).abs() <= 1 && (wz + 70).abs() <= 1;
                    if !is_tree {
                        set(wx, 108, wz, "polished_andesite");
                    }
                }
            }
        }
        // Sculpt NW Tower Island underside into an elongated tapered ribbed rock cone (Y=87..97 & Y=98..107 covering full Perlin skirt)
        for by in 98..=107 {
            let t = (108 - by) * 1.0 / 42.0;
            let taper = (1.0 - t * 0.82) * (1.0 - 0.35 * t);
            for dx in -26..=26 {
                for dz in -26..=26 {
                    if dx >= 5 && dz >= 8 && by >= 96 { continue; }
                    let r = ((dx * dx + dz * dz) * 1.0).sqrt();
                    let rib = ((dx * 0.32).sin() * (dz * 0.32).cos() + ((dx + dz) * 0.22).cos()) * 0.85 * t * (1.0 - t * 0.65);
                    let r_env = 16.4 * taper + 1.6 + rib;
                    let wx = -66 + dx;
                    let wz = -70 + dz;
                    if r > r_env {
                        if get(wx, by, wz) != "air" { set(wx, by, wz, "air"); }
                    } else if r >= r_env - 1.5 && get(wx, by, wz) != "air" {
                        set(wx, by, wz, if (dx + dz + by) % 3 == 0 { "andesite" } else { "stone" });
                    }
                }
            }
        }
        """,
        label="stage_a_nw_island_paving",
    )

    rhai(
        mcp,
        """
        // 7b. Sculpt mid-lower tapered rock cone (Y=66..97), cliff buttresses, crystal veins, greenery & crystal anchor
        for by in 87..=97 {
            let t = (108 - by) * 1.0 / 42.0;
            let taper = (1.0 - t * 0.82) * (1.0 - 0.35 * t);
            for dx in -22..=22 {
                for dz in -22..=22 {
                    if dx >= 5 && dz >= 8 && by >= 96 { continue; }
                    let r = ((dx * dx + dz * dz) * 1.0).sqrt();
                    let rib = ((dx * 0.32).sin() * (dz * 0.32).cos() + ((dx + dz) * 0.22).cos()) * 0.85 * t * (1.0 - t * 0.65);
                    let r_env = 16.4 * taper + 1.6 + rib;
                    let wx = -66 + dx;
                    let wz = -70 + dz;
                    if r > r_env {
                        if get(wx, by, wz) != "air" { set(wx, by, wz, "air"); }
                    } else if r >= r_env - 1.5 && get(wx, by, wz) != "air" {
                        set(wx, by, wz, if (dx + dz + by) % 3 == 0 { "andesite" } else { "stone" });
                    }
                }
            }
        }
        for by in 66..=86 {
            let t = (108 - by) * 1.0 / 42.0;
            let taper = (1.0 - t * 0.82) * (1.0 - 0.35 * t);
            for dx in -20..=20 {
                for dz in -20..=20 {
                    let r = ((dx * dx + dz * dz) * 1.0).sqrt();
                    let rib = ((dx * 0.32).sin() * (dz * 0.32).cos() + ((dx + dz) * 0.22).cos()) * 0.85 * t * (1.0 - t * 0.65);
                    let r_env = 16.4 * taper + 1.6 + rib;
                    let wx = -66 + dx;
                    let wz = -70 + dz;
                    if r > r_env {
                        if get(wx, by, wz) != "air" { set(wx, by, wz, "air"); }
                    } else if r >= r_env - 1.5 && get(wx, by, wz) != "air" {
                        set(wx, by, wz, if by <= 74 { "cobbled_deepslate" } else { "tuff" });
                    }
                }
            }
        }
        for by in 58..=65 {
            for dx in -12..=12 {
                for dz in -12..=12 {
                    if dx * dx + dz * dz > 6 {
                        let wx = -66 + dx;
                        let wz = -70 + dz;
                        if get(wx, by, wz) != "air" { set(wx, by, wz, "air"); }
                    }
                }
            }
        }
        // Seven sculpted octant parapet piers with soul lanterns (skipping SE viaduct entrance k=1) + Viaduct Mouth Obelisks
        for k in 0..8 {
            if k == 1 { continue; }
            let a = (k * 45.0) * 0.0174532925;
            let px = (-66.0 + 16.5 * a.cos()).round().to_int();
            let pz = (-70.0 + 16.5 * a.sin()).round().to_int();
            set(px, 108, pz, "tuff_bricks");
            set(px, 109, pz, "tuff_bricks");
            set(px, 110, pz, "polished_deepslate");
            set(px, 111, pz, "soul_lantern");
        }
        for ob in [[-58, -56], [-53, -60]] {
            if get(ob[0], 108, ob[1]) != "air" {
                set(ob[0], 109, ob[1], "tuff_bricks");
                set(ob[0], 110, ob[1], "polished_deepslate");
                set(ob[0], 111, ob[1], "soul_lantern");
            }
        }
        // Seven architectural cliff retaining buttresses hugging the tapered NW island cone (Y=88..108)
        for k in 0..8 {
            if k == 1 { continue; }
            let a = (k * 45.0) * 0.0174532925;
            let ca = a.cos();
            let sa = a.sin();
            let tx = -sa;
            let tz = ca;
            for by in 88..=108 {
                let t = (by - 88) * 1.0 / 20.0;
                let r_out = 9.2 + t * 7.6;
                let u_max = if by >= 103 { 1 } else { 0 };
                let dr_min = if by <= 94 { -2 } else { -1 };
                let b_mat = if by <= 93 {
                    "deepslate_bricks"
                } else if by <= 104 {
                    "tuff_bricks"
                } else {
                    "polished_deepslate"
                };
                for dr in dr_min..=0 {
                    for u in -u_max..=u_max {
                        let bx = (-66.0 + (r_out + dr) * ca + u * tx).round().to_int();
                        let bz = (-70.0 + (r_out + dr) * sa + u * tz).round().to_int();
                        set(bx, by, bz, b_mat);
                    }
                }
            }
        }
        // Embedded diagonal arcane crystal veins on 4 exposed NW cliff faces (Y=76..90)
        for k in [0, 2, 4, 6] {
            let a = (k * 45.0) * 0.0174532925;
            let ca = a.cos();
            let sa = a.sin();
            let tx = -sa;
            let tz = ca;
            for by in 76..=90 {
                let u_off = (by - 83) / 2;
                let surf_r = -1;
                for rr in 4..=17 {
                    let sx = (-66.0 + rr * ca + u_off * tx).round().to_int();
                    let sz = (-70.0 + rr * sa + u_off * tz).round().to_int();
                    let nx = (-66.0 + (rr + 1) * ca + u_off * tx).round().to_int();
                    let nz = (-70.0 + (rr + 1) * sa + u_off * tz).round().to_int();
                    if get(sx, by, sz) != "air" && get(nx, by, nz) == "air" {
                        surf_r = rr;
                        break;
                    }
                }
                if surf_r > 0 {
                    let vx = (-66.0 + surf_r * ca + u_off * tx).round().to_int();
                    let vz = (-70.0 + surf_r * sa + u_off * tz).round().to_int();
                    set(vx, by, vz, if by == 83 { "pearlescent_froglight" } else { "amethyst_block" });
                    for side in [-1, 1] {
                        let fx = (-66.0 + surf_r * ca + (u_off + side) * tx).round().to_int();
                        let fz = (-70.0 + surf_r * sa + (u_off + side) * tz).round().to_int();
                        if get(fx, by, fz) != "air" {
                            set(fx, by, fz, if (by - 83).abs() <= 1 && side == 1 { "amethyst_block" } else { "calcite" });
                        }
                    }
                }
            }
        }
        // Hanging azalea greenery and directional cliff vines around NW island lip (Y=98..107)
        for dx in -18..=18 {
            for dz in -18..=18 {
                let d2 = dx * dx + dz * dz;
                if d2 < 250 || d2 > 325 || (dx >= 4 && dz >= 6) { continue; }
                if (dx * 5 + dz * 11).abs() % 6 != 0 { continue; }
                let wx = -66 + dx;
                let wz = -70 + dz;
                for dir in [[0, 1, "north"], [0, -1, "south"], [1, 0, "west"], [-1, 0, "east"]] {
                    let ox = dir[0];
                    let oz = dir[1];
                    let face = dir[2];
                    if get(wx, 106, wz) != "air" && get(wx + ox, 106, wz + oz) == "air" {
                        if get(wx, 107, wz) != "air" && get(wx + ox, 107, wz + oz) == "air" {
                            set(wx + ox, 107, wz + oz, "flowering_azalea_leaves[persistent=true]");
                        }
                        let vlen = 4 + ((wx.abs() + wz.abs()) % 5);
                        for k in 0..vlen {
                            let vy = 106 - k;
                            if get(wx + ox, vy, wz + oz) == "air" && (k == 0 || get(wx, vy, wz) != "air") {
                                set(wx + ox, vy, wz + oz, "vine[" + face + "=true]");
                            } else {
                                break;
                            }
                        }
                    }
                }
            }
        }
        // Enlarged faceted Arcane Crystal Anchor Spire underneath NW Tower Island cone (-66, 54..68, -70)
        for by in 65..=68 {
            let rad_sq = if by == 68 { 6 } else if by == 67 { 5 } else { 2 };
            for dx in -2..=2 {
                for dz in -2..=2 {
                    if dx * dx + dz * dz <= rad_sq {
                        let is_inner = dx.abs() <= 1 && dz.abs() <= 1 && by <= 66 && (dx + dz).abs() <= 1;
                        set(-66 + dx, by, -70 + dz, if is_inner { "amethyst_block" } else if by >= 67 { "cobbled_deepslate" } else { "deepslate_bricks" });
                    }
                }
            }
        }
        for by in 59..=64 {
            let max_d1 = if by >= 62 { 2 } else { 1 };
            for dx in -2..=2 {
                for dz in -2..=2 {
                    if dx.abs() + dz.abs() <= max_d1 {
                        let is_core = dx == 0 && dz == 0 && (by == 62 || by == 60);
                        set(-66 + dx, by, -70 + dz, if is_core { "pearlescent_froglight" } else { "amethyst_block" });
                    }
                }
            }
        }
        set(-66, 58, -70, "amethyst_block");
        set(-66, 57, -70, "amethyst_block");
        set(-66, 56, -70, "amethyst_block");
        set(-66, 55, -70, "pearlescent_froglight");
        set(-66, 54, -70, "amethyst_cluster[facing=down]");
        """,
        label="stage_a_nw_viaduct_and_tower",
    )

    rhai(
        mcp,
        """
        // 8. West Stream & South-Falling Unobstructed Cliff Waterfall (X=-55..-50, Z=24..46 -> Drop at Z=46)
        // Clear clean vertical sky chute south of Z=46 so water falls straight to Y=44 unobstructed
        for wx in -56..=-49 {
            for wz in 47..=56 {
                for wy in 42..=99 { set(wx, wy, wz, "air"); }
            }
            for wz in 46..=46 {
                for wy in 42..=95 { set(wx, wy, wz, "air"); }
            }
        }
        // Sunken stone stream channel Z=24..45 at Y=95 (water at Y=95, walls Y=96)
        for wz in 24..=46 {
            for wx in -56..=-49 {
                let is_side = wx == -56 || wx == -49;
                if is_side {
                    if wz <= 45 {
                        set(wx, 95, wz, "tuff_bricks");
                        set(wx, 96, wz, "mossy_stone_bricks");
                        if wz % 4 == 0 && !(wz >= 35 && wz <= 39) {
                            set(wx, 97, wz, "stone_brick_wall");
                        }
                    }
                } else {
                    set(wx, 94, wz, if wz >= 44 { "tuff_bricks" } else { "stone_bricks" });
                    set(wx, 95, wz, "water[level=0]");
                    if wz >= 35 && wz <= 39 {
                        // Arched stone footbridge over stream on SW Cross Alley (Z=35..39)
                        set(wx, 96, wz, if wz == 35 || wz == 39 { "tuff_bricks" } else { "polished_andesite" });
                        if wz == 35 || wz == 39 { set(wx, 97, wz, "stone_brick_wall"); }
                    } else {
                        for cy in 96..=100 { set(wx, cy, wz, "air"); }
                    }
                }
            }
        }
        // Stepped Mossy Waterfall Cascade & Rock Plunge Shelf (upper drop Z=46 Y=84..95 -> plunge shelf Y=81..83 -> outer cascade Z=48 Y=44..84)
        for wx in -56..=-49 {
            for wy in 81..=83 {
                set(wx, wy, 45, "tuff_bricks");
                set(wx, wy, 46, if wy == 83 { "moss_block" } else { "stone" });
                if wy >= 82 {
                    set(wx, wy, 47, if wx == -56 || wx == -49 { "tuff_bricks" } else if wy == 83 { "mossy_stone_bricks" } else { "andesite" });
                }
            }
        }
        for sx in [-56, -49] {
            set(sx, 97, 46, "flowering_azalea_leaves[persistent=true]");
            set(sx, 84, 47, "flowering_azalea_leaves[persistent=true]");
            set(sx, 84, 46, "white_stained_glass");
            for vy in 90..=95 { set(sx, vy, 46, "vine[south=true]"); }
            for vy in 78..=83 { set(sx, vy, 48, "vine[north=true]"); }
        }
        for wx in -55..=-50 {
            for wy in 84..=95 {
                set(wx, wy, 46, "water[level=0]");
            }
            set(wx, 84, 47, "water[level=0]");
            for wy in 44..=84 {
                set(wx, wy, 48, "water[level=0]");
            }
        }
        // Cliff-anchored flanking lantern piers at Z=45 leaving X=-55..-50 waterfall crest completely unobstructed
        for wx in [-56, -49] {
            for wy in 94..=98 {
                set(wx, wy, 45, if wy <= 95 { "tuff_bricks" } else { "stone_bricks" });
            }
            set(wx, 99, 45, "lantern");
        }
        """,
        label="stage_a_infrastructure",
    )

    # Focused vertical rock crag & stalactite sculpting under perimeter cliff edge
    rhai(
        mcp,
        """
        for deg in 0..120 {
            let a = (deg * 3.0) * 0.0174532925;
            let cos_a = a.cos();
            let sin_a = a.sin();
            if cos_a.abs() < 0.14 && sin_a > 0.7 { continue; }
            if cos_a < -0.55 && cos_a > -0.75 && sin_a > 0.55 { continue; }
            let buttress_len = if deg % 2 == 0 { 8 } else { 4 };
            for r_step in 0..=2 {
                let rad_frac = 0.94 + r_step * 0.03;
                let wx = (82.0 * rad_frac * cos_a).round().to_int();
                let wz = (4.0 + 58.0 * rad_frac * sin_a).round().to_int();
                if get(wx, 94, wz) == "air" { continue; }
                // Upper retaining buttress
                for by in (95 - buttress_len)..=95 {
                    if get(wx, by, wz) != "air" {
                        set(wx, by, wz, if by >= 92 { "tuff_bricks" } else { "stone_bricks" });
                    }
                }
                // Lower sculpted crag buttresses extending organically from actual column underside (zero 1x1 threads)
                if deg % 4 == 0 && r_step <= 1 {
                    let bot_y = 94;
                    while bot_y > 50 && get(wx, bot_y - 1, wz) != "air" {
                        bot_y -= 1;
                    }
                    if bot_y <= 91 {
                        let tip_len = 2 + (deg % 3);
                        for dy in 1..=tip_len {
                            set(wx, bot_y - dy, wz, if dy == tip_len { "cobbled_deepslate" } else { "andesite" });
                            if dy == 1 {
                                set(wx + (if cos_a >= 0.0 { -1 } else { 1 }), bot_y - 1, wz, "stone");
                                set(wx, bot_y - 1, wz + (if sin_a >= 0.0 { -1 } else { 1 }), "stone");
                            }
                        }
                    }
                }
            }
        }

        // Sculpt organic South/SE cliff crags, overhanging shelves & deepslate transition under Gatehouse East Wing (X=8..46, Z=51..62)
        for wx in 8..=46 {
            let max_z_crag = 56 + ((wx * 0.27).sin() * 2.5 + (wx * 0.13).cos() * 1.5).round().to_int();
            let col_top = if get(wx, 95, 53) != "air" { 95 } else { 94 };
            let crag_band = ((wx * 0.42).sin() + (wx * 0.19).cos()).abs();
            for wz in 52..=max_z_crag {
                let d_out = wz - 52;
                let rib = ((wx * 0.35 + wz * 0.22).sin() * 4.5 + (wx * 0.18).cos() * 3.0).round().to_int();
                let bot_y = 66 + d_out * 4 + rib;
                let ledge_top = col_top - (if d_out <= 1 { 0 } else { (d_out - 1) * 3 + ((wx % 3)) });
                if ledge_top > bot_y + 2 && bot_y <= 92 {
                    for by in bot_y..=ledge_top {
                        let mat = if by >= 93 && wx <= 25 {
                            "tuff_bricks"
                        } else if by >= ledge_top - 1 && crag_band > 1.1 && d_out >= 2 {
                            "mossy_stone_bricks"
                        } else if by < 76 {
                            "cobbled_deepslate"
                        } else if (wx + by + wz) % 3 == 0 {
                            "andesite"
                        } else {
                            "stone"
                        };
                        set(wx, by, wz, mat);
                    }
                    if ledge_top < 94 && d_out >= 2 && (wx * 3 + wz) % 5 == 0 {
                        set(wx, ledge_top, wz, "moss_block");
                        if (wx + wz) % 2 == 0 {
                            set(wx, ledge_top + 1, wz, "flowering_azalea_leaves[persistent=true]");
                        }
                    }
                    if ledge_top >= 88 && d_out >= 1 && (wx % 3 == 0) {
                        for vy in (ledge_top - 6)..=ledge_top {
                            if get(wx, vy, wz + 1) == "air" {
                                set(wx, vy, wz + 1, "vine[north=true]");
                            }
                        }
                    }
                }
            }
        }
        """,
        label="stage_a_cliff_sculpt",
    )

    # Organic vertical cliff geological strata transition (smooth cobbled_deepslate -> deepslate -> tuff -> andesite -> stone)
    call(
        mcp,
        "ouranix_replace_blocks",
        {
            "bounds": [-92, 42, -70, 82, 94, 70],
            "from": ["stone", "andesite", "cobbled_deepslate"],
            "to_palette": ["cobbled_deepslate", "deepslate", "tuff", "andesite", "stone"],
            "gradient_mode": "vertical",
            "gradient_jitter": 0.28,
            "noise_scale": 0.08,
            "only_exposed": True,
            "exclude_gravity": True,
            "y_range": [52, 94],
            "seed": 771,
        },
    )
    call(
        mcp,
        "ouranix_replace_blocks",
        {
            "bounds": [6, 66, 51, 54, 95, 64],
            "from": ["stone", "andesite"],
            "to_palette": ["stone", "andesite", "cobblestone", "tuff", "mossy_cobblestone"],
            "gradient_mode": "noise",
            "noise_scale": 0.14,
            "only_exposed": True,
            "exclude_gravity": True,
            "seed": 779,
        },
    )
    call(
        mcp,
        "ouranix_replace_blocks",
        {
            "bounds": [-88, 62, -92, -44, 107, -48],
            "from": ["stone", "andesite", "cobbled_deepslate"],
            "to_palette": ["cobbled_deepslate", "deepslate", "tuff", "andesite", "stone"],
            "gradient_mode": "vertical",
            "gradient_jitter": 0.28,
            "noise_scale": 0.08,
            "only_exposed": True,
            "exclude_gravity": True,
            "y_range": [64, 107],
            "seed": 772,
        },
    )

    # Set clean MC biomes (Meadow on Main, Cherry Grove over Gallery & NW Tower Island)
    call(mcp, "ouranix_set_biome", {"shape": "circle", "cx": 0, "cz": 4, "radius": 115, "biome": "minecraft:meadow"})
    call(mcp, "ouranix_set_biome", {"shape": "circle", "cx": -66, "cz": -70, "radius": 32, "biome": "minecraft:cherry_grove"})
    call(mcp, "ouranix_set_biome", {"shape": "circle", "cx": -56, "cz": -12, "radius": 28, "biome": "minecraft:cherry_grove"})

    call(mcp, "ouranix_resolve_world", {"auto_stairs": True, "auto_leaves": True, "auto_waterlog": True})
    if capture_previews:
        capture(mcp, "v3_stage_a_top.png", [0, 225, 0], [0, 96, 0], quality="vanilla", projection="ortho", ortho_scale=115.0)


def build_gatehouse(mcp: OuranixMCP) -> None:
    """Zone 1: Twin-Turret Stone-and-Timber Triumphal Gatehouse (X[-23..+23], Z[43..53], Y=96..118)."""
    rhai(
        mcp,
        """
        let base_y = 96;
        for bz in 41..=55 {
            for bx in -24..=24 {
                for by in 97..=119 { set(bx, by, bz, "air"); }
            }
        }
        for bz in 43..=53 {
            for bx in -23..=23 {
                if bx.abs() >= 6 {
                    for fy in 93..=95 { set(bx, fy, bz, "tuff_bricks"); }
                    set(bx, 96, bz, "polished_andesite");
                }
                let is_turret = bx.abs() >= 18 && bx.abs() <= 23;
                let max_h = if is_turret { 111 } else { 105 };
                let is_edge_z = bz == 43 || bz == 53;
                let is_end_x = bx.abs() == 23 || bx.abs() == 18 || bx.abs() == 6;
                let in_arch = bx >= -5 && bx <= 5;
                for by in 97..=max_h {
                    if in_arch {
                        // Stepped 10-wide central arch opening up to Y=104 (keeping Z=47..49 wing doorways completely flush)
                        let clear_h = 104 - (if bx.abs() >= 4 { bx.abs() - 3 } else { 0 });
                        if by <= clear_h {
                            if by == 97 && bx.abs() == 5 && !(bz >= 47 && bz <= 49) { set(bx, by, bz, "tuff_bricks"); }
                            continue;
                        }
                    }
                    let is_pillar = is_edge_z && (bx.abs() == 23 || bx.abs() == 18 || bx.abs() == 15 || bx.abs() == 6);
                    let in_wing = bx.abs() >= 6 && bx.abs() <= 23;
                    let over_arch = bx.abs() <= 5 && by >= 104 - (if bx.abs() >= 4 { bx.abs() - 3 } else { 0 });

                    if (in_wing || over_arch) && (is_edge_z || is_end_x || by == max_h) {
                        let is_turret_win_sn = is_turret && is_edge_z && (bx.abs() == 20 || bx.abs() == 21) && (by >= 107 && by <= 109);
                        let is_turret_win_back = is_turret && (bz == 44 || bz == 52) && (bx.abs() == 20 || bx.abs() == 21) && (by >= 107 && by <= 109);
                        let is_end_lancet = bx.abs() == 23 && bz >= 47 && bz <= 49 && ((by >= 100 && by <= 103) || (by >= 107 && by <= 109));
                        let is_end_back = bx.abs() == 22 && bz >= 47 && bz <= 49 && ((by >= 100 && by <= 103) || (by >= 107 && by <= 109));
                        if by <= 98 || (is_turret && (bx.abs() == 23 || bx.abs() == 18) && is_edge_z) {
                            set(bx, by, bz, "tuff_bricks");
                        } else if is_pillar {
                            set(bx, by, bz, "dark_oak_log");
                        } else if by == 102 || by == 105 || (is_turret && (by == 106 || by == 111)) {
                            set(bx, by, bz, if bx.abs() >= 18 && !is_edge_z { "stripped_spruce_log[axis=z]" } else { "stripped_spruce_log[axis=x]" });
                        } else if is_end_lancet || is_turret_win_sn || (!in_arch && is_edge_z && (bx.abs() == 19 || bx.abs() == 10) && (by >= 100 && by <= 103)) {
                            set(bx, by, bz, "brown_stained_glass");
                        } else if is_end_back || is_turret_win_back || (!in_arch && (bz == 44 || bz == 52) && (bx.abs() == 19 || bx.abs() == 10) && (by >= 100 && by <= 103)) {
                            set(bx, by, bz, "ochre_froglight");
                        } else {
                            set(bx, by, bz, if by <= 99 { "stone_bricks" } else if (bx + by + bz) % 4 == 0 { "smooth_sandstone" } else { "calcite" });
                        }
                    }
                }
            }
        }
        // Cut 3-wide arched doorways through X=±6 and X=±18 partition walls so Gatehouse wings & watch turrets are walkable
        for side in [-1, 1] {
            for wx in [side * 6, side * 18] {
                for wz in 47..=49 {
                    let top_door = if wz == 48 { 100 } else { 99 };
                    for by in 97..=top_door {
                        set(wx, by, wz, "air");
                    }
                }
            }
            for wx in 7..=22 {
                let gwx = side * wx;
                if wx != 18 {
                    set(gwx, 97, 48, "red_carpet");
                }
            }
            for lx in [side * 12, side * 20] {
                set(lx, 104, 48, "lantern[hanging=true]");
            }
            // Grounded Wing Guard Benches, Supply Barrels & Watch Turret Interior Floor/Ladder Access (Y=97..106)
            for bx in [side * 9, side * 10, side * 14, side * 15] {
                set(bx, 97, 45, "spruce_stairs[facing=south]");
                set(bx, 97, 51, "spruce_stairs[facing=north]");
            }
            set(side * 8, 97, 45, "tuff_bricks");
            set(side * 8, 98, 45, "lantern");
            set(side * 16, 97, 51, "tuff_bricks");
            set(side * 16, 98, 51, "lantern");
            set(side * 12, 97, 45, "lectern[facing=south]");
            set(side * 12, 97, 51, "barrel[facing=up]");
            set(side * 20, 97, 45, "chest[facing=south]");
            set(side * 20, 97, 51, "crafting_table");
            for tx in 19..=22 {
                let gtx = side * tx;
                for tz in 44..=52 {
                    set(gtx, 105, tz, "polished_andesite");
                }
            }
            let lx = side * 22;
            set(lx, 105, 45, "air");
            set(lx, 106, 45, "air");
            for ly in 97..=105 {
                set(lx, ly, 44, "tuff_bricks");
                set(lx, ly, 45, "ladder[facing=south]");
            }
            let chest_face = if side < 0 { "east" } else { "west" };
            set(side * 20, 106, 48, "lectern[facing=south]");
            set(side * 20, 106, 51, "tuff_bricks");
            set(side * 20, 107, 51, "bell[attachment=floor,facing=south]");
            set(side * 19, 106, 46, "chest[facing=" + chest_face + "]");
            set(side * 19, 106, 50, "barrel[facing=up]");
            set(side * 19, 107, 50, "lantern");
            set(side * 21, 106, 50, "spruce_stairs[facing=north]");
            if get(side * 20, 111, 48) != "air" && get(side * 20, 110, 48) == "air" {
                set(side * 20, 110, 48, "lantern[hanging=true]");
            }
        }
        // Raised wrought-iron portcullis teeth under central arch lintel (keeping Y=97..103 completely clear)
        for ix in -3..=3 {
            set(ix, 104, 48, "iron_bars");
        }
        // End-wall recessed lancet sills, flower pots & open shutters breaking X=±23 flat panels
        for sx in [-24, 24] {
            for sz in [47, 48, 49] {
                set(sx, 99, sz, "tuff_bricks");
                set(sx, 106, sz, "tuff_bricks");
            }
            set(sx, 100, 48, "potted_cornflower");
            for wy in [101, 108] {
                set(sx, wy, 46, "spruce_trapdoor[facing=north,open=true]");
                set(sx, wy, 50, "spruce_trapdoor[facing=south,open=true]");
            }
            set(sx, 105, 48, if sx < 0 { "red_wall_banner[facing=west]" } else { "red_wall_banner[facing=east]" });
        }
        // Projecting 3D stone pier bases/capitals on South (Z=54) & North (Z=42) faces + dark-oak arch corbels
        for px in [-23, -18, -15, -6, 6, 15, 18, 23] {
            let max_p = if px.abs() >= 18 { 111 } else { 105 };
            for pz in [42, 54] {
                for py in 97..=max_p {
                    if py <= 98 || py == max_p || px.abs() >= 18 {
                        set(px, py, pz, if py == max_p { "chiseled_stone_bricks" } else { "tuff_bricks" });
                    }
                }
            }
        }
        for pz in [43, 53] {
            set(-5, 102, pz, "dark_oak_stairs[facing=west,half=top]");
            set(5, 102, pz, "dark_oak_stairs[facing=east,half=top]");
            set(-4, 103, pz, "dark_oak_stairs[facing=west,half=top]");
            set(4, 103, pz, "dark_oak_stairs[facing=east,half=top]");
        }
        // Prominent Protruding Glowing Cross Keystone on Z=54 & Z=42 + Recessed Backing
        for side in [-1, 1] {
            let z_protrude = if side > 0 { 54 } else { 42 };
            let z_face = if side > 0 { 53 } else { 43 };
            let z_back = if side > 0 { 52 } else { 44 };
            for dx in -2..=2 {
                for dy in 105..=109 {
                    if dx.abs() + (dy - 107).abs() <= 2 {
                        let is_cross = dx == 0 || dy == 107;
                        let blk = if is_cross { if dx == 0 && dy == 107 { "sea_lantern" } else { "ochre_froglight" } } else { "dark_oak_planks" };
                        set(dx, dy, z_face, blk);
                        set(dx, dy, z_back, "ochre_froglight");
                        if dx.abs() + (dy - 107).abs() <= 1 {
                            set(dx, dy, z_protrude, blk);
                        }
                    }
                }
            }
        }
        // Window shutters, solid flower-pot sills & hanging arch/gate lanterns
        for bx in [-19, -18, -10, 10, 18, 19] {
            set(bx, 99, 54, "tuff_bricks");
            set(bx, 99, 42, "tuff_bricks");
            set(bx, 100, 54, if bx.abs() == 10 { "potted_cherry_sapling" } else { "potted_poppy" });
            set(bx, 100, 42, "potted_poppy");
        }
        for sx in [-20, -17, -11, -9, 9, 11, 17, 20] {
            let f = if sx < 0 { if sx == -20 || sx == -11 { "west" } else { "east" } } else { if sx == 9 || sx == 17 { "west" } else { "east" } };
            set(sx, 101, 54, "spruce_trapdoor[facing=" + f + ",open=true]");
            set(sx, 101, 42, "spruce_trapdoor[facing=" + f + ",open=true]");
        }
        set(-5, 103, 54, "lantern[hanging=true]");
        set(5, 103, 54, "lantern[hanging=true]");
        set(-3, 104, 53, "soul_lantern[hanging=true]");
        set(3, 104, 53, "soul_lantern[hanging=true]");
        set(-5, 103, 42, "lantern[hanging=true]");
        set(5, 103, 42, "lantern[hanging=true]");
        // Ceremonial Magenta Bridge Pennant Posts on South Bridge (Z=60/72 lamps + Z=61/73 solid banner pylons)
        for pz in [60, 72] {
            for sx in [-6, 6] {
                for sy in 97..=101 { set(sx, sy, pz, "dark_oak_fence"); }
                let arm_x = if sx < 0 { sx + 1 } else { sx - 1 };
                set(arm_x, 101, pz, "dark_oak_fence");
                set(arm_x, 100, pz, "lantern[hanging=true]");
                set(sx, 97, pz + 1, "tuff_bricks");
                for sy in 98..=101 { set(sx, sy, pz + 1, "dark_oak_log"); }
                set(sx, 102, pz + 1, "dark_prismarine_slab[type=bottom]");
            }
        }
        """,
        label="zone1_gatehouse",
    )
    # Wing roof + Twin Watch Turret steep hip roofs + Elevated central arch gable accent
    call(
        mcp,
        "ouranix_build_structure",
        {
            "kind": "parametric_roof",
            "cx": 0,
            "cz": 48,
            "y": 106,
            "w": 37,
            "d": 11,
            "h": 5,
            "overhang": 1,
            "footprint": "rect",
            "roof_type": "hip_and_gable",
            "profile": "concave",
            "curvature": 0.25,
            "ridge_ratio": 0.85,
            "ridge_axis": "x",
            "roof": PAL["roof_copper"],
            "trim": PAL["roof_copper_trim"],
            "ridge": PAL["roof_copper_trim"],
            "gable_wall": PAL["wall_light"],
            "soffit": PAL["floor"],
            "auto_subblocks": True,
        },
    )
    for tcx in (-21, 21):
        call(
            mcp,
            "ouranix_build_structure",
            {
                "kind": "parametric_roof",
                "cx": tcx,
                "cz": 48,
                "y": 112,
                "w": 7,
                "d": 11,
                "h": 5,
                "overhang": 1,
                "footprint": "rect",
                "roof_type": "hip",
                "profile": "concave",
                "curvature": 0.35,
                "ridge_ratio": 0.35,
                "ridge_axis": "z",
                "roof": PAL["roof_copper"],
                "trim": PAL["roof_copper_trim"],
                "ridge": PAL["roof_ridge"],
                "gable_wall": PAL["wall_light"],
                "soffit": PAL["floor"],
                "auto_subblocks": True,
            },
        )
    call(
        mcp,
        "ouranix_build_structure",
        {
            "kind": "parametric_roof",
            "cx": 0,
            "cz": 48,
            "y": 108,
            "w": 15,
            "d": 13,
            "h": 6,
            "overhang": 1,
            "footprint": "rect",
            "roof_type": "gable",
            "profile": "concave",
            "curvature": 0.32,
            "ridge_ratio": 1.0,
            "ridge_axis": "z",
            "roof": PAL["roof_copper"],
            "trim": PAL["roof_copper_trim"],
            "ridge": PAL["roof_ridge"],
            "gable_wall": PAL["wall_light"],
            "soffit": PAL["floor"],
            "auto_subblocks": True,
        },
    )
    # Re-stamp glowing Gatehouse gable cross keystones & turret finials after roof placement
    rhai(
        mcp,
        """
        for z_protrude in [42, 54] {
            set(0, 106, z_protrude, "ochre_froglight");
            set(-1, 107, z_protrude, "ochre_froglight");
            set(1, 107, z_protrude, "ochre_froglight");
            set(0, 107, z_protrude, "pearlescent_froglight");
            set(0, 108, z_protrude, "ochre_froglight");
            set(-1, 106, z_protrude, "gold_block");
            set(1, 106, z_protrude, "gold_block");
            set(-1, 108, z_protrude, "gold_block");
            set(1, 108, z_protrude, "gold_block");
            set(0, 109, z_protrude, "chiseled_stone_bricks");
            set(-1, 109, z_protrude, "polished_deepslate_stairs[facing=east,half=top]");
            set(1, 109, z_protrude, "polished_deepslate_stairs[facing=west,half=top]");
            set(0, 110, z_protrude, "polished_deepslate_slab[type=bottom]");
        }
        for tx in [-21, 21] {
            set(tx, 117, 48, "gold_block");
            set(tx, 118, 48, "end_rod[facing=up]");
        }
        """,
        label="zone1_gatehouse_cross_seal",
    )
    # Crimson, Magenta & Pink Gatehouse + Bridgehead Banners
    for bx in (-13, -8, 8, 13):
        call(
            mcp,
            "ouranix_set_block_entity",
            {
                "x": bx,
                "y": 103,
                "z": 54,
                "block": "red_wall_banner[facing=south]",
                "patterns": [["border", "white"], ["cross", "yellow"], ["flower", "white"]],
            },
        )
        call(
            mcp,
            "ouranix_set_block_entity",
            {
                "x": bx,
                "y": 103,
                "z": 42,
                "block": "magenta_wall_banner[facing=north]",
                "patterns": [["border", "white"], ["flower", "white"]],
            },
        )
    for bx in (-4, 4):
        call(
            mcp,
            "ouranix_set_block_entity",
            {
                "x": bx,
                "y": 104,
                "z": 54,
                "block": "pink_wall_banner[facing=south]",
                "patterns": [["border", "white"], ["flower", "magenta"]],
            },
        )
    for bz in (60, 72):
        for sx, face in ((-6, "east"), (6, "west")):
            call(
                mcp,
                "ouranix_set_block_entity",
                {
                    "x": sx + (1 if sx < 0 else -1),
                    "y": 101,
                    "z": bz + 1,
                    "block": f"magenta_wall_banner[facing={face}]",
                    "patterns": [["border", "white"], ["flower", "white"]],
                },
            )


def build_plaza_and_colonnade(mcp: OuranixMCP) -> None:
    """Zone 3: Central Star-Fountain Monument, Wayfinding Signs & Pitched 3-Arch North Colonnade Pavilion."""
    rhai(
        mcp,
        """
        // Central Octagonal Luminous Star-Fountain & Slender Arcane Lamp Spire at (0, 96, 0)
        for dx in -4..=4 {
            for dz in -4..=4 {
                let sumd = dx.abs() + dz.abs();
                let maxd = if dx.abs() > dz.abs() { dx.abs() } else { dz.abs() };
                if sumd <= 5 && maxd <= 4 {
                    if sumd <= 4 && maxd <= 3 && !(dx == 0 && dz == 0) {
                        set(dx, 95, dz, if dx.abs() + dz.abs() == 2 && (dx == 0 || dz == 0) { "ochre_froglight" } else { "stone_bricks" });
                        set(dx, 96, dz, "water[level=0]");
                        set(dx, 97, dz, "air");
                    } else if sumd == 5 || maxd == 4 {
                        set(dx, 96, dz, "tuff_bricks");
                        if dx != 0 && dz != 0 {
                            set(dx, 97, dz, if sumd == 5 && maxd == 3 { "tuff_bricks" } else { "stone_brick_slab[type=bottom]" });
                        } else {
                            set(dx, 97, dz, "stone_brick_slab[type=bottom]");
                        }
                    }
                }
            }
        }
        // Multi-tier Central Star-Fountain with visible elevated Y=99 water basin cascading safely into Y=96 pool
        set(0, 96, 0, "tuff_bricks");
        set(0, 97, 0, "quartz_pillar");
        set(0, 98, 0, "chiseled_stone_bricks");
        set(0, 99, 0, "smooth_quartz");
        for p in [[-1, 0], [1, 0], [0, -1], [0, 1]] {
            set(p[0], 99, p[1], "water[level=0]");
            set(p[0], 98, p[1], "water[level=0]");
            set(p[0], 97, p[1], "water[level=0]");
        }
        for p in [[-1, -1], [1, -1], [-1, 1], [1, 1]] {
            set(p[0], 99, p[1], "smooth_quartz_slab[type=bottom]");
        }
        set(0, 100, 0, "ochre_froglight");
        set(0, 101, 0, "pearlescent_froglight");
        set(0, 102, 0, "tuff_bricks");
        for p in [[-1, 0], [1, 0], [0, -1], [0, 1]] {
            set(p[0], 102, p[1], "dark_prismarine_slab[type=bottom]");
        }
        set(0, 103, 0, "lantern");

        // Plaza Directional Signposts (supported firmly on full tuff_bricks base blocks)
        set(-9, 97, -10, "tuff_bricks");
        set(10, 97, -10, "tuff_bricks");
        set(-11, 97, 8, "tuff_bricks");

        // Zone 3 North Open 3-Arch Stone Colonnade on Upper Terrace (cx=0, cz=-42, Y=101)
        for bx in -12..=12 {
            for bz in -47..=-37 {
                for by in 102..=116 { set(bx, by, bz, "air"); }
            }
        }
        // Four stone double-pier bays at X=-10, -4, +4, +10 on front Z=-40 and back Z=-44
        for px in [-10, -4, 4, 10] {
            for pz in [-44, -40] {
                set(px, 102, pz, "tuff_bricks");
                for by in 103..=106 { set(px, by, pz, "calcite"); }
                set(px, 107, pz, "chiseled_stone_bricks");
                set(px, 108, pz, "tuff_bricks");
            }
            for pz in -43..=-41 {
                set(px, 108, pz, "tuff_bricks");
            }
        }
        // Three Classic Stone Arches with Curved Voussoirs & Classical Entablature
        for bx in -11..=11 {
            for bz in -45..=-39 {
                let is_face = bz == -44 || bz == -40;
                if is_face {
                    set(bx, 108, bz, "calcite");
                }
                set(bx, 109, bz, if bx.abs() == 11 || bz == -45 || bz == -39 { "tuff_bricks" } else { "stone_bricks" });
                if is_face {
                    if bx == -9 || bx == -3 || bx == 5 {
                        set(bx, 107, bz, "stone_brick_stairs[facing=east,half=top]");
                    } else if bx == -5 || bx == 3 || bx == 9 {
                        set(bx, 107, bz, "stone_brick_stairs[facing=west,half=top]");
                    }
                }
            }
        }
        for ax in [-7, 0, 7] {
            set(ax, 108, -42, "stone_bricks");
            set(ax, 107, -42, "lantern[hanging=true]");
        }
        """,
        label="zone3_plaza_and_colonnade",
    )
    # Pitched copper-teal hip-and-gable roof + central projecting pediment over North 3-Arch Colonnade
    call(
        mcp,
        "ouranix_build_structure",
        {
            "kind": "parametric_roof",
            "cx": 0,
            "cz": -42,
            "y": 110,
            "w": 23,
            "d": 7,
            "h": 4,
            "overhang": 1,
            "footprint": "rect",
            "roof_type": "hip_and_gable",
            "profile": "concave",
            "curvature": 0.28,
            "ridge_ratio": 0.75,
            "ridge_axis": "x",
            "roof": PAL["roof_copper"],
            "trim": PAL["roof_copper_trim"],
            "ridge": PAL["roof_ridge"],
            "gable_wall": PAL["wall_light"],
            "soffit": PAL["floor"],
            "auto_subblocks": True,
        },
    )
    call(
        mcp,
        "ouranix_build_structure",
        {
            "kind": "parametric_roof",
            "cx": 0,
            "cz": -42,
            "y": 110,
            "w": 9,
            "d": 9,
            "h": 4,
            "overhang": 0,
            "footprint": "rect",
            "roof_type": "gable",
            "profile": "concave",
            "curvature": 0.25,
            "ridge_ratio": 1.0,
            "ridge_axis": "z",
            "roof": PAL["roof_copper"],
            "trim": PAL["roof_copper_trim"],
            "ridge": PAL["roof_ridge"],
            "gable_wall": PAL["wall_light"],
            "soffit": PAL["floor"],
            "auto_subblocks": True,
        },
    )
    rhai(
        mcp,
        """
        for pz in [-38, -46] {
            set(0, 111, pz, "ochre_froglight");
        }
        """,
        label="zone3_colonnade_medallion",
    )
    # Readable Plaza Wayfinding Signs
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": -9,
            "y": 98,
            "z": -10,
            "block": "oak_sign[rotation=14]",
            "front_lines": ["<- 爬塔高架桥", "Star Halo Spire", "^ 北阶观景柱廊", "North Colonnade"],
            "glowing": True,
            "text_color": "black",
        },
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": -11,
            "y": 98,
            "z": 8,
            "block": "oak_sign[rotation=4]",
            "front_lines": ["<- 西区成就展馆", "观景露台与小亭", "悬崖天瀑", "West Gallery"],
            "glowing": True,
            "text_color": "black",
        },
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": 10,
            "y": 98,
            "z": -10,
            "block": "oak_sign[rotation=10]",
            "front_lines": ["-> 女仆对战擂台", "Maid Arena", "Red vs Blue", "东侧入场口"],
            "glowing": True,
            "text_color": "black",
        },
    )


def build_maid_arena(mcp: OuranixMCP) -> None:
    """Zone 4: Integrated East Elliptical Maid Battle Arena Colosseum (cx=50, cz=4, Y=95..105)."""
    cx, sand_y, cz = ARENA_CENTER
    spokes = [[round(math.cos(math.radians(k * 22.5)), 6), round(math.sin(math.radians(k * 22.5)), 6)] for k in range(16)]
    spokes_lit = ", ".join(f"[{s[0]}, {s[1]}]" for s in spokes)
    rhai(
        mcp,
        f"""
        let cx = {cx};
        let sand_y = {sand_y};
        let deck_y = {sand_y + 1};
        let cz = {cz};
        let spokes = [{spokes_lit}];

        for dx in -26..=26 {{
            for dz in -30..=30 {{
                let re_outer = ((dx * 1.0) / 23.8) * ((dx * 1.0) / 23.8) + ((dz * 1.0) / 27.8) * ((dz * 1.0) / 27.8);
                if re_outer > 1.08 {{ continue; }}
                let wx = cx + dx;
                let wz = cz + dz;

                let r_sand = ((dx * 1.0) / 14.2) * ((dx * 1.0) / 14.2) + ((dz * 1.0) / 18.2) * ((dz * 1.0) / 18.2);
                let r_curb = ((dx * 1.0) / 15.2) * ((dx * 1.0) / 15.2) + ((dz * 1.0) / 19.2) * ((dz * 1.0) / 19.2);
                let r_t1   = ((dx * 1.0) / 17.2) * ((dx * 1.0) / 17.2) + ((dz * 1.0) / 21.2) * ((dz * 1.0) / 21.2);
                let r_t2   = ((dx * 1.0) / 19.2) * ((dx * 1.0) / 19.2) + ((dz * 1.0) / 23.2) * ((dz * 1.0) / 23.2);
                let r_t3   = ((dx * 1.0) / 21.2) * ((dx * 1.0) / 21.2) + ((dz * 1.0) / 25.2) * ((dz * 1.0) / 25.2);
                let r_wall = ((dx * 1.0) / 21.6) * ((dx * 1.0) / 21.6) + ((dz * 1.0) / 25.6) * ((dz * 1.0) / 25.6);

                let min_perp = 999.0;
                if r_wall > 1.0 {{
                    for sp in spokes {{
                        let along = dx * sp[0] + dz * sp[1];
                        if along > 0.0 {{
                            let p = (dx * (-sp[1]) + dz * sp[0]).abs();
                            if p < min_perp {{ min_perp = p; }}
                        }}
                    }}
                }}
                let is_proj_pilaster = re_outer > 1.0 && re_outer <= 1.07 && min_perp <= 0.72 && !(dx < 0 && dz.abs() <= 4);
                if re_outer > 1.0 && !is_proj_pilaster {{ continue; }}

                for cy in deck_y..=(deck_y + 18) {{ set(wx, cy, wz, "air"); }}

                let in_west_gate = dx < 0 && dz >= -3 && dz <= 1;
                let in_west_jamb = dx < 0 && (dz == -4 || dz == 2) && r_wall > 1.0;

                if r_sand <= 1.0 {{
                    for fy in (sand_y - 3)..=(sand_y - 1) {{ set(wx, fy, wz, if fy == sand_y - 3 {{ "tuff_bricks" }} else {{ "stone_bricks" }}); }}
                    let r_mid = ((dx * 1.0) / 5.5) * ((dx * 1.0) / 5.5) + ((dz * 1.0) / 7.5) * ((dz * 1.0) / 7.5);
                    let r_inner_court = ((dx * 1.0) / 10.8) * ((dx * 1.0) / 10.8) + ((dz * 1.0) / 14.2) * ((dz * 1.0) / 14.2);
                    let fblk = if (r_sand >= 0.84 && r_sand <= 0.92) || (r_mid >= 0.80 && r_mid <= 1.04) || (r_inner_court >= 0.88 && r_inner_court <= 1.02) {{
                        "cut_sandstone"
                    }} else if (dx == 0 || dz == 0 || dx.abs() == dz.abs()) && r_sand <= 0.75 {{
                        "smooth_sandstone"
                    }} else if (dx + dz) % 3 == 0 {{
                        "sand"
                    }} else {{
                        "sandstone"
                    }};
                    set(wx, sand_y, wz, fblk);
                    // Flush central medallion, Red/Blue pads & stained-glass court light inlays keeping Y=95 solid & Y=96..115 100% air
                    if dx * dx + dz * dz <= 4 {{
                        set(wx, sand_y - 1, wz, "ochre_froglight");
                        if dx == 0 && dz == 0 {{
                            set(wx, sand_y, wz, "gold_block");
                        }} else if dx.abs() + dz.abs() == 2 && (dx == 0 || dz == 0) {{
                            set(wx, sand_y, wz, "yellow_stained_glass");
                        }} else {{
                            set(wx, sand_y, wz, "smooth_sandstone");
                        }}
                    }}
                    if (dx - -10).abs() <= 1 && dz.abs() <= 1 {{
                        set(wx, sand_y - 1, wz, "ochre_froglight");
                        set(wx, sand_y, wz, if dx == -10 && dz == 0 {{ "red_terracotta" }} else {{ "white_stained_glass" }});
                    }}
                    if (dx - 10).abs() <= 1 && dz.abs() <= 1 {{
                        set(wx, sand_y - 1, wz, "sea_lantern");
                        set(wx, sand_y, wz, if dx == 10 && dz == 0 {{ "light_blue_terracotta" }} else {{ "white_stained_glass" }});
                    }}
                    let is_court_lamp = (dx == 0 && (dz.abs() == 6 || dz.abs() == 10 || dz.abs() == 15))
                        || (dz == 0 && dx.abs() == 6)
                        || (dx.abs() == 5 && (dz.abs() == 5 || dz.abs() == 10))
                        || (dx.abs() == 10 && (dz.abs() == 5 || dz.abs() == 11))
                        || (dx.abs() == 7 && dz.abs() == 8)
                        || (dx.abs() == 9 && dz.abs() == 9);
                    if is_court_lamp {{
                        set(wx, sand_y - 1, wz, "ochre_froglight");
                        set(wx, sand_y, wz, "yellow_stained_glass");
                    }}
                }} else if in_west_jamb {{
                    // Solid proud portal jambs tying West Entrance pediment arch cleanly into the 2-tier Arena wall
                    for fy in (sand_y - 2)..=(deck_y + 9) {{
                        set(wx, fy, wz, if fy <= deck_y + 1 || fy == deck_y + 5 || fy == deck_y + 9 {{ "tuff_bricks" }} else {{ "calcite" }});
                    }}
                    set(wx, deck_y + 10, wz, "dark_prismarine");
                }} else if in_west_gate {{
                    // Open flush West Entrance Passage (Z=1..5, 5 wide) keeping Y=97..101 100% clear
                    for fy in (sand_y - 3)..=(sand_y - 1) {{ set(wx, fy, wz, "stone_bricks"); }}
                    if r_curb <= 1.0 {{
                        set(wx, sand_y, wz, "smooth_sandstone");
                    }} else if r_t1 <= 1.0 {{
                        set(wx, sand_y, wz, "stone_bricks");
                        set(wx, deck_y, wz, "stone_brick_stairs[facing=west]");
                    }} else {{
                        set(wx, deck_y, wz, "polished_andesite");
                        if r_wall > 1.0 && dz >= -3 && dz <= 1 {{
                            // Connected Triumphal Entrance Lintel above clearance zone (Y=102..106)
                            set(wx, deck_y + 6, wz, "tuff_bricks");
                            set(wx, deck_y + 7, wz, "stone_bricks");
                            set(wx, deck_y + 8, wz, "calcite");
                            set(wx, deck_y + 9, wz, "polished_deepslate");
                            set(wx, deck_y + 10, wz, "dark_prismarine");
                        }}
                    }}
                }} else if r_curb <= 1.0 {{
                    let in_bleacher_aisle = (dx.abs() <= 1 && dz.abs() >= 18) || (dz >= -1 && dz <= 1 && dx >= 14);
                    if in_bleacher_aisle {{
                        for fy in (sand_y - 2)..sand_y {{ set(wx, fy, wz, "tuff_bricks"); }}
                        set(wx, sand_y, wz, "stone_bricks");
                        let aisle_dir = if dx >= 14 {{ "east" }} else if dz > 0 {{ "south" }} else {{ "north" }};
                        set(wx, deck_y, wz, "stone_brick_stairs[facing=" + aisle_dir + "]");
                        set(wx, deck_y + 1, wz, "air");
                    }} else {{
                        for fy in (sand_y - 2)..=deck_y {{ set(wx, fy, wz, "tuff_bricks"); }}
                        let outside_square = !(wx >= 40 && wx <= 60 && wz >= -6 && wz <= 14);
                        let is_curb_lamp = outside_square && ((dx == 0 && dz.abs() >= 17) || (dx.abs() >= 13 && dz == 0) || ((dx.abs() == 10 || dx.abs() == 11) && (dz.abs() == 13 || dz.abs() == 14)));
                        set(wx, deck_y + 1, wz, if is_curb_lamp {{ "lantern" }} else {{ "stone_brick_slab[type=bottom]" }});
                    }}
                }} else if r_t1 <= 1.0 || r_t2 <= 1.0 || r_t3 <= 1.0 {{
                    let ty = if r_t1 <= 1.0 {{ deck_y + 1 }} else if r_t2 <= 1.0 {{ deck_y + 2 }} else {{ deck_y + 3 }};
                    for fy in sand_y..ty {{ set(wx, fy, wz, if fy == sand_y {{ "tuff_bricks" }} else {{ "stone_bricks" }}); }}
                    let inw = if (dx * 1.25).abs() >= dz.abs() {{ if dx > 0 {{ "east" }} else {{ "west" }} }} else {{ if dz > 0 {{ "south" }} else {{ "north" }} }};
                    let in_bleacher_aisle = (dx.abs() <= 1 && dz.abs() >= 18) || (dz >= -1 && dz <= 1 && dx >= 14);
                    set(wx, ty, wz, if in_bleacher_aisle {{ "stone_brick_stairs[facing=" + inw + "]" }} else if dz >= -5 && dz <= 3 && dx < 0 {{ "stone_bricks" }} else {{ "smooth_sandstone_stairs[facing=" + inw + "]" }});
                }} else if r_wall <= 1.0 {{
                    // Inner spectator rim walk at Y=99 (deck_y + 3)
                    for fy in sand_y..=(deck_y + 3) {{ set(wx, fy, wz, "stone_bricks"); }}
                    let in_bleacher_aisle = (dx.abs() <= 1 && dz.abs() >= 18) || (dz >= -1 && dz <= 1 && dx >= 14);
                    let near_east_climb = dx >= 19 && dz >= -2 && dz <= 3;
                    if !in_bleacher_aisle && !near_east_climb {{
                        set(wx, deck_y + 4, wz, "dark_oak_fence");
                    }}
                }} else {{
                    // 2-Tier Elliptical Colosseum Wall (Y=96..106): lower arcade, stone belt (101) walkable gallery floor, upper loggia (re_outer<=0.95 open walkway)
                    for fy in sand_y..=(deck_y + 1) {{ set(wx, fy, wz, "tuff_bricks"); }}
                    if min_perp <= 1.15 {{
                        for wy in (deck_y + 2)..=(deck_y + 8) {{
                            if (wy == deck_y + 6 || wy == deck_y + 7) && re_outer <= 0.95 {{ continue; }}
                            set(wx, wy, wz, if wy == deck_y + 5 {{ "tuff_bricks" }} else if re_outer >= 0.94 {{ "calcite" }} else {{ "stone_bricks" }});
                        }}
                        if re_outer >= 0.91 && re_outer <= 1.01 && min_perp <= 0.65 {{
                            set(wx, deck_y + 11, wz, "lantern");
                        }}
                    }} else {{
                        // Lower open arched colonnade (Y=98..100)
                        if min_perp < 2.2 {{
                            for wy in (deck_y + 2)..=(deck_y + 4) {{ set(wx, wy, wz, "stone_bricks"); }}
                        }} else {{
                            set(wx, deck_y + 4, wz, "stone_bricks");
                        }}
                        // Continuous horizontal stone belt cornice & upper gallery floor at Y=101
                        set(wx, deck_y + 5, wz, "tuff_bricks");
                        // Upper open loggia gallery (Y=102..103): keep inner walkway re_outer <= 0.95 open, outer pillars/lanterns on re_outer > 0.95
                        if re_outer > 0.95 {{
                            if min_perp < 2.4 {{
                                for wy in (deck_y + 6)..=(deck_y + 7) {{ set(wx, wy, wz, "stone_bricks"); }}
                            }} else if min_perp >= 2.7 {{
                                set(wx, deck_y + 7, wz, "lantern[hanging=true]");
                            }}
                        }}
                        set(wx, deck_y + 8, wz, if re_outer >= 0.94 {{ "calcite" }} else {{ "stone_bricks" }});
                    }}
                    set(wx, deck_y + 9, wz, if min_perp <= 0.65 && re_outer >= 0.91 {{ "tuff_bricks" }} else {{ "polished_deepslate" }});
                    set(wx, deck_y + 10, wz, if min_perp <= 0.65 && re_outer >= 0.91 {{ "tuff_bricks" }} else {{ "dark_prismarine" }});
                }}
            }}
        }}
        // West Triumphal Entrance Pediment above portal clearance (X=25..28, Z=-1..7, Y=105..110)
        for wx in 25..=28 {{
            for wz in -1..=7 {{
                set(wx, 105, wz, "tuff_bricks");
                if wz >= 0 && wz <= 6 {{
                    set(wx, 106, wz, if wx == 25 || wx == 28 {{ "calcite" }} else {{ "stone_bricks" }});
                }}
                if wz >= 1 && wz <= 5 {{
                    set(wx, 107, wz, "calcite");
                }}
                if wz >= 2 && wz <= 4 {{
                    set(wx, 108, wz, "calcite");
                }}
                set(wx, 109, 3, "weathered_cut_copper");
            }}
            set(wx, 106, -1, "dark_prismarine_stairs[facing=south]");
            set(wx, 106, 7, "dark_prismarine_stairs[facing=north]");
            set(wx, 107, 0, "dark_prismarine_stairs[facing=south]");
            set(wx, 107, 6, "dark_prismarine_stairs[facing=north]");
            set(wx, 108, 1, "dark_prismarine_stairs[facing=south]");
            set(wx, 108, 5, "dark_prismarine_stairs[facing=north]");
            set(wx, 109, 2, "dark_prismarine_stairs[facing=south]");
            set(wx, 109, 4, "dark_prismarine_stairs[facing=north]");
            set(wx, 110, 3, "dark_prismarine_slab[type=bottom]");
        }}
        set(25, 107, 3, "ochre_froglight");
        set(25, 108, 3, "ochre_froglight");

        // North & South Royal Judge Viewing Pavilions on outer rim (X=46..54, Z=-24..-20 & Z=28..32, clear of combat airspace)
        for jz in [-22, 30] {{
            for wx in 46..=54 {{
                for wz in (jz - 2)..=(jz + 2) {{
                    set(wx, 105, wz, "tuff_bricks");
                    let is_corner = (wx == 46 || wx == 54) && (wz == jz - 2 || wz == jz + 2);
                    if is_corner {{
                        for fy in 99..=104 {{ set(wx, fy, wz, "tuff_bricks"); }}
                        if wz == jz - 2 && jz < 0 || wz == jz + 2 && jz > 0 {{
                            for fy in 96..=98 {{ set(wx, fy, wz, "tuff_bricks"); }}
                        }}
                        for wy in 106..=108 {{ set(wx, wy, wz, "calcite"); }}
                        set(wx, 109, wz, "chiseled_stone_bricks");
                    }} else if wx == 46 || wx == 54 || wz == jz - 2 || wz == jz + 2 {{
                        set(wx, 106, wz, "dark_oak_fence");
                    }}
                    set(wx, 110, wz, "stone_bricks");
                }}
            }}
            set(50, 109, jz, "lantern[hanging=true]");
            // Grounded ladder anchored solidly against inner X=46 corner pier climbing up to Judge Pavilion deck (Y=106)
            let jz_pier = if jz < 0 {{ jz + 2 }} else {{ jz - 2 }};
            set(47, 105, jz_pier, "air");
            set(47, 106, jz_pier, "air");
            set(47, 107, jz_pier, "air");
            for ly in 100..=105 {{
                set(47, ly, jz_pier, "ladder[facing=east]");
            }}
            let face_in = if jz < 0 {{ "south" }} else {{ "north" }};
            let z_front = if jz < 0 {{ jz + 1 }} else {{ jz - 1 }};
            let z_back = if jz < 0 {{ jz - 1 }} else {{ jz + 1 }};
            let carpet_blk = if jz < 0 {{ "red_carpet" }} else {{ "light_blue_carpet" }};
            let banner_blk = if jz < 0 {{ "red_wall_banner[facing=west]" }} else {{ "light_blue_wall_banner[facing=west]" }};
            for cx_j in 49..=52 {{
                set(cx_j, 106, jz, carpet_blk);
            }}
            for cx_chair in 49..=51 {{
                set(cx_chair, 106, z_back, "spruce_stairs[facing=" + face_in + "]");
            }}
            set(50, 106, z_front, "lectern[facing=" + face_in + "]");
            set(52, 106, z_front, "tuff_bricks");
            set(52, 107, z_front, "bell[attachment=floor,facing=" + face_in + "]");
            set(53, 107, jz_pier, banner_blk);
        }}

        // Continuous East 0-jump Staircase climbing from Arena East bleacher/rim walk (71,99,4) onto 2nd-tier Gallery (72,102,0)
        for cy in 100..=104 {{ set(71, cy, 4, "air"); }}
        set(71, 99, 3, "stone_bricks");
        set(71, 100, 3, "stone_brick_stairs[facing=north]");
        for cy in 101..=104 {{ set(71, cy, 3, "air"); }}
        for fy in 99..=100 {{ set(71, fy, 2, "stone_bricks"); }}
        set(71, 101, 2, "stone_brick_stairs[facing=north]");
        for cy in 102..=104 {{ set(71, cy, 2, "air"); }}
        for fy in 99..=101 {{
            set(71, fy, 1, "stone_bricks");
            set(72, fy, 1, "stone_bricks");
        }}
        for cy in 102..=104 {{
            set(71, cy, 1, "air");
            set(72, cy, 1, "air");
        }}
        for fy in 99..=101 {{
            set(72, fy, 0, "stone_bricks");
            set(72, fy, -1, "stone_bricks");
        }}
        for cy in 102..=104 {{
            set(72, cy, 0, "air");
            set(72, cy, -1, "air");
        }}

        // Red & Blue Maid Registration Pillars flanking West Entrance outside wall (X=25, Z=-2 and Z=+8)
        for p in [[25, -2, "red_terracotta"], [25, 8, "light_blue_terracotta"]] {{
            let px = p[0];
            let pz = p[1];
            let cblk = p[2];
            set(px, 97, pz, "tuff_bricks");
            set(px, 98, pz, "stone_bricks");
            set(px, 99, pz, cblk);
            set(px, 100, pz, "tuff_bricks");
            set(px, 101, pz, "lantern");
        }}
        set(24, 97, -1, "lectern[facing=west]");
        set(24, 97, 7, "lectern[facing=west]");
        // Solid stone corbel arms at (25..26, 102, 0/6) supporting West Entrance lanterns above clearance zone
        for pz in [0, 6] {{
            set(25, 102, pz, "tuff_bricks");
            set(26, 102, pz, "tuff_bricks");
            set(25, 101, pz, "lantern[hanging=true]");
        }}
        set(25, 97, -3, "potted_poppy");
        set(25, 97, 9, "potted_cornflower");
        """,
        label="zone4_maid_arena",
    )
    # Red & Blue Registration Banners + Readable Maid Arena Signs + Exterior Pier Banners (S-05)
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": 24,
            "y": 98,
            "z": -2,
            "block": "oak_wall_sign[facing=west]",
            "front_lines": ["== 女仆擂台 ==", "红队报名区", "Maid Arena", "Red Team"],
            "glowing": True,
            "text_color": "black",
        },
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": 24,
            "y": 98,
            "z": 8,
            "block": "oak_wall_sign[facing=west]",
            "front_lines": ["== 女仆擂台 ==", "蓝队报名区", "Maid Arena", "Blue Team"],
            "glowing": True,
            "text_color": "black",
        },
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": 24,
            "y": 100,
            "z": -2,
            "block": "red_wall_banner[facing=west]",
            "patterns": [["border", "white"], ["cross", "yellow"], ["flower", "white"]],
        },
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": 24,
            "y": 100,
            "z": 8,
            "block": "light_blue_wall_banner[facing=west]",
            "patterns": [["border", "white"], ["cross", "blue"], ["flower", "white"]],
        },
    )
    for jz in (-22, 30):
        call(
            mcp,
            "ouranix_build_structure",
            {
                "kind": "parametric_roof",
                "cx": 50,
                "cz": jz,
                "y": 111,
                "w": 9,
                "d": 5,
                "h": 3,
                "overhang": 1,
                "footprint": "rect",
                "roof_type": "gable",
                "profile": "concave",
                "curvature": 0.25,
                "ridge_ratio": 1.0,
                "ridge_axis": "x",
                "roof": PAL["roof_copper"],
                "trim": PAL["roof_copper_trim"],
                "ridge": PAL["roof_ridge"],
                "gable_wall": PAL["wall_light"],
                "soffit": PAL["floor"],
                "auto_subblocks": True,
            },
        )
    for bdeg in (0, 45, 90, 135, 225, 270, 315):
        rad = math.radians(bdeg)
        bx = round(50 + 24.0 * math.cos(rad))
        bz = round(4 + 28.0 * math.sin(rad))
        face = "east" if abs(bx - 50) >= abs(bz - 4) and bx > 50 else ("west" if abs(bx - 50) >= abs(bz - 4) else ("south" if bz > 4 else "north"))
        call(
            mcp,
            "ouranix_set_block_entity",
            {
                "x": bx,
                "y": 101,
                "z": bz,
                "block": f"red_wall_banner[facing={face}]",
                "patterns": [["border", "white"], ["flower", "white"]],
            },
        )


def build_west_gallery_and_gazebo(mcp: OuranixMCP) -> None:
    """Zone 7: Stepped 2-Tier 3-Arch Achievement Gallery (X[-67..-39], Z[-12..+8], Y=98), Courtyard & Classical Gazebo."""
    rhai(
        mcp,
        """
        // 1. Upper Sunlit Gallery Forecourt (X=-68..-34, Z=8..17, Y=98) & SW Gazebo footprint (keeping West Stream Z=24..34 intact)
        for wx in -68..=-34 {
            for wz in -13..=17 {
                for cy in 97..=116 { set(wx, cy, wz, "air"); }
            }
        }
        for wx in -68..=-58 {
            for wz in 18..=27 {
                for cy in 97..=112 { set(wx, cy, wz, "air"); }
            }
        }
        // Raised Y=98 plinth under Gallery + Forecourt (Z=-12..17, X=-68..-36)
        for wx in -68..=-36 {
            for wz in -12..=17 {
                set(wx, 97, wz, "tuff_bricks");
                let mat = if wx == -68 || wx == -36 || wz == 17 { "tuff_bricks" } else if (wx + wz) % 2 == 0 { "polished_andesite" } else { "stone_bricks" };
                set(wx, 98, wz, mat);
            }
        }
        // Forecourt Steps: East flight down at X=-35,-34 (Z=4..12) to Y=96 West Alley, South flight at Z=18 (X=-56..-40) to Lower Terrace Y=96
        for wz in 4..=12 {
            set(-35, 97, wz, "stone_bricks");
            set(-35, 98, wz, "stone_brick_stairs[facing=west]");
            set(-34, 97, wz, "stone_brick_stairs[facing=west]");
        }
        for wx in -56..=-40 {
            if wx == -56 || wx == -40 {
                set(wx, 98, 17, "tuff_bricks");
                set(wx, 99, 17, "lantern");
            } else {
                set(wx, 97, 17, "stone_bricks");
                set(wx, 98, 17, "stone_brick_stairs[facing=north]");
                set(wx, 97, 18, "stone_brick_stairs[facing=north]");
            }
        }
        // Forecourt classical pier-and-fence retaining balustrade along Z=17 (leaving Gazebo North stairs open)
        for wx in -68..=-36 {
            if (wx < -56 || wx > -40) && !(wx >= -64 && wx <= -62) {
                if wx % 4 == 0 {
                    set(wx, 99, 17, "tuff_bricks");
                    if wx % 8 == 0 { set(wx, 100, 17, "lantern"); } else { set(wx, 100, 17, "dark_prismarine_slab[type=bottom]"); }
                } else {
                    set(wx, 99, 17, "dark_oak_fence");
                }
            }
        }
        // Central Forecourt Raised Planter & Flanking Courtyard Benches (Z=12..14)
        for px in -54..=-52 {
            for pz in 13..=14 {
                set(px, 99, pz, if px == -53 && pz == 13 { "moss_block" } else { "tuff_bricks" });
            }
        }
        set(-53, 100, 13, "flowering_azalea_leaves[persistent=true]");
        set(-52, 100, 13, "potted_cherry_sapling");
        set(-54, 100, 14, "potted_poppy");
        for sx in [-57, -56, -49, -48] {
            set(sx, 99, 13, "spruce_stairs[facing=north]");
        }
        for bz in [12, 14] {
            set(-66, 99, bz, "spruce_stairs[facing=east]");
            set(-38, 99, bz, "spruce_stairs[facing=west]");
        }

        // 2. Stepped 2-Tier 3-Arch Achievement Gallery Hall (Tier 1 Arcade Z=-12..+8 Y=98..105; Tier 2 Clerestory Z=-12..+4 Y=106..110)
        // First build Tier 1 Lower Arcade & Projecting Front Piers (Z=9)
        for wx in -67..=-39 {
            for wz in -12..=8 {
                let is_perimeter = wx == -67 || wx == -39 || wz == -12 || wz == 8;
                let is_exhib_back = wz == -4 && wx >= -66 && wx <= -40;
                let in_bay1 = wx >= -65 && wx <= -59;
                let in_bay2 = wx >= -56 && wx <= -50;
                let in_bay3 = wx >= -47 && wx <= -41;
                let in_arch = in_bay1 || in_bay2 || in_bay3;
                let in_alcove_div = (wx == -58 || wx == -57 || wx == -49 || wx == -48) && wz >= -4 && wz <= 7;

                if in_alcove_div {
                    for wy in 99..=105 { set(wx, wy, wz, if wy == 105 { "stone_bricks" } else { "calcite" }); }
                }
                if is_exhib_back {
                    for wy in 99..=105 { set(wx, wy, wz, if wy <= 100 { "tuff_bricks" } else { "calcite" }); }
                }

                for wy in 99..=105 {
                    if wz == 8 && in_arch {
                        let edge_d = if in_bay1 { (wx + 62).abs() } else if in_bay2 { (wx + 53).abs() } else { (wx + 44).abs() };
                        let clear_h = 104 - (if edge_d >= 3 { 1 } else { 0 });
                        if wy <= clear_h { continue; }
                    }
                    if is_perimeter || wy == 105 {
                        let is_col_sn = (wz == 8 || wz == -12) && (wx == -67 || wx == -58 || wx == -57 || wx == -49 || wx == -48 || wx == -39);
                        let is_col_we = (wx == -67 || wx == -39) && (wz == -12 || wz == -2 || wz == 8);
                        let is_side_win = (wx == -67 || wx == -39) && ((wz >= -9 && wz <= -5) || (wz >= 1 && wz <= 5)) && (wy >= 101 && wy <= 103);
                        let is_back_win = wz == -12 && in_arch && (wy >= 101 && wy <= 103);
                        if wy <= 100 && is_perimeter {
                            set(wx, wy, wz, "tuff_bricks");
                        } else if (is_col_sn || is_col_we) && wy <= 105 {
                            set(wx, wy, wz, if wy == 105 { "chiseled_stone_bricks" } else { "dark_oak_log" });
                        } else if wy == 105 && is_perimeter {
                            set(wx, wy, wz, if wx == -67 || wx == -39 { "stripped_spruce_log[axis=z]" } else { "tuff_bricks" });
                        } else if wy == 105 {
                            // Roof deck slab over lower arcade (including Z=5..8 terrace deck!)
                            set(wx, 105, wz, "stone_bricks");
                        } else if is_side_win || is_back_win {
                            set(wx, wy, wz, "brown_stained_glass");
                        } else if is_perimeter {
                            set(wx, wy, wz, if (wx + wy) % 4 == 0 { "smooth_sandstone" } else { "calcite" });
                        }
                    }
                    if wy >= 101 && wy <= 103 {
                        if (wx == -66 || wx == -40) && ((wz >= -9 && wz <= -5) || (wz >= 1 && wz <= 5)) {
                            set(wx, wy, wz, "ochre_froglight");
                        }
                        if wz == -11 && in_arch {
                            set(wx, wy, wz, "ochre_froglight");
                        }
                    }
                }
            }
        }
        // Projecting Front Arcade Columns (Z=9), Curved Arch Haunches (Z=8), Side/North Exterior Buttresses
        for px in [-67, -58, -57, -49, -48, -39] {
            set(px, 99, 9, "tuff_bricks");
            set(px, 100, 9, "tuff_bricks");
            for wy in 101..=104 { set(px, wy, 9, "calcite"); }
            set(px, 105, 9, "chiseled_stone_bricks");
        }
        for ax in [-65, -56, -47] {
            set(ax, 104, 8, "stone_brick_stairs[facing=east,half=top]");
        }
        for ax in [-59, -50, -41] {
            set(ax, 104, 8, "stone_brick_stairs[facing=west,half=top]");
        }
        // Side/Back Projecting Buttresses, Continuous Belt Course (Y=105) & Exterior Side Window Sills/Shutters
        for px in [-67, -58, -49, -39] {
            for wy in 99..=106 { set(px, wy, -13, "tuff_bricks"); }
            set(px, 107, -13, "stone_brick_stairs[facing=south]");
        }
        for wz in -12..=8 {
            set(-68, 105, wz, "tuff_bricks");
            set(-38, 105, wz, "tuff_bricks");
            if wz >= -11 && wz <= 7 && (wz == -8 || wz == -2 || wz == 3) {
                set(-68, 110, wz, "chiseled_stone_bricks");
                set(-38, 110, wz, "chiseled_stone_bricks");
            }
        }
        for pz in [-12, -8, -4, 0, 4, 8] {
            for wy in 99..=109 {
                let pmat = if wy == 105 || wy == 109 { "chiseled_stone_bricks" } else if pz == -12 || pz == -4 || pz == 4 { "tuff_bricks" } else { "quartz_pillar" };
                set(-68, wy, pz, pmat);
                set(-38, wy, pz, pmat);
            }
            if pz == -12 || pz == -4 || pz == 4 || pz == 8 {
                set(-69, 105, pz, "smooth_quartz_stairs[facing=east,half=top]");
                set(-69, 110, pz, "smooth_quartz_stairs[facing=east,half=top]");
                set(-37, 105, pz, "smooth_quartz_stairs[facing=west,half=top]");
                set(-37, 110, pz, "smooth_quartz_stairs[facing=west,half=top]");
            }
        }
        for sx in [-68, -38] {
            let fdir = if sx < -50 { "west" } else { "east" };
            for sz in [-9, -8, -7, -6, -5, 1, 2, 3, 4, 5] {
                set(sx, 100, sz, "smooth_quartz_stairs[facing=" + fdir + ",half=top]");
                set(sx, 104, sz, "smooth_quartz_slab[type=top]");
            }
            set(sx, 101, 2, "potted_cornflower");
            set(sx, 101, 4, "potted_poppy");
            set(sx, 101, -7, "potted_allium");
            for wy in 101..=103 {
                set(sx, wy, 0, "spruce_trapdoor[facing=north,open=true]");
                set(sx, wy, 6, "spruce_trapdoor[facing=south,open=true]");
                set(sx, wy, -10, "spruce_trapdoor[facing=north,open=true]");
            }
        }
        // Lower Arcade Roof Terrace Planter Ledge & Trailing Cliff Vines (Z=5..8, Y=106)
        for wx in -67..=-39 {
            if wx % 9 == 0 {
                set(wx, 106, 8, "tuff_bricks");
                set(wx, 107, 8, "lantern");
            } else if wx != -67 && wx != -39 {
                set(wx, 106, 8, "stone_brick_wall");
            }
            if wx >= -66 && wx <= -40 {
                set(wx, 106, 6, if wx % 3 == 0 { "flowering_azalea_leaves[persistent=true]" } else { "moss_block" });
                if wx % 4 == 0 { set(wx, 106, 7, "azalea_leaves[persistent=true]"); }
            }
        }
        for vx in [-64, -60, -55, -51, -46, -42] {
            for vy in 103..=105 { set(vx, vy, 9, "vine[north=true]"); }
        }

        // Tier 2 Stepped-Back Clerestory (X=-67..-39, Z=-12..+4, Y=106..110)
        for wx in -67..=-39 {
            for wz in -12..=4 {
                let is_rim = wx == -67 || wx == -39 || wz == -12 || wz == 4;
                if !is_rim { continue; }
                let is_win_sn = (wz == 4 || wz == -12) && ((wx >= -63 && wx <= -61) || (wx >= -54 && wx <= -52) || (wx >= -45 && wx <= -43));
                let is_win_we = (wx == -67 || wx == -39) && (wz >= -7 && wz <= -1);
                for wy in 106..=110 {
                    if wy == 110 {
                        set(wx, wy, wz, if wx == -67 || wx == -39 { "stripped_spruce_log[axis=z]" } else { "stripped_spruce_log[axis=x]" });
                    } else if (wx == -67 || wx == -58 || wx == -48 || wx == -39) && (wz == 4 || wz == -12) {
                        set(wx, wy, wz, "dark_oak_log");
                    } else if (is_win_sn || is_win_we) && wy >= 107 && wy <= 109 {
                        set(wx, wy, wz, "brown_stained_glass");
                    } else {
                        set(wx, wy, wz, if (wx + wy) % 3 == 0 { "smooth_sandstone" } else { "calcite" });
                    }
                }
            }
        }
        // Clerestory South Pier Lantern Accents at Z=5 (keeping Floor 2 clerestory windows open for panoramic views)
        for px in [-67, -58, -48, -39] {
            set(px, 107, 5, "tuff_bricks");
            set(px, 108, 5, "lantern");
        }

        // Hang Warm Lanterns in Gallery Arches + Three Exhibition Displays & Courtyard Benches
        for ax in [-62, -53, -44] {
            set(ax, 104, 8, "lantern[hanging=true]");
            set(ax, 104, 5, "lantern[hanging=true]");
            set(ax - 2, 99, 9, "flowering_azalea_leaves[persistent=true]");
            set(ax + 2, 99, 9, "flowering_azalea_leaves[persistent=true]");
        }
        // West Alcove: Champion Trophy + Spruce Bench
        set(-62, 99, 0, "tuff_bricks");
        set(-62, 100, 0, "ochre_froglight");
        set(-62, 101, 0, "gold_block");
        set(-60, 99, 0, "tuff_bricks");
        set(-60, 100, 0, "lantern");
        set(-62, 99, 4, "spruce_stairs[facing=north]");
        // Center Alcove: Tower Crystal Pedestal + Artwork Wall Light & Bench
        set(-53, 99, 0, "tuff_bricks");
        set(-53, 100, 0, "ochre_froglight");
        set(-53, 101, 0, "amethyst_block");
        set(-53, 102, 0, "sea_lantern");
        set(-53, 103, 0, "amethyst_cluster[facing=up]");
        set(-53, 99, 4, "spruce_stairs[facing=north]");
        // East Alcove: Player Showcase Lectern & Illuminated Niche
        set(-44, 99, 0, "tuff_bricks");
        set(-44, 100, 0, "ochre_froglight");
        set(-44, 101, 0, "smooth_quartz");
        set(-44, 99, 2, "lectern[facing=south]");

        // Back Hall doorways through Z=-4 (clear of center paintings/banners) & North Orchard Portal (Z=-12)
        for wx in [-65, -64, -42, -41] {
            for wy in 99..=101 { set(wx, wy, -4, "air"); }
            set(wx, 102, -4, "tuff_bricks");
        }
        // Classical Gallery Wainscoting, Ceiling Beams & Back Hall Benches (keeping paintings at -59,-53,-47,-44 untouched)
        for rx in [-66, -60, -56, -50, -46, -40] {
            for wy in 99..=104 { set(rx, wy, -3, "quartz_pillar"); }
        }
        for wx in -63..=-43 {
            if wx != -58 && wx != -57 && wx != -49 && wx != -48 && wx != -60 && wx != -56 && wx != -50 && wx != -46 {
                set(wx, 99, -3, "smooth_quartz_stairs[facing=north]");
            }
        }
        for cz_beam in [-2, 2, 6] {
            for wx in -66..=-40 {
                if wx != -58 && wx != -57 && wx != -49 && wx != -48 {
                    set(wx, 104, cz_beam, "smooth_quartz");
                }
            }
        }
        for bx in [-62, -61, -45, -44] {
            set(bx, 99, -8, "spruce_stairs[facing=north]");
            set(bx, 99, -10, "bookshelf");
        }
        set(-63, 99, -10, "tuff_bricks");
        set(-63, 100, -10, "lantern");
        set(-43, 99, -10, "tuff_bricks");
        set(-43, 100, -10, "lantern");
        set(-56, 99, -10, "lectern[facing=south]");
        set(-50, 99, -10, "lectern[facing=south]");
        for wx in -54..=-52 {
            let portal_h = if wx == -53 { 103 } else { 102 };
            for wy in 99..=portal_h {
                set(wx, wy, -12, "air");
                set(wx, wy, -11, "air");
            }
            set(wx, 97, -13, "stone_bricks");
            set(wx, 98, -13, "stone_brick_stairs[facing=south]");
            set(wx, 97, -14, "stone_brick_stairs[facing=south]");
            set(wx, 98, -14, "air");
        }
        for px in [-55, -51] {
            set(px, 97, -13, "tuff_bricks");
            set(px, 98, -13, "tuff_bricks");
            set(px, 99, -13, "lantern");
        }
        for ax in [-62, -53, -44] {
            set(ax, 104, -8, "lantern[hanging=true]");
        }

        // 2-wide 0-jump staircase from Back Hall (Y=99) up to West Gallery Floor 2 (Y=106), strictly clear of Floor 1 paintings (Z>=-3)
        for k in 0..=6 {
            let sx = -60 + k;
            let sy = 99 + k;
            for sz in [-6, -5] {
                for fy in 99..sy { set(sx, fy, sz, "smooth_quartz"); }
                set(sx, sy, sz, "smooth_quartz_stairs[facing=east]");
                for cy in (sy + 1)..=108 { set(sx, cy, sz, "air"); }
            }
        }
        for sx in -61..=-54 {
            set(sx, 106, -7, "stone_brick_wall");
        }
        for sz in [-6, -5] {
            set(-61, 106, sz, "stone_brick_wall");
            set(-53, 105, sz, "stone_bricks");
            for cy in 106..=109 { set(-53, cy, sz, "air"); }
        }
        // Furnish Floor 2 Sky Archive & Starlight Gallery (X=-66..-40, Z=-11..+3, Y=106..109)
        for wx in -64..=-42 {
            for wz in [-3, -2, -1, 0, 1] {
                if get(wx, 105, wz) != "air" && get(wx, 106, wz) == "air" {
                    set(wx, 106, wz, if wz == -1 { "red_carpet" } else { "purple_carpet" });
                }
            }
        }
        for bx in [-65, -60, -59, -58, -57, -56, -55, -51, -50, -49, -48, -47, -46, -41] {
            set(bx, 106, -11, "bookshelf");
            set(bx, 107, -11, "bookshelf");
            if bx == -58 || bx == -48 {
                set(bx, 108, -11, "lantern");
            }
        }
        set(-62, 106, 0, "quartz_pillar"); set(-62, 107, 0, "gold_block"); set(-62, 108, 0, "lantern");
        set(-53, 106, 0, "quartz_pillar"); set(-53, 107, 0, "amethyst_block"); set(-53, 108, 0, "end_rod[facing=up]");
        set(-44, 106, 0, "quartz_pillar"); set(-44, 107, 0, "pearlescent_froglight"); set(-44, 108, 0, "lantern");
        set(-62, 106, 2, "lectern[facing=north]");
        set(-53, 106, 2, "lectern[facing=north]");
        set(-44, 106, 2, "lectern[facing=north]");
        for bx in [-59, -57, -49, -47] {
            set(bx, 106, -9, "spruce_stairs[facing=south]");
        }
        for lx in [-62, -53, -44] {
            for lz in [-9, -2, 2] {
                if get(lx, 110, lz) != "air" && get(lx, 109, lz) == "air" {
                    set(lx, 109, lz, "lantern[hanging=true]");
                }
            }
        }

        // 3. Classical Stone-Column SW Cliffside Viewing Gazebo (cx=-63, cz=22, 9x9, Floor Y=96, opening West/East/North)
        for wx in -67..=-59 {
            for wz in 18..=26 {
                let is_rim = wx == -67 || wx == -59 || wz == 18 || wz == 26;
                set(wx, 96, wz, if is_rim { "tuff_bricks" } else { "polished_andesite" });
                let is_corner = (wx == -67 || wx == -59) && (wz == 18 || wz == 26);
                if is_corner {
                    set(wx, 97, wz, "tuff_bricks");
                    for wy in 98..=100 { set(wx, wy, wz, "calcite"); }
                    set(wx, 101, wz, "chiseled_stone_bricks");
                    set(wx, 102, wz, "tuff_bricks");
                } else if is_rim && !(wx == -59 && wz >= 20 && wz <= 24) && !(wx == -67 && wz >= 21 && wz <= 23) && !(wz == 18 && wx >= -65 && wx <= -61) {
                    set(wx, 97, wz, "dark_oak_fence");
                }
            }
        }
        // Smooth Gazebo North stairs rising to West Gallery Forecourt (X=-64..-62, Z=17..18)
        for wx in -64..=-62 {
            set(wx, 97, 17, "stone_bricks");
            set(wx, 98, 17, "stone_brick_stairs[facing=north]");
            set(wx, 97, 18, "stone_brick_stairs[facing=north]");
        }
        for wy in 102..=102 {
            for wx in -67..=-59 {
                for wz in 18..=26 {
                    set(wx, wy, wz, if wx == -67 || wx == -59 || wz == 18 || wz == 26 { "tuff_bricks" } else { "spruce_planks" });
                }
            }
        }
        // Curved Gazebo arch haunches under all four open sides
        for p in [[-66, 18, "east"], [-60, 18, "west"], [-66, 26, "east"], [-60, 26, "west"]] {
            set(p[0], 101, p[1], "stone_brick_stairs[facing=" + p[2] + ",half=top]");
        }
        for p in [[-67, 19, "south"], [-67, 25, "north"], [-59, 19, "south"], [-59, 25, "north"]] {
            set(p[0], 101, p[1], "stone_brick_stairs[facing=" + p[2] + ",half=top]");
        }
        // Central Gazebo Table, Seating & Hanging Lanterns
        set(-63, 97, 22, "dark_oak_fence");
        set(-63, 98, 22, "spruce_pressure_plate");
        set(-65, 97, 22, "spruce_stairs[facing=east]");
        set(-63, 97, 24, "spruce_stairs[facing=north]");
        set(-63, 101, 22, "lantern[hanging=true]");
        for lc in [[-66, 19], [-60, 25]] {
            set(lc[0], 101, lc[1], "lantern[hanging=true]");
        }
        """,
        label="zone7_gallery_and_gazebo",
    )
    # Stepped-back Tier 2 Gallery Roof + Central Cross-Gable Pediment + Classical Gazebo Pyramid Roof
    call(
        mcp,
        "ouranix_build_structure",
        {
            "kind": "parametric_roof",
            "cx": -53,
            "cz": -4,
            "y": 111,
            "w": 29,
            "d": 17,
            "h": 5,
            "overhang": 1,
            "footprint": "rect",
            "roof_type": "hip_and_gable",
            "profile": "concave",
            "curvature": 0.28,
            "ridge_ratio": 0.72,
            "ridge_axis": "x",
            "roof": PAL["roof_copper"],
            "trim": PAL["roof_copper_trim"],
            "ridge": PAL["roof_copper_trim"],
            "gable_wall": PAL["wall_light"],
            "soffit": PAL["floor"],
            "auto_subblocks": True,
        },
    )
    call(
        mcp,
        "ouranix_build_structure",
        {
            "kind": "parametric_roof",
            "cx": -53,
            "cz": -1,
            "y": 111,
            "w": 11,
            "d": 15,
            "h": 5,
            "overhang": 1,
            "footprint": "rect",
            "roof_type": "gable",
            "profile": "concave",
            "curvature": 0.28,
            "ridge_ratio": 1.0,
            "ridge_axis": "z",
            "roof": PAL["roof_copper"],
            "trim": PAL["roof_copper_trim"],
            "ridge": PAL["roof_ridge"],
            "gable_wall": PAL["wall_light"],
            "soffit": PAL["floor"],
            "auto_subblocks": True,
        },
    )
    call(
        mcp,
        "ouranix_build_structure",
        {
            "kind": "parametric_roof",
            "cx": -63,
            "cz": 22,
            "y": 103,
            "w": 9,
            "d": 9,
            "h": 4,
            "overhang": 1,
            "footprint": "polygon",
            "sides": 4,
            "roof_type": "pyramid",
            "profile": "concave",
            "curvature": 0.36,
            "roof": PAL["roof_copper"],
            "trim": PAL["roof_copper_trim"],
            "ridge": PAL["roof_copper_trim"],
            "soffit": PAL["floor"],
            "auto_subblocks": True,
        },
    )
    # Gallery Central Pediment Skylight & Open Glowing Gazebo Lantern Cupola Peak
    rhai(
        mcp,
        """
        set(-53, 112, 5, "ochre_froglight");
        set(-53, 112, 6, "ochre_froglight");
        set(-63, 107, 22, "ochre_froglight");
        set(-63, 108, 22, "dark_prismarine");
        set(-63, 109, 22, "gold_block");
        set(-63, 110, 22, "end_rod[facing=up]");
        """,
        label="zone7_gazebo_cupola",
    )
    # Front Pier Crimson Banners + Exhibition Alcove Paintings & Trophy Banner
    for bx in (-67, -57, -48, -39):
        call(
            mcp,
            "ouranix_set_block_entity",
            {
                "x": bx,
                "y": 104,
                "z": 10,
                "block": "red_wall_banner[facing=south]",
                "patterns": [["border", "white"], ["flower", "white"]],
            },
        )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": -62,
            "y": 102,
            "z": -3,
            "block": "red_wall_banner[facing=south]",
            "patterns": [["border", "yellow"], ["flower", "yellow"]],
        },
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": -53,
            "y": 102,
            "z": -3,
            "kind": "painting",
            "facing": "south",
            "variant": "minecraft:sunflowers",
        },
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": -44,
            "y": 102,
            "z": -3,
            "kind": "painting",
            "facing": "south",
            "variant": "minecraft:prairie_ride",
        },
    )


def build_nw_spire_and_halo(mcp: OuranixMCP) -> None:
    """Zone 6: Gothic Cathedral Star-Halo Spire with 8-Arch Belfry, Flying Buttresses & Double Astral Halo."""
    # Clear spire core & high halo airspace fast while preserving Stage A outer island parapet piers (r=16.5)
    call(mcp, "ouranix_fill_box", {"x0": -78, "y0": 109, "z0": -82, "x1": -54, "y1": 176, "z1": -58, "block": "air"})
    call(mcp, "ouranix_fill_box", {"x0": -86, "y0": 145, "z0": -90, "x1": -46, "y1": 176, "z1": -50, "block": "air"})
    rhai(
        mcp,
        """
        let cx = -66;
        let cz = -70;

        // Tier 1: Grand Octagonal Gothic Sanctuary (Y=109..124, r=9.6) with Pointed Archways & Deep Lancets
        for by in 109..=124 {
            for dx in -10..=10 {
                for dz in -10..=10 {
                    let r = ((dx * dx + dz * dz) * 1.0).sqrt();
                    if r <= 9.65 {
                        if by == 109 {
                            set(cx + dx, 109, cz + dz, "polished_andesite");
                        }
                        if r >= 7.7 || by == 124 {
                            let is_corner = dx.abs() >= 6 && dz.abs() >= 6;
                            let is_door = dx.abs() <= 2 && dz >= 6 && by <= 117;
                            let is_window = ((dx.abs() <= 1 && dz.abs() >= 6) || (dz.abs() <= 1 && dx.abs() >= 6)) && !(dx.abs() <= 2 && dz > 0) && by >= 111 && by <= 119;
                            if is_door {
                                let clear_h = if dx.abs() == 0 { 117 } else if dx.abs() == 1 { 116 } else { 115 };
                                if by > clear_h {
                                    set(cx + dx, by, cz + dz, if by == clear_h + 1 { "polished_deepslate" } else { "tuff_bricks" });
                                }
                            } else if is_window && r >= 8.5 {
                                set(cx + dx, by, cz + dz, if (by + dx + dz) % 3 == 0 { "blue_stained_glass" } else if by % 2 == 0 { "cyan_stained_glass" } else { "purple_stained_glass" });
                            } else if is_window {
                                set(cx + dx, by, cz + dz, if by % 3 == 0 { "pearlescent_froglight" } else { "amethyst_block" });
                            } else {
                                let mat = if by == 124 {
                                    if r > 7.8 { "dark_prismarine_slab[type=bottom]" } else { "polished_deepslate" }
                                } else if by == 123 || by <= 110 {
                                    "tuff_bricks"
                                } else if by == 117 {
                                    "chiseled_stone_bricks"
                                } else if is_corner {
                                    "stone_bricks"
                                } else if (dx + dz + by) % 4 == 0 {
                                    "smooth_sandstone"
                                } else {
                                    "calcite"
                                };
                                set(cx + dx, by, cz + dz, mat);
                            }
                        }
                    }
                }
            }
        }
        // Smooth Zero-Jump South Portal Threshold Step (Z=-76, Y=109 stairs facing north into Y=109 Sanctuary floor)
        for bx in -2..=2 {
            set(cx + bx, 109, cz + 10, "stone_brick_stairs[facing=north]");
            for bz in 7..=9 {
                set(cx + bx, 109, cz + bz, "polished_andesite");
            }
        }
        // Projecting 3D Gothic South Portal Archivolt, Gablet Rosette & Twin Hanging Lantern Corbels
        for bx in -2..=2 {
            if bx.abs() == 2 {
                for by in 109..=116 { set(cx + bx, by, cz + 10, "tuff_bricks"); }
                set(cx + bx, 117, cz + 10, "polished_deepslate");
                set(cx + bx, 116, cz + 9, "tuff_bricks");
                set(cx + bx, 115, cz + 9, "soul_lantern[hanging=true]");
            } else {
                set(cx + bx, 118, cz + 10, "polished_deepslate");
            }
            if bx.abs() <= 1 {
                set(cx + bx, 119, cz + 10, if bx == 0 { "pearlescent_froglight" } else { "dark_prismarine_stairs[facing=north]" });
                set(cx + bx, 119, cz + 9, "amethyst_block");
            }
        }
        set(cx - 2, 118, cz + 10, "dark_prismarine_stairs[facing=east]");
        set(cx + 2, 118, cz + 10, "dark_prismarine_stairs[facing=west]");
        set(cx, 120, cz + 10, "dark_prismarine");
        set(cx, 121, cz + 10, "tuff_bricks");
        set(cx, 122, cz + 10, "amethyst_cluster[facing=up]");
        // N/E/W Cardinal Lancet Hoodmolds & Dark-Prismarine Micro-Gablets (Y=110..122)
        for s_off in [-10, 10] {
            for perp in -2..=2 {
                if perp.abs() == 2 {
                    for by in 109..=119 {
                        if s_off < 0 { set(cx + perp, by, cz + s_off, "tuff_bricks"); }
                        set(cx + s_off, by, cz + perp, "tuff_bricks");
                    }
                } else {
                    if s_off < 0 {
                        set(cx + perp, 110, cz + s_off, "tuff_bricks");
                        set(cx + perp, 120, cz + s_off, if perp.abs() == 1 { "dark_prismarine_stairs[facing=south]" } else { "polished_deepslate" });
                        if perp == 0 {
                            set(cx, 121, cz + s_off, "dark_prismarine");
                            set(cx, 122, cz + s_off, "amethyst_cluster[facing=up]");
                        }
                    }
                    set(cx + s_off, 110, cz + perp, "tuff_bricks");
                    set(cx + s_off, 120, cz + perp, if perp.abs() == 1 { "dark_prismarine_stairs[facing=" + (if s_off < 0 { "east" } else { "west" }) + "]" } else { "polished_deepslate" });
                    if perp == 0 {
                        set(cx + s_off, 121, cz, "dark_prismarine");
                        set(cx + s_off, 122, cz, "amethyst_cluster[facing=up]");
                    }
                }
            }
        }

        // 4 Tall Slender Octagonal Corner Pinnacle Spirelets (Y=109..140) with Ribbed Concave Needle Caps
        for p in [[-7, -7], [7, -7], [-7, 7], [7, 7]] {
            let tx = cx + p[0];
            let tz = cz + p[1];
            for by in 109..=127 {
                for dx in -2..=2 {
                    for dz in -2..=2 {
                        let d2 = dx * dx + dz * dz;
                        if d2 <= 5 {
                            if d2 == 0 {
                                set(tx, by, tz, if by == 114 || by == 120 || by == 125 { "pearlescent_froglight" } else { "stone_bricks" });
                            } else if d2 >= 3 || by == 127 {
                                let is_slit = ((dx.abs() == 2 && dz == 0) || (dz.abs() == 2 && dx == 0)) && (by == 114 || by == 120 || by == 125);
                                let tblk = if by <= 110 || by == 116 || by == 122 || by == 127 {
                                    "tuff_bricks"
                                } else if is_slit {
                                    "cyan_stained_glass"
                                } else if (dx + dz + by) % 5 == 0 {
                                    "smooth_quartz"
                                } else {
                                    "calcite"
                                };
                                set(tx + dx, by, tz + dz, tblk);
                            }
                        }
                    }
                }
            }
            for dx in -2..=2 {
                for dz in -2..=2 {
                    if dx.abs() + dz.abs() <= 3 {
                        set(tx + dx, 128, tz + dz, "polished_deepslate");
                    }
                    if dx.abs() + dz.abs() <= 2 {
                        set(tx + dx, 129, tz + dz, "dark_prismarine");
                        set(tx + dx, 130, tz + dz, if (dx + dz).abs() == 2 { "deepslate_tiles" } else { "dark_prismarine" });
                    }
                    if dx.abs() + dz.abs() <= 1 {
                        for wy in 131..=133 {
                            set(tx + dx, wy, tz + dz, if wy == 131 && (dx != 0 || dz != 0) { "smooth_quartz" } else { "dark_prismarine" });
                        }
                    }
                }
            }
            set(tx, 134, tz, "dark_prismarine");
            set(tx, 135, tz, "dark_prismarine");
            set(tx, 136, tz, "weathered_cut_copper");
            set(tx, 137, tz, "polished_deepslate");
            set(tx, 138, tz, "weathered_cut_copper");
            set(tx, 139, tz, "end_rod[facing=up]");
            set(tx, 140, tz, "end_rod[facing=up]");
        }

        // Tier 2: Ribbed Gothic Clerestory Drum (Y=125..139, r=7.0) with Solid Crown Bonding for Tier 3
        for by in 125..=139 {
            for dx in -8..=8 {
                for dz in -8..=8 {
                    let r = ((dx * dx + dz * dz) * 1.0).sqrt();
                    if r <= 7.05 && (r >= 5.1 || by == 125 || by == 138 || (by == 139 && r <= 5.6)) {
                        let on_diag = (dx.abs() - dz.abs()).abs() <= 1 && r >= 5.6;
                        let is_lancet = ((dx.abs() <= 1 && dz.abs() >= 5) || (dz.abs() <= 1 && dx.abs() >= 5)) && by >= 127 && by <= 136;
                        if by == 139 {
                            if r <= 5.6 {
                                set(cx + dx, by, cz + dz, "polished_deepslate");
                            } else if r >= 5.8 {
                                set(cx + dx, by, cz + dz, if dx == 0 || dz == 0 || (dx.abs() == dz.abs()) { "tuff_bricks" } else { "stone_brick_wall" });
                            }
                        } else if by == 138 {
                            set(cx + dx, by, cz + dz, if r >= 6.4 { "dark_prismarine" } else { "polished_deepslate" });
                        } else if by == 125 && r < 5.2 {
                            set(cx + dx, by, cz + dz, "polished_andesite");
                        } else if is_lancet && r >= 5.9 {
                            set(cx + dx, by, cz + dz, if by % 3 == 0 { "blue_stained_glass" } else if by % 2 == 0 { "cyan_stained_glass" } else { "purple_stained_glass" });
                        } else if is_lancet {
                            set(cx + dx, by, cz + dz, if by % 3 == 0 { "pearlescent_froglight" } else { "amethyst_block" });
                        } else if on_diag && r >= 6.35 {
                            set(cx + dx, by, cz + dz, if by % 4 == 0 { "tuff_bricks" } else { "smooth_quartz" });
                        } else {
                            set(cx + dx, by, cz + dz, if by == 125 || by == 137 { "tuff_bricks" } else if (dx + dz + by) % 4 == 0 { "smooth_quartz" } else { "calcite" });
                        }
                    }
                }
            }
        }

        // 8 Grand Sculpted Flying Buttress Arches + 4 Cardinal Outer Buttress Pinnacle Piers (Y=121..137)
        for k in 0..8 {
            let a = (k * 45.0) * 0.0174532925;
            let ca = a.cos();
            let sa = a.sin();
            let is_cardinal = k % 2 == 0;
            if is_cardinal {
                let px = (cx + 9.8 * ca).round().to_int();
                let pz = (cz + 9.8 * sa).round().to_int();
                for py in 121..=129 {
                    set(px, py, pz, if py <= 122 || py == 126 { "tuff_bricks" } else if py == 129 { "polished_deepslate" } else { "smooth_quartz" });
                }
                set(px, 130, pz, "dark_prismarine");
                set(px, 131, pz, "dark_prismarine_slab[type=bottom]");
            }
            for step in 0..=8 {
                let t = step / 8.0;
                let r_b = 9.4 - t * 2.9;
                let curve = 1.0 - (1.0 - t) * (1.0 - t) * 0.72;
                let y_b = (124.5 + curve * 11.8).round().to_int();
                let bx = (cx + r_b * ca).round().to_int();
                let bz = (cz + r_b * sa).round().to_int();
                set(bx, y_b, bz, "smooth_quartz");
                set(bx, y_b - 1, bz, if step == 0 || step == 8 { "tuff_bricks" } else { "stone_bricks" });
            }
        }

        // Tier 3: Crowned 8-Arch Gothic Astral Lantern Belfry (Y=140..152, r=5.2) + 8 Upper Mini-Flyers
        for dx in -5..=5 {
            for dz in -5..=5 {
                let d = ((dx * dx + dz * dz) * 1.0).sqrt();
                if d <= 5.3 {
                    set(cx + dx, 140, cz + dz, if d >= 4.1 { "polished_deepslate" } else { "tuff_bricks" });
                    if d >= 3.4 && (dx.abs() >= 3 || dz.abs() >= 3) {
                        set(cx + dx, 141, cz + dz, "tuff_bricks");
                    }
                    if d >= 3.0 {
                        set(cx + dx, 149, cz + dz, "stone_bricks");
                        set(cx + dx, 150, cz + dz, if d >= 4.2 { "polished_deepslate" } else { "calcite" });
                    }
                    set(cx + dx, 151, cz + dz, "dark_prismarine");
                }
            }
        }
        // 8 Upper Mini-Flying Arches connecting Tier 2 Cornice (r=6.8) smoothly into Tier 3 Belfry Crown (r=4.6)
        for k in 0..8 {
            let a = (k * 45.0) * 0.0174532925;
            let ca = a.cos();
            let sa = a.sin();
            for step in 0..=5 {
                let t = step / 5.0;
                let r_b = 6.8 - t * 2.2;
                let y_b = (139.0 + t * 8.0).round().to_int();
                let bx = (cx + r_b * ca).round().to_int();
                let bz = (cz + r_b * sa).round().to_int();
                set(bx, y_b, bz, if step == 0 || step == 5 { "tuff_bricks" } else { "smooth_quartz" });
            }
        }
        // 8 Sculpted Belfry Piers + Low Arcade Rail + Pointed Crown Gablets
        for p in [[-4, 0], [4, 0], [0, -4], [0, 4], [-3, -3], [3, -3], [-3, 3], [3, 3]] {
            for by in 141..=151 {
                set(cx + p[0], by, cz + p[1], if by <= 142 || by >= 149 { "tuff_bricks" } else { "smooth_quartz" });
            }
            set(cx + p[0], 152, cz + p[1], "weathered_cut_copper");
            set(cx + p[0], 153, cz + p[1], "end_rod[facing=up]");
        }
        for dx in -4..=4 {
            for dz in -4..=4 {
                let d = ((dx * dx + dz * dz) * 1.0).sqrt();
                if d >= 3.6 && d <= 4.6 {
                    if get(cx + dx, 142, cz + dz) == "air" {
                        set(cx + dx, 142, cz + dz, "stone_brick_wall");
                    }
                    if get(cx + dx, 148, cz + dz) == "air" && (dx.abs() >= 2 && dz.abs() >= 2 || dx.abs() <= 1 && dz.abs() <= 1) {
                        set(cx + dx, 148, cz + dz, "stone_bricks");
                    }
                }
            }
        }
        // Central Astral Crystal Column anchored cleanly at Y=141..151 inside Belfry
        for p in [[-1, 0], [1, 0], [0, -1], [0, 1]] {
            set(cx + p[0], 141, cz + p[1], "tuff_bricks");
        }
        for by in 141..=151 {
            let core_blk = if by == 141 || by == 151 {
                "amethyst_block"
            } else if by % 3 == 0 {
                "pearlescent_froglight"
            } else if by % 2 == 0 {
                "cyan_stained_glass"
            } else {
                "purple_stained_glass"
            };
            set(cx, by, cz, core_blk);
        }

        // Tier 4: Soaring Concave Ribbed Cathedral Needle Spire (Y=152..174)
        for by in 152..=174 {
            if by <= 170 {
                let t = (by - 152) * 1.0 / 18.0;
                let ti = 1.0 - t;
                let rad = 4.3 * (ti * ti * 0.65 + ti * 0.35) + 0.45;
                let ri = rad.round().to_int() + 1;
                for dx in -ri..=ri {
                    for dz in -ri..=ri {
                        let d = ((dx * dx + dz * dz) * 1.0).sqrt();
                        if d <= rad {
                            let is_lucarne = (by == 156 || by == 162) && (dx == 0 || dz == 0) && d >= rad - 1.1;
                            let blk = if by == 170 && dx == 0 && dz == 0 {
                                "polished_deepslate"
                            } else if is_lucarne {
                                "pearlescent_froglight"
                            } else if by == 158 || by == 164 {
                                "weathered_cut_copper"
                            } else if (dx == 0 || dz == 0) && d >= rad - 0.9 {
                                "smooth_quartz"
                            } else if (dx + dz + by) % 4 == 0 {
                                "deepslate_tiles"
                            } else {
                                "dark_prismarine"
                            };
                            set(cx + dx, by, cz + dz, blk);
                        }
                    }
                }
            } else {
                let apex = if by == 171 { "ochre_froglight" } else if by == 172 { "gold_block" } else { "end_rod[facing=up]" };
                set(cx, by, cz, apex);
            }
        }

        // Sanctuary Skylight Oculus (Y=124..125, r<=2.35), Suspended Starlight Chandelier, 0-Jump Spiral Stair (Y=110->126) & Belfry Ladder (Y=126->141)
        for dx in -3..=3 {
            for dz in -3..=3 {
                let r = ((dx * dx + dz * dz) * 1.0).sqrt();
                if r <= 2.35 {
                    set(cx + dx, 124, cz + dz, "air");
                    set(cx + dx, 125, cz + dz, "air");
                } else if r <= 3.15 {
                    set(cx + dx, 126, cz + dz, if dx == 0 || dz == 0 { "smooth_quartz" } else { "stone_brick_wall" });
                }
            }
        }
        for cy in 125..=137 {
            set(cx, cy, cz, "end_rod[facing=down]");
        }
        set(cx, 124, cz, "pearlescent_froglight");
        set(cx, 123, cz, "pearlescent_froglight");
        set(cx, 122, cz, "amethyst_block");
        set(cx, 121, cz, "amethyst_cluster[facing=down]");
        for p in [[-1, 0], [1, 0], [0, -1], [0, 1]] {
            set(cx + p[0], 123, cz + p[1], "smooth_quartz_slab[type=top]");
            set(cx + p[0], 122, cz + p[1], "soul_lantern[hanging=true]");
        }

        // Continuous 0-Jump Helical Spiral Staircase hugging Sanctuary inner wall (5.05 <= r <= 7.15, rising 109.5 -> 125.0)
        for dx in -7..=7 {
            for dz in -7..=7 {
                let r = ((dx * dx + dz * dz) * 1.0).sqrt();
                if r < 5.05 || r > 7.15 { continue; }
                if dx.abs() <= 2 && dz >= 4 { continue; }
                let deg = (dz * 1.0).atan2(dx * 1.0) * 57.2957795;
                let tc = if deg > 125.0 { deg - 360.0 } else { deg };
                let u = (52.0 - tc) / 284.0;
                if u < 0.0 || u > 1.0 { continue; }
                let fy = 109.5 + u * 15.5;
                let hh = (fy * 2.0).round().to_int();
                let wb = hh / 2;
                let ih = (hh % 2) == 1;
                let top_clear = if wb >= 121 { 128 } else { wb + 4 };
                for cy in (wb + 1)..=top_clear {
                    set(cx + dx, cy, cz + dz, "air");
                }
                if wb >= 112 {
                    set(cx + dx, wb - 1, cz + dz, "stone_bricks");
                }
                if ih {
                    set(cx + dx, wb, cz + dz, "smooth_quartz");
                    set(cx + dx, wb + 1, cz + dz, "smooth_quartz_slab[type=bottom]");
                } else {
                    set(cx + dx, wb, cz + dz, "smooth_quartz");
                }
            }
        }
        // Clear stepped landing threshold connecting SW spiral exit smoothly onto the 2-wide Tier 2 Observatory ring (3.2..5.0)
        for dx in -5..=-2 {
            for dz in 0..=4 {
                let r = ((dx * dx + dz * dz) * 1.0).sqrt();
                if r >= 3.2 && r <= 5.4 {
                    set(cx + dx, 125, cz + dz, "polished_andesite");
                    for cy in 126..=129 { set(cx + dx, cy, cz + dz, "air"); }
                }
            }
        }

        // Tier 2 Observatory Study Furnishings (leaving full 360-deg ring open) + Belfry Ladder anchored against outer E-NE drum wall (dx=5, dz=-1)
        set(cx - 3, 127, cz, "lantern");
        set(cx + 3, 127, cz, "lantern");
        set(cx - 4, 126, cz - 2, "lectern[facing=east]");
        set(cx + 3, 126, cz + 3, "bookshelf");
        set(cx + 3, 127, cz + 3, "lantern");
        for ly in 126..=140 {
            set(cx + 5, ly, cz - 1, "stone_bricks");
            set(cx + 4, ly, cz - 1, "ladder[facing=west]");
        }
        for cy in 141..=143 {
            for ldz in -2..=0 {
                set(cx + 4, cy, cz + ldz, "air");
                set(cx + 3, cy, cz + ldz, "air");
            }
        }
        set(cx + 4, 140, cz - 2, "stone_bricks");
        set(cx + 4, 140, cz, "stone_bricks");
        set(cx + 3, 141, cz - 2, "lantern");

        // Tier 3 Belfry Ceremonial Golden Bells, Astral Observation Lectern & Corner Lanterns (Y=141..142)
        set(cx - 3, 141, cz, "chiseled_stone_bricks");
        set(cx - 3, 142, cz, "bell[attachment=floor,facing=east]");
        set(cx, 141, cz - 3, "chiseled_stone_bricks");
        set(cx, 142, cz - 3, "bell[attachment=floor,facing=south]");
        set(cx - 3, 141, cz + 1, "lectern[facing=west]");
        set(cx - 3, 141, cz - 2, "tuff_bricks");
        set(cx - 3, 142, cz - 2, "lantern");
        set(cx + 2, 141, cz + 2, "tuff_bricks");
        set(cx + 2, 142, cz + 2, "lantern");
        """,
        label="zone6_nw_spire_architecture",
    )
    rhai(
        mcp,
        """
        let cx = -66;
        let cz = -70;

        // High-Contrast Outer 6-Connected Sapphire-Cyan Astral Halo Ring (r=18.0, Y~151.0, tilt=0.18)
        let r_halo = 18.0;
        let hy0 = 151.0;
        let tilt = 0.18;
        let cos_t = tilt.cos();
        let sin_t = tilt.sin();
        let prev_x = -99999;
        let prev_y = -99999;
        let prev_z = -99999;
        for step in 0..=720 {
            let a = (step * 0.5) * 0.0174532925;
            let lx = r_halo * a.cos();
            let lz = r_halo * a.sin();
            let wx = (cx + lx * cos_t).round().to_int();
            let wy = (hy0 + lx * sin_t).round().to_int();
            let wz = (cz + lz).round().to_int();
            if prev_x != -99999 {
                if wx != prev_x && wz != prev_z {
                    set(wx, prev_y, prev_z, "cyan_stained_glass");
                }
                if wy != prev_y {
                    set(wx, prev_y, wz, "blue_stained_glass");
                }
            }
            let rblk = if step % 180 == 0 {
                "amethyst_block"
            } else if step % 60 == 0 {
                "pearlescent_froglight"
            } else if step % 3 == 0 {
                "blue_stained_glass"
            } else if step % 2 == 0 {
                "cyan_stained_glass"
            } else {
                "light_blue_stained_glass"
            };
            set(wx, wy, wz, rblk);
            if step % 180 == 0 && step < 720 {
                set(wx, wy + 1, wz, "amethyst_cluster[facing=up]");
                set(wx, wy - 1, wz, "end_rod[facing=down]");
            }
            prev_x = wx;
            prev_y = wy;
            prev_z = wz;
        }

        // High-Contrast Inner Counter-Tilted Royal Amethyst Halo Ring (r=11.4, Y~161.5, tilt=-0.22)
        let r_inner = 11.4;
        let hy1 = 161.5;
        let tilt2 = -0.22;
        let c2 = tilt2.cos();
        let s2 = tilt2.sin();
        let px2 = -99999;
        let py2 = -99999;
        let pz2 = -99999;
        for step in 0..=720 {
            let a = (step * 0.5) * 0.0174532925;
            let lx = r_inner * a.cos();
            let lz = r_inner * a.sin();
            let wx = (cx + lx).round().to_int();
            let wy = (hy1 + lz * s2).round().to_int();
            let wz = (cz + lz * c2).round().to_int();
            if px2 != -99999 {
                if wx != px2 && wz != pz2 {
                    set(wx, py2, pz2, "purple_stained_glass");
                }
                if wy != py2 {
                    set(wx, py2, wz, "blue_stained_glass");
                }
            }
            let r2 = if step % 180 == 0 {
                "amethyst_block"
            } else if step % 90 == 0 {
                "ochre_froglight"
            } else if step % 3 == 0 {
                "purple_stained_glass"
            } else if step % 2 == 0 {
                "magenta_stained_glass"
            } else {
                "blue_stained_glass"
            };
            set(wx, wy, wz, r2);
            px2 = wx;
            py2 = wy;
            pz2 = wz;
        }
        """,
        label="zone6_nw_astral_halos",
    )


def stage_b_landmarks(mcp: OuranixMCP, capture_previews: bool = False) -> None:
    """Stage B: Zone 1 Gatehouse, Zone 3 Plaza & Colonnade, Zone 4 Arena, Zone 7 Gallery & Gazebo, Zone 6 Spire."""
    print("=== STAGE B: All Blueprint Hero Landmarks (Zones 1, 3, 4, 6, 7) ===")
    build_gatehouse(mcp)
    build_plaza_and_colonnade(mcp)
    build_maid_arena(mcp)
    build_west_gallery_and_gazebo(mcp)
    build_nw_spire_and_halo(mcp)
    call(
        mcp,
        "ouranix_resolve_world",
        {"auto_stairs": True, "auto_leaves": True, "auto_waterlog": True, "auto_seal_roof": True, "seal_block": PAL["plinth"]},
    )
    if capture_previews:
        capture(mcp, "v3_stage_b_pano.png", [105, 162, 138], [-10, 108, -16], quality="vanilla", time_of_day="day")


def build_scene_props_and_gardens(mcp: OuranixMCP) -> None:
    """Round 3 living-world storytelling props, courtyards, gardens, canal footbridge & sanctuary interiors."""
    # 1. South Bridgehead Arrival Courtyard & South Bridge Flower Urns
    rhai(
        mcp,
        """
        // Flush compass medallion at Bridgehead Spawn Platform (X=-4..4, Z=98..104, Y=96)
        for dx in -4..=4 {
            for dz in 98..=104 {
                let dcz = dz - 101;
                if dx.abs() + dcz.abs() <= 5 {
                    let mat = if dx == 0 && dcz == 0 {
                        "chiseled_stone_bricks"
                    } else if dx == 0 || dcz == 0 {
                        "smooth_quartz"
                    } else if (dx.abs() + dcz.abs()) >= 4 {
                        "polished_deepslate"
                    } else {
                        "polished_andesite"
                    };
                    set(dx, 96, dz, mat);
                }
            }
        }
        // Welcome Stele pedestal, flanking benches & urns (clear of X=-4..4 road and X=±8 Z=105 obelisks)
        set(-6, 97, 98, "tuff_bricks");
        for wz in 99..=101 {
            set(-7, 97, wz, "spruce_stairs[facing=east]");
            set(7, 97, wz, "spruce_stairs[facing=west]");
        }
        for p in [[-7, 98], [-7, 102], [7, 98], [7, 102]] {
            set(p[0], 97, p[1], "tuff_bricks");
            set(p[0], 98, p[1], if (p[0] + p[1]) % 2 == 0 { "potted_cornflower" } else { "potted_poppy" });
        }
        // Traveler Supply Cart at SE Bridgehead (X=6..7, Z=103..104)
        set(6, 97, 103, "barrel[facing=up]");
        set(6, 97, 104, "hay_block");
        set(7, 97, 103, "chest[facing=west]");
        set(7, 97, 104, "hay_block");
        set(7, 98, 103, "lantern");
        // South Bridge Inner Curb Flower Urns (Z=58, 70, 82, 92 on X=±5)
        for pz in [58, 70, 82, 92] {
            for px in [-5, 5] {
                set(px, 97, pz, "tuff_bricks");
                set(px, 98, pz, if (px + pz) % 4 == 0 { "potted_cornflower" } else { "potted_poppy" });
            }
        }
        """,
        label="scene_bridge_arrival",
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": -6,
            "y": 98,
            "z": 98,
            "block": "oak_sign[rotation=14]",
            "front_lines": ["== 千灯云城 ==", "Qiandeng Citadel", "天空浮岛主城", "Welcome"],
            "glowing": True,
            "text_color": "black",
        },
    )

    # 2. Southeast Cherry Blossom Tea Terrace & Guild Quest Noticeboard + SW Sakura Lotus Pond
    rhai(
        mcp,
        """
        // Expanded SE Cherry Tea Terrace (X=31..50, Z=40..46) with flush stepping walk & tea tables
        for wx in 31..=50 {
            for wz in 40..=46 {
                if get(wx, 96, wz) == "air" || get(wx, 96, wz - 1) == "air" { continue; }
                let existing = get(wx, 97, wz);
                if existing.contains("cherry") { continue; }
                let on_path = wz == 42 || (wz == 41 && wx >= 46 && wx <= 49) || (wx == 42 && wz >= 40 && wz <= 44) || (wx == 48 && wz >= 40 && wz <= 44);
                let in_pad = (wx >= 41 && wx <= 43 && wz >= 42 && wz <= 44) || (wx >= 47 && wx <= 49 && wz >= 42 && wz <= 44);
                if on_path || in_pad {
                    set(wx, 96, wz, "polished_andesite");
                } else if (wx == 31 || wx == 50 || wz == 40) && !in_pad {
                    set(wx, 96, wz, "tuff_bricks");
                } else {
                    let gblk = if (wx + wz) % 3 == 0 { "moss_block" } else { "grass_block" };
                    set(wx, 96, wz, gblk);
                    if existing == "air" && get(wx, 97, wz) == "air" && ((wx * 5 + wz * 3).abs() % 4 == 0) {
                        let dec = if (wx + wz) % 5 == 0 {
                            "flowering_azalea_leaves[persistent=true]"
                        } else if (wx + wz) % 3 == 0 {
                            "pink_petals[flower_amount=3,facing=south]"
                        } else if (wx + wz) % 2 == 0 {
                            "cornflower"
                        } else {
                            "lily_of_the_valley"
                        };
                        set(wx, 97, wz, dec);
                    }
                }
            }
        }
        // Two Cozy Tea Tables & Seats
        set(42, 97, 43, "dark_oak_fence");
        set(42, 98, 43, "spruce_pressure_plate");
        set(41, 97, 43, "spruce_stairs[facing=east]");
        set(43, 97, 43, "spruce_stairs[facing=west]");
        set(42, 97, 44, "tuff_bricks");
        set(42, 98, 44, "lantern");
        set(48, 97, 43, "dark_oak_fence");
        set(48, 98, 43, "spruce_pressure_plate");
        set(47, 97, 43, "spruce_stairs[facing=east]");
        set(49, 97, 43, "spruce_stairs[facing=west]");
        set(48, 97, 44, "tuff_bricks");
        set(48, 98, 44, "lantern");
        // Guild Quest Noticeboard facing North onto SE Cross Alley (Z=39..40)
        set(38, 97, 40, "dark_oak_fence");
        set(38, 98, 40, "dark_oak_fence");
        set(38, 99, 40, "dark_oak_fence");
        set(40, 97, 40, "dark_oak_fence");
        set(40, 98, 40, "dark_oak_fence");
        set(40, 99, 40, "dark_oak_fence");
        set(39, 97, 40, "tuff_bricks");
        set(39, 98, 40, "spruce_planks");
        set(39, 99, 40, "spruce_planks");
        for nx in 38..=40 { set(nx, 100, 40, "dark_prismarine_slab[type=bottom]"); }

        // SW Cliffside Sakura Lotus Pond & Vista Bench (X=-44..-37, Z=40..44)
        for wx in -44..=-40 {
            for wz in 40..=44 {
                if get(wx, 95, wz) == "air" { continue; }
                let is_basin = wx >= -43 && wx <= -41 && wz >= 41 && wz <= 43;
                if is_basin {
                    set(wx, 95, wz, if wx == -42 && wz == 42 { "ochre_froglight" } else { "stone_bricks" });
                    set(wx, 96, wz, "water[level=0]");
                    set(wx, 97, wz, "air");
                } else {
                    set(wx, 96, wz, "mossy_stone_bricks");
                }
            }
        }
        set(-43, 97, 41, "lily_pad");
        set(-41, 97, 43, "lily_pad");
        set(-39, 97, 42, "spruce_stairs[facing=west]");
        set(-38, 97, 42, "spruce_stairs[facing=west]");
        set(-37, 97, 42, "tuff_bricks");
        set(-37, 98, 42, "lantern");
        """,
        label="scene_se_sw_gardens",
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": 39,
            "y": 98,
            "z": 39,
            "block": "oak_wall_sign[facing=north]",
            "front_lines": ["== 冒险者布告栏 ==", "今日悬赏: 史莱姆", "女仆擂台赛开放中", "Guild Quests"],
            "glowing": True,
            "text_color": "black",
        },
    )

    # 3. Central Plaza Benches, Artisan Pushcarts, Shop Stoops & Living Services Guild Forge
    rhai(
        mcp,
        """
        // Outer Plaza Seating & Flower Urns
        for pz in [-5, 5] {
            set(-7, 97, pz, "spruce_stairs[facing=east]");
            set(7, 97, pz, "spruce_stairs[facing=west]");
        }
        for p in [[-7, -4, "potted_allium"], [-7, 4, "potted_cornflower"], [7, -4, "potted_cornflower"], [7, 4, "potted_allium"]] {
            set(p[0], 97, p[1], "tuff_bricks");
            set(p[0], 98, p[1], p[2]);
        }
        // Curb Artisan Pushcarts on Main Street tucked cleanly at Z=23..24 (keeping Z=21..22 crosswalk unobstructed)
        // West Flower Cart
        set(-9, 97, 23, "composter[level=6]");
        set(-8, 97, 23, "moss_block");
        set(-8, 98, 23, "flowering_azalea_leaves[persistent=true]");
        set(-7, 97, 23, "tuff_bricks");
        set(-7, 98, 23, "potted_allium");
        set(-8, 97, 24, "spruce_planks");
        set(-8, 98, 24, "potted_poppy");
        // East Bakery & Elixir Cart + Clear Shopfront Stoops (leaving X=9..10 walkway unobstructed)
        set(8, 97, 23, "barrel[facing=up]");
        set(8, 98, 23, "brewing_stand");
        set(7, 97, 23, "spruce_planks");
        set(7, 98, 23, "cake");
        set(8, 97, 24, "hay_block");

        // Shop-Front Stoop Props tucked beside building corners away from doorways
        set(-12, 97, 24, "barrel[facing=up]");
        set(-12, 97, 34, "hay_block");
        set(12, 97, 24, "barrel[facing=up]");
        set(12, 97, 34, "potted_poppy");

        // Living Services Forge & Enchanting Guild Upgrade (X=-24..-16, Z=-3..1)
        set(-23, 97, -2, "bookshelf");
        set(-23, 98, -2, "bookshelf");
        set(-23, 97, 0, "bookshelf");
        set(-23, 98, 0, "bookshelf");
        set(-22, 97, -2, "bookshelf");
        set(-22, 98, -2, "bookshelf");
        set(-20, 97, -2, "blast_furnace[facing=south,lit=true]");
        set(-19, 97, -2, "anvil[facing=south]");
        set(-17, 97, -2, "cauldron");
        set(-17, 97, 0, "stonecutter[facing=north]");
        set(-20, 97, 0, "grindstone[face=floor,facing=east]");
        """,
        label="scene_plaza_and_market",
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": -15,
            "y": 99,
            "z": 1,
            "block": "oak_wall_sign[facing=east]",
            "front_lines": ["== 生活工坊 ==", "铁砧 · 附魔 · 熔炉", "Crafting & Forge", ""],
            "glowing": True,
            "text_color": "black",
        },
    )

    # 4. West Canal Footbridge, Arcane Orrery Courtyard, Gallery Alcoves & Back Cherry Orchard
    rhai(
        mcp,
        """
        // Stream Lily Pads
        for lp in [[-54, 96, 26], [-51, 96, 27], [-53, 96, 32], [-51, 96, 33]] {
            set(lp[0], lp[1], lp[2], "lily_pad");
        }
        // Arched Timber-and-Stone Canal Footbridge spanning X=-56..-49, Z=28..30
        for wx in -56..=-49 {
            for wz in 28..=30 {
                if wx == -56 || wx == -49 {
                    set(wx, 96, wz, "mossy_stone_bricks");
                    if wz == 28 || wz == 30 {
                        set(wx, 97, wz, "tuff_bricks");
                        set(wx, 98, wz, "lantern");
                    } else {
                        set(wx, 97, wz, "air");
                    }
                } else if wz == 28 || wz == 30 {
                    set(wx, 96, wz, "spruce_planks");
                    set(wx, 97, wz, "dark_oak_fence");
                } else {
                    set(wx, 96, wz, "spruce_planks");
                    if wx >= -54 && wx <= -51 {
                        set(wx, 97, wz, if wx == -53 || wx == -52 { "spruce_planks" } else { "spruce_slab[type=bottom]" });
                    }
                }
            }
        }
        // Courtyard Arcane Orrery Monument at (-42, 97, 27) + Flanking Seating
        for dx in -1..=1 {
            for dz in -1..=1 {
                let wx = -42 + dx;
                let wz = 27 + dz;
                set(wx, 96, wz, "tuff_bricks");
                if dx.abs() == 1 && dz.abs() == 1 {
                    set(wx, 97, wz, "moss_block");
                    set(wx, 98, wz, "flowering_azalea_leaves[persistent=true]");
                } else if !(dx == 0 && dz == 0) {
                    set(wx, 97, wz, "stone_brick_slab[type=bottom]");
                }
            }
        }
        set(-42, 97, 27, "tuff_bricks");
        set(-42, 98, 27, "chiseled_stone_bricks");
        set(-42, 99, 27, "amethyst_block");
        set(-42, 100, 27, "pearlescent_froglight");
        set(-42, 101, 27, "gold_block");
        set(-42, 102, 27, "end_rod[facing=up]");
        set(-45, 97, 27, "spruce_stairs[facing=east]");
        set(-39, 97, 27, "spruce_stairs[facing=west]");
        set(-45, 97, 25, "tuff_bricks");
        set(-45, 98, 25, "lantern");
        set(-39, 97, 25, "tuff_bricks");
        set(-39, 98, 25, "lantern");

        // West Gallery Exhibition Carpets, Walkable Back Hall Wing & Alcove Bookcases
        for wz in 1..=7 {
            if wz != 4 {
                set(-62, 99, wz, "red_carpet");
                set(-53, 99, wz, "purple_carpet");
            }
            if wz != 2 {
                set(-44, 99, wz, "blue_carpet");
            }
        }
        for wz in -11..=-5 {
            set(-53, 99, wz, "purple_carpet");
        }
        for wx in -64..=-42 {
            if wx == -53 { continue; }
            set(wx, 99, -8, if wx < -56 { "red_carpet" } else if wx > -50 { "blue_carpet" } else { "purple_carpet" });
        }
        for ax in [-65, -41] {
            set(ax, 99, -10, "bookshelf");
            set(ax, 100, -10, "potted_cherry_sapling");
        }
        for px in [-62, -44] {
            set(px, 99, -6, "tuff_bricks");
            set(px, 100, -6, "ochre_froglight");
            set(px, 101, -6, if px < -53 { "gold_block" } else { "amethyst_block" });
        }

        // Back Cherry Orchard Stepping-Stone Spur, Bench & Wildflowers (keeping Z=-18..-16 & X=-44..-42 paved walk clear)
        for wz in -26..=-19 {
            for wx in -66..=-45 {
                let sup = get(wx, 96, wz);
                let blk = get(wx, 97, wz);
                if sup == "air" || blk.contains("cherry") { continue; }
                let on_step = (wx == -60 || wx == -59) && wz >= -24;
                if on_step {
                    set(wx, 96, wz, "polished_andesite");
                    if blk != "air" && !blk.contains("cherry") { set(wx, 97, wz, "air"); }
                } else if (sup.contains("grass_block") || sup.contains("moss_block")) && blk == "air" && (wx * 7 + wz * 5).abs() % 6 == 0 {
                    let fl = if (wx + wz).abs() % 4 == 0 { "allium" } else if (wx + wz).abs() % 3 == 0 { "lily_of_the_valley" } else if (wx + wz).abs() % 2 == 0 { "cornflower" } else { "fern" };
                    set(wx, 97, wz, fl);
                }
            }
        }
        set(-58, 97, -25, "spruce_stairs[facing=south]");
        set(-57, 97, -25, "spruce_stairs[facing=south]");
        set(-56, 97, -25, "tuff_bricks");
        set(-56, 98, -25, "lantern");
        set(-46, 97, -19, "tuff_bricks");
        set(-46, 98, -19, "lantern");
        """,
        label="scene_west_courtyard",
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": -59,
            "y": 102,
            "z": 1,
            "kind": "painting",
            "facing": "west",
            "variant": "minecraft:wanderer",
        },
    )
    call(
        mcp,
        "ouranix_set_block_entity",
        {
            "x": -47,
            "y": 102,
            "z": 1,
            "kind": "painting",
            "facing": "east",
            "variant": "minecraft:courbet",
        },
    )

    # 5. North Upper Terrace Overlooks, NE Scholars' Well & Arena Outer Spectator Zones
    rhai(
        mcp,
        """
        // North Upper Terrace Stair Urns, View Benches & Corner Soul Lanterns (Y=101..103)
        for sx in [-8, 8] {
            set(sx, 102, -39, "tuff_bricks");
            set(sx, 103, -39, "flowering_azalea_leaves[persistent=true]");
        }
        for bx in [-15, -14, 14, 15] {
            set(bx, 102, -44, "spruce_stairs[facing=north]");
        }
        for cx in [-22, 22] {
            set(cx, 102, -44, "tuff_bricks");
            set(cx, 103, -44, "soul_lantern");
        }

        // North Rear Cliff Walk Vista Benches tucked neatly between North Terrace back buttresses
        for bx in [-10, 10] {
            set(bx, 97, -47, "spruce_stairs[facing=north]");
        }

        // Northeast Park Rustic Stone Well (36, 97, -31), Study Nook (41..43, 97, -30) & Wildflowers (clear of NE Park Avenue)
        for dx in -1..=1 {
            for dz in -1..=1 {
                let wx = 36 + dx;
                let wz = -31 + dz;
                if dx == 0 && dz == 0 {
                    set(wx, 95, wz, "tuff_bricks");
                    set(wx, 96, wz, "water[level=0]");
                    set(wx, 97, wz, "air");
                } else {
                    set(wx, 97, wz, if (dx + dz) % 2 == 0 { "cobblestone" } else { "mossy_stone_bricks" });
                    if dx.abs() == 1 && dz.abs() == 1 {
                        set(wx, 98, wz, "dark_oak_fence");
                        set(wx, 99, wz, "dark_oak_fence");
                    }
                }
                set(wx, 100, wz, if dx == 0 && dz == 0 { "spruce_planks" } else { "dark_prismarine_slab[type=bottom]" });
            }
        }
        set(36, 101, -31, "dark_prismarine_slab[type=bottom]");
        set(36, 99, -31, "lantern[hanging=true]");

        // Mage Study Nook & Stacked Firewood in NE Park
        set(43, 97, -30, "bookshelf");
        set(43, 98, -30, "lantern");
        set(41, 97, -30, "spruce_stairs[facing=south]");
        set(42, 97, -30, "lectern[facing=south]");
        set(39, 97, -41, "oak_log[axis=x]");
        set(40, 97, -41, "oak_log[axis=x]");
        for wx in 34..=44 {
            for wz in -35..=-29 {
                let sup = get(wx, 96, wz);
                if sup == "air" { continue; }
                let near_well = (wx - 36).abs() <= 1 && (wz + 31).abs() <= 1;
                let near_oak = (wx - 42).abs() <= 1 && (wz + 34).abs() <= 1;
                let on_path = (wx == 39 && wz >= -35 && wz <= -30) || (wz == -31 && wx >= 38 && wx <= 40);
                if on_path && !near_well && !near_oak {
                    set(wx, 96, wz, "polished_andesite");
                } else if (sup.contains("grass_block") || sup.contains("moss_block")) && get(wx, 97, wz) == "air" && !near_well && ((wx * 3 + wz * 11).abs() % 5 == 0) {
                    set(wx, 97, wz, if (wx + wz).abs() % 3 == 0 { "cornflower" } else if (wx + wz).abs() % 2 == 0 { "lily_of_the_valley" } else { "fern" });
                }
            }
        }

        // Arena Exterior Waiting Benches (outside west portal clearance X=25..32 Z=1..5) & Promenade Seating
        for wx in 19..=21 {
            set(wx, 97, -1, "spruce_stairs[facing=south]");
            set(wx, 97, 7, "spruce_stairs[facing=north]");
        }
        set(18, 97, -1, "barrel[facing=up]");
        set(18, 97, 7, "barrel[facing=up]");
        set(22, 97, -1, "tuff_bricks");
        set(22, 98, -1, "potted_poppy");
        set(22, 97, 7, "tuff_bricks");
        set(22, 98, 7, "potted_cornflower");
        for wz in 3..=5 {
            if get(74, 96, wz) != "air" && get(74, 97, wz) == "air" {
                set(74, 97, wz, "spruce_stairs[facing=west]");
            }
        }
        for wx in 64..=65 {
            if get(wx, 96, 27) != "air" && get(wx, 97, 27) == "air" {
                set(wx, 97, 27, "spruce_stairs[facing=north]");
            }
        }
        // SE Cherry Terrace Corner Lantern Posts eliminating night dark pocket around (57, 97, 42)
        for lp in [[57, 41], [65, 33]] {
            if get(lp[0], 96, lp[1]) != "air" && get(lp[0], 97, lp[1]) == "air" {
                set(lp[0], 97, lp[1], "stone_bricks");
                set(lp[0], 98, lp[1], "stone_brick_wall");
                set(lp[0], 99, lp[1], "lantern");
            }
        }
        """,
        label="scene_north_east_and_arena",
    )

    # 6. NW Spire Courtyard Astrolabe Ring, Arcane Shrines, Viaduct Greenery & Cathedral Interior Altar
    rhai(
        mcp,
        """
        // Flush Astrolabe Rune Ring around NW Spire (12.0 <= r <= 13.6, Y=108)
        let cx = -66;
        let cz = -70;
        for dx in -14..=14 {
            for dz in -14..=14 {
                let wx = cx + dx;
                let wz = cz + dz;
                let in_tree_bed = ((wx + 79).abs() <= 1 && (wz + 70).abs() <= 1) || ((wx + 66).abs() <= 1 && (wz + 83).abs() <= 1);
                let in_apron = wx >= -68 && wx <= -55 && wz >= -63;
                if in_tree_bed || in_apron { continue; }
                let r = ((dx * dx + dz * dz) * 1.0).sqrt();
                if r >= 12.0 && r <= 13.6 && get(wx, 108, wz) != "air" {
                    let blk = if dx.abs() <= 1 && dz < 0 || dz.abs() <= 1 && dx.abs() >= 12 {
                        "smooth_quartz"
                    } else if dx.abs() == dz.abs() {
                        "amethyst_block"
                    } else {
                        "polished_deepslate"
                    };
                    set(wx, 108, wz, blk);
                }
            }
        }
        // Three Corner Arcane Crystal Shrines, Outer Rim Soul-Lantern Posts & Two Meditative Benches
        for sh in [[-77, -81], [-55, -81], [-77, -59]] {
            if get(sh[0], 108, sh[1]) != "air" {
                set(sh[0], 109, sh[1], "tuff_bricks");
                set(sh[0], 110, sh[1], "amethyst_block");
                set(sh[0], 111, sh[1], "pearlescent_froglight");
                set(sh[0], 112, sh[1], "amethyst_cluster[facing=up]");
            }
        }
        for rl in [[-79, -76], [-79, -64], [-72, -83], [-60, -83], [-53, -76], [-53, -64]] {
            if get(rl[0], 108, rl[1]) != "air" && get(rl[0], 109, rl[1]) == "air" {
                set(rl[0], 109, rl[1], "stone_bricks");
                set(rl[0], 110, rl[1], "stone_brick_wall");
                set(rl[0], 111, rl[1], "soul_lantern");
            }
        }
        for wz in -61..=-60 {
            if get(-74, 108, wz) != "air" { set(-74, 109, wz, "spruce_stairs[facing=east]"); }
        }
        for wz in -71..=-69 {
            if get(-54, 108, wz) != "air" { set(-54, 109, wz, "spruce_stairs[facing=west]"); }
        }
        // Cathedral Sanctuary Interior Altar, Bookcases & Ceremonial Carpet Runner
        for dx in -1..=1 {
            for dz in -1..=1 {
                set(cx + dx, 109, cz + dz, "polished_deepslate");
            }
        }
        set(cx, 110, cz, "tuff_bricks");
        set(cx, 111, cz, "pearlescent_froglight");
        set(cx, 112, cz, "amethyst_cluster[facing=up]");
        for bx in [cx - 2, cx + 2] {
            set(bx, 110, cz, "bookshelf");
            set(bx, 111, cz, "bookshelf");
        }
        for wz in (cz + 2)..=(cz + 9) {
            if get(cx, 109, wz) != "air" && get(cx, 110, wz) == "air" {
                set(cx, 110, wz, "purple_carpet");
            }
        }
        // NW Viaduct Approach Azalea Shrubbery (clear of NW Bridge mouth at (-40,-34))
        set(-35, 97, -31, "flowering_azalea_leaves[persistent=true]");
        set(-27, 97, -31, "flowering_azalea_leaves[persistent=true]");
        """,
        label="scene_nw_sanctuary",
    )


def stage_c_town(mcp: OuranixMCP, capture_previews: bool = False) -> None:
    """Stage C: Zones 2 & 5 Half-Timbered Street Houses, Striped Awnings, Pocket Gardens, Foliage & Vine Curtains."""
    print("=== STAGE C: Half-Timbered Street Houses, Living Services, Awnings, Gardens & Trees ===")

    # 1. Eight Bespoke Prague-Chambord European Townhouses (all-4-sides sculpted facades, red terracotta roofs, dormers, stepped gables, iron balconies & twin charcoal corner spirelets)
    rhai(
        mcp,
        """
        // [cx, cz, rx, rz, wall_top, ridge, door_side, theme, spire_x, spire_z, plaza_balc, door_balc, twin_dormers, east_balc]
        let houses = [
            [-18, 29, 6, 4, 104, "x", "east", 0, 999, 999, 0, 1, 0, 0],
            [-19, 15, 5, 4, 105, "x", "east", 1, -15, 12,  0, 1, 0, 0],
            [17, 29, 5, 4, 104, "x", "west", 1, 999, 999, 0, 1, 0, 0],
            [16, 16, 4, 3, 105, "x", "west", 0, 13, 14,   0, 1, 0, 0]
        ];
        for h in houses {
            let cx = h[0];
            let cz = h[1];
            let rx = h[2];
            let rz = h[3];
            let wall_top = h[4];
            let ridge = h[5];
            let door_side = h[6];
            let theme = h[7];
            let spx = h[8];
            let spz = h[9];
            let plaza_balc = h[10] == 1;
            let door_balc = h[11] == 1;
            let twin_dormers = h[12] == 1;
            let east_balc = h[13] == 1;
            let south_balc = (cx == -19 && cz == -25) || (cx == 22 && cz == -29);
            let has_spire = spx < 500;

            let x0 = cx - rx;
            let x1 = cx + rx;
            let z0 = cz - rz;
            let z1 = cz + rz;
            let half_span = if ridge == "x" { rz } else { rx };

            // Theme material tokens (pure vanilla MC 1.21.1, zero calcite/diorite on walls)
            let quoins = if theme == 3 { "cut_sandstone" } else { "quartz_pillar" };
            let trim_top_slab = if theme == 1 || theme == 2 { "smooth_quartz_slab[type=top]" } else { "smooth_sandstone_slab[type=top]" };
            let coping_slab = if theme == 1 || theme == 2 { "smooth_quartz_slab[type=bottom]" } else { "smooth_sandstone_slab[type=bottom]" };
            let sill_mat = if theme == 1 { "smooth_quartz_stairs" } else { "smooth_sandstone_stairs" };
            let roof_accent_slate = (theme == 1 || theme == 2);

            // 1) Clear interior volume first so no prior blocks protrude inside
            for wx in (x0 + 1)..=(x1 - 1) {
                for wz in (z0 + 1)..=(z1 - 1) {
                    for wy in 97..=(wall_top + half_span) {
                        set(wx, wy, wz, "air");
                    }
                }
            }

            // 2) Floors & Decks: Ground Y=96 (spruce inside, stone_bricks under walls), 2F Y=101 & Attic Y=wall_top (oak_planks)
            for wx in x0..=x1 {
                for wz in z0..=z1 {
                    let is_edge = wx == x0 || wx == x1 || wz == z0 || wz == z1;
                    if is_edge {
                        set(wx, 96, wz, "stone_bricks");
                    } else {
                        set(wx, 96, wz, "spruce_planks");
                        set(wx, 101, wz, "oak_planks");
                        set(wx, wall_top, wz, "oak_planks");
                    }
                }
            }

            // 3) All-4-Sides Structural Walls, Pilasters, Belt Course (Y=101) & Recessed Windows (1F Y=98..99, 2F Y=102..wall_top-1)
            for wx in x0..=x1 {
                for wz in z0..=z1 {
                    let is_n = wz == z0;
                    let is_s = wz == z1;
                    let is_w = wx == x0;
                    let is_e = wx == x1;
                    if !(is_n || is_s || is_w || is_e) { continue; }
                    let is_corner = (is_w || is_e) && (is_n || is_s);

                    // Determine doorway (1F) & window coordinates (1F outside door, 2F all bays including over door)
                    let in_door = ((door_side == "east" && is_e) || (door_side == "west" && is_w)) && (wz - cz).abs() <= 1;
                    let is_win_1f = false;
                    let is_win_2f = false;
                    if !is_corner {
                        if is_n || is_s {
                            let dx = (wx - cx).abs();
                            let w_hit = if rx >= 6 {
                                dx == 1 || dx == 4
                            } else if rx == 5 {
                                dx == 0 || dx == 3
                            } else {
                                dx == 2
                            };
                            is_win_1f = w_hit;
                            is_win_2f = w_hit;
                        } else {
                            let dz = (wz - cz).abs();
                            let w_hit_2f = if rz >= 4 {
                                dz == 0 || dz == 3
                            } else {
                                dz == 0 || dz == 2
                            };
                            is_win_1f = !in_door && w_hit_2f;
                            is_win_2f = w_hit_2f;
                        }
                    }

                    // Flush doorway threshold at Y=96
                    if in_door {
                        set(wx, 96, wz, "polished_andesite");
                    }

                    for wy in 97..=wall_top {
                        let hash = (wx * 7 + wy * 13 + wz * 19 + theme * 3).abs() % 20;
                        let wall_1f = if theme == 0 {
                            if hash < 4 { "sandstone" } else { "smooth_sandstone" }
                        } else if theme == 1 {
                            if hash < 5 { "quartz_bricks" } else { "smooth_quartz" }
                        } else if theme == 2 {
                            if hash < 5 { "cut_sandstone" } else { "smooth_sandstone" }
                        } else {
                            if hash < 8 { "sandstone" } else { "smooth_sandstone" }
                        };
                        let wall_2f = if theme == 2 {
                            if hash < 5 { "quartz_bricks" } else { "smooth_quartz" }
                        } else {
                            wall_1f
                        };

                        if in_door && wy >= 97 && wy <= 99 {
                            set(wx, wy, wz, "air");
                        } else if wy == 97 {
                            set(wx, wy, wz, if is_corner { "chiseled_stone_bricks" } else { "stone_bricks" });
                        } else if wy == 101 {
                            // Continuous sculpted stone belt course between 1F and 2F
                            if is_corner {
                                set(wx, wy, wz, "chiseled_stone_bricks");
                            } else if theme == 1 || theme == 3 {
                                set(wx, wy, wz, "smooth_sandstone");
                            } else {
                                set(wx, wy, wz, "smooth_quartz");
                            }
                        } else if wy == wall_top {
                            set(wx, wy, wz, if is_corner { "chiseled_stone_bricks" } else { wall_2f });
                        } else if is_corner {
                            set(wx, wy, wz, quoins);
                        } else if in_door && wy == 100 {
                            if wz == cz {
                                set(wx, wy, wz, "chiseled_stone_bricks");
                            } else {
                                let df = if wz < cz { "north" } else { "south" };
                                set(wx, wy, wz, sill_mat + "[facing=" + df + ",half=top]");
                            }
                        } else if (is_win_1f && wy >= 98 && wy <= 99) || (is_win_2f && wy >= 102 && wy <= wall_top - 1) {
                            // Dark smoky architectural glass panes for crisp daylight contrast & warm night glow
                            set(wx, wy, wz, "gray_stained_glass_pane");
                        } else {
                            let is_pilaster = ((is_n || is_s) && wx == cx && rx != 5) || ((is_w || is_e) && wz == cz && rz < 4);
                            if is_pilaster && wy >= 102 && !is_win_2f {
                                set(wx, wy, wz, quoins);
                            } else {
                                set(wx, wy, wz, if wy <= 100 { wall_1f } else { wall_2f });
                            }
                        }
                    }

                    // Sculpted Exterior Sills (Y=101) & Pediment Eave Cornices (Y=wall_top on gable faces) for deep 3D relief
                    if is_win_2f {
                        if is_n {
                            set(wx, 101, z0 - 1, sill_mat + "[facing=south,half=top]");
                        } else if is_s {
                            set(wx, 101, z1 + 1, sill_mat + "[facing=north,half=top]");
                        } else if is_w && !is_n && !is_s {
                            set(x0 - 1, 101, wz, sill_mat + "[facing=east,half=top]");
                        } else if is_e && !is_n && !is_s {
                            set(x1 + 1, 101, wz, sill_mat + "[facing=west,half=top]");
                        }
                    }
                    // Projecting upper pediment cornice across gable walls (breaking flat gable-face panels)
                    let is_gable_cell = (ridge == "x" && (is_w || is_e) && !is_n && !is_s) || (ridge == "z" && (is_n || is_s) && !is_w && !is_e);
                    if is_gable_cell && !(has_spire && (wx - spx).abs() <= 1 && (wz - spz).abs() <= 1) {
                        if is_n {
                            set(wx, wall_top, z0 - 1, sill_mat + "[facing=south,half=top]");
                        } else if is_s {
                            set(wx, wall_top, z1 + 1, sill_mat + "[facing=north,half=top]");
                        } else if is_w {
                            set(x0 - 1, wall_top, wz, sill_mat + "[facing=east,half=top]");
                        } else if is_e {
                            set(x1 + 1, wall_top, wz, sill_mat + "[facing=west,half=top]");
                        }
                    }
                    // Doorway header lantern bracket & flanking pilasters (Y=100 outside doorway)
                    if in_door && wz == cz {
                        let px = if is_e { x1 + 1 } else { x0 - 1 };
                        let pf = if is_e { "west" } else { "east" };
                        set(px, 100, wz, sill_mat + "[facing=" + pf + ",half=top]");
                    }
                    if in_door && (wz - cz).abs() == 1 {
                        let px = if is_e { x1 + 1 } else { x0 - 1 };
                        set(px, 100, wz, trim_top_slab);
                    }
                }
            }

            // 4) Wrought-Iron Juliet Balconies (Y=100 corbels, Y=101 stairs deck, Y=102 iron_bars + corner potted flower)
            if door_balc {
                let bx = if door_side == "east" { x1 + 1 } else { x0 - 1 };
                let bf = if door_side == "east" { "west" } else { "east" };
                for bz in (cz - 2)..=(cz + 2) {
                    if bz == cz - 2 || bz == cz + 2 {
                        set(bx, 100, bz, sill_mat + "[facing=" + bf + ",half=top]");
                    }
                    set(bx, 101, bz, sill_mat + "[facing=" + bf + ",half=top]");
                    set(bx, 102, bz, "iron_bars");
                }
                set(bx, 102, cz - 2, "potted_poppy");
            }
            if plaza_balc || south_balc {
                let bz = z1 + 1;
                for bx in (cx - 2)..=(cx + 2) {
                    if bx == cx - 2 || bx == cx + 2 {
                        set(bx, 100, bz, sill_mat + "[facing=north,half=top]");
                    }
                    set(bx, 101, bz, sill_mat + "[facing=north,half=top]");
                    set(bx, 102, bz, "iron_bars");
                }
                set(cx + 2, 102, bz, "potted_cornflower");
            }
            if east_balc {
                let bx = x1 + 1;
                for bz in (cz - 2)..=(cz + 2) {
                    if bz == cz - 2 || bz == cz + 2 {
                        set(bx, 100, bz, sill_mat + "[facing=west,half=top]");
                    }
                    set(bx, 101, bz, sill_mat + "[facing=west,half=top]");
                    set(bx, 102, bz, "iron_bars");
                }
                set(bx, 102, cz - 2, "potted_allium");
            }

            // 5) Continuous Terracotta Pitched Roof (bricks / brick_stairs / terracotta / polished_granite accents — ZERO white stripes!)
            if ridge == "x" {
                for wx in (x0 + 1)..=(x1 - 1) {
                    for k in 0..=half_span {
                        let wy = wall_top + k;
                        let zn = (z0 - 1) + k;
                        let zs = (z1 + 1) - k;
                        let gh_n = (wx * 11 + wy * 5 + zn * 17).abs() % 20;
                        let gh_s = (wx * 11 + wy * 5 + zs * 17).abs() % 20;
                        let sn = if gh_n < 3 { "polished_granite_stairs[facing=south]" } else { "brick_stairs[facing=south]" };
                        let ss = if gh_s < 3 { "polished_granite_stairs[facing=north]" } else { "brick_stairs[facing=north]" };
                        let bn = if gh_n < 3 { "polished_granite" } else if gh_n < 8 { "terracotta" } else { "bricks" };
                        let bs = if gh_s < 3 { "polished_granite" } else if gh_s < 8 { "terracotta" } else { "bricks" };
                        set(wx, wy, zn, sn);
                        set(wx, wy, zs, ss);
                        if k >= 2 {
                            set(wx, wy - 1, zn, bn);
                            set(wx, wy - 1, zs, bs);
                        }
                    }
                    let pk_y = wall_top + half_span + 1;
                    let pk_h = (wx * 7 + cz * 13).abs() % 5;
                    set(wx, pk_y - 1, cz, if pk_h == 0 { "terracotta" } else { "bricks" });
                    set(wx, pk_y, cz, if pk_h == 0 { "polished_granite_slab[type=bottom]" } else { "brick_slab[type=bottom]" });
                }
                // Stepped Baroque Stone Gables on West (x0) & East (x1) Ends + Lit Attic Gable Window + 3D Pediment Frame
                for gx in [x0, x1] {
                    let g_out = if gx == x0 { x0 - 1 } else { x1 + 1 };
                    let g_f = if gx == x0 { "east" } else { "west" };
                    for wz in z0..=z1 {
                        if has_spire && (gx - spx).abs() <= 1 && (wz - spz).abs() <= 1 { continue; }
                        let dz = (wz - cz).abs();
                        let k_step = half_span + 1 - dz;
                        let top_y = wall_top + k_step;
                        for wy in (wall_top + 1)..=top_y {
                            if wz == cz && wy <= wall_top + 2 {
                                set(gx, wy, wz, "gray_stained_glass_pane");
                            } else if (wz - cz).abs() == 1 && wy <= wall_top + 2 {
                                set(gx, wy, wz, quoins);
                            } else {
                                set(gx, wy, wz, if theme == 1 || theme == 2 { "smooth_quartz" } else { "smooth_sandstone" });
                            }
                        }
                        if wz == cz {
                            set(gx, top_y + 1, wz, "stone_brick_wall");
                            set(gx, top_y + 2, wz, coping_slab);
                        } else {
                            set(gx, top_y + 1, wz, coping_slab);
                        }
                    }
                    set(g_out, wall_top + 3, cz, sill_mat + "[facing=" + g_f + ",half=top]");
                }
            } else {
                for wz in (z0 + 1)..=(z1 - 1) {
                    for k in 0..=half_span {
                        let wy = wall_top + k;
                        let xw = (x0 - 1) + k;
                        let xe = (x1 + 1) - k;
                        let gh_w = (xw * 11 + wy * 5 + wz * 17).abs() % 20;
                        let gh_e = (xe * 11 + wy * 5 + wz * 17).abs() % 20;
                        let sw = if gh_w < 3 { "polished_granite_stairs[facing=east]" } else { "brick_stairs[facing=east]" };
                        let se = if gh_e < 3 { "polished_granite_stairs[facing=west]" } else { "brick_stairs[facing=west]" };
                        let bw = if gh_w < 3 { "polished_granite" } else if gh_w < 8 { "terracotta" } else { "bricks" };
                        let be = if gh_e < 3 { "polished_granite" } else if gh_e < 8 { "terracotta" } else { "bricks" };
                        set(xw, wy, wz, sw);
                        set(xe, wy, wz, se);
                        if k >= 2 {
                            set(xw, wy - 1, wz, bw);
                            set(xe, wy - 1, wz, be);
                        }
                    }
                    let pk_y = wall_top + half_span + 1;
                    let pk_h = (cx * 7 + wz * 13).abs() % 5;
                    set(cx, pk_y - 1, wz, if pk_h == 0 { "terracotta" } else { "bricks" });
                    set(cx, pk_y, wz, if pk_h == 0 { "polished_granite_slab[type=bottom]" } else { "brick_slab[type=bottom]" });
                }
                // Stepped Baroque Stone Gables on North (z0) & South (z1) Ends + Lit Attic Gable Window + 3D Pediment Frame
                for gz in [z0, z1] {
                    let g_out = if gz == z0 { z0 - 1 } else { z1 + 1 };
                    let g_f = if gz == z0 { "south" } else { "north" };
                    for wx in x0..=x1 {
                        let dx = (wx - cx).abs();
                        let k_step = half_span + 1 - dx;
                        let top_y = wall_top + k_step;
                        for wy in (wall_top + 1)..=top_y {
                            if wx == cx && wy <= wall_top + 2 {
                                set(wx, wy, gz, "gray_stained_glass_pane");
                            } else if (wx - cx).abs() == 1 && wy <= wall_top + 2 {
                                set(wx, wy, gz, quoins);
                            } else {
                                set(wx, wy, gz, if theme == 1 || theme == 2 { "smooth_quartz" } else { "smooth_sandstone" });
                            }
                        }
                        if wx == cx {
                            set(wx, top_y + 1, gz, "stone_brick_wall");
                            set(wx, top_y + 2, gz, coping_slab);
                        } else {
                            set(wx, top_y + 1, gz, coping_slab);
                        }
                    }
                    set(cx, wall_top + 3, g_out, sill_mat + "[facing=" + g_f + ",half=top]");
                }
            }

            // 6) Sculpted Gabled Roof Dormers punched cleanly into both roof pitches
            let dm_wall = if theme == 1 || theme == 2 { "smooth_quartz" } else { "smooth_sandstone" };
            let dm_stair = if roof_accent_slate { "deepslate_tile_stairs" } else { "brick_stairs" };
            let dm_slab = if roof_accent_slate { "deepslate_tile_slab[type=bottom]" } else { "smooth_sandstone_slab[type=bottom]" };
            let dm_core = if roof_accent_slate { "deepslate_tiles" } else { "bricks" };
            if ridge == "x" {
                let north_dormers = if twin_dormers { [cx - 2, cx + 2] } else if spx == -15 { [cx - 2] } else if spx == 13 { [cx + 2] } else { [cx] };
                let south_dormers = if twin_dormers { [cx - 2, cx + 2] } else { [cx] };
                for dx_c in north_dormers {
                    for dz_off in 0..=2 {
                        let wz = z0 + dz_off;
                        for wy in (wall_top + 1)..=(wall_top + 2) {
                            set(dx_c - 1, wy, wz, if dz_off == 0 { quoins } else { dm_wall });
                            set(dx_c + 1, wy, wz, if dz_off == 0 { quoins } else { dm_wall });
                            set(dx_c, wy, wz, if dz_off == 0 { "gray_stained_glass_pane" } else { "air" });
                        }
                        set(dx_c - 1, wall_top + 3, wz, dm_stair + "[facing=east]");
                        set(dx_c + 1, wall_top + 3, wz, dm_stair + "[facing=west]");
                        set(dx_c, wall_top + 3, wz, if dz_off == 0 { dm_wall } else { dm_core });
                        set(dx_c, wall_top + 4, wz, dm_slab);
                    }
                }
                for dx_c in south_dormers {
                    for dz_off in 0..=2 {
                        let wz = z1 - dz_off;
                        for wy in (wall_top + 1)..=(wall_top + 2) {
                            set(dx_c - 1, wy, wz, if dz_off == 0 { quoins } else { dm_wall });
                            set(dx_c + 1, wy, wz, if dz_off == 0 { quoins } else { dm_wall });
                            set(dx_c, wy, wz, if dz_off == 0 { "gray_stained_glass_pane" } else { "air" });
                        }
                        set(dx_c - 1, wall_top + 3, wz, dm_stair + "[facing=east]");
                        set(dx_c + 1, wall_top + 3, wz, dm_stair + "[facing=west]");
                        set(dx_c, wall_top + 3, wz, if dz_off == 0 { dm_wall } else { dm_core });
                        set(dx_c, wall_top + 4, wz, dm_slab);
                    }
                }
            } else {
                for dz_c in [cz] {
                    for dx_off in 0..=2 {
                        let wx = x0 + dx_off;
                        for wy in (wall_top + 1)..=(wall_top + 2) {
                            set(wx, wy, dz_c - 1, if dx_off == 0 { quoins } else { dm_wall });
                            set(wx, wy, dz_c + 1, if dx_off == 0 { quoins } else { dm_wall });
                            set(wx, wy, dz_c, if dx_off == 0 { "gray_stained_glass_pane" } else { "air" });
                        }
                        set(wx, wall_top + 3, dz_c - 1, dm_stair + "[facing=south]");
                        set(wx, wall_top + 3, dz_c + 1, dm_stair + "[facing=north]");
                        set(wx, wall_top + 3, dz_c, if dx_off == 0 { dm_wall } else { dm_core });
                        set(wx, wall_top + 4, dz_c, dm_slab);
                    }
                    for dx_off in 0..=2 {
                        let wx = x1 - dx_off;
                        for wy in (wall_top + 1)..=(wall_top + 2) {
                            set(wx, wy, dz_c - 1, if dx_off == 0 { quoins } else { dm_wall });
                            set(wx, wy, dz_c + 1, if dx_off == 0 { quoins } else { dm_wall });
                            set(wx, wy, dz_c, if dx_off == 0 { "gray_stained_glass_pane" } else { "air" });
                        }
                        set(wx, wall_top + 3, dz_c - 1, dm_stair + "[facing=south]");
                        set(wx, wall_top + 3, dz_c + 1, dm_stair + "[facing=north]");
                        set(wx, wall_top + 3, dz_c, if dx_off == 0 { dm_wall } else { dm_core });
                        set(wx, wall_top + 4, dz_c, dm_slab);
                    }
                }
            }

            // 7) 2F & Attic Warm Interior Lighting (grounded lanterns so every window & dormer glows softly at dusk/night)
            set(cx - 1, wall_top - 1, cz, "lantern[hanging=true]");
            set(cx + 1, wall_top - 1, cz, "lantern[hanging=true]");
            if get(cx, wall_top, cz) == "oak_planks" {
                set(cx, wall_top + 1, cz, "ochre_froglight");
                if ridge == "x" {
                    set(cx, wall_top + 1, z0 + 2, "lantern");
                    set(cx, wall_top + 1, z1 - 2, "lantern");
                } else {
                    set(x0 + 2, wall_top + 1, cz, "lantern");
                    set(x1 - 2, wall_top + 1, cz, "lantern");
                }
            }

            // 8) Twin Chambord Charcoal-Slate Corner Mini-Spirelets (mitered pyramid cone + brass lightning-rod needle finial)
            if has_spire {
                for sx in (spx - 1)..=(spx + 1) {
                    for sz in (spz - 1)..=(spz + 1) {
                        set(sx, 105, sz, dm_wall);
                        let is_c = sx != spx && sz != spz;
                        for wy in 106..=108 {
                            if sx == spx && sz == spz {
                                set(sx, wy, sz, "air");
                            } else if is_c {
                                set(sx, wy, sz, "quartz_pillar");
                            } else {
                                set(sx, wy, sz, "gray_stained_glass_pane");
                            }
                        }
                        set(sx, 109, sz, dm_wall);
                        set(sx, 110, sz, "deepslate_tiles");
                    }
                }
                set(spx, 106, spz, "ochre_froglight");
                set(spx, 108, spz, "lantern[hanging=true]");
                // 5x5 flaring charcoal-slate roof skirt at Y=110 with stair corners so auto_stairs miters pyramid cleanly
                for d in -2..=2 {
                    set(spx + d, 110, spz - 2, "deepslate_tile_stairs[facing=south]");
                    set(spx + d, 110, spz + 2, "deepslate_tile_stairs[facing=north]");
                    set(spx - 2, 110, spz + d, "deepslate_tile_stairs[facing=east]");
                    set(spx + 2, 110, spz + d, "deepslate_tile_stairs[facing=west]");
                }
                // 3x3 steep charcoal cone at Y=111..112
                for sx in (spx - 1)..=(spx + 1) {
                    for sz in (spz - 1)..=(spz + 1) {
                        if sx == spx && sz == spz {
                            set(sx, 111, sz, "deepslate_tiles");
                            set(sx, 112, sz, "deepslate_tiles");
                        } else if sx == spx {
                            let fz = if sz < spz { "south" } else { "north" };
                            set(sx, 111, sz, "deepslate_tile_stairs[facing=" + fz + "]");
                            set(sx, 112, sz, "deepslate_tile_slab[type=bottom]");
                        } else if sz == spz {
                            let fx = if sx < spx { "east" } else { "west" };
                            set(sx, 111, sz, "deepslate_tile_stairs[facing=" + fx + "]");
                            set(sx, 112, sz, "deepslate_tile_slab[type=bottom]");
                        } else {
                            let fz = if sz < spz { "south" } else { "north" };
                            set(sx, 111, sz, "deepslate_tile_stairs[facing=" + fz + "]");
                        }
                    }
                }
                set(spx, 113, spz, "deepslate_tile_wall");
                set(spx, 114, spz, "deepslate_tile_wall");
                set(spx, 115, spz, "lightning_rod[facing=up]");
            }
        }
        """,
        label="stage_c_prague_townhouses",
    )

    # 2. European Covered Market Loggia / Living Services Pavilion (Zone 5: cx=-20, cz=-1, X[-24..-16], Z[-3..+1])
    rhai(
        mcp,
        """
        for wx in -24..=-16 {
            for wz in -3..=1 {
                let is_edge = wx == -24 || wx == -16 || wz == -3 || wz == 1;
                set(wx, 96, wz, if is_edge { "stone_bricks" } else { "polished_andesite" });
                let is_post = (wx == -24 || wx == -20 || wx == -16) && (wz == -3 || wz == 1);
                if is_post {
                    set(wx, 97, wz, "stone_bricks");
                    for wy in 98..=100 { set(wx, wy, wz, "quartz_pillar"); }
                }
                if is_edge || wz == -1 {
                    set(wx, 101, wz, "smooth_sandstone");
                }
                if wx == -24 || wx == -16 {
                    if wz == -1 {
                        set(wx, 102, wz, "smooth_sandstone");
                        set(wx, 103, wz, "smooth_sandstone");
                        set(wx, 104, wz, "chiseled_stone_bricks");
                        set(wx, 105, wz, "smooth_sandstone_slab[type=bottom]");
                    } else if wz == -2 || wz == 0 {
                        set(wx, 102, wz, "smooth_sandstone");
                        set(wx, 103, wz, "smooth_sandstone_slab[type=bottom]");
                    }
                }
            }
        }
        // Arch brackets flanking posts at Y=100 (leaving Y=97..99 wide open on all 4 sides)
        for pz in [-3, 1] {
            set(-23, 100, pz, "smooth_sandstone_stairs[facing=west,half=top]");
            set(-21, 100, pz, "smooth_sandstone_stairs[facing=east,half=top]");
            set(-19, 100, pz, "smooth_sandstone_stairs[facing=west,half=top]");
            set(-17, 100, pz, "smooth_sandstone_stairs[facing=east,half=top]");
        }
        for px in [-24, -16] {
            set(px, 100, -2, "smooth_sandstone_stairs[facing=north,half=top]");
            set(px, 100, 0, "smooth_sandstone_stairs[facing=south,half=top]");
        }
        // Continuous Terracotta Pitched Roof (Y=102..105, zero white stripes)
        for wx in -25..=-15 {
            for k in 0..=2 {
                let wy = 102 + k;
                let zn = -4 + k;
                let zs = 2 - k;
                let h = (wx * 7 + k * 11).abs() % 10;
                set(wx, wy, zn, if h == 0 { "polished_granite_stairs[facing=south]" } else { "brick_stairs[facing=south]" });
                set(wx, wy, zs, if h == 1 { "polished_granite_stairs[facing=north]" } else { "brick_stairs[facing=north]" });
                if k == 2 && wx >= -23 && wx <= -17 {
                    set(wx, 103, zn, "bricks");
                    set(wx, 103, zs, "bricks");
                }
            }
            set(wx, 104, -1, "bricks");
            set(wx, 105, -1, "brick_slab[type=bottom]");
        }
        set(-22, 97, -1, "crafting_table");
        set(-21, 97, -1, "smithing_table");
        set(-22, 97, 0, "loom[facing=east]");
        set(-18, 97, -2, "chest[facing=south]");
        set(-18, 97, 0, "barrel[facing=up]");
        set(-20, 100, -1, "lantern[hanging=true]");
        set(-18, 100, -1, "lantern[hanging=true]");
        """,
        label="zone5_living_pavilion",
    )

    # 2b. Open North European Parterre Gardens & NW Sakura Overlook Soil Beds (laid before TREES)
    rhai(
        mcp,
        """
        // Clear any leftover stone strips & lay West North Parterre (X=-28..-6, Z=-31..-7) and East North Parterre (X=6..24, Z=-31..-7)
        for wx in -28..=-6 {
            for wz in -31..=-7 {
                for cy in 97..=101 { set(wx, cy, wz, "air"); }
                let is_rim = wx == -28 || wx == -6 || wz == -31 || wz == -7;
                let on_path = (wx >= -18 && wx <= -16) || (wz >= -19 && wz <= -17);
                if on_path {
                    set(wx, 96, wz, "polished_andesite");
                } else if is_rim {
                    set(wx, 96, wz, "tuff_bricks");
                } else {
                    set(wx, 96, wz, if (wx + wz).abs() % 4 == 0 { "moss_block" } else { "grass_block" });
                }
            }
        }
        for wx in 6..=24 {
            for wz in -31..=-7 {
                for cy in 97..=101 { set(wx, cy, wz, "air"); }
                let is_rim = wx == 6 || wx == 24 || wz == -31 || wz == -7;
                let on_path = (wx >= 14 && wx <= 16) || (wz >= -19 && wz <= -17);
                if on_path {
                    set(wx, 96, wz, "polished_andesite");
                } else if is_rim {
                    set(wx, 96, wz, "tuff_bricks");
                } else {
                    set(wx, 96, wz, if (wx + wz).abs() % 4 == 0 { "moss_block" } else { "grass_block" });
                }
            }
        }
        // NW Sakura Overlook lawn (X=-44..-32, Z=-31..-21, freed after shifting viaduct up to Y=101 skybridge)
        for wx in -44..=-32 {
            for wz in -31..=-21 {
                if wx == -44 || wx == -32 || wz == -31 || wz == -21 {
                    set(wx, 96, wz, "tuff_bricks");
                } else {
                    set(wx, 96, wz, if (wx + wz).abs() % 3 == 0 { "moss_block" } else { "grass_block" });
                }
            }
        }
        // Clean paved north garden apron at Z=-35..-32 linking West Alley, North Grand Staircase, East Promenade & NE Park (clear of bridge steps X<=-39)
        for wz in -35..=-32 {
            for wx in -38..=30 {
                if wx.abs() <= 6 { continue; }
                set(wx, 96, wz, "polished_andesite");
            }
        }
        // Twin Sunken Floral Reflection Basins (West: X=-14..-10 Z=-15..-11, East: X=9..13 Z=-15..-11)
        for bx0 in [-14, 9] {
            for dx in 0..=4 {
                for dz in 0..=4 {
                    let wx = bx0 + dx;
                    let wz = -15 + dz;
                    let rim = dx == 0 || dx == 4 || dz == 0 || dz == 4;
                    if rim {
                        set(wx, 96, wz, "tuff_bricks");
                        set(wx, 95, wz, "tuff_bricks");
                    } else {
                        set(wx, 95, wz, if dx == 2 && dz == 2 { "sea_lantern" } else { "stone_bricks" });
                        set(wx, 96, wz, "water[level=0]");
                    }
                }
            }
            set(bx0 + 1, 97, -14, "lily_pad");
            set(bx0 + 3, 97, -12, "lily_pad");
        }
        """,
        label="stage_c_north_parterre_soil",
    )

    # 3. Main Street Striped Awnings, Streetlamps, Terraced West Gardens & Cliff Vine Curtains
    rhai(
        mcp,
        """
        // Main Street Market Stalls with striped canopies, crate/produce goods & flowerboxes
        for z_mid in [16, 28] {
            for side in [-1, 1] {
                let x_post = side * 6;
                let xs = if side < 0 { -8 } else { 6 };
                let xe = if side < 0 { -6 } else { 8 };
                for dz in [-2, 2] {
                    set(x_post, 97, z_mid + dz, "dark_oak_fence");
                    set(x_post, 98, z_mid + dz, "dark_oak_fence");
                    set(side * 8, 97, z_mid + dz, "dark_oak_fence");
                    set(side * 8, 98, z_mid + dz, "dark_oak_fence");
                }
                for bz in (z_mid - 2)..=(z_mid + 2) {
                    set(x_post, 99, bz, "stripped_spruce_log[axis=z]");
                    for bx in xs..=xe {
                        if bx == x_post { continue; }
                        let stripe = (bz - z_mid).abs() % 2 == 0;
                        let cloth = if stripe { if side < 0 { "pink_wool" } else { "red_wool" } } else { "white_wool" };
                        let roof_y = if bx.abs() == 8 { 100 } else { 99 };
                        set(bx, roof_y, bz, cloth);
                    }
                }
                set(x_post, 98, z_mid + 1, "lantern[hanging=true]");
                set(side * 8, 97, z_mid - 1, if side < 0 { "hay_block" } else { "melon" });
                set(side * 8, 97, z_mid, "barrel[facing=up]");
                set(side * 8, 97, z_mid + 1, "crafting_table");
                set(side * 7, 97, z_mid, if side < 0 { "potted_poppy" } else { "potted_cornflower" });
            }
        }
        // Main Street Flower Boxes (X=±5 curb accent) & Streetlamp Posts (clear of Z=21..22 & Z=35..38 cross-lanes)
        for lz in [-24, -15, 14, 25, 33, 41] {
            for lx in [-5, 5] {
                set(lx, 97, lz, "tuff_bricks");
                set(lx, 98, lz, "dark_oak_fence");
                set(lx, 99, lz, "lantern");
            }
        }
        for fz in [12, 20, 33] {
            for fx in [-6, 6] {
                set(fx, 97, fz, "moss_block");
                set(fx, 98, fz, if fz % 2 == 0 { "flowering_azalea_leaves[persistent=true]" } else { "potted_poppy" });
            }
        }
        // Overhead Festive Boulevard Garland Arches (Z=34, 24, -16) leaving Y=97..103 completely clear
        for gz in [34, 24, -16] {
            for sx in [-5, 5] {
                set(sx, 97, gz, "tuff_bricks");
                for gy in 98..=103 { set(sx, gy, gz, "dark_oak_fence"); }
                set(sx, 104, gz, "tuff_bricks");
            }
            for gx in [-4, -3, 3, 4] { set(gx, 104, gz, "dark_oak_fence"); }
            for gx in [-3, 3] { set(gx, 105, gz, "dark_oak_fence"); }
            for gx in -2..=2 {
                set(gx, 105, gz, if gx == 0 || gx.abs() == 2 { "stripped_spruce_log[axis=x]" } else { "spruce_slab[type=top]" });
            }
            set(-2, 104, gz, "lantern[hanging=true]");
            set(2, 104, gz, "lantern[hanging=true]");
            set(0, 104, gz, "soul_lantern[hanging=true]");
        }

        // Far-West Terraced Flower & Azure Gardens (X=-72..-69, Z=-13..+13) preserving West Cliff Promenade (X=-75..-73)
        for wx in -72..=-69 {
            for wz in -13..=13 {
                if get(wx, 96, wz) == "air" { continue; }
                set(wx, 97, wz, if wx == -72 { "tuff_bricks" } else if (wx + wz) % 3 == 0 { "moss_block" } else { "grass_block" });
                if wz == 0 && wx == -72 {
                    set(wx, 97, wz, "stone_brick_stairs[facing=east]");
                } else if wz.abs() % 4 == 0 {
                    set(wx, 98, wz, "tuff_bricks");
                    if wx == -70 && (wz == -8 || wz == 8) {
                        set(wx, 99, wz, "lantern");
                    }
                } else if wx != -72 {
                    let flw = if (wx + wz) % 3 == 0 { "flowering_azalea_leaves[persistent=true]" } else if (wx + wz) % 2 == 0 { "cornflower" } else { "poppy" };
                    set(wx, 98, wz, flw);
                }
            }
        }
        set(-70, 98, 0, "tuff_bricks");
        set(-70, 99, 0, "lantern");

        // Courtyard Azalea Planters & Cherry Petal Scatter (safe off-path placement)
        for pt in [[-46, -22], [-58, -20], [38, -32], [52, 37], [52, -29], [-30, 44], [30, 44]] {
            let px = pt[0];
            let pz = pt[1];
            set(px, 97, pz, "flowering_azalea_leaves[persistent=true]");
            set(px + 1, 97, pz, "azalea_leaves[persistent=true]");
        }
        for cp in [[-52, -21, 96], [-65, -19, 96], [-35, 46, 96], [35, 46, 96], [56, 38, 96], [-79, -70, 108]] {
            let cx_p = cp[0];
            let cz_p = cp[1];
            let sy = cp[2];
            for dx in -4..=4 {
                for dz in -4..=4 {
                    if dx * dx + dz * dz <= 18 && (dx + dz * 3).abs() % 4 == 0 {
                        let sup = get(cx_p + dx, sy, cz_p + dz);
                        if (sup.contains("grass_block") || sup.contains("moss_block")) && get(cx_p + dx, sy + 1, cz_p + dz) == "air" {
                            set(cx_p + dx, sy + 1, cz_p + dz, "pink_petals[flower_amount=3,facing=south]");
                        }
                    }
                }
            }
        }

        // Lush Hanging Cliff Greenery & Multi-Length Vines along perimeter ledges (clear of bridge, viaduct & waterfall)
        for wx in -78..=78 {
            if wx >= -57 && wx <= -48 { continue; }
            for wz in -54..=60 {
                if wx >= -7 && wx <= 7 && wz >= 46 { continue; }
                if wx <= -28 && wz <= -30 { continue; }
                let er2 = ((wx * 1.0) / 82.0) * ((wx * 1.0) / 82.0) + (((wz - 4) * 1.0) / 58.0) * (((wz - 4) * 1.0) / 58.0);
                if er2 >= 0.94 && er2 <= 1.02 && (wx * 7 + wz * 13).abs() % 7 == 0 {
                    if get(wx, 95, wz) != "air" && get(wx, 95, wz + 1) == "air" {
                        if (wx + wz).abs() % 3 == 0 && get(wx, 96, wz + 1) == "air" {
                            set(wx, 96, wz + 1, "flowering_azalea_leaves[persistent=true]");
                        }
                        let vlen = 4 + ((wx.abs() + wz.abs()) % 6);
                        for k in 0..vlen {
                            let vy = 95 - k;
                            if get(wx, vy, wz + 1) == "air" {
                                set(wx, vy, wz + 1, "vine[north=true]");
                            }
                        }
                    }
                }
            }
        }
        """,
        label="stage_c_details",
    )

    # 4. Market Stall Header Signs (mounted on X=±6 spruce awning fascia beams at Y=99) & Verified Trees + 1x1 Chimneys
    for sx, sz, face, lines in [
        (-5, 16, "east", ["千灯市集", "道具补给铺", "", ""]),
        (5, 16, "west", ["炼金工坊", "武器与护甲", "", ""]),
        (-5, 28, "east", ["花茶与烘焙", "Tea & Bakery", "", ""]),
        (5, 28, "west", ["旅人公会", "Adventurer Shop", "", ""]),
    ]:
        call(
            mcp,
            "ouranix_set_block_entity",
            {
                "x": sx,
                "y": 99,
                "z": sz,
                "block": f"oak_wall_sign[facing={face}]",
                "front_lines": lines,
                "glowing": True,
                "text_color": "black",
            },
        )

    for sp, tx, ty, tz, th, tseed, _host in TREES:
        call(
            mcp,
            "ouranix_build_structure",
            {"kind": "tree", "species": sp, "x": tx, "y": ty, "z": tz, "h": th, "seed": tseed},
        )

    # Hand-sculpted root flares & hanging blossom tassels on the 5 foreground cherry trees
    rhai(
        mcp,
        """
        for ct in [[-35, 97, 46], [35, 97, 46], [56, 97, 38], [-52, 97, -21], [-65, 97, -19], [-23, 97, -25], [20, 97, -25], [-38, 97, -26]] {
            let cx = ct[0];
            let cy = ct[1];
            let cz = ct[2];
            for ro in [[-1, 0], [1, 0], [0, 1]] {
                let rx = cx + ro[0];
                let rz = cz + ro[1];
                let sup = get(rx, cy - 1, rz);
                if (sup.contains("grass") || sup.contains("moss") || sup.contains("dirt")) && get(rx, cy, rz) == "air" {
                    set(rx, cy, rz, "cherry_wood");
                }
            }
            for dy in [3, 4] {
                let ly = cy + dy;
                for dx in -3..=3 {
                    for dz in -3..=3 {
                        let d2 = dx * dx + dz * dz;
                        if d2 >= 4 && d2 <= 10 && (dx + dz * 2 + dy).abs() % 4 == 0 {
                            let wx = cx + dx;
                            let wz = cz + dz;
                            if get(wx, ly + 1, wz).contains("cherry_leaves") && get(wx, ly, wz) == "air" && get(wx, ly - 1, wz) == "air" {
                                set(wx, ly, wz, if (dx + dz).abs() % 2 == 0 { "cherry_leaves[persistent=true]" } else { "pink_stained_glass_pane" });
                            }
                        }
                    }
                }
            }
        }
        """,
        label="stage_c_cherry_blossom_polish",
    )

    build_scene_props_and_gardens(mcp)

    # 4a. North European Parterre Garden Architecture: Reading Pergola, Vista Benches, Hedges & Wildflowers (placed post-trees)
    rhai(
        mcp,
        """
        // West Garden Reading Pergola (X=-14..-10, Z=-27..-23)
        for dx in [-2, 2] {
            for dz in [-2, 2] {
                set(-12 + dx, 97, -25 + dz, "tuff_bricks");
                set(-12 + dx, 98, -25 + dz, "stone_brick_wall");
                set(-12 + dx, 99, -25 + dz, "stone_brick_wall");
            }
        }
        for wx in -14..=-10 {
            for wz in -27..=-23 {
                if wz == -25 && wx >= -13 && wx <= -11 {
                    set(wx, 100, wz, "spruce_planks");
                } else if wx == -14 || wx == -10 || wz == -27 || wz == -23 || ((wx + 12).abs() == 1) {
                    set(wx, 100, wz, "spruce_slab[type=bottom]");
                }
            }
        }
        set(-12, 99, -25, "lantern[hanging=true]");
        set(-12, 97, -27, "spruce_stairs[facing=south]");
        set(-12, 97, -23, "spruce_stairs[facing=north]");

        // Vista Benches overlooking Sunken Basins, Gardens & NW Skybridge Overlook
        set(-13, 97, -9, "spruce_stairs[facing=north]");
        set(-11, 97, -9, "spruce_stairs[facing=north]");
        set(10, 97, -9, "spruce_stairs[facing=north]");
        set(12, 97, -9, "spruce_stairs[facing=north]");
        set(9, 97, -26, "spruce_stairs[facing=south]");
        set(11, 97, -26, "spruce_stairs[facing=south]");
        set(-35, 97, -30, "spruce_stairs[facing=south]");
        set(-34, 97, -30, "spruce_stairs[facing=south]");

        // Parterre Garden Lamp Posts along cross-walks
        for lp in [[-15, -20], [-26, -20], [13, -20], [23, -20], [-33, -30]] {
            set(lp[0], 97, lp[1], "tuff_bricks");
            set(lp[0], 98, lp[1], "dark_oak_fence");
            set(lp[0], 99, lp[1], "lantern");
        }

        // Azalea Topiary Bushes, Flowerbeds & Cherry Petals across both North Parterres + NW Overlook (skipping trunks & paths)
        for hz in [-29, -21, -15, -9] {
            for hx in [-27, -7, 7, 23] {
                if (hx + 23).abs() <= 2 && (hz + 25).abs() <= 2 { continue; }
                if (hx - 20).abs() <= 2 && (hz + 25).abs() <= 2 { continue; }
                if (hx + 23).abs() <= 2 && (hz + 12).abs() <= 2 { continue; }
                if (hx - 20).abs() <= 2 && (hz + 12).abs() <= 2 { continue; }
                let sup = get(hx, 96, hz);
                if (sup == "grass_block" || sup == "moss_block") && get(hx, 97, hz) == "air" {
                    set(hx, 97, hz, "flowering_azalea_leaves[persistent=true]");
                }
            }
        }
        for wx in -43..=23 {
            for wz in -30..=-8 {
                let in_zone = (wx >= -27 && wx <= -7) || (wx >= 7 && wx <= 23) || (wx >= -43 && wx <= -33 && wz >= -30 && wz <= -22);
                if !in_zone { continue; }
                let sup = get(wx, 96, wz);
                if (sup == "grass_block" || sup == "moss_block") && get(wx, 97, wz) == "air" {
                    let h = (wx * 7 + wz * 13).abs() % 11;
                    if h == 0 {
                        set(wx, 97, wz, "poppy");
                    } else if h == 3 {
                        set(wx, 97, wz, "cornflower");
                    } else if h == 6 {
                        set(wx, 97, wz, "oxeye_daisy");
                    } else if h == 9 {
                        set(wx, 97, wz, "pink_petals[flower_amount=3,facing=south]");
                    }
                }
            }
        }
        """,
        label="stage_c_north_parterre_props",
    )

    # 4b. Themed Shop Interiors (4 focused boutique shops) + Recessed Ceiling Hanging Lanterns
    rhai(
        mcp,
        """
        let houses = [
            [-18, 29, 12, 8, "red_carpet"],
            [-19, 15, 10, 8, "white_carpet"],
            [17, 29, 10, 8, "red_carpet"],
            [16, 16, 9, 6, "white_carpet"]
        ];
        for h in houses {
            let hx = h[0];
            let hz = h[1];
            let rx = (h[2] / 2) - 2;
            let rz = (h[3] / 2) - 2;
            let carpet = h[4];
            for wx in (hx - rx)..=(hx + rx) {
                for wz in (hz - rz)..=(hz + rz) {
                    if get(wx, 96, wz) != "air" && get(wx, 97, wz) == "air" {
                        set(wx, 97, wz, carpet);
                    }
                    for wy in 100..=105 {
                        if get(wx, wy, wz) == "ochre_froglight" && get(wx, wy - 1, wz) == "air" {
                            if get(wx, wy + 1, wz) != "air" && (wx - hx).abs() <= 2 && (wz - hz).abs() <= 2 {
                                set(wx, wy, wz, "lantern[hanging=true]");
                            } else {
                                set(wx, wy, wz, "air");
                            }
                        }
                    }
                }
            }
            if get(hx, 96, hz) != "air" {
                let ceiling_y = -1;
                for cy in 101..=105 {
                    let cb = get(hx, cy, hz);
                    if cb != "air" && cb != "chain" && !cb.starts_with("lantern") {
                        ceiling_y = cy;
                        break;
                    }
                }
                if ceiling_y >= 103 && get(hx, ceiling_y - 1, hz) == "air" && get(hx, ceiling_y - 2, hz) == "air" {
                    set(hx, ceiling_y - 1, hz, "chain");
                    set(hx, ceiling_y - 2, hz, "lantern[hanging=true]");
                } else if ceiling_y >= 101 && get(hx, ceiling_y - 1, hz) == "air" {
                    set(hx, ceiling_y - 1, hz, "lantern[hanging=true]");
                }
            }
        }
        // 1) west_shop_south (-18, 29): Tea & Bakery
        if get(-21, 97, 27) == "air" || get(-21, 97, 27).contains("carpet") {
            set(-21, 97, 27, "smoker[facing=south]");
            set(-21, 97, 28, "spruce_planks"); set(-21, 98, 28, "cake");
            set(-21, 97, 29, "spruce_planks"); set(-21, 98, 29, "potted_poppy");
            set(-21, 97, 30, "barrel[facing=up]");
            set(-21, 98, 30, "lantern");
            set(-20, 97, 31, "bookshelf"); set(-20, 98, 31, "lantern");
            set(-17, 97, 27, "spruce_stairs[facing=south]");
            set(-17, 97, 31, "spruce_stairs[facing=north]");
        }
        // 2) west_shop_mid (-19, 15): Starlight Enchanting & Library
        if get(-22, 96, 15) != "air" {
            for wz in 13..=17 {
                set(-22, 97, wz, "bookshelf");
                if wz != 15 { set(-22, 98, wz, "bookshelf"); }
            }
            set(-21, 97, 13, "bookshelf"); set(-20, 97, 13, "bookshelf");
            set(-21, 97, 17, "bookshelf"); set(-20, 97, 17, "bookshelf");
            set(-19, 97, 15, "enchanting_table");
            set(-18, 97, 13, "cartography_table");
            set(-18, 97, 17, "lectern[facing=north]");
            set(-22, 99, 13, "lantern");
            set(-22, 99, 17, "lantern");
        }
        // 3) east_shop_south (17, 29): Adventurer Guild Reception
        if get(20, 96, 29) != "air" {
            set(20, 97, 27, "bookshelf"); set(20, 98, 27, "lantern");
            set(20, 97, 28, "spruce_planks");
            set(20, 97, 29, "lectern[facing=west]");
            set(20, 97, 30, "spruce_planks");
            set(20, 97, 31, "bookshelf"); set(20, 98, 31, "lantern");
            set(18, 97, 31, "chest[facing=north]");
            set(17, 97, 27, "spruce_stairs[facing=south]");
            set(18, 97, 27, "spruce_stairs[facing=south]");
        }
        // 4) east_shop_mid (16, 16): Alchemy & Battle Forging
        if get(19, 96, 16) != "air" {
            set(19, 97, 15, "spruce_planks"); set(19, 98, 15, "brewing_stand");
            set(19, 97, 16, "cauldron");
            set(19, 97, 17, "blast_furnace[facing=west,lit=true]");
            set(18, 97, 14, "smithing_table");
            set(17, 97, 14, "anvil[facing=west]");
            set(18, 97, 18, "grindstone[face=floor,facing=north]");
            set(17, 97, 18, "bookshelf"); set(17, 98, 18, "lantern");
        }
        """,
        label="stage_c_interiors",
    )

    # Four slender 1x1 European brick/stone chimneys grounded through the 4 boutique terracotta roof pitches
    rhai(
        mcp,
        """
        for ch in [[-22, 106, 27, 111], [-22, 107, 17, 112], [20, 106, 27, 111], [19, 107, 17, 111]] {
            let cx = ch[0];
            let sy = ch[1];
            let cz = ch[2];
            let ty = ch[3];
            for y in sy..=(ty - 2) {
                set(cx, y, cz, "bricks");
            }
            set(cx, ty - 1, cz, "stone_bricks");
            set(cx, ty, cz, "campfire[lit=true]");
            set(cx - 1, ty, cz, "spruce_trapdoor[facing=west,open=true]");
            set(cx + 1, ty, cz, "spruce_trapdoor[facing=east,open=true]");
        }
        """,
        label="stage_c_slender_chimneys",
    )

    # 5. Resolve first, then sanitize any slab/fence/air-supported standing lanterns via audit_floating coords
    call(
        mcp,
        "ouranix_resolve_world",
        {"auto_stairs": True, "auto_leaves": True, "auto_waterlog": True, "auto_seal_roof": True, "seal_block": PAL["plinth"]},
    )
    for _pass in range(2):
        fl = call(mcp, "ouranix_inspect_region", {"mode": "audit_floating", "largest_is_grounded": True})
        viols = (fl.get("json") or {}).get("attachment_violations") or []
        coords = [v["pos"] for v in viols if "lantern" in str(v.get("block", "")).lower()]
        if not coords:
            break
        pts_lit = ", ".join(f"[{p[0]}, {p[1]}, {p[2]}]" for p in coords)
        rhai(
            mcp,
            f"""
            for p in [{pts_lit}] {{
                let x = p[0];
                let y = p[1];
                let z = p[2];
                let b = get(x, y, z);
                if b.contains("lantern") && !b.contains("hanging=true") && !b.contains("sea_lantern") && !b.contains("jack_o_lantern") {{
                    let abv = get(x, y + 1, z);
                    let can_hang = abv != "air" && !abv.contains("leaves") && !abv.contains("lantern") && !abv.contains("carpet") && !abv.contains("slab") && !abv.contains("stairs");
                    if can_hang {{
                        set(x, y, z, if b.contains("soul") {{ "soul_lantern[hanging=true]" }} else {{ "lantern[hanging=true]" }});
                    }} else {{
                        set(x, y, z, "air");
                    }}
                }}
            }}
            """,
            label=f"stage_c_lantern_sanitizer_{_pass}",
        )
    if capture_previews:
        capture(mcp, "v3_stage_c_pano.png", [105, 162, 138], [-10, 108, -16], quality="vanilla", time_of_day="day")


def verify_maid_arena(mcp: OuranixMCP) -> Dict[str, Any]:
    """Verify 21x21 flat combat floor at (50,95,4) and unobstructed west arena portal."""
    checks = [
        ("floor_21x21", [40, 95, -6, 60, 95, 14], 441, 0),
        ("airspace_21x21_y96_115", [40, 96, -6, 60, 115, 14], 0, 8820),
        ("west_portal_floor", [25, 96, 1, 32, 96, 5], 40, 0),
        ("west_portal_clearance", [25, 97, 1, 32, 101, 5], 0, 200),
    ]
    results: Dict[str, Any] = {}
    for label, bounds, exp_non_air, exp_air in checks:
        res = call(mcp, "ouranix_inspect_region", {"mode": "palette_stats", "bounds": bounds, "top_n": 20})
        data = res.get("json") or {}
        got_non_air = int(data.get("non_air_blocks", -1))
        got_air = int(data.get("air_blocks", -1))
        if got_non_air != exp_non_air or got_air != exp_air:
            raise RuntimeError(
                f"Maid arena check '{label}' failed for bounds={bounds}: "
                f"expected non_air={exp_non_air}/air={exp_air}, got non_air={got_non_air}/air={got_air}"
            )
        results[label] = {"bounds": bounds, "non_air_blocks": got_non_air, "air_blocks": got_air}

    coords = {
        "center": [50, 95, 4],
        "inner_square_21x21": [40, 95, -6, 60, 95, 14],
        "combat_oval_semi_axes": [14.2, 18.2],
        "red_corner": [40, 95, 4],
        "blue_corner": [60, 95, 4],
        "west_entrance": [26, 96, 3],
    }
    print(f"[ARENA_VERIFIED] {json.dumps(results, ensure_ascii=False)}")
    return {"checks": results, "coordinates": coords}


def apply_chambord_prague_palette(mcp: OuranixMCP) -> None:
    """Apply Scheme C material palette: Chambord ivory-limestone facades and charcoal-slate white-trimmed landmark spires (street townhouses are pre-built bespoke)."""
    facade_boxes = [
        ("gatehouse_main", [-25, 97, 41, 25, 120, 55]),
        ("north_colonnade", [-12, 102, -46, 12, 118, -38]),
        ("west_gallery", [-68, 99, -13, -38, 122, 9]),
        ("sw_gazebo", [-68, 97, 18, -58, 112, 26]),
        ("nw_spire", [-78, 110, -82, -54, 175, -58]),
        ("maid_arena_walls", [25, 97, -25, 75, 118, 33]),
    ]
    world_upper_box = [-87, 97, -104, 76, 175, 110]

    def rep(box: List[int], src: str | List[str], *, to: Optional[str] = None, to_palette: Optional[List[str]] = None, noise_scale: float = 0.0, seed: int = 2026) -> None:
        args: Dict[str, Any] = {
            "bounds": box,
            "from": src,
            "preserve_properties": True,
            "seed": seed,
        }
        if to_palette is not None:
            args["to_palette"] = to_palette
            if noise_scale > 0.0:
                args["noise_scale"] = noise_scale
        elif to is not None:
            args["to"] = to
        else:
            raise ValueError("Specify to or to_palette")
        call(mcp, "ouranix_replace_blocks", args)

    # 1. Landmark facades so crisp ivory limestone replaces heavy timber & dark tuff bases cleanly
    for name, box in facade_boxes:
        rep(box, "dark_oak_log", to="quartz_pillar")
        beam_box = [box[0], max(100, box[1]), box[2], box[3], box[4], box[5]]
        if beam_box[1] <= beam_box[4]:
            rep(beam_box, "stripped_spruce_log", to="smooth_quartz")
        rep(box, "tuff_bricks", to_palette=["polished_diorite", "diorite", "stone_bricks"], noise_scale=0.16)
        warm_min_y = 101 if name == "maid_arena_walls" else box[1]
        warm_box = [box[0], warm_min_y, box[2], box[3], box[4], box[5]]
        rep(warm_box, "smooth_sandstone", to_palette=["calcite", "calcite", "smooth_quartz", "quartz_bricks"], noise_scale=0.16)

    # 2. Landmark roofs -> charcoal deepslate tiles with crisp white smooth_quartz ridges
    rep(world_upper_box, "dark_prismarine", to="deepslate_tiles")
    rep(world_upper_box, "dark_prismarine_stairs", to="deepslate_tile_stairs")
    rep(world_upper_box, "dark_prismarine_slab", to="deepslate_tile_slab")
    rep(world_upper_box, "weathered_cut_copper", to="smooth_quartz")
    rep(world_upper_box, "prismarine_bricks", to="deepslate_bricks")


def stage_d_polish_and_export(mcp: OuranixMCP, layout_summary: Optional[Dict[str, Any]] = None) -> None:
    """Stage D: Cladding, baked-AO weathering, Scheme C palette transform, audit loops, strict 1.21.1 check, 10 GPU renders, and qiandeng-v3 export."""
    print("=== STAGE D: Cladding, Weathering, Scheme C Transform, Audits, Arena Verification, 10 GPU Renders & Export ===")

    # 0. Replace raw exposed cliff-rim dirt beneath stone parapets with natural andesite/tuff cliff strata
    for idx, dirt_box in enumerate(([-86, 91, -60, 80, 96, 64], [-86, 102, -90, -46, 108, -50])):
        call(
            mcp,
            "ouranix_replace_blocks",
            {
                "bounds": dirt_box,
                "from": "dirt",
                "to_palette": ["andesite", "tuff_bricks", "stone", "mossy_stone_bricks"],
                "noise_scale": 0.18,
                "only_exposed": True,
                "exclude_gravity": True,
                "mask": {"surface_filter": "sides_only"},
                "seed": 880 + idx,
            },
        )

    # 1. Baked-AO painterly weathering in 3 scoped regions (<1.3M voxels each, preserving Arena combat sand)
    weather_regions = [
        [-84, 92, -56, 26, 128, 66],
        [24, 92, -36, 82, 120, 44],
        [-88, 104, -92, -44, 176, -48],
    ]
    for idx, region in enumerate(weather_regions):
        call(
            mcp,
            "ouranix_replace_blocks",
            {
                "bounds": region,
                "from": "stone_bricks",
                "to_palette": ["tuff_bricks", "mossy_stone_bricks", "cracked_stone_bricks", "stone_bricks"],
                "gradient_mode": "baked_ao",
                "only_exposed": True,
                "exclude_gravity": True,
                "preserve_properties": True,
                "seed": 901 + idx,
            },
        )
        call(
            mcp,
            "ouranix_replace_blocks",
            {
                "bounds": region,
                "from": "calcite",
                "to_palette": ["diorite", "quartz_bricks", "calcite", "smooth_quartz"],
                "gradient_mode": "baked_ao",
                "only_exposed": True,
                "exclude_gravity": True,
                "preserve_properties": True,
                "seed": 911 + idx,
            },
        )

    # 2. Seal initial roof seams, apply Scheme C material transform, then re-resolve stairs & audit floating blocks
    call(
        mcp,
        "ouranix_resolve_world",
        {"auto_stairs": True, "auto_leaves": True, "auto_waterlog": True, "auto_seal_roof": True, "seal_block": "stone_bricks"},
    )
    call(
        mcp,
        "ouranix_resolve_world",
        {
            "bounds": [-85, 100, -104, 74, 176, 60],
            "auto_stairs": True,
            "auto_leaves": True,
            "auto_waterlog": True,
            "auto_seal_roof": True,
            "auto_seal_seams": True,
            "seal_block": "stone_bricks",
        },
    )
    apply_chambord_prague_palette(mcp)
    call(
        mcp,
        "ouranix_resolve_world",
        {
            "bounds": [-85, 100, -104, 74, 176, 60],
            "auto_stairs": True,
            "auto_leaves": True,
            "auto_waterlog": True,
            "auto_seal_roof": True,
            "auto_seal_seams": True,
            "seal_block": "stone_bricks",
        },
    )
    call(
        mcp,
        "ouranix_resolve_world",
        {"auto_stairs": True, "auto_leaves": True, "auto_waterlog": True, "auto_seal_roof": False},
    )
    fl_res = call(
        mcp,
        "ouranix_inspect_region",
        {"mode": "audit_floating", "auto_remove_max_size": 16, "largest_is_grounded": True},
    )
    print("[audit_floating]", fl_res["text"][:800])

    # 3. Craft audit + targeted auto-fix loop if needed
    audit_intent = {"require_interior": False, "min_tiers": 3}
    audit_res = call(mcp, "ouranix_inspect_region", {"mode": "audit_craft", "intent": audit_intent})
    print("[audit_craft #1]", audit_res["text"][:1800])
    audit_json = audit_res.get("json") or {}
    if str(audit_json.get("verdict", "")).lower() == "fail":
        fix_res = call(
            mcp,
            "ouranix_fix",
            {"defect_code": "ALL", "max_debris_size": 12, "support_overhangs": False},
        )
        print("[ouranix_fix]", fix_res["text"][:1500])
        call(
            mcp,
            "ouranix_resolve_world",
            {"auto_stairs": True, "auto_leaves": True, "auto_waterlog": True, "auto_seal_roof": True, "seal_block": "stone_bricks"},
        )
        audit_res = call(mcp, "ouranix_inspect_region", {"mode": "audit_craft", "intent": audit_intent})
        print("[audit_craft #2]", audit_res["text"][:1800])

    arena_verification = verify_maid_arena(mcp)

    # 4. Strict MC 1.21.1 block ID verification
    pal_res = call(mcp, "ouranix_inspect_region", {"mode": "palette_stats", "top_n": 70})
    print("[palette_stats]", pal_res["text"][:1800])
    illegal = ("pale_oak", "resin", "iron_chain", "copper_chain", "_shelf", "creaking", "eyeblossom", "firefly_bush")
    pal_lower = pal_res["text"].lower()
    found_illegal = [tok for tok in illegal if tok in pal_lower]
    if found_illegal:
        raise RuntimeError(f"Detected non-1.21.1 block IDs: {found_illegal}")

    # 5. Capture 10 final showcase GPU verification renders
    capture(mcp, "qiandeng-v3-01-panorama-sse.png", [74, 166, 150], [-10, 110, -10], quality="vanilla", time_of_day="day")
    capture(mcp, "qiandeng-v3-02-gatehouse-bridge.png", [14, 110, 114], [-8, 104, -10], quality="cinematic", time_of_day="sunset", bloom_strength=0.35)
    capture(mcp, "qiandeng-v3-03-plaza-colonnade.png", [0.5, 100.5, 22], [0.5, 105, -42], quality="vanilla", time_of_day="sunset")
    capture(mcp, "qiandeng-v3-04-west-gallery-waterfall.png", [-94, 124, 78], [-56, 111, -6], quality="vanilla", time_of_day="day")
    capture(mcp, "qiandeng-v3-05-maid-arena-colosseum.png", [92, 132, 48], [50, 96, 4], quality="vanilla", time_of_day="day")
    capture(mcp, "qiandeng-v3-06-nw-spire-halo.png", [-16, 140, -14], [-66, 138, -70], quality="cinematic", time_of_day="sunset", bloom_strength=0.45)
    capture(mcp, "qiandeng-v3-07-east-elevation.png", [152, 110, 12], [-8, 104, 6], quality="vanilla", time_of_day="day", projection="ortho", ortho_scale=102.0)
    capture(
        mcp,
        "qiandeng-v3-08-plan-top-ortho.png",
        [-12, 260, 0],
        [-12, 96, 0],
        quality="vanilla",
        time_of_day="day",
        width=1280,
        height=1280,
        projection="ortho",
        ortho_scale=116.0,
    )
    capture(mcp, "qiandeng-v3-09-plaza-arena-eye.png", [-6.0, 100.5, 8.0], [36.0, 100.0, 2.0], quality="vanilla", time_of_day="sunset")
    capture(mcp, "qiandeng-v3-10-panorama-dusk-cinematic.png", [76, 156, 148], [-10, 112, -10], quality="cinematic", time_of_day="sunset", bloom_strength=0.40)

    # 6. Save .ouranix project & export qiandeng-v3.schem + sync to Paper FAWE schematics
    save_res = call(mcp, "ouranix_save_world", {})
    print("[save_world]", save_res["text"][:500])
    exp_res = call(
        mcp,
        "ouranix_export_schem",
        {"name": "qiandeng-v3", "mc_version": MC_VERSION, "auto_resolve": True},
    )
    print("[export_schem]", exp_res["text"][:800])

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    save_json = save_res.get("json") or {}
    exp_json = exp_res.get("json") or {}

    raw_ouranix = str(save_json.get("path") or OURANIX_ROOT / "data" / "projects" / f"{WORLD_ID}.ouranix")
    if pathlib.Path(raw_ouranix).is_file():
        shutil.copy2(raw_ouranix, OUT_DIR / f"{WORLD_ID}.ouranix")
    else:
        raise FileNotFoundError(f"Saved .ouranix missing: {raw_ouranix}")

    raw_schem = str(exp_json.get("path") or exp_json.get("schem_path") or "")
    if not pathlib.Path(raw_schem).is_file():
        cand = OURANIX_ROOT / "data" / "exports" / "qiandeng-v3.schem"
        matches = [cand] if cand.is_file() else list((OURANIX_ROOT / "data").rglob("qiandeng-v3.schem"))
        raw_schem = str(matches[0]) if matches else ""
    if not pathlib.Path(raw_schem).is_file():
        raise FileNotFoundError(f"Exported qiandeng-v3.schem missing: {exp_json}")

    out_schem = OUT_DIR / "qiandeng-v3.schem"
    shutil.copy2(raw_schem, out_schem)
    fawe_dir = OURANIX_ROOT.parent / "workbench-server" / "plugins" / "FastAsyncWorldEdit" / "schematics"
    fawe_dir.mkdir(parents=True, exist_ok=True)
    fawe_schem = fawe_dir / "qiandeng-v3.schem"
    shutil.copy2(raw_schem, fawe_schem)

    sha256_schem = hashlib.sha256(out_schem.read_bytes()).hexdigest()
    summary = {
        "layout_validation": layout_summary,
        "arena_verification": arena_verification,
        "world": call(mcp, "ouranix_world_info", {}).get("json"),
        "audit_craft": audit_res.get("json"),
        "save_world": save_json,
        "export_schem": exp_json,
        "schem_sha256": sha256_schem,
        "fawe_schem": str(fawe_schem),
    }
    (OUT_DIR / "qiandeng-v3-report.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False))
    print(f"[EXPORT_OK] schem={out_schem} sha256={sha256_schem}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build Qiandeng Cloud City v3 via Ouranix v1.5.3")
    parser.add_argument("--stage", choices=["A", "B", "C", "D", "all"], default="all")
    parser.add_argument("--validate-only", action="store_true", help="Run spatial collision/footing validation and exit")
    args = parser.parse_args()

    layout_summary = validate_layout()
    if args.validate_only:
        return 0

    mcp = OuranixMCP()
    if args.stage in ("A", "B", "C", "D", "all"):
        stage_a_terrain(mcp, capture_previews=args.stage == "A")
    if args.stage in ("B", "C", "D", "all"):
        stage_b_landmarks(mcp, capture_previews=args.stage == "B")
    if args.stage in ("C", "D", "all"):
        stage_c_town(mcp, capture_previews=args.stage == "C")
    if args.stage in ("D", "all"):
        stage_d_polish_and_export(mcp, layout_summary=layout_summary)
    info = call(mcp, "ouranix_world_info", {})
    print("=== WORLD INFO ===")
    print(info["text"][:1500])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
