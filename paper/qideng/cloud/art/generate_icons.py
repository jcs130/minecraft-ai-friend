"""Deterministic 16x16 vanilla-harmonious PNG icon generator for Qideng Cloud City."""
from __future__ import annotations

import argparse
from pathlib import Path
import re
import struct
import zlib

ROOT = Path(__file__).resolve().parents[4]
CONTENT_YML = ROOT / "paper/integrations/qiandeng-hud-pilot/content.yml"
DEFAULT_OUT = Path(__file__).resolve().parent / "items"

Rgba = tuple[int, int, int, int]


def rgba(hex_color: str, alpha: int = 255) -> Rgba:
    h = hex_color.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha)


def encode_png(width: int, height: int, pixels: bytes) -> bytes:
    """Encode an RGBA pixel buffer as a deterministic PNG."""
    stride = width * 4
    if len(pixels) != stride * height:
        raise ValueError(f"Expected {stride * height} RGBA bytes, got {len(pixels)}")
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # Filter type 0 (None)
        raw.extend(pixels[y * stride : (y + 1) * stride])

    def chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), 9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def render_grid(grid: list[str], palette: dict[str, Rgba]) -> bytes:
    if len(grid) != 16 or any(len(row) != 16 for row in grid):
        raise ValueError(f"Sprite grid must be 16x16, got {[len(r) for r in grid]}")
    buf = bytearray()
    for row in grid:
        for ch in row:
            color = (0, 0, 0, 0) if ch == "." else palette[ch]
            buf.extend(color)
    return bytes(buf)


# Shared Qideng palette stops (warm brass gold, star-indigo lacquer, star-cyan, mythril)
COMMON_OUTLINES = {
    "o": rgba("#151B28"),  # Deep indigo-slate outline (blade / armor / rune)
    "k": rgba("#231814"),  # Warm dark brown outline (wood / brass / pastry)
    "W": rgba("#FFF3D6"),  # Ivory specular sparkle
    "S": rgba("#83E3CC"),  # Star-cyan core
    "s": rgba("#46A596"),  # Shaded star-cyan
    "C": rgba("#BDF7E8"),  # Bright star-cyan glow
    "G": rgba("#EFBF7A"),  # Brass-gold highlight
    "g": rgba("#B28655"),  # Muted antique gold
    "d": rgba("#785236"),  # Dark brass / grip shadow
    "V": rgba("#B388FF"),  # Star-violet core
    "v": rgba("#6E4FC2"),  # Shaded violet
    "p": rgba("#B9D4DC"),  # Pale vapor / glass glint
}

TIER_METALS: dict[int, dict[str, Rgba]] = {
    1: {
        "m": rgba("#D2D8E0"),  # Light iron edge
        "M": rgba("#A0AAB6"),  # Mid iron body
        "N": rgba("#6D7684"),  # Shaded iron core
        "w": rgba("#9C6842"),  # Spruce grip light
        "b": rgba("#6E462B"),  # Spruce grip dark
        "T": rgba("#C48A5A"),  # Warm copper-bronze trim
        "t": rgba("#8E5A38"),  # Shaded bronze
        "E": rgba("#A0AAB6"),  # Uninfused gem (muted iron)
        "e": rgba("#6D7684"),
        "X": rgba("#8E5A38"),
    },
    2: {
        "m": rgba("#EBF2F7"),  # Tempered steel highlight
        "M": rgba("#B8C6D4"),  # Steel body
        "N": rgba("#78889C"),  # Steel shadow
        "w": rgba("#7A5339"),  # Walnut grip light
        "b": rgba("#4E3323"),  # Walnut grip dark
        "T": rgba("#D6A564"),  # Fine brass trim
        "t": rgba("#9B6E3A"),  # Brass shadow
        "E": rgba("#77C9BC"),  # Jade inlay
        "e": rgba("#3B8378"),
        "X": rgba("#EFBF7A"),
    },
    3: {
        "m": rgba("#D9F6EE"),  # Star-lit silver edge
        "M": rgba("#5772A8"),  # Celestial steel blue
        "N": rgba("#2A3B68"),  # Star-indigo core
        "w": rgba("#3D4573"),  # Indigo lacquer grip
        "b": rgba("#212747"),  # Deep lacquer shadow
        "T": rgba("#EFBF7A"),  # Gilded brass
        "t": rgba("#B28655"),  # Antique gold
        "E": rgba("#83E3CC"),  # Luminous star-cyan crystal
        "e": rgba("#3B9E90"),
        "X": rgba("#F6CE86"),
    },
    4: {
        "m": rgba("#FFFFFF"),  # Pure specular mythril
        "M": rgba("#D6E8F8"),  # Bright mythril silver
        "N": rgba("#7D94BF"),  # Mythril azure shadow
        "w": rgba("#40427F"),  # Royal star-indigo grip
        "b": rgba("#242450"),  # Deep star-indigo
        "T": rgba("#F6CE86"),  # Bright gold
        "t": rgba("#D69E4E"),  # Rich gold shadow
        "E": rgba("#83E3CC"),  # Radiant cyan heart
        "e": rgba("#B388FF"),  # Star-violet aura shift
        "X": rgba("#FFE89E"),
    },
}


def merge_palette(*maps: dict[str, Rgba]) -> dict[str, Rgba]:
    out: dict[str, Rgba] = {}
    for mp in maps:
        out.update(mp)
    return out


# ---------------------------------------------------------------------------
# 16 Weapons (handheld diagonal bottom-left -> top-right, crossbow upright-right)
# ---------------------------------------------------------------------------

