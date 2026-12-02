-- Use Minecraft workstations through their real menus and normal inventory transfers.
local function finish(status,message,data)
    print('QD_TOOLKIT_'..status..' '..message)
    return data
end

local function slot(window,index)
    for _,s in ipairs(window.slots) do if s.index==index then return s end end
end

local function is_pack(s)
    return s.side=='you'
end

local function feed(n,id,to,count)
    local before=n.inv.count(id)
    local remaining=count
    for _,s in ipairs(n.gui.view().slots) do
        if is_pack(s) and s.item==id and remaining>0 then
            local amount=math.min(s.count,remaining)
            n.gui.move(s.index,to,{count=amount})
            remaining=remaining-amount
        end
    end
    local destination=slot(n.gui.view(),to)
    return remaining==0 and (destination and destination.item==id and destination.count>=count
        or before-n.inv.count(id)==count)
end

local stations={
    smelt={['minecraft:furnace']=true,['minecraft:blast_furnace']=true,['minecraft:smoker']=true},
    brew={['minecraft:brewing_stand']=true}, enchant={['minecraft:enchanting_table']=true},
    anvil={['minecraft:anvil']=true,['minecraft:chipped_anvil']=true,['minecraft:damaged_anvil']=true},
    grindstone={['minecraft:grindstone']=true}
}
local menus={
    smelt={ContainerFurnaceFurnace=true,ContainerFurnaceBlastFurnace=true,ContainerFurnaceSmoker=true},
    brew={ContainerBrewingStand=true},enchant={ContainerEnchantTable=true},
    anvil={ContainerAnvil=true},grindstone={ContainerGrindstone=true}
}

return function(n, args)
    local kind=args.operation
    local block=n.scan.block(args.at)
    if not block or not block.in_reach or not stations[kind][block.name] then
        return finish('BLOCKED','Choose the exact coordinate of a visible and reachable workstation.')
    end
    local old=n.gui.view()
    if old.menu~='InventoryMenu' or (old.cursor and old.cursor~='') then
        return finish('BLOCKED','Close the current container before opening a workstation.')
    end
    local w=n.use.block(args.at)
    if not w.menu or not menus[kind][w.menu] then return finish('BLOCKED','The expected workstation menu did not open.') end
    local function run()
        for _,s in ipairs(w.slots) do
            if not is_pack(s) and s.item then return finish('BLOCKED','The workstation is not empty. Preserve its existing contents.') end
        end
        if kind=='smelt' then
            if n.inv.count(args.input)<args.count or n.inv.count(args.fuel)<args.fuel_count or args.input==args.fuel then
                return finish('BLOCKED','Missing different named material and fuel.')
            end
            if not feed(n,args.input,0,args.count) or not feed(n,args.fuel,1,args.fuel_count) then
                return finish('PARTIAL','The input or fuel load is incomplete. Inspect this furnace before submitting another job.')
            end
            n.time.wait(1)
            local state=n.gui.view()
            if (state.data[1] or 0)>0 and (state.data[3] or 0)>0 then
                return finish('OK','Furnace is actively cooking the loaded batch. Wait and then use take.',{started=true})
            end
            return finish('PARTIAL','Inputs may have moved, but the furnace did not start. Inspect it before retrying.')
        end
        if kind=='brew' then
            if n.inv.count(args.input)<1 or n.inv.count(args.fuel)<1 or n.inv.count(args.bottle)<args.count then
                return finish('BLOCKED','Missing named brewing ingredient, bottles or blaze powder.')
            end
            local potion_kind
            for _,s in ipairs(w.slots) do
                if is_pack(s) and s.item==args.bottle then
                    if potion_kind and potion_kind~=(s.detail or '') then
                        return finish('BLOCKED','Potion variants are mixed. Keep only the intended base potion accessible.')
                    end
                    potion_kind=s.detail or ''
                end
            end
            for i=0,args.count-1 do
                if not feed(n,args.bottle,i,1) then return finish('PARTIAL','Some bottles were loaded. Inspect this brewing stand first.') end
            end
            if not feed(n,args.input,3,1) or not feed(n,args.fuel,4,1) then
                return finish('PARTIAL','Partially loaded brewing stand. Inspect the original batch before retrying.')
            end
            n.time.wait(1)
            if (n.gui.view().data[1] or 0)>0 then
                return finish('OK','The brewing cycle started. Wait and then take the output.',{started=true})
            end
            return finish('PARTIAL','The potion cycle did not start. Verify the base potion and ingredient in this stand.')
        end
        local count=n.inv.count(args.item)
        local needed=args.second==args.item and 2 or 1
        if count<needed or args.second and n.inv.count(args.second)<1 then
            return finish('BLOCKED','Missing the selected input items.')
        end
        if kind=='enchant' and args.index and n.inv.count('minecraft:lapis_lazuli')<args.index then
            return finish('BLOCKED','Not enough lapis lazuli for the selected option.')
        end
        local start_lapis=n.inv.count('minecraft:lapis_lazuli')
        if not feed(n,args.item,0,1) then return finish('PARTIAL','Could not verify the inserted item.') end
        if kind=='enchant' then
            if not args.index then
                local screen=n.gui.view().screen
                if screen and screen.options then
                    for _,o in ipairs(screen.options) do
                        print(string.format('Option %s: %s; levels %s',tostring(o.n),tostring(o.hint and o.hint.enchantment or 'unavailable'),tostring(o.cost)))
                    end
                    return finish('OK','Read the current enchanting options. No enchantment selected.',screen)
                end
                return finish('PARTIAL','No enchanting options were visible.')
            end
            if not feed(n,'minecraft:lapis_lazuli',1,args.index) then return finish('PARTIAL','Lapis slot move could not be verified.') end
            local changed=n.gui.choose(args.index)
            local output=slot(changed,0)
            n.gui.close()
            if output and output.item==args.item and n.inv.count(args.item)==count and start_lapis-n.inv.count('minecraft:lapis_lazuli')==args.index then
                return finish('OK','Verified native enchanting and the cost in lapis.',{item=output.item,lapis=args.index})
            end
            return finish('PARTIAL','Enchantment outcome could not be confirmed. Check this item and lapis first.')
        end
        if args.second and not feed(n,args.second,1,1) then return finish('PARTIAL','Second item could not be placed.') end
        if args.rename then n.gui.rename(args.rename) end
        local result=slot(n.gui.view(),2)
        if not result or not result.item then
            return finish('BLOCKED','No result in the output slot. Check item compatibility, damage or levels.')
        end
        n.gui.quick(2)
        local result_after=slot(n.gui.view(),2)
        if result_after and not result_after.item and n.inv.count(result.item)>=count-needed+1 then
            return finish('OK','Verified output from the native workstation.',{item=result.item,detail=result.detail})
        end
        return finish('PARTIAL','Workstation output was not verified in inventory.')
    end
    local ok,result=pcall(run)
    local current=n.gui.view()
    if current.menu==w.menu and (not current.cursor or current.cursor=='') then n.gui.close() end
    if not ok then error(result,0) end
    return result
end
