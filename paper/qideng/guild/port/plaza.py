"""Public finishing plan for the *new* common street. No world reads or wall text."""

COPPER="waxed_weathered_cut_copper"
TEAL="waxed_oxidized_cut_copper"
RUST="waxed_cut_copper"
POST="stripped_dark_oak_log"
GLOW="ochre_froglight"
STONE="chiseled_tuff_bricks"
LEAF="flowering_azalea_leaves[persistent=true]"


def hall(h):
    # Keep the door, service signs, windows and all desks. Put a lit compass rose
    # inside the old stepped gable. An open log bracket shades each awning.
    for y,row in enumerate(["...+**^**+...",".....+O+.....","......+......"],79):
        for x,s in enumerate(row,-46):
            if s!=".":
                h.at(x,y,-10,{"+":TEAL,"*":"stripped_dark_oak_log[axis=x]","O":GLOW,"^":"waxed_chiseled_copper"}[s])
    h.at(-40,82,-10,POST)
    h.at(-40,82,-9,"waxed_cut_copper_slab[type=bottom]")
    h.at(-40,81,-9,"waxed_oxidized_chiseled_copper")
    h.at(-40,80,-9,GLOW+"[axis=z]")
    h.at(-40,79,-9,"waxed_chiseled_copper")
    for side in (-1,1):
        for i in range(1,8):
            x=-40+side*i
            facing="west" if side==1 else "east"
            if i==1:
                h.at(x,81,-9,"dark_prismarine_stairs[facing="+facing+"]")
                h.at(x,80,-9,TEAL)
                h.at(x,79,-9,"dark_prismarine_stairs[half=top,facing="+facing+"]")
            if i==2:
                h.at(x,80,-9,"waxed_weathered_cut_copper_slab[type=top]")
            if i in (3,4):
                h.at(x,80,-10,"stripped_spruce_log[axis=y]" if i==4 else COPPER)
            if i>=2:
                h.at(x,79,-9,"dark_oak_log[axis=x]" if i not in (4,7) else "waxed_exposed_chiseled_copper")
        for i in (4,7):
            x=-40+side*i
            h.at(x,78,-9,"stripped_dark_oak_log[axis=z]")
            h.at(x,77,-9,"lantern[hanging=true]" if i==7 else
                 ("cyan" if side<0 else "orange")+"_wall_banner[facing=south]")
        # Small box gardens built onto the existing stone plinth, clear of the south stairs.
        for n in (5,6):
            x=-40+n*side
            h.at(x,75,-9,"waxed_exposed_cut_copper_slab[type=top]")
            h.at(x,76,-9,"potted_flowering_azalea_bush" if n==6 else "potted_cornflower")
    # Cut stone terrace behind the weekly paper. Leave the full five-block walkway to the tower.
    for z in range(-26,-4):
        first=z in (-26,-22,-18,-15,-10,-6)
        h.fill(-56,72,z,-56,75,z,"polished_tuff")
        h.fill(-56,76,z,-56,78,z,"tuff_bricks" if first else "stone_bricks")
        h.at(-56,79,z,TEAL if first else "dark_prismarine_slab")
        if first:
            h.at(-56,76,z,STONE)
            h.at(-56,78,z,RUST)
            h.at(-56,80,z,"lantern")
        elif -15<z<-10:
            h.at(-56,75,z,POST)
            h.at(-56,76,z,"stripped_spruce_log[axis=z]")
            h.at(-56,77,z,"bookshelf")
            h.at(-56,78,z,"dark_oak_planks")
        elif z%2:
            h.at(-56,77,z,"mossy_stone_bricks")
        if not first and z not in (-17,-9,-5):
            h.at(-56,80,z,LEAF if z%3==0 else "azalea_leaves[persistent=true]")
    for z in (-25,-24,-21,-20,-19,-9,-8):
        h.at(-55,75,z,"waxed_exposed_cut_copper")
        h.at(-55,76,z,LEAF if z%2==0 else "azalea_leaves[persistent=true]")
    for z in (-23,-15,-7):
        h.at(-56,77,z,GLOW)
    # Inlaid road. Trace a paired line right up to the stone climb.
    for z in range(-26,-6):
        for x in (-53,-51):
            h.at(x,74,z,"smooth_sandstone" if (z+7)%4 else COPPER)
        if z in (-24,-19,-14,-9):
            h.at(-52,74,z,"waxed_chiseled_copper")
    for x in range(-49,-26):
        if x not in (-46,-40,-34):
            h.at(x,74,-7,"smooth_sandstone" if x%4 else COPPER)


def arch(path):
    # Existing width, direction, rise and landings remain identical.
    for i in range(19):
        z=-27-i
        level=74+min(16,i-int(i>=8))
        for x in (-50,-46):
            path.at(x,level,z,COPPER if i in (0,8,18) else COPPER+"_stairs[facing=north]")
        if i in (0,8,18):
            path.at(-48,level,z,"waxed_chiseled_copper")
        if 2<=i<=17 and i%3==1:
            for x in (-52,-44):
                path.at(x,level,z,LEAF)
    for x in (-51,-45):
        path.at(x,75,-27,STONE)
        path.fill(x,76,-27,x,78,-27,POST)
        path.at(x,79,-27,"waxed_exposed_chiseled_copper")
        path.at(x,80,-27,TEAL)
        path.at(x,81,-27,"lantern")
    for x in range(-50,-45):
        path.at(x,79,-27,"dark_oak_log[axis=x]")
        path.at(x,80,-27,"dark_prismarine_slab")
    for x in (-50,-46):
        path.at(x,78,-27,"lantern[hanging=true]")
    for x in (-52,-44):
        path.at(x,79,-27,"waxed_weathered_cut_copper_slab[type=top]")
    path.at(-48,79,-27,GLOW)


def finish(art):
    areas={z.bounds:z for z in art.zones}
    guild=areas[(-56,63,-31,-24,96,-2)]
    stairs=areas[(-53,65,-45,-42,110,-27)]
    assert guild.label=="guild" and stairs.label=="trial"
    hall(guild)
    arch(stairs)
