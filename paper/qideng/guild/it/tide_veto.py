"""An occupied construction lot must stop the permit before even the first marker."""
import os,sys,time,gzip
from keepsake_it import fixture,loaded,yard

def main():
    wet="--waterlogged" in sys.argv
    if wet:sys.argv.remove("--waterlogged")
    os.environ.pop("QIDENG_TEST_TIDELINE",None)
    lab,_=fixture(yard.base.options())
    folder=lab.home/"plugins/QidengGuild"
    try:
        with lab.run():
            loaded(lab)
            for x,z in ((-25,143),(-46,91)):
                yard.send(lab,f"forceload add {x} {z}","Marked chunk")
            for x,z in ((-25,143),(-46,91)):
                deadline=time.monotonic()+45
                while time.monotonic()<deadline:
                    if "Test passed" in yard.send(lab,f"execute if loaded {x} 62 {z}","Test passed|Test failed"):break
                    time.sleep(.25)
                else:raise AssertionError(("unavailable lot",x,z))
            yard.send(lab,"setblock -25 65 143 minecraft:barrel","Changed the block",30)
            yard.send(lab,"item replace block -25 65 143 container.0 with minecraft:bread 3","Replaced|Set|bread|Bread")
            if wet:
                yard.send(lab,"setblock -46 62 91 minecraft:oak_slab[type=bottom,waterlogged=true]","Changed the block")
            # Region POI generation can still be in flight on a previously unvisited sea chunk.
            time.sleep(2)
            yard.send(lab,"save-all flush","Saved the game",45)
        permit=folder/"tideline.once"
        permit.write_bytes(b"lab new waters")
        if wet:
            with lab.run():
                yard.send(lab,"qdguild","GUILD ready=false installing=false|GUILD inactive",120)
                yard.send(lab,"execute if block -46 62 91 minecraft:oak_slab[waterlogged=true]")
                yard.send(lab,"execute if block -46 63 91 minecraft:air")
                assert permit.read_bytes()==b"lab new waters" and not (folder/"tideline.installed").exists()
                # Remove only our synthetic obstruction and then check the independent barrel veto.
                yard.send(lab,"setblock -46 62 91 minecraft:water","Changed the block")
                yard.send(lab,"save-all flush","Saved the game",45)
            output=(lab.home/"logs/latest.log").read_text("utf8")
            assert "occupied water at -46,91" in output and "TIDELINE ready=true" not in output
            print("PASS waterlogged slab blocked the pier, untouched material and unspent permit",flush=True)
        with lab.run():
            yard.send(lab,"qdguild","GUILD ready=false installing=false|GUILD inactive",120)
            line=yard.send(lab,"data get block -25 65 143 Items","has the following",20)
            assert "minecraft:bread" in line and "3" in line
            yard.send(lab,"execute if block -46 63 91 minecraft:air run say KEPT","KEPT")
        output=(lab.home/"logs/latest.log").read_text("utf8")
        assert "retained land at -25,65,143" in output and "TIDELINE ready=true" not in output
        assert permit.read_bytes()==b"lab new waters" and not (folder/"tideline.installed").exists()
        errors=[]
        for path in (lab.home/"logs").glob("*.log*"):
            with (gzip.open if path.suffix==".gz" else open)(path,"rt",encoding="utf8") as log:
                errors.extend(row for row in log if "/ERROR]" in row)
        assert len(errors)==1+int(wet) and all("[QidengGuild] GUILD inactive; inspect before retrying" in row
                                              for row in errors),errors[:3]
        print("PASS occupied fifth phase stopped first pier. Permit, barrel and all three items unchanged",flush=True)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":main()
