"""An occupied construction lot must stop the permit before even the first marker."""
import os
from keepsake_it import fixture,loaded,yard

def main():
    os.environ.pop("QIDENG_TEST_TIDELINE",None)
    lab,_=fixture(yard.base.options())
    folder=lab.home/"plugins/QidengGuild"
    try:
        with lab.run():
            loaded(lab)
            for x,z in ((-25,143),(-46,91)):
                yard.send(lab,f"forceload add {x} {z}","Marked chunk")
            yard.send(lab,"setblock -25 65 143 minecraft:barrel","Changed the block",30)
            yard.send(lab,"item replace block -25 65 143 container.0 with minecraft:bread 3","Replaced|Set|bread|Bread")
            yard.send(lab,"save-all flush","Saved the game",45)
        permit=folder/"tideline.once"
        permit.write_bytes(b"lab new waters")
        with lab.run():
            yard.send(lab,"qdguild","GUILD ready=false installing=false|GUILD inactive",120)
            line=yard.send(lab,"data get block -25 65 143 Items","has the following",20)
            assert "minecraft:bread" in line and "3" in line
            yard.send(lab,"execute if block -46 63 91 minecraft:air run say KEPT","KEPT")
        output=(lab.home/"logs/latest.log").read_text("utf8")
        assert "retained land at -25,65,143" in output and "TIDELINE ready=true" not in output
        assert permit.read_bytes()==b"lab new waters" and not (folder/"tideline.installed").exists()
        print("PASS occupied fifth phase stopped first pier. Permit, barrel and all three items unchanged",flush=True)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":main()