GREATSWORD_GRIDS = {
    1: [
        "............oooo",
        "...........omMMo",
        "..........omMMMo",
        ".........omMMNo.",
        "........omMMNo..",
        ".......omMMNo...",
        "......omMMNo....",
        "....oomMMNo.....",
        "...oTomMNo......",
        "...otTMMo.......",
        "....otTo........",
        "...owboTo.......",
        "..owbo.oo.......",
        ".owbo...........",
        "oTto............",
        "ooo.............",
    ],
    2: [
        "...........ooooo",
        "..........omMMMo",
        ".........omMMMNo",
        "........omMMNNo.",
        ".......omMMNNo..",
        "......omMMNNo...",
        ".....omMMNNo....",
        "..ooomMMNNo.....",
        "..oTTomNNo......",
        "...otETMo.......",
        "....oTTo........",
        "...owboTo.......",
        "..owbo.oTo......",
        ".owbo...oo......",
        "oTto............",
        "ooo.............",
    ],
    3: [
        "...........ooooo",
        "..........omEMMo",
        ".........omMEMNo",
        "........omMMNNo.",
        ".......omMMENo..",
        "......omMMNNo...",
        "....oomMMNNo....",
        "..ooTomMNNo.....",
        ".oTToEmNNo......",
        "..ootTTMo.......",
        "....oTTo........",
        "...owboTo.......",
        "..owbo.oTo......",
        ".owbo...oo......",
        "oTXo............",
        "ooo.............",
    ],
    4: [
        "...........ooooo",
        "..........omEMMo",
        "......o..omEMENo",
        ".....oEooomMENo.",
        "......o.omMMENo.",
        "......oomMMNNo..",
        "...oooTomMNNo...",
        "..oTXomMMNNo....",
        ".oTToEmNNo......",
        "..ootTTMo.......",
        "....oTToTTo.....",
        "...owbo.oTo.....",
        "..owbo...oo.....",
        ".owbo...........",
        "oTXo............",
        "ooo.............",
    ],
}

SPEAR_GRIDS = {
    1: [
        "...........ooooo",
        "..........omMMMo",
        "..........omMMNo",
        "..........oomNNo",
        ".........oTtooo.",
        ".........oTo....",
        "........owbo....",
        ".......owbo.....",
        "......owbo......",
        ".....owbo.......",
        "....owbo........",
        "...owbo.........",
        "..owbo..........",
        ".owbo...........",
        "oTto............",
        "ooo.............",
    ],
    2: [
        "...........ooooo",
        "..........omMMMo",
        ".........oomMMNo",
        ".........omMMNNo",
        "..........oEToo.",
        "........ooTo....",
        ".......owbo.....",
        "......owbo......",
        ".....owbo.......",
        "....owbo........",
        "...owbo.........",
        "..owbo..........",
        ".owbo...........",
        "owbo............",
        "oTto............",
        "ooo.............",
    ],
    3: [
        "..........oooooo",
        ".........omEMMMo",
        "........oomEMMNo",
        "........omMMENNo",
        "........ooTToo..",
        "........oToTo...",
        ".......owbo.o...",
        "......owbo......",
        ".....owbo.......",
        "....owbo........",
        "...owbo.........",
        "..owbo..........",
        ".owbo...........",
        "owbo............",
        "oTXo............",
        "ooo.............",
    ],
    4: [
        ".........ooooooo",
        "........omEEMMMo",
        ".......oomEMMMNo",
        ".......omMMMENNo",
        ".......oTXeTToo.",
        ".......oToTTTo..",
        "......owbo.oo...",
        ".....owbo.......",
        "....owbo........",
        "...owbo.........",
        "..owbo..........",
        ".owbo...........",
        "owbo............",
        "oETo............",
        "oXeo............",
        "ooo.............",
    ],
}

STAFF_GRIDS = {
    1: [
        "..........oooo..",
        ".........oTTTTo.",
        "........oToEEoTo",
        "........oToEEoTo",
        ".........oTTTTo.",
        "........oTtoo...",
        ".......owbo.....",
        "......owbo......",
        ".....owbo.......",
        "....owbo........",
        "...owbo.........",
        "..owbo..........",
        ".owbo...........",
        ".obo............",
        "oTto............",
        "ooo.............",
    ],
    2: [
        ".........ooooo..",
        "........oTTETTo.",
        ".......oToCEEoTo",
        ".......oToeeeoTo",
        "........oTTTTTo.",
        ".......oTtoo....",
        "......owbo......",
        ".....owbo.......",
        "....owbo........",
        "...owbo.........",
        "..owbo..........",
        ".owbo...........",
        "owbo............",
        "oTbo............",
        "oTto............",
        "ooo.............",
    ],
    3: [
        ".......ooo.oooo.",
        "......oTXooTTTTo",
        ".......oToCEEEoT",
        "......oToCEeEoTo",
        ".......ooTTETTo.",
        ".......oTtoo....",
        "......owbo......",
        ".....owbo.......",
        "....owbo........",
        "...owbo.........",
        "..owbo..........",
        ".owbo...........",
        "owbo............",
        "oTTo............",
        "oEXo............",
        "ooo.............",
    ],
    4: [
        "......oooo.oooo.",
        ".....oTXEooTTTXo",
        "......oToCEEEEoT",
        ".....oToCEeeEoTo",
        "......ooTXETTTo.",
        ".....oTXTooo....",
        "....oToowbo.....",
        ".....oowbo......",
        "....owbo........",
        "...owbo.........",
        "..owbo..........",
        ".owbo...........",
        "owbo............",
        "oTXo............",
        "oEXo............",
        "ooo.............",
    ],
}

