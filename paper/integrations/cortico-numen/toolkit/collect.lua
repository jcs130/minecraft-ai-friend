-- Reviewed Minecraft method for the Numen hosted Lua API.
return function(n, args)
    local block, count = args.block, args.count
    if type(count)~='number' or count%1~=0 or count<1 or count>4 then
        return {verified=false,reason='invalid_collect_count'}
    end
    local max_age={['minecraft:wheat']=7,['minecraft:carrots']=7,['minecraft:potatoes']=7,
        ['minecraft:beetroots']=3,['minecraft:nether_wart']=3,['minecraft:cocoa']=2,['minecraft:sweet_berry_bush']=3}
    if args.mature and not max_age[block] then print('QD_SKILL_BLOCKED maturity_unknown_for_block'); return end
    local cells={}
    for _,group in ipairs(n.scan.blocks(block,{radius=8})) do
        for _,found in ipairs(group.blocks) do
            if #cells<count then
                local cell=n.scan.block(found.pos)
                if cell and cell.name==block and cell.in_reach and not cell.unbreakable and cell.hardness>=0
                    and (not args.mature or tonumber((cell.properties or {}).age)==max_age[block]) then
                    cells[#cells+1]=found
                end
            end
        end
    end
    if #cells<count then print('QD_SKILL_BLOCKED not_enough_reachable_blocks'); return end
    local before={}
    for _,slot in ipairs(n.inv.items()) do before[slot.item]=(before[slot.item] or 0)+slot.count end
    local dug=n.work.dig(cells,{count=count})
    local expected={}
    for _,drop in ipairs(dug.drops) do expected[drop.item]=(expected[drop.item] or 0)+drop.count end
    if #dug.drops>0 then pcall(function() n.work.collect({items=dug.drops,radius=8}) end) end
    n.time.wait(1)
    local kinds=0; for _ in pairs(expected) do kinds=kinds+1 end
    print('QD_SKILL_COLLECT '..dug.dug..' '..kinds)
    local verified_kinds=0
    for id,wanted in pairs(expected) do
        if n.inv.count(id)-(before[id] or 0)==wanted then
            verified_kinds=verified_kinds+1
            print('QD_SKILL_COLLECT_ITEM '..id..' '..wanted)
        end
    end
    return {verified=dug.dug==count and kinds>0 and verified_kinds==kinds,mined=dug.dug,expectedDrops=expected}
end
