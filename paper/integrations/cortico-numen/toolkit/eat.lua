-- Reviewed Minecraft method for the Numen hosted Lua API.
return function(n, args)
    local id=args.item
    local before=n.status.self().hunger
    local count=n.inv.count(id)
    if count==0 then print('QD_NPC_MEAL no_ordinary_food'); return end
    n.inv.eat(id)
    local after=n.status.self().hunger
    local remaining=n.inv.count(id)
    print('QD_NPC_MEAL '..id..' '..count..' '..remaining..' '..before..' '..after)
    return {verified=count-remaining==1 and after>before,item=id,consumed=count-remaining,hunger=after}
end
