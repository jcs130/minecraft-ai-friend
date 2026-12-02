-- Reviewed Minecraft method for the Numen hosted Lua API.
return function(n, args)
    local at = args.at
    local block=n.scan.block(at)
    if not block or not block.in_reach then print('QD_SKILL_USE_BLOCKED approach_block'); return end
    local doors={oak=true,spruce=true,birch=true,jungle=true,acacia=true,dark_oak=true,
                  mangrove=true,cherry=true,bamboo=true,crimson=true,warped=true,pale_oak=true}
    local wood=block.name:match('^minecraft:([a-z_]+)_door$')
    if block.name ~= 'minecraft:crafting_table' and not (wood and doors[wood]) then
        local previous=n.gui.view()
        if previous.menu~='InventoryMenu' or (previous.cursor and previous.cursor~='') then
            print('QD_SKILL_USE_BLOCKED close_current_container_first'); return
        end
        local effect=n.use.block(at)
        if effect and ((effect.menu and effect.menu~='InventoryMenu') or effect.changes and #effect.changes>0) then
            print('QD_SKILL_USE native_interaction'); return {verified=true,kind='native_interaction'}
        end
        print('QD_SKILL_USE_BLOCKED native_block_use_had_no_verified_effect'); return
    end
    if block.name == 'minecraft:crafting_table' then
        local previous = n.gui.view()
        if previous.menu ~= 'InventoryMenu' or (previous.cursor and previous.cursor ~= '') then
            print('QD_SKILL_USE_BLOCKED close_current_container_first'); return
        end
        n.use.block(at)
        local grid = n.gui.view()
        local count=0
        for _,slot in ipairs(grid.slots) do if slot.side == 'grid' then count=count+1 end end
        if count==9 then print('QD_SKILL_USE crafting_table opened'); return {verified=true,menu='crafting_table'} end
    else
        local open=block.properties.open
        n.use.block(at)
        local after=n.scan.block(at)
        if after and after.name==block.name and after.properties.open~=open then
            local is_open=after.properties.open=='true'
            print('QD_SKILL_USE door '..(is_open and 'open' or 'closed'))
            return {verified=true,open=is_open}
        end
    end
end
