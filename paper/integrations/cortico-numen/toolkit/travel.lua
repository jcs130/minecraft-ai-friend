-- Movement and observation for the Numen hosted body.
local function finish(status, message, data)
    print('QD_TOOLKIT_'..status..' '..message)
    return data
end

local function distance(a,b)
    return math.sqrt((a.x-b.x)^2+(a.y-b.y)^2+(a.z-b.z)^2)
end

local function find(n,target,radius)
    local best, kind
    local self=n.status.self()
    for _,e in ipairs(n.scan.entities('all',{radius=radius})) do
        if e.type==target and e.pos and (not best or e.distance<best.distance) then best,kind=e,'entity' end
    end
    if best then return best,kind,true end
    local scanned, groups=pcall(n.scan.blocks,target,{radius=radius})
    if scanned then
        for _,g in ipairs(groups) do
            for _,b in ipairs(g.blocks) do
                local d=distance(self.pos,b.pos)
                if not best or d<best.distance then best,kind={pos=b.pos,distance=d},'block' end
            end
        end
    end
    return best,kind,scanned or target:match('^minecraft:[a-z_]+$')~=nil
end

local function find_player(n,name)
    for _,e in ipairs(n.scan.entities('player',{radius=48})) do
        if e.name and e.name:lower()==name:lower() then return e end
    end
end

local compass={north={0,-1},south={0,1},east={1,0},west={-1,0}}

