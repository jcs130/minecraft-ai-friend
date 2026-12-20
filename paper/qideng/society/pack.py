"""Build the original 64x64 wide-model residents and optional offline portrait book. Stdlib only."""
from pathlib import Path
import base64
import hashlib
import json
import struct
import sys
import zlib
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

HERE = Path(__file__).resolve().parent
PACK = "qideng-folk-26.3.zip"
# Hand-drawn five-column crests, in the order of the character sheet.
CRESTS = {
    "sage": [4, 20, 14, 6, 4], "sail": [4, 6, 7, 31, 14], "ink": [3, 6, 12, 8, 23],
    "leaf": [3, 15, 27, 14, 16], "map": [17, 27, 21, 17, 10], "thread": [31, 14, 6, 14, 31],
    "stone": [14, 17, 31, 10, 31], "boot": [24, 24, 27, 31, 17], "lamp": [4, 14, 21, 14, 4],
    "wheat": [4, 21, 14, 14, 4], "knot": [10, 27, 14, 27, 10], "book": [17, 31, 21, 31, 4],
    "rice": [4, 10, 31, 17, 14], "scroll": [30, 21, 22, 20, 30], "compass": [5, 11, 21, 26, 20],
    "fish": [6, 27, 31, 27, 6], "orchid": [17, 21, 14, 4, 6], "fan": [14, 31, 21, 10, 4],
    "bamboo": [5, 7, 20, 28, 4], "wave": [0, 7, 9, 10, 21], "maple": [4, 21, 31, 14, 4],
    "ember": [4, 6, 23, 27, 14], "rose": [14, 23, 13, 14, 4], "smoke": [2, 4, 2, 14, 31],
    "sun": [4, 10, 21, 10, 4], "gear": [10, 31, 17, 31, 10], "quill": [7, 5, 14, 8, 16],
    "anvil": [31, 15, 6, 6, 15], "shield": [31, 21, 17, 10, 4], "flask": [14, 4, 10, 31, 14],
    "feather": [7, 15, 10, 12, 16], "cloud": [4, 14, 27, 31, 0], "banner": [31, 17, 31, 21, 17],
    "star": [4, 31, 14, 10, 17], "seal": [14,17,21,14,10], "keep": [21,31,14,10,27],
}


