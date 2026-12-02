-- Read a native merchant's current offers without placing payment or taking output.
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

local function stack(value)
    if type(value) ~= 'table' or type(value.item) ~= 'string'
        or not value.item:match('^[a-z0-9_.-]+:[a-z0-9_./-]+$') or not whole(value.count, 1) then
        return nil
    end
    return {item = value.item, count = value.count, detail = value.detail}
end

local function read_offers(window)
    local trades = type(window.screen) == 'table' and window.screen.trades
    if type(trades) ~= 'table' or #trades > 16 then return nil end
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

return function(n, args)
    if args.operation ~= 'preview' or type(args.target) ~= 'string' then
        return finish('BLOCKED', 'Choose a villager or wandering trader for an offer preview.')
    end
    local start = n.gui.view()
    if start.menu ~= 'InventoryMenu' or not empty_cursor(start) then
        return finish('BLOCKED', 'Close the current menu and put the cursor item away before reading offers.')
    end
    for _, slot in ipairs(start.slots or {}) do
        if slot.side == 'grid' and slot.item then
            return finish('BLOCKED', 'Clear the current crafting grid before reading offers.')
        end
    end
    local before = n.status.self()
    if not before.hands or before.hands.mainhand or before.hands.offhand then
        return finish('BLOCKED', 'Empty both hands before opening a merchant for an offer preview.')
    end
    local name = args.target:find(':', 1, true) and args.target or 'minecraft:' .. args.target
    local target
    for _, entity in ipairs(n.scan.entities('all', {radius = 3})) do
        if traders[entity.type] and (entity.id == args.target or entity.type == name)
            and type(entity.id) == 'string' and entity.id:match('^[a-z_]+@[0-9a-f]+$')
            and type(entity.distance) == 'number' and entity.distance <= 2.5 then
            local ok, sight = pcall(n.scan.sight, entity.id)
            if ok and sight and sight.visible == true and type(sight.distance) == 'number' and sight.distance <= 2.5 then
                if target then
                    return finish('BLOCKED', 'Multiple merchants are visible. Use the exact observed entity ID.')
                end
                target = entity
            end
        end
    end
    if not target then
        return finish('BLOCKED', 'Choose a visible villager or wandering trader within 2.5 blocks.')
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
    local closed = pcall(n.gui.close)
    local after = n.gui.view()
    if not closed or after.menu ~= 'InventoryMenu' or not empty_cursor(after) then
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
