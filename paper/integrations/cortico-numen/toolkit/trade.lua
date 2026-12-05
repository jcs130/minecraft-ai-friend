-- Read or execute bounded native merchant trades without leaving menus or cursor items behind.
local traders = { ['minecraft:villager'] = true, ['minecraft:wandering_trader'] = true }

local function finish(status, message, data)
    print('QD_TOOLKIT_' .. status .. ' ' .. message)
    return data
end

local function empty_cursor(window)
    return window.cursor == nil or window.cursor == ''
end

local function whole(value, min)
    return type(value) == 'number' and value >= min and value < 2147483648 and value % 1 == 0
end

local function clean_name(value)
    if type(value) ~= 'string' then return nil end
    return (value:gsub('§.', ''))
end

local function stack(value)
    if type(value) ~= 'table' or type(value.item) ~= 'string'
        or not value.item:match('^[a-z0-9_.-]+:[a-z0-9_./-]+$') or not whole(value.count, 1) then
        return nil
    end
    return {item = value.item, count = value.count, detail = value.detail}
end

local function slot_at(window, index)
    for _, s in ipairs(window.slots or {}) do
        if s.index == index then return s end
    end
end

local function find_dest_slot(window, output_item, output_count)
    local stackable
    for _, s in ipairs(window.slots or {}) do
        if s.side == 'you' then
            if s.item == nil or s.item == '' then
                return s.index
            end
            if not stackable and s.item == output_item and not s.detail
                and whole(s.count, 1) and (output_count > 1 or s.count > 1) and s.count + output_count <= 64 then
                stackable = s.index
            end
        end
    end
    return stackable
end