def png(data):
    def block(tag, payload):
        raw = tag + payload
        return struct.pack(">I", len(payload)) + raw + struct.pack(">I", zlib.crc32(raw))
    ihdr = struct.pack(">2I5B", len(data[0])//4, len(data), 8, 6, 0, 0, 0)
    raw = b"".join(b"\0" + bytes(row) for row in data)
    return b"\x89PNG\r\n\x1a\n" + block(b"IHDR", ihdr) + block(b"IDAT", zlib.compress(raw, 9)) + block(b"IEND", b"")


def shade(rgb, d):
    return tuple(max(0, min(255, k + d)) for k in rgb)


def skin(row, index):
    return png(skin_pixels(row,index))


def skin_pixels(row, index):
    _, _, _, district, _, _, _, _, insignia, colors, style, _ = row
    hair, skin, iris, coat, cuff, trim, boot = [tuple(bytes.fromhex(c)) for c in colors.split()]
    style = int(style)
    data = [bytearray(256) for _ in range(64)]
    def dot(x, y, color, d=0):
        assert 0 <= x < 64 and 0 <= y < 64
        data[y][x*4:x*4+4] = bytes((*shade(color, d), 255))

    def rect(x, y, width, height, color, d=0, grain=0):
        for j in range(y, y+height):
            for i in range(x, x+width):
                dot(i, j, color, d + (0 if not grain else ((i*13+j*7+index*3) % (2*grain+1) - grain)))

    # In vanilla UVs, the four side faces run right/front/left/back after the first depth strip.
    def cube(x, y, w, d, h, col):
        rect(x+d, y, w, d, col, 10, 3)
        rect(x+d+w, y, w, d, col, -21, 2)
        for offset, width, s in ((0, d, -8), (d, w, 0), (d+w, d, -15), (2*d+w, w, -6)):
            rect(x+offset, y+d, width, h, col, s, 4)

    cream = (255, 236, 191)
    # Faces. Vary bangs, temple locks, brows, eye shape and highlights independently of the coats.
    cube(0, 0, 8, 8, 8, hair)
    rect(8, 9, 8, 7, skin, 0, 4)
    rect(9, 15, 6, 1, skin, -13)
    rect(16, 8, 8, 1, skin, -22)
    for i in (7, 16):
        rect(i, 13, 1, 3, skin, -20)
    for i, step in enumerate([2, 1, 2, 1, 3, 2, 1, 2]):
        cut = 2 + ((style*13+i*7) % 5 == 1)
        if style in (0, 2, 10):
            cut = 1+step if i < 5 else 2
        elif style in (4, 7, 8):
            cut = 1 + ((i if style == 4 else 7-i) // 3)
        elif style in (1, 6, 11):
            cut = 1+(i in (0, 7))
        rect(8+i, 8, 1, cut, hair, (i%3)*5-4)
        rect(40+i, 8, 1, max(1, cut-1), hair, (i%3)*7, 4)
        if i in (2, 3, 6):
            dot(40+i, 8, hair, 30)
    rect(40, 0, 8, 8, hair, 11, 5)
    for x in (32, 48, 56):
        rect(x, 8, 8, (8 if style in (0, 2, 5, 10) else 5), hair, -5, 5)
    for x in (8, 15):
        lock = {0:6, 1:3, 2:6, 3:4, 4:4, 5:7, 6:3, 7:5, 8:4, 9:4, 10:6, 11:3}[style]
        rect(x+32, 9, 1, lock, hair, -4, 5)
        if style not in (0, 5, 10):
            dot(x, 14, trim if style in (2, 4, 7, 8) else skin, 0)
    for i in (9, 13):
        rect(i, 12, 2, 1, (255, 245, 226))
        ix = i + int(i == 9)
        dot(ix, 12, iris, -28)
        dot(ix, 13, iris, 19)
        if style in (0, 2, 3, 5, 7, 9, 10):
            dot(i + int(i != 9), 13, skin, -19)
        else:
            rect(i, 11, 2, 1, hair, 6)
        if index%3 != 0:
            dot(9 if i==9 else 14, 13, (skin[0], int(skin[1]*.79), int(skin[2]*.80)), 5)
    dot(11+(index%2), 14, (skin[0]-27, skin[1]-51, skin[2]-34))
    if style in (1, 11):
        rect(9, 15, 6, 1, hair, 3, 5)
        for x in (8, 15):
            rect(x+32, 13, 1, 3, hair, 7)
            dot(x+32+(1 if x == 8 else -1), 14, hair, 8)
    if style in (0, 2, 5, 10):
        x = 40 if style != 2 else 47
        rect(x-1, 10, 3, 1, trim)
        rect(x, 9, 1, 3, cuff, 22)
        dot(x, 10, cream)
        if style == 0:
            for x in (40, 46):
                rect(x, 8, 2, 2, cuff, 13)
    if style in (3, 9) or insignia in ("fish", "smoke", "wave"):
        cloth = cream if style == 9 else trim if style == 3 else coat
        rect(40, 0, 8, 8, cloth, 12, 4)
        rect(32, 8, 32, 2, cloth, 0, 3)
        rect(32, 10, 32, 1, coat, -9)
        dot(41+index%5, 10, trim, 12)
    if style in (4, 6, 7):
        rect(32, 9, 32, 1, trim if style == 6 else cuff)
        rect(49, 10, 2, 3, trim, -9)
    if insignia in ("ink", "book", "map", "star", "scroll", "compass"):
        rect(40, 11, 8, 1, trim, -24)
        rect(43, 12, 2, 1, trim, -14)
        for x in (40, 47):
            dot(x, 12, trim, -22)
        for x in (41, 45):
            rect(x, 13, 2, 1, trim, -19)

    # Back insignia, fitted coats and occupation-specific aprons, wraps and tool belts.
    cube(16, 16, 8, 4, 12, coat)
    for i in range(4):
        rect(22+i//2, 20+i, 4-i, 1, cuff, 12)
    rect(23, 20, 2, 1, skin, -16)
    rect(16, 26, 24, 2, boot, 3, 3)
    rect(16, 31, 24, 1, cuff)
    apron = insignia in ("smoke", "wheat", "rice", "anvil", "ember", "stone", "gear", "shield", "rose", "boot")
    if apron:
        apron_color = cream if insignia in ("smoke", "wheat") else boot
        rect(21, 37, 6, 10, apron_color, 16, 4)
        for x in (21, 26):
            rect(x, 36, 1, 4, apron_color, -10)
            dot(x, 39, trim)
        rect(22, 43, 4, 3, apron_color, -8)
        rect(22, 43, 4, 1, cuff)
        for i in range(3):
            rect(23+i, 42+i%2, 1, 1, trim, -8)
    elif district in ("杉岚宿", "云津里") or insignia in ("banner", "flask", "star"):
        for i in range(6):
            dot(26-i, 36+i, cuff, 5)
            dot(27-i, 36+i, cuff, 25)
            if i < 4:
                dot(20+i, 36+i, cuff, -9)
        rect(16, 42, 24, 2, trim, -10, 4)
        rect(21, 43, 2, 5, cuff, -8, 4)
        rect(21, 42, 3, 2, trim, 6)
        dot(22, 42, cream)
        for x in (24, 26):
            dot(x, 45+(x%3), cuff, 12)
    else:
        rect(23, 37, 2, 10, coat, -20)
        for y in (38, 40, 42, 44):
            dot(24, y, trim, 5)
        for i in range(8):
            dot(20+i, 38+i, boot, 14)
            dot(20+i, 39+i, boot, -9)
        rect(25, 43, 4, 4, cuff, -12)
        rect(25, 43, 4, 1, trim)
        dot(26, 44, cream)
    if style in (0, 5, 10):
        for i in range(5):
            rect(38+i%2, 36+i, 2, 1, hair, 5 if i%2 else -8)
        dot(38, 41, trim)
    for i, line in enumerate(CRESTS[insignia]):
        for j in range(5):
            if line & (16 >> j):
                dot(33+j, 37+i, trim)
    for offx, offy, side in ((40, 16, 0), (32, 48, 1)):
        cube(offx, offy, 4, 4, 12, coat if not apron else cuff)
        rect(offx, offy+13, 16, 3, skin, -4, 4)
        rect(offx+8, offy, 4, 4, skin, -17)
        rect(offx, offy+11, 16, 2, cuff if side == 0 else boot, -2, 4)
        rect(offx, offy+11, 16, 1, trim, -8)
        rect(offx+(7 if side == 0 else 4), offy+7, 1, 4, coat, -25)
        x, y = ((40, 32) if side == 0 else (48, 48))
        rect(x, y+4, 16, 3, coat, 9, 3)
        rect(x+4, y, 4, 4, coat, 20, 4)
        rect(x, y+6, 16, 1, cuff, -8)
        if not side:
            dot(x+5, y+5, trim)
        if insignia in ("banner", "feather", "orchid", "fish", "lamp", "maple"):
            rect(x+4, y+7, 4, 2, cuff, 4)
            dot(x+4+side*3, y+8, trim)
        if style%3 == side:
            rect(x, y+11, 16, 1, trim)
        if insignia in ("gear", "anvil", "shield", "ember", "feather", "boot"):
            rect(x, y+12, 16, 3, boot, 1, 3)
            dot(x+5, y+13, trim)
    for x, y, dx in ((0, 16, 0), (16, 48, -16)):
        cube(x, y, 4, 4, 12, boot)
        rect(x, y+4, 16, 7, coat if not apron else boot, -9, 5)
        rect(x, y+10, 16, 3, boot, 13, 5)
        rect(x, y+15, 16, 1, boot, -22)
        rect(x+(7 if x == 0 else 4), y+8, 1, 8, boot, -23)
        rect(x+5, y+12, 2, 1, cuff, -14)
        rect(x+4+(0 if x == 0 else 2), y+14, 2, 1, boot, 26)
        ox, oy = x+dx, (32 if y == 16 else 48)
        rect(ox, oy+11, 16, 1, trim if style%2 else cuff, -18)
        if not apron:
            length = 4 if district == "杉岚宿" or style in (2, 5, 10) else 2
            rect(ox, oy+4, 16, length, coat, -1, 4)
            rect(ox, oy+3+length, 16, 1, cuff)
            dot(ox+5, oy+4, trim)
    return data


def sheet():
    lines = (HERE / "src/main/resources/people.yml").read_text("utf8").splitlines()
    rows = [json.loads(line[4:]).split("|") for line in lines if line.startswith("  - ")]
    assert len(rows) == 34 and {r[8] for r in rows} == set(CRESTS)-{"seal","keep"}
    for i in (0, 1, 5, 6, 8, 9):
        assert len({r[i] for r in rows}) == len(rows)
    assert all(r[7] in {p[0] for p in rows} for r in rows)
    return rows


def companions():
    # A separate, immutable table. No link to any live actor, owner, alias or learned skill.
    rows = [
        ("金灯斗篷","巡灯向导","蜜金与靛青","斗篷的衬里缝了一条金线。下雨时，领航的人只要看见那一点灯，就知道渡口还没有关。","lamp","3D2E44 FFC8A2 8063A0 B36B35 333E61 FFDA75 4D3438",0),
        ("麦穗围裙","旅店学徒","番茄红与奶油黄","短围裙上绣了半枝小麦。另一半留给第一次烤出金黄色的面包那天。","wheat","8E482F FFD0A3 784638 B85943 FFE4B2 F4C36C 683B32",5),
        ("青枝药囊","见习药师","湖绿与新芽","腰间有个空香囊。等下次去河滩，正好装几片新鲜的薄荷叶。","leaf","25334A F4C49D 28767C 2A7770 D3ECD5 A4D87E 293F4A",10),
        ("紫藤书衣","行脚记事员","藤紫与浅粉","肩上那支羽毛笔原本总会滚到桌底，现在系上了一条藤色丝带。","quill","43324D FBC5B2 74448D 69588B F0DBEE E4A7D3 463653",2),
        ("铜扣工装","修桥匠","岩灰与红铜","这枚小齿轮在旧桥上转过三十年。它退役那天，被磨成了一颗铜扣。","gear","352C30 D89569 6A4440 555877 803F34 F49354 3A2F37",7),
        ("松风行装","林间斥候","深松与溪蓝","披风背后的水纹记着一条林间小路。沿着溪水走，就能听见远处的驿铃。","wave","29353B EBB68E 5F9387 345F54 264357 76BFCE 323537",4),
    ]
    return [[f"buddy{i}",name,job,"同行伙伴",colors,story,"右键自己的伙伴，在行装与名字里挑选外观","",
             badge,palette,str(hair),"female" if i<4 else "male"]
            for i,(name,job,colors,story,badge,palette,hair) in enumerate(rows)]


def main():
    out = HERE / "build"
    out.mkdir(exist_ok=True)
    rows = sheet()
    files = {}
    portraits = []
    for i, row in enumerate(rows):
        data = skin(row, i)
        files[f"assets/qideng/textures/entity/resident/{row[0]}.png"] = data
        portraits.append(row + [base64.b64encode(data).decode()])
    # Public staff have two distinct jackets, crests and silhouettes. They are not virtual branch merchants.
    for index,(key,insignia,colours,style) in enumerate((
            ("alia","seal","583121 f3c59f 458680 175a62 f9ecd0 e3b961 462736","5"),
            ("qiyue","keep","43404b c99773 856a47 35425c aac5ca d47c45 392b2a","3")),40):
        row=[key,"","","公会西街","","","","",insignia,colours,style,""]
        files[f"assets/qideng/textures/entity/resident/{key}.png"]=skin(row,index)
    for index,row in enumerate(companions(),42):
        data=skin(row,index)
        files[f"assets/qideng/textures/entity/resident/{row[0]}.png"]=data
        portraits.append(row+[base64.b64encode(data).decode()])
    assert len(set(files.values())) == 42
    from folio import resources
    files.update(resources())
    import desk
    files.update(desk.resources())
    import stories
    files.update(stories.resources())
    import stations
    files.update(stations.resources())
    import lacquer
    files.update(lacquer.resources())
    import traveller
    files.update(traveller.resources())
    files["pack.mcmeta"] = json.dumps({"pack": {
        "min_format": [97, 1], "max_format": [97, 1],
        "description": "千灯纪 · 灯河百相 · 同行伙伴、衣橱、独立行囊、樱花公会与留影手账 · 26.3"}}).encode()
    with ZipFile(out / PACK, "w") as pack:
        for name, data in sorted(files.items()):
            info = ZipInfo(name)
            info.create_system = 0
            pack.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(out / PACK) as pack:
        assert not pack.testzip() and all(pack.read(k) == v for k, v in files.items())
    raw = (out / PACK).read_bytes()
    print(PACK, len(raw), hashlib.sha1(raw).hexdigest(), hashlib.sha256(raw).hexdigest())
    if len(sys.argv) > 1:
        template = (HERE / "gallery.html").read_text("utf8")
        Path(sys.argv[1]).write_text(template.replace("/* CAST */[]", json.dumps(portraits, ensure_ascii=False)), "utf8")


if __name__ == "__main__":
    main()
