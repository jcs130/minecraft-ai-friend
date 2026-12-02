-- Reviewed Minecraft method for the Numen hosted Lua API.
return function(n, args)
    local pos, item = args.at, args.material
    local target=n.scan.block(pos)
    if target and target.name==item then print('QD_SKILL_BUILD 0'); return {verified=true,placed=0} end
    local floor={x=pos.x,y=pos.y-1,z=pos.z}
    local support=n.scan.block(floor)
    if not target or not target.is_air or not support or not support.is_solid or not support.in_reach then
        print('QD_SKILL_BLOCKED requires_clear_reachable_cell_over_solid_support'); return
    end
    if n.status.self().pos.y<pos.y then
        print('QD_SKILL_BLOCKED stand_at_or_above_the_target_y'); return
    end
    for _,d in ipairs({{1,0},{-1,0},{0,1},{0,-1}}) do
        local side=n.scan.block({x=floor.x+d[1],y=floor.y,z=floor.z+d[2]})
        if not side or not side.is_solid then
            print('QD_SKILL_BLOCKED requires_flat_support_without_open_side_faces'); return
        end
    end
    local before=n.inv.count(item)
    if before<1 then print('QD_SKILL_BLOCKED missing_build_material'); return end
    n.use.block(floor,{item=item})
    local after=n.scan.block(pos)
    if after and after.name==item and before-n.inv.count(item)==1 then
        print('QD_SKILL_BUILD 1'); return {verified=true,placed=1}
    end
end
