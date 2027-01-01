"""Bounded workshop hints. Never issue a click, change a hand or submit a move."""
from collections import deque
from dataclasses import replace
import json
import re
from time import monotonic

from agent_mc_harness.body.adventure import SURVEY_LUA, survey_result


# Optional, in the same survey request. Only return an ID/position when *both*
# the local block and sight agree. Never forward raw scan rows or an occluder.
EXTRA = """
pcall(function()
  local seen={}
  local first=n.status.self()
  for i,g in ipairs(n.scan.blocks('minecraft:crafting_table',{radius=8})) do
    if i>5 or #seen>=3 then break end
    local b=g.nearest
    if b and b.pos then
      local block=n.scan.block(b)
      if block and block.name=='minecraft:crafting_table' and type(block.in_reach)=='boolean'
              and n.scan.sight(b).visible==true then
        table.insert(seen,'QD_BENCH '..b.pos.x..' '..b.pos.y..' '..b.pos.z..' '..(block.in_reach and '1' or '0'))
      end
    end
  end
  local last=n.status.self()
  local function here(e)
    return e.dimension==first.dimension and math.floor(e.pos.x)==pos.x
      and math.floor(e.pos.y)==pos.y and math.floor(e.pos.z)==pos.z
  end
  if not here(first) or not here(last) then return end
  for _,line in ipairs(seen) do print(line) end
  print('QD_BENCH_END '..pos.x..' '..pos.y..' '..pos.z..' '..last.dimension..' '..#seen)
end)
"""
# Same native sight predicate and bounded search as gameplay._hostile_lua.
# Preserve the shared terrain/player program byte for byte. Do not let
# a future change to its tail fall back to disclosing unsighted entities.
_DISTANCE_ONLY = """for i,e in ipairs(n.scan.entities('hostile',{radius=12})) do
  if i>6 then break end
  if e.type and e.distance and e.hp then print('HOSTILE '..e.type..' '..e.distance..' '..e.hp) end
end
print('SURVEY_END')"""
_CHECK_SIGHT = """local ok=pcall(function()
  local first=n.status.self()
  local seen={}
  local uncertain=false
  for i,e in ipairs(n.scan.entities('hostile',{radius=12})) do
    if i>8 or #seen>=6 then break end
    local success,sight=pcall(function() return n.scan.sight(e) end)
    if not success or not sight or type(sight.visible)~='boolean' then
      uncertain=true
    elseif sight.visible==true and e.type and e.distance and e.hp then
      table.insert(seen,'HOSTILE '..e.type..' '..e.distance..' '..e.hp)
    end
  end
  local last=n.status.self()
  local function here(s)
    return s.dimension==first.dimension and math.floor(s.pos.x)==pos.x
      and math.floor(s.pos.y)==pos.y and math.floor(s.pos.z)==pos.z
  end
  if not here(first) or not here(last) then return end
  for _,line in ipairs(seen) do print(line) end
  print('QD_SIGHT '..pos.x..' '..pos.y..' '..pos.z..' '..last.dimension..' '..#seen..(uncertain and ' partial' or ' checked'))
end)
print('SURVEY_END')"""
VISIBLE_SURVEY = (SURVEY_LUA.removesuffix(_DISTANCE_ONLY) + _CHECK_SIGHT
                  if SURVEY_LUA.endswith(_DISTANCE_ONLY) else "error('unverified survey program')")
WORKSHOP_SURVEY = VISIBLE_SURVEY + "\n" + EXTRA

TIMEOUT = re.compile(
    r"The script stopped at line [0-9]+ after [0-9]+ calls?: numen_hosted\.use\.block: "
    r"timeout [—-] timed out before interacting at (-?\d+),(-?\d+),(-?\d+)"
)
GRID = re.compile(
    r"The script stopped at line [0-9]+ after [0-9]+ calls?: numen_hosted\.inv\.craft: "
    r"failed [—-] ([a-z0-9_]+) needs a 3x3 grid; the open one is 2x2(?: [—-] [^\n]+)?"
)
BENCH = re.compile(r"QD_BENCH (-?[0-9]{1,8}) (-?[0-9]{1,5}) (-?[0-9]{1,8}) ([01])")
NEEDS = {
    "crafting_table_not_reachable": "用 numen_survey 看可见工作台和站位。站到台旁，不要站到台上或点击猜测的位置。",
    "crafting_table_not_opened": "先查看当前窗口和随身物品。不要重复点击，换一处工作台或换项任务。",
    "crafting_table_requires_empty_hands": "检查双手，用 inventory_actions 的 equip 分别收起占用手位的物品，不要丢弃。",
    "crafting_table_required": "配方需要九格台。用 numen_survey 确认位置，双手腾空后再考虑 useNearbyTable:true。",
    "block_interaction_timeout": "交互超时，先核对窗口和背包，不重放。用 numen_survey 查看其他站位或工作台，仍不可用就换任务。",
}


