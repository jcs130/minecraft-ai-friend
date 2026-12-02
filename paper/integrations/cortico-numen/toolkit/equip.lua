-- Reviewed Minecraft method for the Numen hosted Lua API.
return function(n, args)
    n.gear.hold(args.item,{hand=args.hand})
    local side=args.hand=='main' and 'mainhand' or 'offhand'
    local slot=n.status.self().hands[side]
    local item=slot and slot.item or 'minecraft:air'
    print('QD_SKILL_HAND '..args.hand..' '..item)
    return {verified=item==args.item,item=item,hand=args.hand}
end