CROSSBOW_GRIDS = {
    1: [
        ".......oooooo...",
        "......oTTTTTTo..",
        ".....oTo.p..oTo.",
        "....oTo.p..omMMo",
        "...oTo.p..omMMNo",
        "..oTo.p..oTtoo..",
        "..oTop..oMbo....",
        "..oToo.oTbo.....",
        "...ooowbo.......",
        "....owboTo......",
        "...owbo.oTo.....",
        "..owbo...oTo....",
        "..ooo.....oo....",
        "................",
        "................",
        "................",
    ],
    2: [
        "......ooooooo...",
        ".....oTTTTTTTo..",
        "....oTo..p...oTo",
        "...oTo..p...omMM",
        "..oTTo.p...omMEN",
        "..oTo.p...oTtoo.",
        "..oTop...oMbo...",
        "..oTooo.oTbo....",
        "...ooowwbo......",
        ".....owboTo.....",
        "....owbo.oTo....",
        "...owbo...oTTo..",
        "..owbo.....ooo..",
        "..ooo...........",
        "................",
        "................",
    ],
    3: [
        "......ooooooo...",
        ".....oTXTTTTTo..",
        "....oTo..C...oTo",
        "...oETo.C...omEM",
        "..oTTo.C...omEMN",
        "..oTo.C...oTToo.",
        "..oToC...oMbo...",
        "..oTooo.oTbo....",
        "...ooowwbo......",
        ".....owboTo.....",
        "....owbo.oTo....",
        "...owbo...oTo...",
        "..owbo.....oTo..",
        "..ooo.......oo..",
        "................",
        "................",
    ],
    4: [
        "......oooooooo..",
        ".....oTXETTTTTo.",
        "....oTTo.C....oT",
        "...oETo.C....omE",
        "..oEXo.C....omEM",
        "..oTo.C....oXToo",
        "..oToC....oMbo..",
        "..oTooo..oTbo...",
        "...ooowwwbo.....",
        ".....owboTo.....",
        "....owbo.oTo....",
        "...owbo...oTo...",
        "..owbo.....oTo..",
        ".oTXo.......oo..",
        ".ooo............",
        "................",
    ],
}


# ---------------------------------------------------------------------------
# 12 Armors (distinct silhouettes per family + tier progression)
# ---------------------------------------------------------------------------

ARMOR_FAMILY_PALETTES: dict[tuple[str, int], dict[str, Rgba]] = {
    # Bulwark: Iron -> Steel & Brass -> Celestial Indigo & Gold -> Mythril Plate
    ("bulwark", 1): {
        "m": rgba("#CED6DE"), "M": rgba("#9AA4B0"), "N": rgba("#67707D"),
        "T": rgba("#B57C4F"), "t": rgba("#855533"), "E": rgba("#7C8694"),
    },
    ("bulwark", 2): {
        "m": rgba("#ECF3F9"), "M": rgba("#B6C4D4"), "N": rgba("#73849A"),
        "T": rgba("#D6A564"), "t": rgba("#9B6E3A"), "E": rgba("#77C9BC"),
    },
    ("bulwark", 3): {
        "m": rgba("#D6F4EC"), "M": rgba("#496396"), "N": rgba("#233259"),
        "T": rgba("#EFBF7A"), "t": rgba("#B28655"), "E": rgba("#83E3CC"),
    },
    ("bulwark", 4): {
        "m": rgba("#FFFFFF"), "M": rgba("#D4E7F7"), "N": rgba("#768DBB"),
        "T": rgba("#F6CE86"), "t": rgba("#C98E3E"), "E": rgba("#B388FF"),
    },
    # Gale: Teal Ranger Brigandine -> Vivid Celadon/Turquoise -> Celestial Jade + Gold -> Mythril Wind Coat
    ("gale", 1): {
        "m": rgba("#8BA89E"), "M": rgba("#5E7D73"), "N": rgba("#3C564D"),
        "T": rgba("#A3754E"), "t": rgba("#6E4B2F"), "E": rgba("#B2E4D6"),
    },
    ("gale", 2): {
        "m": rgba("#7AD3C2"), "M": rgba("#47A393"), "N": rgba("#266B62"),
        "T": rgba("#D6A564"), "t": rgba("#8E6538"), "E": rgba("#9BE4CA"),
    },
    ("gale", 3): {
        "m": rgba("#9AE8D4"), "M": rgba("#387A72"), "N": rgba("#1A4346"),
        "T": rgba("#EFBF7A"), "t": rgba("#B28655"), "E": rgba("#FFE69C"),
    },
    ("gale", 4): {
        "m": rgba("#DDF9F1"), "M": rgba("#57B8AC"), "N": rgba("#22566B"),
        "T": rgba("#F6CE86"), "t": rgba("#B388FF"), "E": rgba("#83E3CC"),
    },
    # Starweave: Humble Slate Tunic -> Celestial Blue Robe -> Violet/Indigo Archmage -> Mythril Starlight Regalia
    ("starweave", 1): {
        "m": rgba("#8E9CC4"), "M": rgba("#5F6D94"), "N": rgba("#3B4566"),
        "T": rgba("#C49462"), "t": rgba("#8A623C"), "E": rgba("#9AD4E6"),
    },
    ("starweave", 2): {
        "m": rgba("#8DB3F2"), "M": rgba("#4F78D8"), "N": rgba("#2C488E"),
        "T": rgba("#E5B76E"), "t": rgba("#9B7238"), "E": rgba("#83E3CC"),
    },
    ("starweave", 3): {
        "m": rgba("#B79EE8"), "M": rgba("#684C93"), "N": rgba("#352659"),
        "T": rgba("#FFE69C"), "t": rgba("#C9964C"), "E": rgba("#83E3CC"),
    },
    ("starweave", 4): {
        "m": rgba("#E5CEFF"), "M": rgba("#7D5FC4"), "N": rgba("#2B265E"),
        "T": rgba("#F6CE86"), "t": rgba("#D69E4E"), "E": rgba("#83E3CC"),
    },
}

