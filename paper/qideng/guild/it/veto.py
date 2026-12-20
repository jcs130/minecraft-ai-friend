"""Verify conflict refusal on an empty, disposable Paper copy."""
from keepsake_it import prepare,equip,loaded,yard

def main():
    lab,_=prepare(yard.base.options())
    folder=lab.home/"plugins/QidengGuild"
    try:
        with lab.run():
            loaded(lab)
            yard.send(lab,"forceload add -39 7","Marked chunk")
            yard.send(lab,"setblock -39 73 7 minecraft:barrel","Changed the block")
            yard.send(lab,"item replace block -39 73 7 container.0 with minecraft:bread 3","Replaced|Set|bread|Bread")
            yard.send(lab,"save-all flush","Saved the game",45)
        equip(lab)
        permit=folder/"heritage.once"
        token=permit.read_bytes()
        with lab.run():
            yard.send(lab,"qdguild","GUILD ready=false installing=false|GUILD inactive",45)
            line=yard.send(lab,"data get block -39 73 7 Items","has the following",20)
            assert "minecraft:bread" in line and "3" in line
            yard.send(lab,"execute if block -46 74 9 minecraft:grass_block run say KEPT","KEPT")
        log=(lab.home/"logs/latest.log").read_text("utf8")
        assert "occupied garden site" in log and "HERITAGE ready=true" not in log
        assert not (folder/"heritage.installed").exists() and permit.read_bytes()==token
        print("PASS denied late barrel conflict before first edit, preserved three items and permit",flush=True)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":main()