return function(n, args)
    local kind=args.operation
    local before=n.status.self()
    if kind=='goto_player' or kind=='follow' then
        local e=find_player(n,args.name)
        if not e then return finish('BLOCKED','Player is outside current same-dimension sight.') end
        if kind=='follow' then n.move.follow(e.id,{distance=3,seconds=args.seconds or 15})
        else n.move.walk(e.id,3) end
        local after=n.status.self()
        local target=find_player(n,args.name)
        if target and before.dimension==after.dimension and distance(after.pos,target.pos)<=4 then
            return finish('OK','Reached the live player within four blocks.',{target=target.id,position=after.pos})
        end
        return finish('PARTIAL','Movement ended without a fresh nearby sample of the requested player.')
    end
    if kind=='find' then
        local seen, typ, scanned=find(n,args.target,math.min(args.distance,32))
        if seen then
            return finish('OK',string.format('Found %s at %d %d %d.',typ,math.floor(seen.pos.x),math.floor(seen.pos.y),math.floor(seen.pos.z)),seen)
        end
        if not scanned then return finish('BLOCKED','Use an exact block or entity registry ID.') end
        if args.direction then
            local d=compass[args.direction]
            local remaining=args.distance
            while remaining>0 do
                local pos=n.status.self().pos
                local hop=math.min(remaining,8)
                n.move.walk({x=math.floor(pos.x)+d[1]*hop,z=math.floor(pos.z)+d[2]*hop},2)
                local current=n.status.self()
                local advanced=(current.pos.x-pos.x)*d[1]+(current.pos.z-pos.z)*d[2]
                if current.dimension~=before.dimension or advanced<1 then
                    return finish('PARTIAL','The requested search direction stopped making progress.')
                end
                seen,typ=find(n,args.target,16)
                if seen then
                    return finish('OK',string.format('Found %s at %d %d %d after moving.',typ,math.floor(seen.pos.x),math.floor(seen.pos.y),math.floor(seen.pos.z)),seen)
                end
                for _,name in ipairs(args.until_targets or {}) do
                    local stop,what=find(n,name,16)
                    if stop then
                        return finish('OK',string.format('Stopped after finding %s at %d %d %d.',what,math.floor(stop.pos.x),math.floor(stop.pos.y),math.floor(stop.pos.z)),stop)
                    end
                end
                remaining=remaining-advanced
                if remaining<=2 then break end
            end
        end
        return finish('OK','No matching target was observed in the searched area.')
    end
    if kind=='flee' then
        local threat=n.scan.entities('hostile',{radius=32})[1]
        if not threat then return finish('BLOCKED','No visible hostile to flee from.') end
        n.move.away(threat.id,args.distance)
        local after=n.status.self()
        local actual=distance(after.pos,threat.pos)
        if before.dimension==after.dimension and actual>=args.distance-1
            and actual>distance(before.pos,threat.pos) then
            return finish('OK','Moved away from the observed hostile.',{position=after.pos,distance=actual})
        end
        return finish('PARTIAL','The requested separation from the hostile was not verified.')
    end
    if kind=='transit' then
        local function has_world(state)
            return state and type(state.dimension)=='string'
                and state.dimension:match('^[a-z0-9_.%-]+:[a-z0-9_./%-]+$')
        end
        if not has_world(before) then return finish('BLOCKED','Read the current world before entering a portal.') end
        local b=n.scan.block(args.at)
        if not b or not ({['minecraft:nether_portal']=true,['minecraft:end_portal']=true,['minecraft:end_gateway']=true})[b.name] then
            return finish('BLOCKED','Specify an observed vanilla portal block at the exact coordinate.')
        end
        if distance(before.pos,args.at)>24 then return finish('BLOCKED','Approach the portal to within 24 blocks.') end
        local ok,err=pcall(n.move.walk,args.at)
        -- An intentional portal crossing interrupts the old level's walk. That
        -- interruption alone is never proof that we arrived in a new world.
        if not ok then
            local crossing=type(err)=='table' and err.kind=='interrupted'
                and type(err.message)=='string' and err.message:match('^move_world_changed:')
            if type(err)~='table' or (err.kind~='no_path' and not crossing) then error(err,0) end
        end
        for i=1,6 do
            local state=n.status.self()
            if has_world(state) and state.pos and (state.dimension~=before.dimension
                or (b.name=='minecraft:end_gateway' and distance(state.pos,args.at)>32)) then
                return finish('OK','Verified arrival after crossing the portal.',{position=state.pos,dimension=state.dimension,worldKey=state.dimension})
            end
            n.time.wait(1)
        end
        return finish('PARTIAL','Portal entry did not produce a verified arrival. Check position or use a discovered server travel destination.')
    end
    if kind=='surface' then
        if before.in_lava then return finish('BLOCKED','No ordinary surface route in lava.') end
        local pos=before.pos
        local start_y=math.floor(pos.y)
        local x,z=math.floor(pos.x),math.floor(pos.z)
        local directions={{1,0},{-1,0},{0,1},{0,-1}}
        local candidates={}
        if before.in_water then
            for radius=1,5 do
                for _,d in ipairs(directions) do
                    candidates[#candidates+1]={x=x+d[1]*radius,y=start_y,z=z+d[2]*radius}
                end
            end
        end
        for dy=1,6 do
            for _,d in ipairs(directions) do
                candidates[#candidates+1]={x=x+d[1],y=start_y+dy,z=z+d[2]}
            end
        end
        for _,destination in ipairs(candidates) do
            local y=destination.y
            local feet=n.scan.block(destination)
            if feet and feet.is_air then
                local head=n.scan.block({x=destination.x,y=y+1,z=destination.z})
                local floor=n.scan.block({x=destination.x,y=y-1,z=destination.z})
                if head and floor and head.is_air and floor.is_solid then
                    local ok,err=pcall(n.move.walk,destination)
                    if not ok and (type(err)~='table' or err.kind~='no_path') then error(err,0) end
                    local after=n.status.self()
                    if after.dimension==before.dimension and not after.in_water and not after.in_lava and after.on_ground
                        and distance(after.pos,destination)<1.8 then
                        return finish('OK','Reached dry footing.',{position=after.pos})
                    end
                end
            end
        end
        return finish('PARTIAL','No reachable higher dry footing was verified. This body needs an observed exit route.')
    end
end
