-- A bounded construction or excavation plan. Cells are resolved by the caller.
local function finish(status,message,data)
    print('QD_TOOLKIT_'..status..' '..message)
    return data
end

local function registry_equal(block,id)
    return block and block.name==id
end

local function diggable(b)
    return b and not b.is_liquid and not b.unbreakable and b.hardness>=0 and b.in_reach
end

return function(n, args)
    local change=args.operation
    local before,place,dig,needs={}, {}, {}, {}
    local matching,conflicts,air,unavailable,other=0,0,0,0,0
    local seen={}
    local mask={}
    for _,id in ipairs(args.where or {}) do mask[id]=true end
    if #args.cells<1 or #args.cells>64 then return finish('BLOCKED','Supply 1 to 64 explicit cells.') end
    for _,cell in ipairs(args.cells) do
        local key=cell.x..','..cell.y..','..cell.z
        if seen[key] then return finish('BLOCKED','A construction cell is listed twice.') end
        seen[key]=true
        local p={x=cell.x,y=cell.y,z=cell.z}
        local b=n.scan.block(p)
        local material=cell.material or args.material
        if not b then
            unavailable=unavailable+1
        else
            if not args.where or mask[b.name] then before[key]=b.name end
            if (material and registry_equal(b,material)) or (args.where and mask[b.name]) then
                matching=matching+1
            elseif b.is_air then
                air=air+1
                if change=='build' then place[#place+1]={name=material,pos=p} end
            else
                other=other+1
                if change=='build' then
                    conflicts=conflicts+1
                    if args.confirm and diggable(b) then
                        dig[#dig+1]=p
                        place[#place+1]={name=material,pos=p}
                    end
                elseif change=='excavate' and diggable(b) then
                    dig[#dig+1]=p
                end
            end
        end
    end
    if change=='probe' or args.dry_run then
        local msg=string.format('Read %d cells: %d matching; %d air; %d other; %d unavailable.',
            #args.cells,matching,air,other,unavailable)
        return finish('OK',msg,before)
    end
    if unavailable>0 then return finish('BLOCKED','Unobserved cells in this plan. Approach them before editing.') end
    if change=='build' then
        if conflicts>0 and not args.skip_conflicts and (not args.confirm or #dig~=conflicts) then
            return finish('BLOCKED','Occupied cells conflict with the plan. Review the site before changing it.')
        end
        if #place==0 then
            if conflicts>0 then return finish('BLOCKED','Every unbuilt cell was an occupied conflict.') end
            return finish('OK','All target cells already hold the requested materials.')
        end
        for _,p in ipairs(place) do
            if not p.name then return finish('BLOCKED','Every construction cell needs a material.') end
            needs[p.name]=(needs[p.name] or 0)+1
        end
        local stock={}
        for id,count in pairs(needs) do
            stock[id]=n.inv.count(id)
            if stock[id]<count then return finish('BLOCKED','Missing material '..id..' for this plan.') end
        end
        if #dig>0 then
            n.work.dig(dig,{count=#dig})
            for _,p in ipairs(dig) do
                local b=n.scan.block(p)
                if not b or not b.is_air then return finish('PARTIAL','Only part of the explicitly approved clearing finished.') end
            end
        end
        local ok,err=pcall(n.build.place,place)
        if not ok and (type(err)~='table' or err.kind~='no_path' and err.kind~='failed') then error(err,0) end
        local placed=0
        for _,cell in ipairs(place) do
            if registry_equal(n.scan.block(cell.pos),cell.name) then placed=placed+1 end
        end
        local verified=true
        for id,count in pairs(needs) do if stock[id]-n.inv.count(id)~=count then verified=false end end
        local skipped=args.skip_conflicts and conflicts or 0
        local msg=string.format('%d/%d cells verified; %d occupied cells kept.',placed,#place,skipped)
        local data={placed=placed,skipped=skipped,materialVerified=verified}
        return finish(placed==#place and verified and skipped==0 and 'OK' or 'PARTIAL',msg,data)
    end
    if #dig~=other then return finish('BLOCKED','Some non-air cells cannot be reached or broken.') end
    if #dig==0 then return finish('OK','All selected cells are already air.') end
    local ok,err=pcall(n.work.dig,dig,{count=#dig})
    if not ok and (type(err)~='table' or err.kind~='no_path' and err.kind~='failed') then error(err,0) end
    local cleared=0
    for _,cell in ipairs(dig) do
        local b=n.scan.block(cell)
        if b and b.is_air then cleared=cleared+1 end
    end
    local msg=string.format('%d/%d selected cells now contain air.',cleared,#dig)
    return finish(cleared==#dig and 'OK' or 'PARTIAL',msg,{cleared=cleared})
end
