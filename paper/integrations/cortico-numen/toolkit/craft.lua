-- Reviewed Minecraft method for the Numen hosted Lua API.
return function(n, args)
    local w = n.gui.view()
    if w.cursor and w.cursor ~= '' then
      print('QD_CRAFT_REJECT grid_and_cursor_must_be_empty'); return
    end
    local cells, outputs = 0, 0
    for _, slot in ipairs(w.slots) do
      if slot.side == 'grid' then cells = cells + 1 end
      if slot.side == 'result' then outputs = outputs + 1 end
      if (slot.side == 'grid' or slot.side == 'result') and (slot.count or 0) > 0 then
        print('QD_CRAFT_REJECT grid_and_cursor_must_be_empty'); return
      end
    end
    if (cells ~= 4 and cells ~= 9) or outputs ~= 1 then
      print('QD_CRAFT_REJECT crafting_grid_required'); return
    end
    local recipe, requested = args.recipe, args.count
    local result = n.inv.craft(recipe, {count = requested})
    print('QD_CRAFT ' .. recipe .. ' ' .. requested .. ' ' .. result.crafted
      .. ' ' .. result.carrying .. ' ' .. (result.more and '1' or '0'))
    if args.close_after then
      local done=n.gui.view()
      if (not done.cursor or done.cursor=='') and done.menu~='InventoryMenu' then
        local empty=true
        for _,slot in ipairs(done.slots) do
          if (slot.side=='grid' or slot.side=='result') and (slot.count or 0)>0 then empty=false end
        end
        if empty then n.gui.close() end
      end
    end
    return {crafted=result.crafted,carrying=result.carrying,more=result.more}
end