local function read_offers(window)
    local trades = type(window.screen) == 'table' and window.screen.trades
    if type(trades) ~= 'table' or #trades > 32 then return nil end
    local offers = {}
    for index, trade in ipairs(trades) do
        if type(trade) ~= 'table' or trade.n ~= index or not whole(trade.used, 0) or not whole(trade.max, 1)
            or type(trade.locked) ~= 'boolean' or type(trade.pay) ~= 'table'
            or #trade.pay < 1 or #trade.pay > 2 then return nil end
        local output = stack(trade.get)
        if not output then return nil end
        local costs = {}
        for _, cost in ipairs(trade.pay) do
            local copy = stack(cost)
            if not copy then return nil end
            costs[#costs + 1] = copy
        end
        offers[index] = {index = index, used = trade.used, max = trade.max, locked = trade.locked,
                         output = output, costs = costs}
    end
    return offers
end

local function merchant_window(window)
    return type(window) == 'table'
        and (window.menu == 'MerchantMenu' or window.menu == 'ContainerMerchant')
end

local function match_target(entity, requested)
    if requested == nil or requested == '' then return true end
    local normalized = requested:find(':', 1, true) and requested or 'minecraft:' .. requested
    if entity.id == requested or entity.type == normalized or entity.type == requested then
        return true
    end
    local name = clean_name(entity.name)
    return name ~= nil and name:lower() == requested:lower()
end

local function find_merchant(n, requested)
    local candidates = {}
    for _, entity in ipairs(n.scan.entities('all', {radius = 4})) do
        if traders[entity.type]
            and type(entity.id) == 'string' and entity.id:match('^[a-z_]+@[0-9a-f]+$')
            and type(entity.distance) == 'number' and entity.distance <= 3.5
            and match_target(entity, requested) then
            local ok, sight = pcall(n.scan.sight, entity.id)
            if ok and sight and sight.visible == true and type(sight.distance) == 'number' and sight.distance <= 3.5 then
                candidates[#candidates + 1] = entity
            end
        end
    end
    if #candidates == 0 then
        return nil, 'Choose a visible villager or wandering trader within 3.5 blocks.'
    end
    if #candidates > 1 then
        local labels = {}
        for _, e in ipairs(candidates) do
            labels[#labels + 1] = (clean_name(e.name) or e.type) .. '(' .. e.id .. ')'
        end
        return nil, 'Multiple merchants are visible (' .. table.concat(labels, ', ') .. '). Pass target using exact entity ID or name.'
    end
    return candidates[1], nil
end

return function(n, args)
    local op = args.operation
    if (op ~= 'preview' and op ~= 'buy') or (args.target ~= nil and type(args.target) ~= 'string') then
        return finish('BLOCKED', 'Specify operation "preview" or "buy" for a nearby villager or wandering trader.')
    end
    if op == 'buy' then
        if not whole(args.offer, 1) or args.offer > 32 then
            return finish('BLOCKED', 'Provide a 1-based offer number (1..32) from trade preview.')
        end
        local cnt = args.count == nil and 1 or args.count
        if not whole(cnt, 1) or cnt > 4 then
            return finish('BLOCKED', 'Provide trade count 1..4.')
        end
    end

    local start = n.gui.view()
    if start.menu ~= 'InventoryMenu' or not empty_cursor(start) then
        return finish('BLOCKED', 'Close the current menu and put the cursor item away before trading.')
    end
    for _, slot in ipairs(start.slots or {}) do
        if slot.side == 'grid' and slot.item then
            return finish('BLOCKED', 'Clear the current crafting grid before trading.')
        end
    end
    local clear_errs = {}
    local before = n.status.self()
    if before.hands then
        if before.hands.offhand then
            local ok, err = pcall(n.gear.remove, {slot = 'offhand'})
            if not ok and err ~= nil then clear_errs[#clear_errs + 1] = 'offhand:' .. tostring(err) end
        end
        before = n.status.self()
        if before.hands and before.hands.mainhand then
            local ok, err = pcall(n.gear.remove, {slot = 'mainhand'})
            if not ok and err ~= nil then clear_errs[#clear_errs + 1] = 'mainhand:' .. tostring(err) end
        end
    end
    before = n.status.self()
    if not before.hands or before.hands.mainhand or before.hands.offhand then
        local detail = #clear_errs > 0 and (' [' .. table.concat(clear_errs, '; ') .. ']') or ''
        return finish('BLOCKED', 'Could not clear both hands before opening a merchant (free one backpack slot first).' .. detail)
    end

    local target, reason = find_merchant(n, args.target)
    if not target then
        return finish('BLOCKED', reason)
    end

    local clicked, opened = pcall(n.use.entity, target.id)
    local current = n.gui.view()
    if current.menu == 'InventoryMenu' and empty_cursor(current) then
        return finish('BLOCKED', 'The selected trader did not open a trade menu.')
    end
    if not clicked or not merchant_window(opened) or not merchant_window(current)
        or current.menu ~= opened.menu or not empty_cursor(current) then
        return finish('PARTIAL', 'The current menu cannot be tied to the selected merchant. Inspect it before continuing.')
    end

    local offers = read_offers(current)
    local function close_cleanly()
        local closed = pcall(n.gui.close)
        local after = n.gui.view()
        return closed and after.menu == 'InventoryMenu' and empty_cursor(after)
    end

    if op == 'preview' then
        local restored = close_cleanly()
        if not restored then
            return finish('PARTIAL', 'The merchant menu was not restored to its initial state. Inspect it before continuing.')
        end
        if not offers then
            return finish('BLOCKED', 'The merchant menu did not expose a valid native offer list.')
        end
        print('QD_TRADE_PREVIEW ' .. target.id .. ' ' .. #offers)
        for _, offer in ipairs(offers) do
            local fields = {string.format('%d %d %d %d %s %d', offer.index, offer.used, offer.max,
                                          offer.locked and 1 or 0, offer.output.item, offer.output.count)}
            for _, cost in ipairs(offer.costs) do
                fields[#fields + 1] = string.format('%s %d', cost.item, cost.count)
            end
            print('QD_TRADE_OFFER ' .. table.concat(fields, ' '))
        end
        return finish('OK', 'Read ' .. #offers .. ' native offer(s) from ' .. target.id
            .. ' and closed the merchant menu. No purchase was made.',
            {entity = target.id, entityType = target.type, offers = offers})
    end

    if not offers then
        close_cleanly()
        return finish('BLOCKED', 'The merchant menu did not expose a valid native offer list.')
    end
    local offer = offers[args.offer]
    if not offer then
        close_cleanly()
        return finish('BLOCKED', 'Offer ' .. tostring(args.offer) .. ' does not exist; merchant has ' .. #offers .. ' offer(s).')
    end
    if offer.locked or offer.used >= offer.max then
        close_cleanly()
        return finish('BLOCKED', 'Offer ' .. tostring(args.offer) .. ' is out of stock or locked.')
    end

    local function has_costs()
        for _, cost in ipairs(offer.costs) do
            if n.inv.count(cost.item) < cost.count then
                return false, cost.item, cost.count, n.inv.count(cost.item)
            end
        end
        return true
    end

    local can_afford, miss_item, need_cnt, have_cnt = has_costs()
    if not can_afford then
        close_cleanly()
        return finish('BLOCKED', string.format('Need %s x%d (carrying %d) for offer %d.', miss_item, need_cnt, have_cnt, args.offer))
    end

    local wanted = args.count == nil and 1 or args.count
    local before_out = n.inv.count(offer.output.item)
    local done = 0
    local stop_reason
    local ok_exec, exec_err = pcall(function()
        for i = 1, wanted do
            local afford = has_costs()
            if not afford then
                stop_reason = 'insufficient_cost_items'
                break
            end
            local view = n.gui.view()
            if not empty_cursor(view) then
                stop_reason = 'cursor_occupied'
                break
            end
            local dest = find_dest_slot(view, offer.output.item, offer.output.count)
            if not dest then
                stop_reason = 'inventory_full'
                break
            end
            local ok_choose, choose_err = pcall(n.gui.choose, args.offer)
            if not ok_choose then
                stop_reason = tostring(choose_err)
                break
            end
            local after_choose = n.gui.view()
            local result_slot = slot_at(after_choose, 2)
            if not result_slot or not result_slot.item then
                stop_reason = 'trade_output_slot_empty'
                break
            end
            local count_pre = n.inv.count(offer.output.item)
            local ok_move, move_err = pcall(n.gui.move, 2, dest)
            if not ok_move then
                stop_reason = tostring(move_err)
                break
            end
            if n.inv.count(offer.output.item) <= count_pre then
                stop_reason = 'inventory_gain_unconfirmed'
                break
            end
            done = done + 1
        end
    end)

    local restored = close_cleanly()
    local gained = n.inv.count(offer.output.item) - before_out
    if not ok_exec then
        return finish('PARTIAL', 'Trade execution error: ' .. tostring(exec_err) .. '. Inspect inventory before retrying.')
    end
    if not restored then
        return finish('PARTIAL', 'Trade ran (' .. done .. ' completed, gained ' .. gained .. ') but merchant menu cleanup could not be verified.')
    end
    if done == 0 or gained <= 0 then
        return finish('BLOCKED', 'Trade did not complete (' .. (stop_reason or 'rejected') .. '). Inspect offer and inventory.')
    end
    print(string.format('QD_TRADE_DONE %s %d %d %s %d', target.id, args.offer, done, offer.output.item, gained))
    return finish('OK', string.format('Completed %d trade(s) on offer %d (%s x%d gained).', done, args.offer, offer.output.item, gained),
        {entity = target.id, offer = args.offer, trades = done, output = offer.output.item, gained = gained})
end
