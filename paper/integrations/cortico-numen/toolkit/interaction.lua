-- Known native block, item and entity interactions.
local function finish(status,message,data)
    print('QD_TOOLKIT_'..status..' '..message)
    return data
end

local function text(component)
    if type(component)=='string' then return component end
    if type(component)=='table' then return component.text or component.value end
end

return function(n, args)
    local result,changed
    if args.at then
        local old=n.scan.block(args.at)
        if not old or not old.in_reach then return finish('BLOCKED','The requested block is not reachable.') end
        if args.lines then
            if not old.name:match('_sign$') then return finish('BLOCKED','The requested block is not a sign.') end
            result=n.use.sign(args.at,args.lines,{back=args.back==true})
            if result and result.lines and #result.lines>=#args.lines then
                for i,line in ipairs(args.lines) do
                    if text(result.lines[i])~=line then return finish('PARTIAL','The sign output differs from the requested message.') end
                end
                return finish('OK','Verified the text written on the selected side of the sign.',result)
            end
            return finish('PARTIAL','Sign output could not be verified.')
        end
        local before=args.item and n.inv.count(args.item)
        for i=1,args.times do
            result=args.item and n.use.block(args.at,{item=args.item}) or n.use.block(args.at)
        end
        local new=n.scan.block(args.at)
        if new and old.name~=new.name then changed=true end
        for k,v in pairs(old.properties or {}) do
            if new and new.properties and new.properties[k]~=v then changed=true end
        end
        if result and result.menu and result.menu~='InventoryMenu'
            or changed or before and n.inv.count(args.item)~=before
            or result and result.changes and #result.changes>0 then
            return finish('OK','Observed a native effect from block use.',result)
        end
    elseif args.target then
        local wanted=args.target:find(':',1,true) and args.target or 'minecraft:'..args.target
        local target
        for _,e in ipairs(n.scan.entities('all',{radius=5})) do
            local clean=type(e.name)=='string' and e.name:gsub('§.','') or nil
            if e.id==args.target or e.type==wanted or e.type==args.target
                or (clean and clean:lower()==args.target:lower()) then
                target=e
                break
            end
        end
        if not target then return finish('BLOCKED','No matching entity in interaction range.') end
        local before=args.item and n.inv.count(args.item)
        for i=1,args.times do
            result=args.item and n.use.entity(target.id,{item=args.item}) or n.use.entity(target.id)
        end
        if result and result.menu and result.menu~='InventoryMenu'
            or before and n.inv.count(args.item)~=before
            or result and result.changes and #result.changes>0 then
            return finish('OK','Observed a native effect from entity use.',result)
        end
    else
        local before=n.inv.count(args.item)
        for i=1,args.times do result=n.use.item({item=args.item}) end
        if n.inv.count(args.item)~=before or result and result.changes and #result.changes>0 then
            return finish('OK','Observed a native effect from item use.',result)
        end
    end
    return finish('PARTIAL','Native interaction finished without a verified effect. Inspect the original state before trying again.',result)
end
