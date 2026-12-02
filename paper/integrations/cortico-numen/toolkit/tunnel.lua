-- Bounded corridor excavation with a verified traversable floor.
local function finish(status,message,data)
    print('QD_TOOLKIT_'..status..' '..message)
    return data
end

local function sign(n)
    return n>0 and 1 or n<0 and -1 or 0
end

return function(n, args)
    local me=n.status.self()
    local start={x=math.floor(me.pos.x),y=math.floor(me.pos.y),z=math.floor(me.pos.z)}
    local target=args.at
    local dx,dy,dz=target.x-start.x,target.y-start.y,target.z-start.z
    local length=math.max(math.abs(dx),math.abs(dz))
    if length==0 or length>8 or math.abs(dy)>length then
        return finish('BLOCKED','Supply a corridor 1 to 8 horizontal steps long with slope at most one block per step.')
    end
    local steps={}
    local wanted={}
    for _,id in ipairs(args.until_targets or {}) do wanted[id]=true end
    for i=1,length do
        local p={x=start.x+sign(dx)*math.floor(math.abs(dx)*i/length+0.5),
                 y=start.y+math.floor(dy*i/length),
                 z=start.z+sign(dz)*math.floor(math.abs(dz)*i/length+0.5)}
        local floor=n.scan.block({x=p.x,y=p.y-1,z=p.z})
        if not floor or not floor.is_solid then return finish('BLOCKED','A corridor cell has no solid footing.') end
        local cells={p,{x=p.x,y=p.y+1,z=p.z}}
        for _,cell in ipairs(cells) do
            local b=n.scan.block(cell)
            if not b or b.is_liquid or b.unbreakable then
                return finish('BLOCKED','A corridor cell is inaccessible, liquid or unbreakable.')
            end
        end
        steps[#steps+1]={pos=p,cells=cells}
    end
    if args.dry_run then return finish('OK','Previewed '..#steps..' corridor steps. No digging.',steps) end
    if args.tool then
        if n.inv.count(args.tool)<1 then return finish('BLOCKED','The specified mining tool is missing.') end
        n.gear.hold(args.tool)
    end
    for i,step in ipairs(steps) do
        local dig={}
        for _,cell in ipairs(step.cells) do
            local b=n.scan.block(cell)
            if b and wanted[b.name] then
                return finish('OK','Stopped at requested material '..b.name..'.',{steps=i-1,position=n.status.self().pos})
            end
            if not b or b.is_liquid or b.unbreakable or not b.is_air and not b.in_reach then
                return finish('PARTIAL','The next cell changed or moved out of reach. Inspect the actual corridor.')
            end
            if not b.is_air then dig[#dig+1]=cell end
        end
        if #dig>0 then
            n.work.dig(dig,{count=#dig})
            for _,cell in ipairs(dig) do
                local b=n.scan.block(cell)
                if not b or not b.is_air then return finish('PARTIAL','The selected dig did not clear both corridor cells.') end
            end
        end
        n.move.walk(step.pos)
    end
    local after=n.status.self()
    if after.dimension==me.dimension and math.abs(after.pos.x-target.x)<1.5 and math.abs(after.pos.y-target.y)<1.5
        and math.abs(after.pos.z-target.z)<1.5 then
        return finish('OK','Verified the corridor exit.',{position=after.pos,steps=length})
    end
    return finish('PARTIAL','The last corridor cell was not reached.')
end
