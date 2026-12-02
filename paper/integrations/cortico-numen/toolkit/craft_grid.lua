-- Assemble a recipe in the available real crafting grid.
local function finish(status,message,data)
    print('QD_TOOLKIT_'..status..' '..message)
    return data
end

local function crafting(n)
    local w=n.gui.view()
    local grid,output,pack={},nil,{}
    for _,s in ipairs(w.slots) do
        if s.side=='grid' then grid[#grid+1]=s
        elseif s.side=='result' then output=s
        elseif s.side=='you' then pack[#pack+1]=s end
    end
    return w,grid,output,pack
end

return function(n, args)
    local old,grid,output=crafting(n)
    local width=#grid==4 and 2 or #grid==9 and 3 or 0
    if width==0 or not output or (old.cursor and old.cursor~='') then
        return finish('BLOCKED','Open an empty inventory or crafting table before placing a recipe grid.')
    end
    if output.item then return finish('BLOCKED','The existing recipe output slot is occupied.') end
    for _,s in ipairs(grid) do if s.item then return finish('BLOCKED','The existing recipe grid is occupied.') end end
    local ingredients={}
    for y,row in ipairs(args.grid) do
        if y>width or #row>width then return finish('BLOCKED','The recipe requires a 3 by 3 grid.') end
        for _,item in ipairs(row) do if item then ingredients[item]=(ingredients[item] or 0)+1 end end
    end
    local function clean()
        local current,cells=crafting(n)
        if current.menu~=old.menu or (current.cursor and current.cursor~='') then return end
        for _,s in ipairs(cells) do if s.item then n.gui.quick(s.index) end end
        local after,checked=crafting(n)
        if after.menu~='InventoryMenu' and (not after.cursor or after.cursor=='') then
            for _,s in ipairs(checked) do if s.item then return end end
            n.gui.close()
        end
    end
    local function assemble()
        local made,id=0,nil
        for _=1,16 do
            if made>=args.count then break end
            for item,count in pairs(ingredients) do
                if n.inv.count(item)<count then return made,id,'The remaining ingredients are missing.' end
            end
            for y,row in ipairs(args.grid) do
                for x,item in ipairs(row) do
                    if item then
                        local _,_,_,pack=crafting(n)
                        local from
                        for _,s in ipairs(pack) do if s.item==item then from=s;break end end
                        if not from then return made,id,'An input could not be found in the open menu.' end
                        n.gui.move(from.index,grid[(y-1)*width+x].index,{count=1})
                    end
                end
            end
            local _,_,produced=crafting(n)
            if not produced or not produced.item or id and id~=produced.item then
                return made,id,'The displayed recipe output could not be verified.'
            end
            id=produced.item
            local before=n.inv.count(id)
            n.gui.quick(produced.index)
            local made_now=n.inv.count(id)-before
            if made_now~=produced.count then return made,id,'Output amount differed from one recipe batch.' end
            made=made+made_now
        end
        return made,id
    end
    local ok,made,id,why=pcall(assemble)
    clean()
    if not ok then error(made,0) end
    if made>=args.count then return finish('OK','Verified '..made..' crafted '..id..'.',{crafted=made,item=id}) end
    return finish('PARTIAL',why or 'The bounded craft batch finished before reaching the requested quantity.',{crafted=made,item=id})
end