BULWARK_GRIDS = {
    1: [
        "................",
        "..oooo....oooo..",
        ".omMMmo..omMMmo.",
        "omMMMMooooMMMMmo",
        "oMMmmMMMMMMmmMMo",
        "oMNmTTTTTTTTmNMo",
        ".ooMMMMMMMMMMoo.",
        "...oMMMMMMMMo...",
        "...oMMNEEENMo...",
        "...oMMNEEENMo...",
        "...oMMMMMMMMo...",
        "...oTttttttTo...",
        "...oMMNNNNMMo...",
        "...oMMNNNNMMo...",
        "....oooooooo....",
        "................",
    ],
    2: [
        "................",
        ".ooooo....ooooo.",
        "omTTTmo..omTTTmo",
        "omMMMMooooMMMMmo",
        "oMMmTTTTTTTTmMMo",
        "oMNmTTmEEEmTTNMo",
        ".ooMMMMMMMMMMoo.",
        "...oMMMMMMMMo...",
        "...oMMTEETTMo...",
        "...oMMTEETTMo...",
        "...oMMNNNNNMo...",
        "...oTTTTTTTTTo..",
        "...oMMNNNNNMo...",
        "...oTTNNNNTTo...",
        "....oooooooo....",
        "................",
    ],
    3: [
        "..oooo....oooo..",
        ".oTTTTmoomTTTTo.",
        "oTmmmMMMMMMmmmTo",
        "oTmMMmTTTTmMMmTo",
        "oMNmTTEEEETTmNMo",
        ".ooMMmTTTTmMMoo.",
        "...oMMMMMMMMo...",
        "...oMMTEETTMo...",
        "...oMMTEETTMo...",
        "...oMMNTTTNMo...",
        "...oTTTTTTTTTo..",
        "...oMMNNNNNMo...",
        "...oTMMNNNMMTo..",
        "....ooTTTTToo...",
        "......ooooo.....",
        "................",
    ],
    4: [
        ".ooooo....ooooo.",
        "oTTTTTmoomTTTTTo",
        "oTmmmMEEEEMmmmTo",
        "oTmMMTTTTTTMMmTo",
        "oMNmTEmEEEmETNMo",
        ".ooMMmTTTTmMMoo.",
        "...oMMmTTmMMo...",
        "...oMMTEETTMo...",
        "...oMMTEETTMo...",
        "...oMMTTTTTMo...",
        "...oTTTTTTTTTo..",
        "...oTMMNNNMMTo..",
        "...oTMMNNNMMTo..",
        "....ooTTTTToo...",
        "......ooooo.....",
        "................",
    ],
}

GALE_GRIDS = {
    1: [
        "................",
        "...ooo....ooo...",
        "..oTTmo..omTTo..",
        ".oTmmmmoommmmTo.",
        ".omMMMMMMNMMMmo.",
        "..oMMtMMMMtMMo..",
        "...oMMtMMtMMo...",
        "...oMMMtMMMMo...",
        "...oMMMMtMMMo...",
        "...oTTTTTTTTo...",
        "...oMMNNNNMMo...",
        "..oMMNNooNNMMo..",
        "..oMMNo..oNMMo..",
        "..oooo....oooo..",
        "................",
        "................",
    ],
    2: [
        "................",
        "..oooo....oooo..",
        ".oTTmmo..ommTTo.",
        "oTmmmmmoommmmmTo",
        "omMMEEMMMMEEMMmo",
        ".ooMMtMMMMtMMoo.",
        "...oMMtMMtMMo...",
        "...oMMMtMMMMo...",
        "...oMMMMtMMMo...",
        "...oTTTEEETTo...",
        "...oMMNNNNMMo...",
        "..oMMNNooNNMMo..",
        "..oTTNo..oNTTo..",
        "..oooo....oooo..",
        "................",
        "................",
    ],
    3: [
        "...ooo....ooo...",
        "..oTTTmoomTTTo..",
        ".oTmmMEEEEMmmTo.",
        "oTmmmmMMMMmmmmTo",
        "omMMMtMMMMtMMMmo",
        ".ooMMMtMMtMMMoo.",
        "...oMMtEEtMMo...",
        "...oMMMEEtMMo...",
        "...oTTTTTTTTTo..",
        "...oMMNNNNNMo...",
        "..oMMNNoooNNMMo.",
        "..oTMMo...oMMTo.",
        "..oTTNo...oNTTo.",
        "..oooo.....oooo.",
        "................",
        "................",
    ],
    4: [
        "..oooo....oooo..",
        ".oTTTTmoomTTTTo.",
        "oTmEEEMEEEMEEEmT",
        "oTmmmmMMMMmmmmTo",
        "omMMMtEEEEtMMMmo",
        ".ooMMMtMMtMMMoo.",
        "...oMMtEEtMMo...",
        "...oMMMEEtMMo...",
        "...oTTTTTTTTTo..",
        "..oTMMNNNNNMMTo.",
        "..oMMNNoooNNMMo.",
        ".oTMMNo...oNMMTo",
        ".oTTTNo...oNTTTo",
        "..oooo.....oooo.",
        "................",
        "................",
    ],
}

