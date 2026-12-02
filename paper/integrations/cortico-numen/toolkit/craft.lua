-- Reviewed Minecraft method for the Numen hosted Lua API.
local function empty_grid(window)
    if window.cursor and window.cursor ~= '' then return nil, 'grid_and_cursor_must_be_empty' end
    local cells, outputs = 0, 0
    for _, slot in ipairs(window.slots) do
        if slot.side == 'grid' then cells = cells + 1 end
        if slot.side == 'result' then outputs = outputs + 1 end
        if (slot.side == 'grid' or slot.side == 'result') and (slot.count or 0) > 0 then
            return nil, 'grid_and_cursor_must_be_empty'
        end
    end
    if (cells ~= 4 and cells ~= 9) or outputs ~= 1 then return nil, 'crafting_grid_required' end
    return cells
end

local function reject(reason)
    print('QD_CRAFT_REJECT ' .. reason)
end

local function needs_table(n, recipe)
    for _, option in ipairs(n.inv.craftable()) do
        if option.id == recipe then return option.grid == 3 end
    end
    return false
end

local function reachable_table(n)
    for _, cluster in ipairs(n.scan.blocks('minecraft:crafting_table', {radius = 5})) do
        local block = n.scan.block(cluster.nearest)
        if block and block.name == 'minecraft:crafting_table' and block.in_reach
                and n.scan.sight(cluster.nearest).visible then return cluster.nearest end
    end
end

return function(n, args)
    local window = n.gui.view()
    local cells, problem = empty_grid(window)
    if not cells then return reject(problem) end
    local recipe, requested = args.recipe, args.count
    local opened = false
    if cells == 4 and args.use_nearby_table and window.menu == 'InventoryMenu' and needs_table(n, recipe) then
        local hands = n.status.self().hands
        if not hands then return reject('crafting_table_requires_empty_hands') end
        for _, side in ipairs({'mainhand', 'offhand'}) do
            local item = hands[side] and hands[side].item
            if item and item ~= '' and item ~= 'minecraft:air' then return reject('crafting_table_requires_empty_hands') end
        end
        local target = reachable_table(n)
        if not target then return reject('crafting_table_not_reachable') end
        n.use.block(target)
        if empty_grid(n.gui.view()) ~= 9 then return reject('crafting_table_not_opened') end
        opened = true
    end
    local ok, result = pcall(n.inv.craft, recipe, {count = requested})
    if opened or ok and args.close_after then
        local cleaned = pcall(function()
            local after = n.gui.view()
            if after.menu ~= 'InventoryMenu' and empty_grid(after) == 9 then n.gui.close() end
        end)
        if not cleaned then print('QD_CRAFT_NOTE table_cleanup_unconfirmed') end
    end
    if not ok then error(result, 0) end
    print('QD_CRAFT ' .. recipe .. ' ' .. requested .. ' ' .. result.crafted
      .. ' ' .. result.carrying .. ' ' .. (result.more and '1' or '0'))
    return {crafted=result.crafted,carrying=result.carrying,more=result.more}
end
