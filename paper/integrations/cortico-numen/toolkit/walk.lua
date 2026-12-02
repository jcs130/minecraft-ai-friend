-- Reviewed Minecraft method for the Numen hosted Lua API.
return function(n, args)
    local before=n.status.self()
    if args.dimension and args.dimension~=before.dimension then return {verified=false,reason='dimension_mismatch'} end
    local target=args.at
    local here=before.pos
    if math.max(math.abs(here.x-target.x),math.abs(here.z-target.z))>64 or math.abs(here.y-target.y)>24 then
        return {verified=false,reason='walk_waypoint_required'}
    end
    n.move.walk(target)
    local after=n.status.self()
    local at=after.pos
    local reached=after.dimension==before.dimension and
        math.max(math.abs(at.x-target.x),math.abs(at.y-target.y),math.abs(at.z-target.z))<=1.5
    return {verified=reached,position=at,dimension=after.dimension}
end
