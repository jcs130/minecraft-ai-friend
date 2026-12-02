-- Reviewed Minecraft method for the Numen hosted Lua API.
return function(n, args)
    local before={}
    for _,slot in ipairs(n.inv.items()) do before[slot.item]=(before[slot.item] or 0)+slot.count end
    local caught=n.work.fish()
    if not caught or #caught==0 then print('QD_SKILL_BLOCKED no_catch'); return end
    local expected={}
    for _,entry in ipairs(caught) do
        local item,count=entry:match('^([a-z0-9_.-]+:[a-z0-9_./-]+) x(%d+)$')
        if not item then return end
        expected[item]=(expected[item] or 0)+tonumber(count)
    end
    n.time.wait(1)
    for item,count in pairs(expected) do
        if n.inv.count(item)-(before[item] or 0)~=count then return end
    end
    for item,count in pairs(expected) do print('QD_SKILL_FISH '..item..' '..count) end
    return {verified=true,catch=expected}
end
