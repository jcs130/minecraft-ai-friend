-- Counted transfers through the native, permission-checked container menu.
local menus = {
    ['minecraft:chest']='ContainerChest', ['minecraft:trapped_chest']='ContainerChest',
    ['minecraft:barrel']='ContainerChest', ['minecraft:furnace']='ContainerFurnaceFurnace',
    ['minecraft:blast_furnace']='ContainerFurnaceBlastFurnace', ['minecraft:smoker']='ContainerFurnaceSmoker',
    ['minecraft:brewing_stand']='ContainerBrewingStand'
}
local general_menu = 'ContainerChest'
local function empty_cursor(window)
    return not window.cursor or window.cursor == ''
end
local function same_position(a, b)
    return a and a.x == b.x and a.y == b.y and a.z == b.z
end

local function nearby(n)
    local origin=n.status.self().pos
    local candidates={}
    for _, group in ipairs(n.scan.blocks({'minecraft:chest','minecraft:trapped_chest','minecraft:barrel'},{radius=5})) do
        for _, found in ipairs(group.blocks) do
            local at=found.pos
            local distance=(at.x+0.5-origin.x)^2+(at.y+0.5-origin.y)^2+(at.z+0.5-origin.z)^2
            candidates[#candidates+1]={at=at,distance=distance}
        end
    end
    table.sort(candidates,function(a,b)
        if a.distance~=b.distance then return a.distance<b.distance end
        if a.at.x~=b.at.x then return a.at.x<b.at.x end
        if a.at.y~=b.at.y then return a.at.y<b.at.y end
        return a.at.z<b.at.z
    end)
    local positions={}
    for _, candidate in ipairs(candidates) do
        local block=n.scan.block(candidate.at)
        if block and block.in_reach and menus[block.name]==general_menu then
            positions[#positions+1]=candidate.at
            if #positions==3 then break end
        end
    end
    return positions
end

local function visit(n, at, item, wanted, stowing, automatic)
    local block=n.scan.block(at)
    local menu=block and menus[block.name]
    local general=menu==general_menu
    if not menu or not block.in_reach or ((stowing or automatic) and not general) then
        return 'blocked','Use a reachable chest or barrel. Explicit take also accepts finished workstation output.'
    end
    local opened_ok,opened=pcall(n.use.block,at)
    if not opened_ok or not opened or opened.menu~=menu or not same_position(opened.block and opened.block.pos,at) then
        local current=n.gui.view()
        if current.menu=='InventoryMenu' and empty_cursor(current) then
            return 'blocked','The selected container did not open. Check access and line of sight.'
        end
        return 'unknown'
    end
    local function contents(window)
        local output,inputs=0,0
        for _, slot in ipairs(window.slots) do
            if slot.side=='container' and slot.item==item then
                if general or (menu=='ContainerBrewingStand' and slot.index<=2)
                    or (menu~='ContainerBrewingStand' and slot.index==2) then
                    output=output+(slot.count or 0)
                else
                    inputs=inputs+(slot.count or 0)
                end
            end
        end
        return output,inputs
    end
    local function transfer()
        if not empty_cursor(opened) then return 'unknown' end
        if (menu=='ContainerBrewingStand' and (opened.data[1] or 0)>0)
            or (not general and menu~='ContainerBrewingStand' and (opened.data[3] or 0)>0) then
            return 'blocked','Wait for the original workstation job to finish.'
        end
        local carried=n.inv.count(item)
        local stored,inputs=contents(opened)
        if inputs>0 then return 'blocked','The requested item also occupies a workstation input slot.' end
        local available=stowing and carried or stored
        if available==0 or (not automatic and available<wanted) then
            return 'blocked','Not enough of the requested item at the source.'
        end
        local amount=math.min(wanted,available)
        local fn=stowing and n.gui.put or n.gui.take
        local ok,moved=pcall(fn,item,amount)
        local after=n.gui.view()
        if after.menu~=menu or not empty_cursor(after) then return 'unknown' end
        local direction=stowing and 1 or -1
        local backpack_delta=(carried-n.inv.count(item))*direction
        local chest_delta=(contents(after)-stored)*direction
        if not ok then
            if type(moved)=='table' and backpack_delta==0 and chest_delta==0 then
                if moved.kind=='denied' then return 'blocked','The current role cannot transfer items at this container.' end
                if moved.kind=='failed' or moved.kind=='not_found' then
                    return 'blocked','The transfer could not move any of the requested item here.'
                end
            end
            return 'unknown'
        end
        if type(moved)~='number' or moved<0 or moved>amount or moved~=backpack_delta or moved~=chest_delta then
            return 'unknown'
        end
        return 'verified',moved
    end
    local status,result=transfer()
    local current=n.gui.view()
    if current.menu~=menu or not empty_cursor(current) or not n.gui.close() then
        return 'unknown'
    end
    return status,result
end

return function(n, args)
    local count,item=args.count,args.item
    local stowing=args.operation=='stow'
    if (not stowing and args.operation~='take') or type(item)~='string'
        or type(count)~='number' or count%1~=0 or count<1 or count>64 then
        print('QD_SKILL_BLOCKED Request an exact item and a count from 1 to 64.')
        return
    end
    local previous=n.gui.view()
    if previous.menu~='InventoryMenu' or not empty_cursor(previous) then
        print('QD_SKILL_BLOCKED Close the current window and empty the cursor before transferring.')
        return
    end
    if stowing and n.inv.count(item)<count then
        print('QD_SKILL_BLOCKED Not enough of the requested item in the backpack.')
        return
    end
    local candidates=args.at and {args.at} or nearby(n)
    local total,last_reason=0,'No supported reachable container was found.'
    local sources={}
    for _, at in ipairs(candidates) do
        local state,result=visit(n,at,item,count-total,stowing,not args.at)
        if state=='unknown' then
            print('QD_SKILL_TRANSFER_UNVERIFIED')
            return {verified=false,moved=total,containers=sources}
        end
        if state=='verified' and result>0 then
            total=total+result
            sources[#sources+1]={at=at,moved=result}
            print(string.format('QD_SKILL_TRANSFER_AT %d %d %d %d',at.x,at.y,at.z,result))
            if total==count then break end
        elseif state=='blocked' then
            last_reason=result
        end
    end
    if total==0 then
        print('QD_SKILL_BLOCKED '..last_reason)
        return
    end
    print(string.format('QD_SKILL_TRANSFER %d %d %d',total,total,total))
    return {verified=true,completed=total==count,moved=total,containers=sources}
end
