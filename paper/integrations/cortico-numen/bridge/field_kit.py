"""Read-only projections of a body's carried kit and personal stash.
Nothing here chooses a target, opens a GUI, withdraws, equips, buys or sells.
"""
from __future__ import annotations

import json
import re

_MELEE = re.compile(r"minecraft:(?:(?:wooden|stone|iron|golden|diamond|netherite)_(?:sword|axe)|trident|mace)")
_RANGE = {"minecraft:bow", "minecraft:crossbow"}
_AMMO = {"minecraft:arrow", "minecraft:tipped_arrow", "minecraft:spectral_arrow"}
_ITEM = re.compile(r"minecraft:[a-z0-9_]{1,64}")
_ROW = re.compile(r"MC_STASH slot=([1-9]\d{0,2}) id=(minecraft:[a-z0-9_]{1,64}) count=([1-9]\d?)"
                  r" name=\S* enchants=\S+(?: tier=\S+)?")
_SUM = re.compile(r"MC_STASH_SUMMARY occupied=(\d{1,2})/54 page=(10|[1-9]) pages=10 capacity=540")
_STASH = "/mycli arena stash "
_SUMMARY = _STASH + "summary --json"
_TAKE = "取出用 /mycli arena stash take <刚核实的数字槽位> <数量>。先核实槽位，取后查 moved 和背包。"


def _group(item):
    if _MELEE.fullmatch(item):
        return "melee"
    if item in _RANGE:
        return "ranged"
    if item in _AMMO:
        return "arrows"
    if item.endswith(("_helmet", "_chestplate", "_leggings", "_boots")) or item == "minecraft:shield":
        return "armor"
    return None


def carried(data):
    inventory = data.get("inventory")
    if not isinstance(inventory, list) or len(inventory) > 128:
        return None
    seen = {"melee": [], "ranged": [], "arrows": []}
    for row in inventory:
        if not isinstance(row, dict) or not isinstance(item := row.get("itemId"), str):
            return None
        if type(count := row.get("count")) is not int or not 1 <= count <= 99:
            return None
        if (kind := _group(item)) in seen:
            seen[kind].append((item, count))
    info = {"scope": "carried_vanilla_candidates", "melee": sorted({i for i, _ in seen["melee"]}),
            "ranged": sorted({i for i, _ in seen["ranged"]}), "arrows": sum(q for _, q in seen["arrows"])}
    if not info["melee"] and not (info["ranged"] and info["arrows"]):
        missing = "弓弩未见备用箭" if info["ranged"] else "未见弓箭组合"
        info.update(nextRead=_SUMMARY, hint=f"随身未见常规近战武器，{missing}。挑战前先查个人箱的武器页，留一件防身。另核已装填或特殊装备。")
    return info


def _list(rows, page):
    summaries = [s for s in rows if s.startswith("MC_STASH_SUMMARY ")]
    entries = [s for s in rows if s.startswith("MC_STASH ")]
    if len(summaries) != 1 or not (summary := _SUM.fullmatch(summaries[0])):
        return None
    if page != int(summary[2]) or len(entries) != int(summary[1]) or len(entries) > 54:
        return None
    slots, options = set(), {}
    for line in entries:
        match = _ROW.fullmatch(line)
        if not match:
            return None
        slot, item, count = int(match[1]), match[2], int(match[3])
        if not (page - 1) * 54 < slot <= page * 54 or slot in slots:
            return None
        slots.add(slot)
        if group := _group(item):
            options.setdefault(group, []).append({"slot": slot, "id": item, "count": count})
    return {"page": page, "hint": _TAKE, "examples": {k: options[k][:3] for k in ("melee", "arrows", "ranged", "armor") if k in options}}


def _overview(rows):
    rows = [row[18:] for row in rows if row.startswith("MC_STASH_OVERVIEW ")]
    if len(rows) != 1:
        return None
    try:
        overview = json.loads(rows[0])
        if overview["pageSize"] != 54 or overview["pageCount"] != 10 or overview["capacity"] != 540:
            return None
        pages = {key: overview["categories"][key]["pages"] for key in ("weapons", "armor", "consumables")}
        for items in pages.values():
            if (not isinstance(items, list) or len(items) > 10
                    or any(type(n) is not int or n < 1 or n > 10 for n in items)):
                return None
    except (ValueError, TypeError, KeyError, RecursionError):
        return None
    info = {"pages": pages, "hint": "个人箱仅显示已入箱物品。list 查数字槽，待入箱另计。"}
    if pages["weapons"]:
        info["nextRead"] = _STASH + "list " + str(pages["weapons"][0])
    return info


def stash_guide(command, rows):
    """Display suggestions only. The original lines remain the sole receipt."""
    if command.startswith("/mycli trade shop buy ") and any(
            r.startswith("【购买成功】") and "已保存至个人箱待入箱队列" in r for r in rows):
        return {"hint": "货物进了个人箱待入箱队列，未装备。按取货提示让物品入箱，再查库存，勿重复购买。",
                "nextRead": _SUMMARY}
    if not command.startswith(_STASH):
        return None
    args = command[len(_STASH):].split()
    if args == ["summary", "--json"]:
        return _overview(rows)
    if args == ["list"] or len(args) == 2 and args[0] == "list" and re.fullmatch("10|[1-9]", args[1]):
        return _list(rows, int(args[1]) if len(args) == 2 else 1)
    if len(args) == 2 and args[0] == "page" and re.fullmatch("10|[1-9]", args[1]):
        return {"hint": "page 是开界面，读此页槽位用 list。", "nextRead": _STASH + "list " + args[1]}
    if len(args) >= 2 and args[0] in {"take", "find"} and re.fullmatch(r"[a-z][a-z0-9_]{0,63}", args[1]):
        return {"hint": _TAKE, "nextRead": _STASH + "find minecraft:" + args[1]}
    if len(args) == 2 and args[0] == "find" and _ITEM.fullmatch(args[1]) and len(rows) == 1:
        found = re.fullmatch(r"【个人箱】" + re.escape(args[1]) + r" 共 [1-9]\d* 件，页码 "
                             r"\[((?:10|[1-9])(?:,\s*(?:10|[1-9])){0,9})\]。含同 ID 自定义物品，请用 "
                             r"/mycli arena stash list <页码> 核对。", rows[0])
        if found:
            pages = [int(n) for n in found[1].split(",")]
            return {"hint": _TAKE, "pages": pages, "nextRead": _STASH + "list " + str(pages[0])}
    return None


def project_kit(action, view):
    if (action.verb not in {"inventory", "command"} or view.get("request_id") != action.request_id
            or view.get("verb") != action.verb or view.get("status") != "completed"
            or view.get("terminal") is not True or not isinstance(view.get("data"), dict)):
        return view
    if action.verb == "inventory":
        if info := carried(view["data"]):
            return {"fieldKit": info, **view}
    else:
        line, text = action.args.get("line"), view.get("text")
        if (isinstance(line, str) and isinstance(text, str) and len(text) <= 65536
                and view["data"].get("id") == action.request_id and not view.get("dispatch_skipped")):
            rows = [re.sub(r"§.", "", row).strip() for row in text.splitlines() if row.strip()]
            if guide := stash_guide(line, rows):
                return {"stashGuide": guide, **view}
    return view
