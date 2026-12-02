-- Explicit item and entity actions. An observed effect is required before reporting success.
local function finish(status,message,data)
    print('QD_TOOLKIT_'..status..' '..message)
    return data
end

local function inventory(n)
    local counts={}
    for _,s in ipairs(n.inv.items()) do counts[s.item]=(counts[s.item] or 0)+s.count end
    return counts
end

local function armor(state,slot,item)
    local suffix=item and item:gsub('^minecraft:', '')
    for line in (state.body_state or ''):gmatch('[^\n;]+') do
        local value=line:match(slot..': ([^<]+)')
        if value then
            if not item then return value=='empty' end
            return value:find(item,1,true)~=nil or value:find(suffix,1,true)~=nil
        end
    end
    return false
end

local function closest(n,target,radius)
    local id=target:find(':',1,true) and target or 'minecraft:'..target
    for _,e in ipairs(n.scan.entities('all',{radius=radius})) do
        if e.id==target or e.type==id or e.category=='player' and e.name and e.name:lower()==target:lower() then return e end
    end
end

return function(n, args)
    local kind=args.operation
    if kind=='equip' then
        if args.slot or not args.item then
            local slot=args.slot or (args.hand=='off' and 'offhand' or 'mainhand')
            n.gear.remove({slot=slot})
            local state=n.status.self()
            if args.slot and armor(state,args.slot) or not args.slot and not state.hands[slot] then
                return finish('OK','Verified the requested gear slot is empty.')
            end
            return finish('PARTIAL','Gear slot was not verified empty.')
        end
        local item=args.item
        local slot=item:match('_helmet$') and 'head' or item:match('_chestplate$') and 'chest'
            or item:match('_leggings$') and 'legs' or item:match('_boots$') and 'feet'
            or item=='minecraft:elytra' and 'chest'
        if slot and not args.hand then
            n.gear.wear(item)
            if armor(n.status.self(),slot,item) then return finish('OK','Verified the armor slot.') end
        else
            local hand=args.hand or (item=='minecraft:shield' and 'off' or 'main')
            n.gear.hold(item,{hand=hand})
            local equipped=n.status.self().hands[hand=='off' and 'offhand' or 'mainhand']
            if equipped and equipped.item==item then return finish('OK','Verified the held item.') end
        end
        return finish('PARTIAL','The requested item is not verified in the requested slot.')
    end
    if kind=='toss' then
        local old=n.inv.count(args.item)
        local own=n.permission.rules().yours
        local allowed=false
        for _,rule in ipairs(own or {}) do
            if rule=='allow drop(*)' or rule=='allow drop('..args.item..')'
                or rule=='allow drop('..args.item:gsub('^minecraft:','')..')' then allowed=true end
        end
        if not allowed then return finish('BLOCKED','This body has no pre-authorized drop rule for the item. Ask the owner to approve dropping it.') end
        if old<args.count then return finish('BLOCKED','Too few matching items to drop the exact amount.') end
        local result=n.inv.drop(args.item,{count=args.count})
        local delta=old-n.inv.count(args.item)
        if delta==args.count and result.dropped==delta then
            return finish('OK','Dropped and verified '..delta..' item(s).',{dropped=delta})
        end
        return finish('PARTIAL','Drop amount differed from the request. Check inventory before a new action.',{dropped=delta})
    end
    if kind=='pickup' then
        local before=inventory(n)
        local selected,picked={},0
        for _,e in ipairs(n.scan.entities('item',{radius=8})) do
            if e.item and (not args.item or e.item==args.item) and #selected<8 then selected[#selected+1]=e end
        end
        if #selected==0 then return finish('BLOCKED','No matching visible drop within eight blocks.') end
        for _,drop in ipairs(selected) do
            local ok,err=pcall(n.move.walk,drop.id)
            if not ok and type(err)=='table' and err.kind~='not_found' and err.kind~='no_path' then error(err,0) end
        end
        n.time.wait(1)
        local after=inventory(n)
        local kinds={}
        for _,drop in ipairs(selected) do kinds[drop.item]=true end
        for id in pairs(kinds) do picked=picked+math.max(0,(after[id] or 0)-(before[id] or 0)) end
        if picked>0 then return finish('OK','Verified '..picked..' picked-up items in inventory.',{picked=picked}) end
        return finish('PARTIAL','Inventory did not increase. Nearby drops may have moved or been collected elsewhere.')
    end
    if kind=='attack' then
        local target=closest(n,args.target,32)
        if not target or not target.hp then return finish('BLOCKED','No live matching target in the current visible area.') end
        local result=n.fight.attack(target.id)
        for _,foe in ipairs(result and result.fought or {}) do
            if foe.id==target.id and (foe.status=='killed' or foe.status=='dead' or foe.status=='defeated') then
                return finish('OK','Native combat reported the selected target defeated.',result)
            end
        end
        for _,e in ipairs(n.scan.entities('all',{radius=32})) do
            if e.id==target.id and e.hp and e.hp<target.hp then
                return finish('PARTIAL','Target took damage but defeat was not verified.',result)
            end
        end
        return finish('PARTIAL','No matching native defeat evidence was available.',result)
    end
    if kind=='lead' then
        local e=closest(n,args.target,6)
        if not e or e.category~='passive' or not e.hp or e.distance>4.5 then
            return finish('BLOCKED','Choose a visible, nearby passive animal by exact type.')
        end
        local leash='minecraft:lead'
        local abs=math.abs
        local before=n.inv.count(leash)
        if args.off then
            for _,hand in ipairs({'main','off'}) do
                local slot=hand..'hand'
                local held=n.status.self().hands[slot]
                if held and held.item==leash then n.gear.remove({slot=slot}) end
                held=n.status.self().hands[slot]
                if held and held.item==leash then return finish('BLOCKED','Put away the held lead before releasing the animal.') end
            end
            local previous={}
            for _,drop in ipairs(n.scan.entities('item',{radius=6})) do previous[drop.id]=true end
            local result=n.use.entity(e.id)
            n.time.wait(1)
            for _,drop in ipairs(n.scan.entities('item',{radius=6})) do
                if not previous[drop.id] and drop.item==leash
                    and abs(drop.pos.x-e.pos.x)<2 and abs(drop.pos.z-e.pos.z)<2 then
                    return finish('OK','Verified the leash released beside the selected animal.',result)
                end
            end
            return finish('PARTIAL','Release feedback did not confirm the lead. Observe this animal.')
        end
        if before<1 then return finish('BLOCKED','A lead in inventory is required.') end
        local result=n.use.entity(e.id,{item=leash})
        if not result or result.entity_id~=e.id or before-n.inv.count(leash)~=1 then
            return finish('PARTIAL','Could not verify attaching a lead to the selected animal.')
        end
        if not args.to then return finish('OK','Verified the selected animal accepted a lead.',result) end
        local dest=args.to
        n.move.walk(dest,1)
        local function still_here()
            for _,v in ipairs(n.scan.entities('passive',{radius=10})) do
                if v.id==e.id and abs(v.pos.x-dest.x)<=args.tolerance and abs(v.pos.y-dest.y)<=args.tolerance
                    and abs(v.pos.z-dest.z)<=args.tolerance then return v end
            end
        end
        for i=1,4 do
            local animal=still_here()
            if animal then
                return finish('OK','Verified the selected animal reached the destination after attaching a lead.',{position=animal.pos})
            end
            n.time.wait(1)
        end
        return finish('PARTIAL','A lead was attached, but the target animal was not verified at the destination.')
    end
    if kind=='ride' then
        if args.off then
            local result=n.use.dismount()
            if result and result.vehicle and result.pos then return finish('OK','Verified native dismount.',result) end
            return finish('PARTIAL','Dismount was not verified.',result)
        end
        local e=closest(n,args.target,6)
        if not e or e.distance>4.5 then return finish('BLOCKED','The requested mount is outside interaction reach.') end
        local result=n.use.entity(e.id)
        for _,change in ipairs(result and result.changes or {}) do
            if change=='now riding '..e.id then return finish('OK','Verified mounted state.',result) end
        end
        return finish('PARTIAL','Interaction was sent. Mounted state needs native confirmation.',result)
    end
end
