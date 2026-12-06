"""Short answers grounded in the server's current player-guide snapshot."""
from __future__ import annotations

import re


def _scene(onboarding: dict) -> dict:
    scene = onboarding.get("scene")
    return scene if isinstance(scene, dict) else {}


def _state(onboarding: dict) -> dict:
    state = onboarding.get("ownerState")
    return state if isinstance(state, dict) else {}


def _short_direction(value: str) -> str:
    return re.sub(r"[（(].*?[）)]|\s+|方向", "", value)


def _direction_line(onboarding: dict) -> str | None:
    direction = onboarding.get("campaignDirection")
    if not isinstance(direction, str) or not direction.strip():
        return None
    direction = _short_direction(direction)
    if direction.startswith("在"):
        return f"目标{direction}。"
    if direction.startswith(("就在", "已抵达")):
        return f"{direction}，看看附近的主线指引。"
    return f"目标在{direction}，跟光粒找路。"


def _next_step(onboarding: dict) -> str | None:
    title = onboarding.get("campaignStageTitle")
    if not isinstance(title, str) or not title.strip():
        return None
    current, target = onboarding.get("campaignProgressCurrent"), onboarding.get("campaignProgressTarget")
    progress = f"（{current}/{target}）" if type(current) is int and type(target) is int and 0 <= current <= target and target > 0 else ""
    direction = _direction_line(onboarding)
    if direction:
        line = f"下一步是{title}{progress}，{direction}"
        if len(line) <= 40:
            return line
    return f"下一步是{title}{progress}，跟着主线指引走。"


def _supply(onboarding: dict) -> str:
    supply = _scene(onboarding).get("supplyHint")
    if isinstance(supply, str) and supply.strip():
        return supply.strip().rstrip("。！？")
    area = _scene(onboarding).get("areaName")
    if area == "千灯新村":
        return "回新村广场的旅人互助仓补给"
    if area == "千灯主城":
        return "找主城的补给商买些吃的"
    return "先回最近的安全区找补给"


def signal_line(onboarding: dict, key: str) -> str | None:
    state = _state(onboarding)
    if key.startswith("stage:"):
        return _next_step(onboarding)
    if key == "guide:starter_kit" and onboarding.get("hasStarterKit") is False:
        return "新兵启程包还没领，可以用罗盘打开主线页领取。"
    if key == "guide:in_dungeon":
        return "进场先拉开距离，注意走位和血量，打不过就先后撤。"
    if key == "urgent:night_no_armor":
        return "外面天黑了，护甲还没备齐，先照明或进安全区整备。"
    if key == "urgent:downed":
        return "你倒地了，先别乱动，可以呼叫附近的队友救援。"
    if key == "urgent:hungry":
        return "饱食度有点低，先吃一点背包里的食物。"
    if key == "urgent:hungry_no_food":
        return f"背包里没有吃的，{_supply(onboarding)}。"
    if key == "urgent:low_health" and state:
        if state.get("hasFoodInBag") is True:
            return "生命值很低，先与怪物拉开距离，再吃背包里的食物。"
        if state.get("canCastSelfHeal") is True:
            return "生命值很低，先拉开距离，再用圣愈术回血。"
        return "生命值很低，先后撤脱战，请队友帮忙。"
    return None


def question_line(onboarding: dict, text: str) -> str | None:
    question = re.sub(r"[\s，。？！、,?!]", "", text)
    state, scene = _state(onboarding), _scene(onboarding)
    if re.search(r"附近(?:有|什么|的)(?:没有|哪些|什么)?(?:敌人|怪物|怪)|周围(?:有|什么)(?:什么)?怪", question):
        nearest = scene.get("nearestHostile")
        if isinstance(nearest, str) and nearest:
            return f"附近最近的威胁是{nearest}，当心走位。"
        if scene.get("nearbyHostilesCount") == 0:
            return "眼下十四格内没看到敌怪，继续走时也留意周围。"
    if re.search(r"天黑了?吗|现在是(?:不是)?晚上|现在天亮了?吗", question):
        period = state.get("period")
        if period in {"白天", "黄昏", "夜晚"}:
            if period == "夜晚" and type(state.get("armorPieces")) is int and state["armorPieces"] < 2:
                return "现在是夜晚，护甲还没备齐，先在安全处整备。"
            return f"现在是{period}，出门前可以先看看周围。"
    if re.search(r"哪(?:里|儿)(?:有|找|拿|领)?(?:吃的|食物|干粮|面包)|饿了|去哪(?:里)?补给", question) and scene:
        if state.get("hasFoodInBag") is True:
            return "背包里有食物，先吃一点再出发。"
        return f"可以{_supply(onboarding)}。"
    if re.search(r"(?:领|拿|找|怎么领|怎么拿|在哪).{0,6}(?:新兵|启程)包|(?:新兵|启程)包.{0,6}(?:领|拿|哪)", question):
        if onboarding.get("hasStarterKit") is True:
            return "你的新兵启程包已经领过了，可以继续当前主线。"
        return signal_line(onboarding, "guide:starter_kit")
    place = re.search(r"(练习塔|试炼塔|互助仓|补给箱|冒险者公会)(?:在哪(?:儿|里)?|怎么走)", question)
    if place:
        target_label = onboarding.get("campaignTargetLabel")
        return _direction_line(onboarding) if isinstance(target_label, str) and place[1] in target_label else None
    if re.search(r"往[哪那]|怎么走|去哪|哪个方向", question):
        return _direction_line(onboarding) or _next_step(onboarding)
    if re.search(r"我在[哪那]|这是哪", question):
        area = scene.get("areaName")
        if isinstance(area, str) and area:
            return f"我们现在在{area}。"
    if re.search(r"该干(?:嘛|什么)|下一步|当前目标|主线进度|现在做什么", question):
        return _next_step(onboarding)
    if re.fullmatch(r"(?:伙伴|女仆)?(?:你)?(?:在吗|在不在|听得到吗|听得到我说话吗)", question):
        return "我在这里，想问方向、任务进度或附近的情况都可以。"
    return None