def native_failure(raw):
    """Read a negative native envelope, not text from chat or arbitrary stdout."""
    if (raw.status != "rejected" or not isinstance(raw.data, dict)
            or raw.data.get("state") != "blocked" or not isinstance(raw.text, str)):
        return ""
    message = raw.data.get("message")
    if not isinstance(message, str) or len(message) > 16384:
        return ""
    try:
        packet = json.loads(message)
    except (ValueError, RecursionError):
        return ""
    if (not isinstance(packet, dict) or packet.get("success") is not False
            or packet.get("message") != raw.text or "QD_CRAFT" in raw.text):
        return ""
    return raw.text.partition("\n")[0]


def diagnose(raw, *, recipe=None, count=None, target=None):
    """Preserve uncertainty about side effects, including opening a window."""
    first = native_failure(raw)
    timeout = TIMEOUT.fullmatch(first)
    grid = GRID.fullmatch(first)
    data = dict(raw.data) if isinstance(raw.data, dict) else {}
    if timeout:
        location = [int(v) for v in timeout.groups()]
        if target is not None and target != location:
            return raw
        data.update(reason="block_interaction_timeout", attemptedBlock=location)
    elif grid and recipe == "minecraft:" + grid[1]:
        data["reason"] = "crafting_table_required"
    else:
        return raw
    if recipe is not None:
        data.update(kind="craft", recipeId=recipe, requested=count)
    hint = NEEDS[data["reason"]]
    return replace(raw, text=hint, data={**data, "nextCheck": hint, "next_safe_read": "numen_survey"})


def approach(sample, target):
    """A stand suggestion along an already sampled straight walk, never an arrival proof."""
    x, y, z = sample["origin"]
    bx, by, bz = target
    if abs(by - y) > 1:
        return None
    best = None
    for end in sample["walkTo"]:
        dx, dz = end["x"] - x, end["z"] - z
        length = max(abs(dx), abs(dz))
        for i in range(1, length + 1):
            px, pz = x + i * dx // length, z + i * dz // length
            d2 = (px - bx)**2 + (pz - bz)**2
            if not 4 <= d2 <= 10:
                continue
            choice = (i, d2, (px, y, pz))
            if best is None or choice < best:
                best = choice
    return list(best[-1]) if best else None


def horizontal_pocket(sample):
    """Report the small connected floor, not entrapment or an inferred way out."""
    rows = sample["groundRowsNorthFirst"]
    if (len(rows) != 17 or any(len(r) != 17 or set(r) - set(".@^,v#~!xT?") for r in rows)
            or rows[8][8] != "@" or sum(r.count("@") for r in rows) != 1):
        return None
    start = (8, 8)
    floor = {start}
    todo = [start]
    while todo:
        x, z = todo.pop()
        if x in (0, 16) or z in (0, 16):
            return None
        for cell in ((x-1, z), (x+1, z), (x, z-1), (x, z+1)):
            if cell in floor:
                continue
            a, b = cell
            symbol = rows[b][a]
            if symbol == ".":
                floor.add(cell)
                if len(floor) > 9:
                    return None
                todo.append(cell)
            elif symbol not in "#T":
                return None  # slope, ledge, water, hazard or incomplete observation
    xs, zs = zip(*floor)
    if max(xs)-min(xs) > 2 or max(zs)-min(zs) > 2:
        return None
    x, y, z = sample["origin"]
    return {"kind": "bounded_floor", "walkableCells": len(floor),
            "min": [x+min(xs)-8, y, z+min(zs)-8], "max": [x+max(xs)-8, y, z+max(zs)-8]}