STARWEAVE_GRIDS = {
    1: [
        "................",
        "...ooo....ooo...",
        "..omMMo..oMMmo..",
        ".omMMMMooMMMMmo.",
        ".oMMTTTMMTTTMMo.",
        "..oMMmMEEmMMMo..",
        "...oMMMMMMMMo...",
        "...oMMNNNNMMo...",
        "...oTTTTTTTTTo..",
        "...oMMNNNNMMo...",
        "...oMMNNNNMMo...",
        "..oMMMNNNNMMMo..",
        "..oTTTNNNNTTTo..",
        "..oooooooooooo..",
        "................",
        "................",
    ],
    2: [
        "................",
        "..oooo....oooo..",
        ".oTTTmo..omTTTo.",
        "omMMMTTmmTTMMMmo",
        "oMMmTMEEEEMTMMMo",
        ".ooMMMEEEEMMMoo.",
        "...oMMMMMMMMo...",
        "...oMMNNNNMMo...",
        "...oTTTTTTTTTo..",
        "...oMMNNNNMMo...",
        "..oMMMNNNNMMMo..",
        "..oMMMEEEEMMMo..",
        "..oTTTTTTTTTTo..",
        "..oooooooooooo..",
        "................",
        "................",
    ],
    3: [
        "...ooo....ooo...",
        "..oTTTm..mTTTo..",
        ".oTmmTTmmTTmmTo.",
        "omMMTTEEEETTMMmo",
        "oMMmMMEEEEMMmMMo",
        ".ooMMmTTTTmMMoo.",
        "...oMMMMMMMMo...",
        "...oMMTEETTMo...",
        "...oTTTTTTTTTo..",
        "..oMMMNNNNMMMo..",
        "..oMMNTEETNMMo..",
        ".oMMMNTTTTNMMMo.",
        ".oTTTTTTTTTTTTo.",
        "..oooooooooooo..",
        "................",
        "................",
    ],
    4: [
        "..oooo....oooo..",
        ".oTTTTmoomTTTTo.",
        "oTmTTTmmmmTTTmmT",
        "omMMTTEEEETTMMmo",
        "oMMmMMECEEMMmMMo",
        ".ooMMmTTTTmMMoo.",
        "...oMMTTTTMMo...",
        "...oMMTEETTMo...",
        "...oTTTTTTTTTo..",
        "..oTMMNNNNNMMTo.",
        "..oMMNTEETTNMMo.",
        ".oTMMNTTTTTNMMTo",
        ".oTTTTTTTTTTTTTo",
        "..oooooooooooo..",
        "................",
        "................",
    ],
}


# ---------------------------------------------------------------------------
# 8 Runes (carved celestial lacquer octagonal talisman + high-contrast emblem)
# ---------------------------------------------------------------------------

RUNE_PALETTE_EXTRA = {
    "L": rgba("#202744"),  # Indigo slate background
    "l": rgba("#161B31"),  # Deep slate shadow
    "F": rgba("#7DE2FF"),  # Frost ice
    "f": rgba("#3EA2CE"),  # Deep frost blue
    "R": rgba("#FF7B6B"),  # Ember red
    "Y": rgba("#FFE082"),  # Ember gold spark
    "B": rgba("#EB4C60"),  # Crimson dew
    "b": rgba("#9B2235"),  # Deep crimson
    "M": rgba("#D9E6F2"),  # Bright metal emblem
    "N": rgba("#7A8CA8"),  # Shaded metal
}

