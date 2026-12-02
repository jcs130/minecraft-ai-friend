-- Reviewed Minecraft method for the Numen hosted Lua API.
return function(n, args)
    local id = "minecraft:golden_apple"
    local before = n.inv.count(id)
    if before == 0 then
      print("QD_GOLDEN_APPLE missing")
      return
    end
    local hunger = n.status.self().hunger
    n.inv.eat(id)
    print("QD_GOLDEN_APPLE "..before.." "..n.inv.count(id).." "..hunger.." "..n.status.self().hunger)
end
