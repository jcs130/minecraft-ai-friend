"""Full length replay. Real recipe times, real two-minute layers, one fixed loopback test world."""
from collections import Counter
import re
import time

import yard

# command, expected vanilla potion ID, and the shelf inputs after the base ingredients.
PLANS = (
    ("slow plain", "slowness", "sugar fermented_spider_eye"),
    ("night long", "long_night_vision", "golden_carrot redstone"),
    ("hide plain", "invisibility", "golden_carrot fermented_spider_eye"),
    ("fire long", "long_fire_resistance", "magma_cream redstone"),
    ("leap strong", "strong_leaping", "rabbit_foot glowstone_dust"),
    ("speed strong", "strong_swiftness", "sugar glowstone_dust"),
    ("water long", "long_water_breathing", "pufferfish redstone"),
    ("heal strong", "strong_healing", "glistering_melon_slice glowstone_dust"),
    ("harm strong", "strong_harming", "glistering_melon_slice fermented_spider_eye glowstone_dust"),
    ("poison long", "long_poison", "spider_eye redstone"),
    ("regen strong", "strong_regeneration", "ghast_tear glowstone_dust"),
    ("power long", "long_strength", "blaze_powder redstone"),
    ("weak long", "long_weakness", "fermented_spider_eye redstone"),
    ("fall long", "long_slow_falling", "phantom_membrane redstone"),
    ("turtle strong", "strong_turtle_master", "turtle_helmet glowstone_dust"),
    ("wind plain", "wind_charged", "breeze_rod"),
    ("slime plain", "oozing", "slime_block"),
    ("bug plain", "infested", "stone"),
    ("web plain", "weaving", "cobweb"),
)


def provide(lab, cmd, reagents, vessel):
    # Only this synthetic input shelf is reset between trials. Never edit plugin state or world time.
    bill = Counter(["blaze_powder", *reagents.split()])
    if not cmd.startswith("weak "):
        bill["nether_wart"] = 1
    bill["glass_bottle"] = 3
    if vessel == "splash":
        bill["gunpowder"] = 3
    row = ','.join('{Slot:%db,id:"minecraft:%s",count:%d}' % (i, item, amount)
                   for i, (item, amount) in enumerate(bill.items()))
    yard.send(lab, "data modify block 43 72 10 Items set value [" + row + "]", "Modified block data")


def main():
    lab, udp = yard.setup(yard.base.options())
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid, udp)
            player = yard.base.enter(lab)
            yard.command(player, "go", "驿站抵达 · 百工渡")
            yard.until(lab, yard.active, 20, "active")
            yard.move(lab, player.name, 41, 11)
            yard.command(player, "cleric pause", "小憩中")
            assert yard.stats(lab)["cleric"] == 0
            start = time.monotonic()
            levels = {}
            def monitor():
                player.check()
                d = yard.stats(lab)
                assert yard.active(d) and d["reconciled"] == d["stalled"] == 0, d
                if d["layers"] not in levels:
                    levels[d["layers"]] = time.monotonic() - start
                    print("LAYER", d["layers"], "elapsed", round(levels[d["layers"]], 2), flush=True)
                return d
            for i, (cmd, result, reagents) in enumerate(PLANS):
                vessel = "bottle" if i % 2 == 0 else "splash"
                provide(lab, cmd, reagents, vessel)
                yard.command(player, "cleric " + cmd + " " + vessel, "小憩中")
                yard.command(player, "cleric resume", "已接单")
                end = time.monotonic() + 92
                while time.monotonic() < end:
                    d = monitor()
                    if d["batches"] == i + 1 and d["doses"] == 0:
                        break
                    time.sleep(1)
                else:
                    raise AssertionError((cmd, d))
                yard.command(player, "cleric pause", "小憩中")
                output = yard.send(lab, "data get block 43 72 10 Items", "following block data")
                item = "minecraft:" + ("splash_potion" if vessel == "splash" else "potion")
                assert output.count("Slot:") == 3 and output.count('"' + item + '"') == 3, output
                assert output.count('"minecraft:' + result + '"') == 3, output
                print("PASS", i + 1, cmd, "->", result, vessel, "x3 no inputs left", flush=True)
            limit = start + 1280
            while time.monotonic() < limit:
                d = monitor()
                if d["layers"] == 6:
                    break
                time.sleep(2)
            assert set(levels) == set(range(7)), levels
            # Sampling can be up to a few seconds apart, including command round trips.
            assert min(levels[i] - levels[i - 1] for i in range(2, 7)) >= 118, levels
            assert d["batches"] == 19 and d["plates"] == 12 and d["rounds"] >= 55 and d["ward"] == 1
            print("PASS six real layers", d, flush=True)
            pattern = yard.send(lab, "data get block 43 72 22 patterns", "following block data")
            assert pattern.count("pattern:") == 6, pattern
            yard.move(lab, player.name, 41, 20)
            yard.command(player, "flag renew", "已接单")
            yard.until(lab, lambda data: data["layers"] == 0 and data["flag"] >= 8, 26, "reweave")
            yard.detach(lab, player)
    finally:
        yard.base.assert_clean(lab)
    assert b"/ERROR]" not in (lab.home / "logs/latest.log").read_bytes()
    print("PASS 57 bottled results, 6 layers, renewal, no material bypass", flush=True)


if __name__ == "__main__":
    main()
