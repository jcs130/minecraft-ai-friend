-- Inspect only this body's current native menu. Closing never clicks, moves, or drops items.
local merchant = {ContainerMerchant=true, MerchantMenu=true}
local crafting = {ContainerWorkbench=true, CraftingMenu=true}
local chest = {ContainerChest=true, ChestMenu=true}

local function inspect(window)
    local state = {menu='UnknownMenu', open=false, cursor=false, temporary=false, safe=false, reason='menu_unavailable'}
    if type(window) ~= 'table' or type(window.menu) ~= 'string' or #window.menu > 80
            or not window.menu:match('^[A-Za-z][A-Za-z0-9_$]*$') then return state end
    state.menu = window.menu
    state.open = state.menu ~= 'InventoryMenu'
    if type(window.slots) ~= 'table' or (window.cursor ~= nil and type(window.cursor) ~= 'string') then return state end
    state.cursor = window.cursor ~= nil and window.cursor ~= ''
    local grid, result, storage = 0, 0, 0
    for _, slot in ipairs(window.slots) do
        if type(slot) ~= 'table' or (slot.item ~= nil and type(slot.item) ~= 'string')
                or (slot.count ~= nil and (type(slot.count) ~= 'number' or slot.count < 0)) then return state end
        local side = slot.side
        if side == 'grid' then grid = grid + 1
        elseif side == 'result' then result = result + 1
        elseif side == 'container' then storage = storage + 1
        elseif side ~= 'you' then return state end
        local occupied = (slot.count or 0) > 0 or (slot.item and slot.item ~= '' and slot.item ~= 'minecraft:air')
        if occupied and side ~= 'you' and (not chest[state.menu] or side ~= 'container' or slot.output) then
            state.temporary = true
        end
    end
    local known = state.menu == 'InventoryMenu' and grid == 4 and result == 1 and storage == 0
        or crafting[state.menu] and grid == 9 and result == 1 and storage == 0
        or merchant[state.menu] and grid == 0 and (storage == 3 and result == 0 or storage == 2 and result == 1)
        or chest[state.menu] and grid == 0 and result == 0 and storage >= 9 and storage <= 54 and storage % 9 == 0
    if not known then state.reason = 'unsupported_menu'
    elseif state.cursor then state.reason = 'cursor_occupied'
    elseif state.temporary then state.reason = 'temporary_slots_occupied'
    elseif not state.open then state.reason = 'already_closed'
    else state.safe = true; state.reason = 'ready_to_close' end
    return state
end

local function emit(operation, outcome, state, reason)
    print('QD_CONTAINER ' .. operation .. ' ' .. outcome .. ' ' .. state.menu
        .. ' ' .. (state.open and '1' or '0') .. ' ' .. (state.cursor and '1' or '0')
        .. ' ' .. (state.temporary and '1' or '0') .. ' ' .. (state.safe and '1' or '0')
        .. ' ' .. (reason or state.reason))
end

return function(n, args)
    local before = inspect(n.gui.view())
    if args.operation == 'status' then return emit(args.operation, 'observed', before) end
    if args.operation ~= 'close' then return end
    if before.menu ~= args.expectedMenu then return emit('close', 'refused', before, 'menu_changed') end
    if before.reason == 'already_closed' then return emit('close', 'unchanged', before) end
    if not before.safe then return emit('close', 'refused', before) end
    local ok, closed = pcall(n.gui.close)
    local after = inspect(n.gui.view())
    if ok and closed == true and after.reason == 'already_closed' then return emit('close', 'closed', after, 'closed') end
    return emit('close', 'unconfirmed', after, 'close_unconfirmed')
end
