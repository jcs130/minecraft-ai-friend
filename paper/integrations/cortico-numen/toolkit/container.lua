-- Inspect only this body's current native menu. Closing never clicks, moves, or drops items.
local merchant = {ContainerMerchant=true, MerchantMenu=true}
local crafting = {ContainerWorkbench=true, CraftingMenu=true}
local chest = {ContainerChest=true, ChestMenu=true, CraftContainer=true}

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
    -- Older native proxies raise no_function on property lookup.
    local found, guarded = pcall(function() return n.gui.close_if_safe end)
    local available = found and type(guarded) == 'function'
    if args.operation == 'status' or not available then
        local current = inspect(n.gui.view())
        if not available and current.safe then
            current.safe = false
            current.reason = 'safe_close_unavailable'
        end
        if args.operation == 'status' then return emit('status', 'observed', current) end
        return emit('close', 'refused', current, 'safe_close_unavailable')
    end
    if args.operation ~= 'close' then return end
    -- One native server-thread invocation owns the check, close and readback.
    local ok, answer = pcall(guarded, args.expectedMenu)
    if ok and type(answer) == 'table' and type(answer.menu) == 'string' and #answer.menu <= 80
            and answer.menu:match('^[A-Za-z][A-Za-z0-9_$]*$') and type(answer.outcome) == 'string'
            and answer.outcome:match('^[a-z_]+$') and type(answer.reason) == 'string'
            and answer.reason:match('^[a-z_]+$') and type(answer.open) == 'boolean'
            and type(answer.cursor_occupied) == 'boolean' and type(answer.temporary_slots_occupied) == 'boolean'
            and type(answer.can_close) == 'boolean' then
        local current = {menu=answer.menu, open=answer.open, cursor=answer.cursor_occupied,
            temporary=answer.temporary_slots_occupied, safe=answer.can_close}
        return emit('close', answer.outcome, current, answer.reason)
    end
    return emit('close', 'unconfirmed', {menu='UnknownMenu'}, 'close_unconfirmed')
end