RUNE_GRIDS: dict[str, list[str]] = {
    "rune_frost_edge": [
        "................",
        "....oooooooo....",
        "...oGGGGGGGGoo..",
        "..oGLLLLLLLLgGo.",
        ".oGLLFLLFLLFLLgo",
        ".oGLLLFfFfFLLLgo",
        ".oGLLLLFFfLLLLgo",
        ".oGLFFFFFFWFFLgo",
        ".oGLLFFWFFFFFLgo",
        ".oGLLLLfFFLLLLgo",
        ".oGLLLFfFfFLLLgo",
        ".oGLLFLLFLLFLLgo",
        "..oGllllllllgGo.",
        "...oGggggggGoo..",
        "....oooooooo....",
        "................",
    ],
    "rune_bulwark_start": [
        "................",
        "....oooooooo....",
        "...oGGGGGGGGoo..",
        "..oGLLLLLLLLgGo.",
        ".oGLLGGGGGGLLggo",
        ".oGLLGMMMMGLLLgo",
        ".oGLLGMGGMGLLLgo",
        ".oGLLGMGGMGLLLgo",
        ".oGLLGMNNMGLLLgo",
        ".oGLLLGNNgLLLLgo",
        ".oGLLLLggLLLLLgo",
        ".oGlllllllllllgo",
        "..oGllllllllgGo.",
        "...oGggggggGoo..",
        "....oooooooo....",
        "................",
    ],
    "rune_ember_spark": [
        "................",
        "....oooooooo....",
        "...oGGGGGGGGoo..",
        "..oGLLLLLLLLgGo.",
        ".oGLLLLRLLLLLLgo",
        ".oGLLLRRLLLLLLgo",
        ".oGLLRRYRLLLLLgo",
        ".oGLLRYYYRRLLLgo",
        ".oGLLRYYYYRLLLgo",
        ".oGLLRRYRRRLLLgo",
        ".oGLLLRRRRLLLLgo",
        ".oGlllllllllllgo",
        "..oGllllllllgGo.",
        "...oGggggggGoo..",
        "....oooooooo....",
        "................",
    ],
    "rune_gale_step": [
        "................",
        "....oooooooo....",
        "...oGGGGGGGGoo..",
        "..oGLLLLLLLLgGo.",
        ".oGLLCCCCCCLLLgo",
        ".oGLLCSLLsCCLLgo",
        ".oGLLLLCCssCLLgo",
        ".oGLLCCCCCCLLLgo",
        ".oGLCCsssCCLLLgo",
        ".oGLCSsLLLLLLLgo",
        ".oGLLLCCCCLLLLgo",
        ".oGlllllllllllgo",
        "..oGllllllllgGo.",
        "...oGggggggGoo..",
        "....oooooooo....",
        "................",
    ],
    "rune_vampiric_dew": [
        "................",
        "....oooooooo....",
        "...oGGGGGGGGoo..",
        "..oGLLLLLLLLgGo.",
        ".oGLLLLBBLLLLLgo",
        ".oGLLLBWWBLLLLgo",
        ".oGLLBWWBBBLLLgo",
        ".oGLLBBBBBBLLLgo",
        ".oGLLBBSSBBLLLgo",
        ".oGLLLbSSbLLLLgo",
        ".oGLLLLbbLLLLLgo",
        ".oGlllllllllllgo",
        "..oGllllllllgGo.",
        "...oGggggggGoo..",
        "....oooooooo....",
        "................",
    ],
    "rune_guard_revenge": [
        "................",
        "....oooooooo....",
        "...oGGGGGGGGoo..",
        "..oGLLLLLLLLgGo.",
        ".oGLLVLLLLVLLLgo",
        ".oGLLVGGGGGLLLgo",
        ".oGLLGVVVVGLLLgo",
        ".oGLLGVMMVGLLLgo",
        ".oGLLGVVVVGLLLgo",
        ".oGLLVGGGGGLLLgo",
        ".oGLLVLLLLVLLLgo",
        ".oGlllllllllllgo",
        "..oGllllllllgGo.",
        "...oGggggggGoo..",
        "....oooooooo....",
        "................",
    ],
    "rune_pierce_mark": [
        "................",
        "....oooooooo....",
        "...oGGGGGGGGoo..",
        "..oGLLLLLLLLgGo.",
        ".oGLLLLVVLLLLLgo",
        ".oGLLLLVVLLLLLgo",
        ".oGLLLVWWVLLLLgo",
        ".oGLLVWWWWVLLLgo",
        ".oGLLLVWWVLLLLgo",
        ".oGLLLLVVLLLLLgo",
        ".oGLLLLvvLLLLLgo",
        ".oGlllllllllllgo",
        "..oGllllllllgGo.",
        "...oGggggggGoo..",
        "....oooooooo....",
        "................",
    ],
    "rune_mana_surge": [
        "................",
        "....oooooooo....",
        "...oGGGGGGGGoo..",
        "..oGLLLLLLLLgGo.",
        ".oGLLLVLLSCLLLgo",
        ".oGLLVVlSSLLLLgo",
        ".oGLLVSWWSLLLLgo",
        ".oGLLSSWWVVLLLgo",
        ".oGLLLSSlVVLLLgo",
        ".oGLLCSLLVLLLLgo",
        ".oGLLLCCCCLLLLgo",
        ".oGlllllllllllgo",
        "..oGllllllllgGo.",
        "...oGggggggGoo..",
        "....oooooooo....",
        "................",
    ],
}


# ---------------------------------------------------------------------------
# 8 Consumables (Tea & Bakery + Alchemy Brews + Arcane Bolt)
# ---------------------------------------------------------------------------

CONSUMABLE_PALETTE_EXTRA = {
    # Porcelain / Wood / Pastry / Glass / Liquids
    "q": rgba("#DFF0EA"),  # Celadon porcelain highlight
    "Q": rgba("#88C4B8"),  # Celadon mid
    "c": rgba("#4E887E"),  # Celadon shadow
    "t": rgba("#C45832"),  # Black tea / rich amber liquid
    "T": rgba("#EF9E4C"),  # Tea bright sheen
    "w": rgba("#A47044"),  # Warm baked crust / timber bowl
    "b": rgba("#6E4427"),  # Dark timber / crust shadow
    "h": rgba("#F7C978"),  # Golden sponge / honey glaze
    "y": rgba("#FFF3D6"),  # Cream / icing
    "r": rgba("#E2526B"),  # Starberry crimson
    "R": rgba("#FF92A4"),  # Starberry highlight
    "F": rgba("#7DE2FF"),  # Pale ice / moon-glass rim
    "P": rgba("#A5C4D4"),  # Glass bottle light
    "p": rgba("#6B8FA3"),  # Glass bottle shade
    "B": rgba("#EB4C60"),  # Vital dew crimson liquid
    "D": rgba("#B22C42"),  # Vital dew shade
    "I": rgba("#6C8CA8"),  # Iron bark steel brew
    "i": rgba("#435A70"),  # Iron bark dark shade
    "M": rgba("#D9E6F2"),  # Bright metal rim
    "H": rgba("#88BA78"),  # Herb garnish
}

