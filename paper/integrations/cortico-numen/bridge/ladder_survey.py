"""Read and report nearby same-facing ladder segments from native block samples."""

from dataclasses import replace
import re

from gameplay import _stdout


RADIUS = 12
RESULT_LIMIT = 4
LADDER_SURVEY_LUA = """local n = numen_hosted
local me = n.status.self()
local x, y, z = math.floor(me.pos.x), math.floor(me.pos.y), math.floor(me.pos.z)
local radius, result_limit, budget, seeds = 12, 4, 64, 16
local count, limited = 0, false
local seen, cells = {}, {}
local offsets = {north={0,-1}, east={1,0}, south={0,1}, west={-1,0}}
local function key(a,b,c) return a..':'..b..':'..c end
local function inside(a,b,c)
  return math.abs(a-x)<=radius and math.abs(b-y)<=radius and math.abs(c-z)<=radius
end
local function read(a,b,c)
  if not inside(a,b,c) then return nil end
  local id = key(a,b,c)
  if cells[id] ~= nil then return cells[id] or nil end
  if budget==0 then limited=true; return nil end
  budget=budget-1
  local block=n.scan.block({x=a,y=b,z=c})
  if not block then limited=true end
  cells[id]=block or false
  return block
end
local function facing(block)
  if block and block.name=='minecraft:ladder' and block.properties then
    return block.properties.facing
  end
end
local function survey(a,b,c)
  if not inside(a,b,c) or seen[key(a,b,c)] then return end
  if seeds==0 or count==result_limit then limited=true; return end
  seeds=seeds-1
  local direction=facing(read(a,b,c))
  local offset=offsets[direction]
  if not offset then return end
  local low, high = b, b
  local below, above = read(a,low-1,c), read(a,high+1,c)
  while facing(below)==direction do low=low-1; below=read(a,low-1,c) end
  while facing(above)==direction do high=high+1; above=read(a,high+1,c) end
  for rung=low,high do seen[key(a,rung,c)]=true end
  if high-low<3 then return end
  local ax, az = a+offset[1], c+offset[2]
  local feet, head, support = read(ax,low,az),read(ax,low+1,az),read(ax,low-1,az)
  local approach = 'unchecked'
  if feet and head and support then
    approach = feet.is_air and head.is_air and support.is_solid and not support.is_liquid and 'clear_supported' or 'other_blocks'
  end
  print('QD_LADDER '..a..' '..low..' '..c..' '..high..' '..direction..' '..
        (below and '1' or '0')..' '..(above and '1' or '0')..' '..approach)
  count=count+1
end
print('QD_LADDERS '..x..' '..y..' '..z..' '..me.dimension)
for _,group in ipairs(n.scan.blocks('minecraft:ladder',{radius=radius})) do
  for _,hit in ipairs(group.blocks) do
    local p=hit.pos
    if p then survey(p.x,p.y,p.z) end
    if limited then break end
  end
  if limited then break end
end
if n.status.self().dimension ~= me.dimension then
  print('QD_LADDERS_END dimension_changed')
else
  print('QD_LADDERS_END '..(limited and 'limited' or 'ok'))
end"""


HEADER = re.compile(r"QD_LADDERS (-?\d+) (-?\d+) (-?\d+) ([a-z0-9_.-]+:[a-z0-9_./-]+)")
RECORD = re.compile(r"QD_LADDER (-?\d+) (-?\d+) (-?\d+) (-?\d+) (north|east|south|west) ([01]) ([01]) "
                    r"(clear_supported|other_blocks|unchecked)")
OFFSETS = {"north": (0, -1), "east": (1, 0), "south": (0, 1), "west": (-1, 0)}


def ladder_result(result):
    if result.status in {"accepted", "unknown"}:
        return result
    lines = [line for line in _stdout(result.text) if line.startswith(("QD_LADDER ", "QD_LADDERS ", "QD_LADDERS_END "))]
    unavailable = replace(result, status="failed" if result.status == "completed" else result.status,
                          text="No complete nearby ladder sample was received.",
                          data={"survey": {"ladders": {"state": "unavailable", "segments": []}}})
    if result.status != "completed" or not 2 <= len(lines) <= RESULT_LIMIT + 2:
        return unavailable
    header = HEADER.fullmatch(lines[0])
    if not header or lines[-1] not in {"QD_LADDERS_END ok", "QD_LADDERS_END limited"}:
        return unavailable
    origin = [int(value) for value in header.groups()[:3]]
    segments = []
    for line in lines[1:-1]:
        row = RECORD.fullmatch(line)
        if not row:
            return unavailable
        x, bottom, z, top = map(int, row.groups()[:4])
        feet, upper = [x, bottom, z], [x, top, z]
        if top - bottom < 3 or any(abs(a-b) > RADIUS for point in (feet, upper) for a, b in zip(point, origin)):
            return unavailable
        facing, checked_bottom, checked_top, approach = row.groups()[4:]
        dx, dz = OFFSETS[facing]
        sample = {"bottomRung": feet, "topRung": upper, "rungCount": top-bottom+1, "facing": facing,
                  "bottomEndObserved": checked_bottom == "1", "topEndObserved": checked_top == "1",
                  "approachState": approach}
        if approach == "clear_supported":
            approach_feet = [x+dx, bottom, z+dz]
            if any(abs(a-b) > RADIUS for a, b in zip(approach_feet, origin)):
                return unavailable
            sample["approachFeet"] = approach_feet
        if sample in segments:
            return unavailable
        segments.append(sample)
    limited = lines[-1].endswith(" limited")
    state = "found" if segments else "incomplete" if limited else "no_findings"
    return replace(result, text="Read-only ladder terrain sampled. Verify your approach and actual climb separately.",
                   data={"survey": {"dimension": header[4], "origin": origin,
                                    "ladders": {"state": state, "radius": RADIUS, "limited": limited,
                                                "segments": segments}}})