def read_survey(raw, *, recovered):
    result = survey_result(raw, recovered=recovered)
    if result.status != "completed":
        return result
    sample = result.data["survey"]
    rows = raw.text.replace("\r\n", "\n").partition("stdout:\n")[2].partition("\nstderr:\n")[0].splitlines()
    location = " ".join(map(str, sample["origin"])) + " " + sample["dimension"]
    header = "GROUND " + location
    status = "unverified"
    seen = sample["hostiles"]
    if (not recovered and rows and rows[0] == header and rows.count("SURVEY_END") == 1
            and raw.text.splitlines().count("SURVEY_END") == 1
            and sum(line.startswith("QD_SIGHT ") for line in rows) == 1
            and sum(line.startswith("HOSTILE ") for line in raw.text.splitlines()) == len(seen)):
        end = rows.index("SURVEY_END")
        start = end - len(seen) - 1
        if (start >= 18 and all(line.startswith("HOSTILE ") for line in rows[start:end-1])
                and all(0 <= e["distance"] <= 12 and 0 < e["health"] < float("inf") for e in seen)):
            marker = "QD_SIGHT " + location + " " + str(len(seen)) + " "
            if rows[end-1] == marker + "checked":
                status = "visible" if seen else "none_visible"
            elif rows[end-1] == marker + "partial":
                status = "partial"
    if status == "unverified":
        seen = []
    sample = {**sample, "hostiles": seen, "hostileSight": status}
    warning = ("仅列出本次确认可见的目标，出手时复核视线。" if seen else
               "本次没确认到可见目标，不代表安全。别盲打或反复扩大半径。")
    result = replace(result, text=warning, data={"survey": sample})
    if recovered or rows.count("SURVEY_END") != 1:
        return result
    if (rows[0] == header and sum(line.startswith("GROUND ") for line in raw.text.splitlines()) == 1
            and raw.text.splitlines().count("SURVEY_END") == 1 and len(rows) >= 19
            and all(line.startswith("ROW ") and all(len(c) == 1 for c in line[4:].split())
                    for line in rows[1:18]) and (area := horizontal_pocket(sample))):
        warning = (f"同层连通地面仅{area['walkableCells']}格，四周为障碍或树干。walkTo 只在圈内，短走成功不等于脱困。"
                   "先自保，别挖墙或反复隔墙攻击。检查门和梯子，无路可走时按当前规则选择离场或向附近同伴求助，"
                   "等局势变化再行动。") + warning
        sample = {"localMobility": area, **sample}
        result = replace(result, text=warning, data={"survey": sample})
    extra = rows[rows.index("SURVEY_END")+1:]
    tail = "QD_BENCH_END " + " ".join(map(str, sample["origin"])) + " " + sample["dimension"]
    if not 1 <= len(extra) <= 4 or extra[-1] != f"{tail} {len(extra)-1}":
        return result
    tables = []
    for row in extra[:-1]:
        match = BENCH.fullmatch(row)
        if not match:
            return result
        at = [int(v) for v in match.groups()[:3]]
        if (any(abs(v-o) > 8 for v, o in zip(at, sample["origin"]))
                or any(b["at"] == at for b in tables)):
            return result
        bench = {"at": at, "inReach": match[4] == "1"}
        stand = approach(sample, at)
        if stand is not None and not bench["inReach"]:
            bench["approachFeet"] = stand
        tables.append(bench)
    hint = ("可见工作台 " + "、".join(str(b["at"]) for b in tables) +
            "。inReach 为真就不必再走近。双手腾空再用 useNearbyTable:true。连续超时请换工作台或换任务，不要绕台重试。"
            if tables else "本次未见工作台。换观察点或换任务，不靠猜测点击。")
    return replace(result, text=warning + hint, data={"survey": {**sample, "visibleWorkbenches": tables}})


class ClickBackoff:
    """Pause the affected click or recipe, never unrelated work or a different lease."""
    def __init__(self):
        self.recent = deque(maxlen=16)

    @staticmethod
    def key(scope, scene, step, action):
        if not scene or scene["dimension"] != scope["worldKey"]:
            return None
        if step["skill"] == "craft" and action.args.get("useNearbyTable") is True:
            operation = ("table", action.args["recipeId"])
        elif step["skill"] == "use" and all(k in action.args for k in "xyz"):
            operation = ("use", *(action.args[k] for k in "xyz"))
        else:
            return None
        return (tuple(sorted(scope.items())), tuple(scene["block"]), operation)

    def held(self, key):
        if key is None:
            return None
        now = monotonic()
        while self.recent and self.recent[0][0]+900 <= now:
            self.recent.popleft()
        scope, feet, op = key
        hits = {}
        # Two independently reachable benches timing out before the click are
        # evidence against touring more benches for the same output. Nearby
        # alternatives are still one site. Only live native negatives qualify.
        if op[0] == "table":
            sites = []
            for _, previous, target in self.recent:
                if previous[0] != scope or previous[2] != op or target is None:
                    continue
                if sum((x-y)**2 for x,y in zip(previous[1],target)) > 36:
                    continue
                if any(max(abs(site[k]-target[k]) for k in (0,2)) > 8 for site in sites):
                    return "multiple_sites"
                sites.append(target)
        same_pose = False
        for at, previous, target in self.recent:
            if at+300 <= now:
                continue
            if previous == key and at+90 > now:
                same_pose = True
            if previous[0] != scope or previous[2] != op or target is None:
                continue
            # Do not alternate sides of a bench that already failed twice.
            # No table is inferred for a different craft or a distant stand.
            if op[0] == "table" and sum((x-y)**2 for x,y in zip(feet, target)) > 25:
                continue
            hits[target] = hits.get(target, 0)+1
            if hits[target] >= 2:
                return "table"
        return "feet" if same_pose else None

    def record(self, key, receipt):
        if not key or not receipt.terminal:
            return
        if receipt.status == "completed":
            self.recent = deque((r for r in self.recent if r[1][::2] != key[::2]), maxlen=16)
        elif (receipt.status == "rejected" and isinstance(receipt.data, dict)
                and receipt.data.get("reason") == "block_interaction_timeout"):
            block = receipt.data.get("attemptedBlock")
            target = (tuple(block) if isinstance(block, list) and len(block) == 3
                      and all(type(v) is int for v in block) else None)
            self.recent.append((monotonic(), key, target))


class Workshop:
    """Keep only a short-lived interest on this body. Never cache positions."""
    def __init__(self):
        self.until = 0.0

    def script(self):
        return WORKSHOP_SURVEY if monotonic() < self.until else VISIBLE_SURVEY

    def note(self, receipt):
        data = receipt.data or {}
        if receipt.status == "rejected" and isinstance(data, dict) and data.get("reason") in NEEDS:
            self.until = monotonic() + 300
        elif receipt.status == "completed" and isinstance(data, dict) and data.get("kind") == "craft":
            self.until = 0.0
