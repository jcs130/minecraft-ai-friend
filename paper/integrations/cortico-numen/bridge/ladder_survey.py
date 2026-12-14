"""Read and report nearby same-facing ladder segments from native block samples."""

from dataclasses import replace
import re

from gameplay import _stdout


RADIUS = 12
RESULT_LIMIT = 4
MAX_LADDER_SPAN = 96

# is_solid alone also matches walls, fences and some partial collision shapes.
# Use the same conservative landing test during discovery and just before walking.
_TERRAIN = """local n = numen_hosted
local function dry(block)
  return block and block.name=='minecraft:ladder' and block.is_liquid==false and
    block.properties and block.properties.waterlogged=='false'
end
local function floor_ok(block)
  if not block or not block.is_solid or block.is_liquid~=false then return false end
  local name=block.name
  return name=='minecraft:stone' or name=='minecraft:dirt' or name=='minecraft:grass_block' or
    name=='minecraft:cobblestone' or name=='minecraft:deepslate' or name=='minecraft:cobbled_deepslate' or
    name=='minecraft:stone_bricks' or name=='minecraft:deepslate_tiles' or
    name:match('^minecraft:[a-z_]+_planks$') or name:match('^minecraft:[a-z_]+_log$')
end
local function landing(read,a,b,c)
  local feet=read(a,b,c)
  if not feet or not feet.is_air then return false end
  local head=read(a,b+1,c)
  return head and head.is_air and floor_ok(read(a,b-1,c))
end
local function accessible(read,a,b,c)
  if not landing(read,a,b,c) then return false end
  -- An empty cell fenced in on all three sides is not an entrance. The
  -- ladder cannot count as the way out: it is not an air block.
  return landing(read,a+1,b,c) or landing(read,a-1,b,c) or
         landing(read,a,b,c+1) or landing(read,a,b,c-1)
end
"""

LADDER_SURVEY_LUA = _TERRAIN + """
local me = n.status.self()
local x, y, z = math.floor(me.pos.x), math.floor(me.pos.y), math.floor(me.pos.z)
local radius, result_limit, budget, seeds = 12, 4, 64, 16
local extra, extended = 104, false
local count, limited = 0, false
local seen, cells = {}, {}
local offsets = {north={0,-1}, east={1,0}, south={0,1}, west={-1,0}}
local function key(a,b,c) return a..':'..b..':'..c end
local function inside(a,b,c)
  return math.abs(a-x)<=radius and math.abs(b-y)<=radius and math.abs(c-z)<=radius
end
local function read(a,b,c,along)
  local nearby=inside(a,b,c)
  if not nearby and not along then return nil end
  local id = key(a,b,c)
  if cells[id] ~= nil then return cells[id] or nil end
  if nearby then
    if budget==0 then limited=true; return nil end
    budget=budget-1
  else
    if extra==0 then limited=true; return nil end
    extra=extra-1
  end
  local block=n.scan.block({x=a,y=b,z=c})
  if not block then limited=true end
  cells[id]=block or false
  return block
end
local function side(read,a,b,c)
  for _,dir in ipairs({'north','east','south','west'}) do
    local d=offsets[dir]
    if accessible(read,a+d[1],b,c+d[2]) then return dir end
  end
  return '-'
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
  -- Only extend one known column directly beside the observer. Do not scan a
  -- 96-block sphere or walk out of a loaded neighbourhood to find entrances.
  local extend=not extended and math.abs(a-x)+math.abs(c-z)<=2 and (y==low or y==high)
  local function sample(i,j,k) return read(i,j,k,extend) end
  if extend and not limited and (not below or not above) then
    extended=true
    while high-low<96 and facing(sample(a,low-1,c))==direction do low=low-1 end
    while high-low<96 and facing(sample(a,high+1,c))==direction do high=high+1 end
    below,above=sample(a,low-1,c),sample(a,high+1,c)
    if facing(below)==direction then below=nil end
    if facing(above)==direction then above=nil end
  end
  for rung=low,high do seen[key(a,rung,c)]=true end
  if high-low<3 then return end
  local ax, az = a+offset[1], c+offset[2]
  local feet, head, support = sample(ax,low,az),sample(ax,low+1,az),sample(ax,low-1,az)
  local approach = 'unchecked'
  if feet and head and support then
    approach = accessible(sample,ax,low,az) and 'clear_supported' or 'other_blocks'
  end
  local lower,upper,safe='-','-',floor_ok(below) and above and above.is_air
  for rung=low,high do safe=safe and dry(sample(a,rung,c)) end
  if safe then lower,upper=side(sample,a,low,c),side(sample,a,high,c) end
  print('QD_LADDER '..a..' '..low..' '..c..' '..high..' '..direction..' '..
        (below and '1' or '0')..' '..(above and '1' or '0')..' '..approach..' '..(safe and '1' or '0')..' '..lower..' '..upper)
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
local now=n.status.self()
if now.dimension ~= me.dimension or math.floor(now.pos.x)~=x or math.floor(now.pos.y)~=y or math.floor(now.pos.z)~=z then
  print('QD_LADDERS_END dimension_changed')
else
  print('QD_LADDERS_END '..(limited and 'limited' or 'ok'))
end"""