CONSUMABLE_GRIDS: dict[str, list[str]] = {
    "tea_cloud_black": [
        "................",
        "......p.........",
        ".......p........",
        ".....p..........",
        "......p.........",
        "...kkkkkkkk.....",
        "..kqTTTtTTqk....",
        ".kqqTTttTTqqkk..",
        ".kQqqTTTTqqQkQk.",
        ".kQQQQqqQQQQk.k.",
        ".kQQcGGGGcQQkk..",
        "..kQccccccQkk...",
        "...kcccccck.....",
        "..kkGGGGGGkk....",
        "...kkkkkkkk.....",
        "................",
    ],
    "pastry_starberry": [
        "................",
        ".......kk.......",
        "......kRRk......",
        ".....kRrrRk.....",
        "....kkyyyyk.....",
        "...kyyyyyyyk....",
        "..kyyRrRyyyyk...",
        "..kyyrrryyyyk...",
        "..kGyyyyyyGGk...",
        "..khhhhhhhhhk...",
        "...khhwhwhhk....",
        "...kwwwwwbbk....",
        "....kwwbbbk.....",
        ".....kkkkk......",
        "................",
        "................",
    ],
    "tea_moonlight_oolong": [
        "................",
        ".....kkkkkk.....",
        "....kGGGGGGk....",
        "....kqqFFqqk....",
        "...kqqqQQqqqk...",
        ".kkqQQCSSCQqqkk.",
        "kPqQQCSFFSQQQkQk",
        "kPqQQQQSSQQQQk.k",
        ".kkQccccccccQkk.",
        "..kQccccccccQk..",
        "...kccGGGGcck...",
        "....kcccccck....",
        ".....kkkkkk.....",
        "................",
        "................",
        "................",
    ],
    "stew_creek_fish": [
        "................",
        ".......p........",
        "........p.......",
        "...kkkkkkkkkk...",
        "..kwyyyyyHHwwk..",
        ".kwyyRyyHHHHwwk.",
        ".kwyyFFyHHyywwk.",
        ".kwbGGGGGGGGbwk.",
        "..kbwwwwwwwwbk..",
        "..kbbGGGGGGbbk..",
        "...kbbbbbbbbk...",
        "....kbbbbbbk....",
        ".....kkkkkk.....",
        "................",
        "................",
        "................",
    ],
    "cake_starlight_honey": [
        "......kkkk......",
        ".....kGGGGk.....",
        "....kGGWWGGk....",
        ".....kGGGGk.....",
        "..kkkkkkkkkkkk..",
        ".kyyyyyyyyyyyyk.",
        ".kyyyGGGyyyyyyk.",
        ".kyyhhGGGGhhyyk.",
        ".khhhyhhhhhyhhk.",
        ".khhhGGGGGGhhhk.",
        ".kwwwwwwwwwwwwk.",
        ".kwbbbGGGGbbbwk.",
        "..kbbbbbbbbbbk..",
        "...kkkkkkkkkk...",
        "................",
        "................",
    ],
    "potion_vital_dew": [
        "......oooo......",
        ".....oGGGGoo....",
        "......oPppPo....",
        "......oPppPo....",
        ".....oPppppPo...",
        "....oPPBBBBPPo..",
        "...oPPBBWWBBPPo.",
        "...oPBBBCCBBPPo.",
        "...oPBBBBBBBPPo.",
        "...oPPBBBBBDPPo.",
        "...oPPBDDDDPPPo.",
        "....oPPDDDDPPo..",
        ".....ooGGGgoo...",
        ".......oooo.....",
        "................",
        "................",
    ],
    "potion_iron_bark": [
        ".....oooooo.....",
        "....oGGGGGGoo...",
        ".....ooPPPoo....",
        "...ooooPppoooo..",
        "..oPGGGGGGGGPPo.",
        "..oPIIMMMIIIPPo.",
        "..oPIIIIIIMIIPo.",
        "..oPGGGGGGGGPPo.",
        "..oPIIiiiiIIPPo.",
        "..oPPiiGGiiPPPo.",
        "...oPPiiiiPPPo..",
        "....ooGGGGoo....",
        "......oooo......",
        "................",
        "................",
        "................",
    ],
    "ammo_arcane_bolt": [
        "............oooo",
        "...........oVVWo",
        "..........oVVVVo",
        ".........oVVSSVo",
        "........oGVVVvo.",
        ".......oGGovvo..",
        "......oGgo......",
        ".....oGgo.......",
        "....oGgo........",
        "..ooGgo.........",
        ".oTGgo..........",
        "oTTgooo.........",
        "oTTTGTo.........",
        ".ooooo..........",
        "................",
        "................",
    ],
}


def build_all_icons() -> dict[str, bytes]:
    icons: dict[str, bytes] = {}
    for tier in (1, 2, 3, 4):
        pal = merge_palette(COMMON_OUTLINES, TIER_METALS[tier])
        for prefix, grids in (
            ("greatsword", GREATSWORD_GRIDS),
            ("spear", SPEAR_GRIDS),
            ("staff", STAFF_GRIDS),
            ("crossbow", CROSSBOW_GRIDS),
        ):
            item_id = f"t{tier}_{prefix}"
            icons[item_id] = encode_png(16, 16, render_grid(grids[tier], pal))

    for family, grids in (
        ("bulwark", BULWARK_GRIDS),
        ("gale", GALE_GRIDS),
        ("starweave", STARWEAVE_GRIDS),
    ):
        for tier in (1, 2, 3, 4):
            item_id = f"t{tier}_{family}"
            pal = merge_palette(COMMON_OUTLINES, ARMOR_FAMILY_PALETTES[(family, tier)])
            icons[item_id] = encode_png(16, 16, render_grid(grids[tier], pal))

    rune_pal = merge_palette(COMMON_OUTLINES, RUNE_PALETTE_EXTRA)
    for item_id, grid in RUNE_GRIDS.items():
        icons[item_id] = encode_png(16, 16, render_grid(grid, rune_pal))

    cons_pal = merge_palette(COMMON_OUTLINES, CONSUMABLE_PALETTE_EXTRA)
    for item_id, grid in CONSUMABLE_GRIDS.items():
        icons[item_id] = encode_png(16, 16, render_grid(grid, cons_pal))

    return icons


def parse_content_ids() -> list[str]:
    text = CONTENT_YML.read_text("utf-8")
    ids: list[str] = []
    section = None
    for line in text.splitlines():
        m_sec = re.match(r"^(materials|weapons|armors|runes|consumables|enhance|commissions):", line)
        if m_sec:
            section = m_sec.group(1)
            continue
        if section in ("weapons", "armors", "runes", "consumables"):
            m_id = re.match(r"^  ([a-z0-9_]+):$", line)
            if m_id:
                ids.append(m_id.group(1))
    return ids


def render_contact_sheet(icons: dict[str, bytes], order: list[str], scale: int = 8) -> bytes:
    """Render an 8-column contact sheet alternating lacquer dark & vanilla slot grey tiles."""
    cols = 8
    rows = (len(order) + cols - 1) // cols
    cell = 16 * scale
    pad = 12
    border = 4
    w = cols * (cell + pad) + pad
    h = rows * (cell + pad) + pad
    canvas = bytearray(rgba("#0B1924") * (w * h))

    def fill_rect(x0: int, y0: int, rw: int, rh: int, color: Rgba) -> None:
        c = bytes(color)
        row_bytes = c * rw
        for py in range(y0, y0 + rh):
            off = (py * w + x0) * 4
            canvas[off : off + rw * 4] = row_bytes

    def unpack_rgba(png_bytes: bytes) -> bytes:
        idat = b""
        pos = 8
        while pos < len(png_bytes):
            length, tag = struct.unpack_from(">I4s", png_bytes, pos)
            pos += 8
            payload = png_bytes[pos : pos + length]
            pos += length + 4
            if tag == b"IDAT":
                idat += payload
        raw = zlib.decompress(idat)
        out = bytearray(16 * 16 * 4)
        for y in range(16):
            row_start = y * (1 + 16 * 4) + 1
            out[y * 64 : (y + 1) * 64] = raw[row_start : row_start + 64]
        return bytes(out)

    for idx, item_id in enumerate(order):
        r, c_idx = divmod(idx, cols)
        cx = pad + c_idx * (cell + pad)
        cy = pad + r * (cell + pad)
        # Brass outer frame + neutral Minecraft slot interior on even columns, dark lacquer on odd columns
        fill_rect(cx - border, cy - border, cell + border * 2, cell + border * 2, rgba("#B28655"))
        bg = rgba("#636363") if c_idx % 2 == 0 else rgba("#132333")
        fill_rect(cx, cy, cell, cell, bg)
        src = unpack_rgba(icons[item_id])
        for sy in range(16):
            for sx in range(16):
                sr, sg, sb, sa = src[(sy * 16 + sx) * 4 : (sy * 16 + sx) * 4 + 4]
                if sa == 0:
                    continue
                for dy in range(scale):
                    for dx in range(scale):
                        off = ((cy + sy * scale + dy) * w + (cx + sx * scale + dx)) * 4
                        if sa == 255:
                            canvas[off : off + 4] = bytes((sr, sg, sb, 255))
                        else:
                            br, bgc, bb, _ = canvas[off : off + 4]
                            inv = 255 - sa
                            canvas[off : off + 4] = bytes((
                                (sr * sa + br * inv) // 255,
                                (sg * sa + bgc * inv) // 255,
                                (sb * sa + bb * inv) // 255,
                                255,
                            ))
    return encode_png(w, h, bytes(canvas))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--check", action="store_true", help="verify existing PNGs match deterministic output")
    parser.add_argument("--sheet", type=Path, help="optional 8x contact sheet preview PNG output")
    args = parser.parse_args()

    expected_order = parse_content_ids()
    icons = build_all_icons()
    if set(icons) != set(expected_order) or len(expected_order) != 44:
        missing = set(expected_order) - set(icons)
        extra = set(icons) - set(expected_order)
        raise ValueError(f"Mismatch vs content.yml: missing={missing}, extra={extra}, count={len(icons)}")

    if args.check:
        for item_id in expected_order:
            p = args.out / f"{item_id}.png"
            if not p.is_file() or p.read_bytes() != icons[item_id]:
                raise ValueError(f"Icon differs or missing: {p}")
        print(f"OK: {len(icons)} deterministic 16x16 icons verified against content.yml", flush=True)
    else:
        args.out.mkdir(parents=True, exist_ok=True)
        for item_id in expected_order:
            (args.out / f"{item_id}.png").write_bytes(icons[item_id])
        print(f"Generated {len(icons)} 16x16 icons in {args.out}", flush=True)

    if args.sheet:
        args.sheet.parent.mkdir(parents=True, exist_ok=True)
        args.sheet.write_bytes(render_contact_sheet(icons, expected_order))
        print(f"Wrote contact sheet: {args.sheet}", flush=True)


if __name__ == "__main__":
    main()