HEADER = re.compile(r"QD_LADDERS (-?\d+) (-?\d+) (-?\d+) ([a-z0-9_.-]+:[a-z0-9_./-]+)")
RECORD = re.compile(r"QD_LADDER (-?\d+) (-?\d+) (-?\d+) (-?\d+) (north|east|south|west) ([01]) ([01]) "
                    r"(clear_supported|other_blocks|unchecked)(?: ([01]) (north|east|south|west|-) (north|east|south|west|-))?")
OFFSETS = {"north": (0, -1), "east": (1, 0), "south": (0, 1), "west": (-1, 0)}


# Validate the complete column in the current body call. Native WALK still owns
# path selection, hazard checks and controls. Never use a radius or terrain edits.
_CROSS = """
local function reject()
  raise('bad_argument','walk_waypoint_required: ladder or landing not verified. Check a fresh ladder survey or another route.',nil)
end
local function read(a,b,c) return n.scan.block({x=a,y=b,z=c}) end
local me=n.status.self()
local x,y,z=math.floor(me.pos.x),math.floor(me.pos.y),math.floor(me.pos.z)
if me.dimension~=world or y~=via.y or math.abs(x-via.x)+math.abs(z-via.z)~=1 then reject() end
local low,high=math.min(y,dest.y),math.max(y,dest.y)
if not accessible(read,x,y,z) or not accessible(read,dest.x,dest.y,dest.z) or
   not floor_ok(read(via.x,low-1,via.z)) then reject() end
local overhead=read(via.x,high+1,via.z)
if not overhead or not overhead.is_air then reject() end
local facing
for i=low,high do
  local rung=read(via.x,i,via.z)
  if not dry(rung) or not rung.properties.facing then reject() end
  facing=facing or rung.properties.facing
  if facing~=rung.properties.facing then reject() end
end
local now=n.status.self()
if now.dimension~=world or math.floor(now.pos.x)~=x or math.floor(now.pos.y)~=y or math.floor(now.pos.z)~=z then reject() end
return n.move.walk_only(dest)
"""


def ladder_walk_code(args):
    via = args.get("viaLadder")
    dest = [args.get(k) for k in "xyz"]
    world = args.get("dimension")
    if (set(args) != {"x", "y", "z", "walkOnly", "viaLadder", "dimension"}
            or args.get("walkOnly") is not True or not isinstance(world, str)
            or not re.fullmatch(r"[a-z0-9_.-]+:[a-z0-9_./-]+", world)
            or not isinstance(via, list) or len(via) != 3
            or not all(type(v) is int and abs(v) <= 30_000_000 for v in via + dest)
            or abs(via[0] - dest[0]) + abs(via[2] - dest[2]) != 1
            or not 3 <= abs(via[1] - dest[1]) <= MAX_LADDER_SPAN):
        raise ValueError("Use a single absolute walkOnly traverse step from a fresh ladder survey.")
    return (_TERRAIN + f"local world='{world}'\n"
            f"local via={{x={via[0]},y={via[1]},z={via[2]}}}\n"
            f"local dest={{x={dest[0]},y={dest[1]},z={dest[2]}}}\n" + _CROSS)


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
        facing, checked_bottom, checked_top, approach, dry, lower, higher = row.groups()[4:]
        deep = (dry is not None and abs(x-origin[0])+abs(z-origin[2]) <= 2 and origin[1] in (bottom, top))
        if (not 3 <= top - bottom <= MAX_LADDER_SPAN or
                not deep and any(abs(a-b) > RADIUS for point in (feet, upper) for a, b in zip(point, origin))):
            return unavailable
        dx, dz = OFFSETS[facing]
        sample = {"bottomRung": feet, "topRung": upper, "rungCount": top-bottom+1, "facing": facing,
                  "bottomEndObserved": checked_bottom == "1", "topEndObserved": checked_top == "1",
                  "approachState": approach}
        if approach == "clear_supported":
            approach_feet = [x+dx, bottom, z+dz]
            if not deep and any(abs(a-b) > RADIUS for a, b in zip(approach_feet, origin)):
                return unavailable
            sample["approachFeet"] = approach_feet
        if dry is not None:
            sample["dry"] = dry == "1"
            if dry == "1" and (checked_bottom != "1" or checked_top != "1"):
                return unavailable
            for side, height, field in ((lower, bottom, "bottomLanding"), (higher, top, "topLanding")):
                if side == "-":
                    continue
                dx, dz = OFFSETS[side]
                landing = [x+dx, height, z+dz]
                if dry != "1" or not deep and any(abs(a-b) > RADIUS for a,b in zip(landing, origin)):
                    return unavailable
                sample[field] = landing
        if sample in segments:
            return unavailable
        segments.append(sample)
    limited = lines[-1].endswith(" limited")
    state = "found" if segments else "incomplete" if limited else "no_findings"
    return replace(result, text="Read-only ladder terrain sampled. Verify your approach and actual climb separately.",
                   data={"survey": {"dimension": header[4], "origin": origin,
                                    "ladders": {"state": state, "radius": RADIUS, "limited": limited,
                                                "segments": segments}}})
