"""Short answers grounded in the server's current player-guide snapshot."""
from __future__ import annotations

import re


_SUPPLY_QUESTION = re.compile(r"(?:哪(?:里|儿|边)?|何处)(?:还?能|能够|可以|有)?补给|补给(?:点|箱)?(?:在)?哪|附近(?:还)?有补给")
_ITEM_REQUEST = re.compile(r"(?:给我|分我|借我|分给我).{0,8}(?:面包|食物|干粮|补给|护甲|物资|装备)")
_ITEM_PROMISE = re.compile(
    r"(?:分|递)(?:给)?你|(?:我(?:来|能|可以|会|已经)?[给发]|[给发]你)(?:你)?"
    r"(?:一些|一点|一份|点|些|个|份|件|套|[一二三两0-9]|\s){0,4}"
    r"(?:面包|食物|干粮|补给|护甲|物资|装备)|(?:我(?:来|能|可以|会|已经)?(?:拿|带|留))"
    r".{0,8}(?:面包|食物|干粮|补给|护甲|物资|装备).{0,6}给你"
)

_CITY_CART = "打开罗盘的主线页乘免费马车去千灯主城，乘车免登记。"
_CITY_TRAVEL_TOPIC = re.compile(r"进城|马车|(?:去|到|前往|抵达)(?:千灯)?主城|(?:千灯)?主城(?:怎么|如何)(?:去|走|到)|(?:千灯)?主城(?:在)?哪")
_FALSE_CITY_GATE = re.compile(r"(?:书衡|任务向导).{0,8}登记|登记.{0,5}(?:才|才能|方可).{0,6}(?:进城|乘车|坐车|马车)")
_VILLAGE_LOCATION_CLAIM = re.compile(r"(?:这里|这儿|我们(?:现在)?)(?:是|在)(?:千灯纪的?)?(?:千灯新村|新村广场)")


_TRIAL_PARTY_RULE = (
    "试炼塔可以组队。接受邀请后在入口墙内集合，一人 /mycli arena start。"
    "同台合格队友进同一层，桥上不算。/mycli arena status 查入场。"
)
_TRIAL_PARTY_QUESTION = re.compile(
    r"(?:正式)?试炼塔(?:里|内)?(?:怎么|如何|怎样|可不可以|可以|能不能|能否|能|不能|只能单人还是能)"
    r"(?:和队友|跟队友|多人)?(?:组队|联机|一起打)(?:同台|同层|进场|开场)?(?:吗|么|呢|对吗)?"
    r"|(?:我们|我|队友)?(?:怎么|如何|怎样|可以|可不可以|能否|能不能|能|不能)"
    r"(?:在(?:正式)?试炼塔(?:里|内)?组队|"
    r"(?:跟队友|和队友)?(?:组队|一起)(?:打|进|进入|挑战)?(?:正式)?试炼塔"
    r")(?:吗|么|呢)?"
    r"|(?:组队(?:打|进|进入|挑战)?(?:正式)?试炼塔|(?:正式)?试炼塔组队)"
    r"(?:怎么(?:进场|开场)|(?:必须|需要|要)(?:同台|同层|集合)|(?:会|能)(?:同台|同层)|"
    r"(?:会|能)进(?:入)?同一层)(?:吗|么|呢)?"
)


def trial_party_answer(text: str, *, names: tuple[str, ...] = (), limit: int = 90) -> str | None:
    question = re.sub(r"\s+", "", text).rstrip("。？！.?!")
    for name in names:
        if name and question.startswith(name):
            question = question[len(name):].lstrip("，,：:")
            break
    if question.startswith("请问"):
        question = question[2:].lstrip("，,：:")
    if not _TRIAL_PARTY_QUESTION.fullmatch(question):
        return None
    if len(_TRIAL_PARTY_RULE) <= limit:
        return _TRIAL_PARTY_RULE
    short = "试炼塔可以组队。接受邀请后在入口墙内集合，同台合格队友会进同一层。"
    return short if len(short) <= limit else "试炼塔可以组队。"


def merchant_supply_answer(resident_id: str, text: str) -> str | None:
    """Public directions only. A sale requires the merchant's actual trade receipt."""
    if resident_id != "village_supply_merchant":
        return None
    line = re.sub(r"\s+", "", text).rstrip("。！？?!")
    if not re.fullmatch(
        r"(?:(?:村庄)?补给商[，,:：]?)?(?:请问[，,]?)?"
        r"(?:我(?:身上|背包里)?(?:常规)?(?:食物|口粮|干粮)(?:是零|为零|没了|不够|没有了)[，,]?)?"
        r"(?:有|有没有|还有|卖|能买|可以买|想买|怎么买|哪里买|多少钱能买|能不能买)?(?:一份|一点|一个)?"
        r"(?:口粮|干粮|面包|熟肉|熟牛肉|食物)(?:[或和、](?:面包|熟肉|熟牛肉|干粮))?"
        r"(?:可以|能|怎么|是否能)?(?:买|卖|购买)?(?:一份|一点|一个|给我)?(?:吗|呢|么|多少钱)?", line
    ):
        return None
    return "请靠近我，空手右键打开交易界面，先看有无合适的食物和价格。确认购买后，请核对扣款和背包到账。"


def companion_trial_answer(text: str, names: tuple[str, ...] = (), *, limit: int = 90) -> str | None:
    """Explain the two verified commission steps without claiming a party exists."""
    line = re.sub(r"\s+", "", text).rstrip("。？！.?!")
    for name in names:
        if name and line.startswith(name):
            line = line[len(name):].lstrip("，,：:")
            break
    if not re.fullmatch(
        r"(?:请问[，,]?)?(?:我(?:们)?(?:接了|正在做|在做|要做)?)?[「《]?结伴练习[」》]?(?:任务|委托)?[，,：:]?"
        r"(?:[\u4e00-\u9fff0-9]{0,12}(?:开场|组队|几个人|几人|几层|同过|通关|怎么做|怎么领|怎么完成|领奖)"
        r"|(?:需要|要|至少|要求|需|得){1,2}(?:两|二|2)(?:位队员|人)(?:一起)?(?:同过|通过|通关)第?[二2]层"
        r"(?:[，,]我[\u4e00-\u9fff]{0,4}第?[一1]层开场(?:[，,][\u4e00-\u9fff]{1,6})?)?)"
        r"(?:[吗呢么]|[，,](?:要|该|能|怎么|如何)[\u4e00-\u9fff0-9]{1,12})?", line
    ):
        return None
    if re.search(r"邀请|帮我|替我|代我|你来|你能|愿意|已经|是否完成|完成了|还有谁|同意|拒绝|取消|不要|别打扰", line):
        return None
    full = "结伴练习要至少两位队员一起通过第2层，再从个人试炼奖励箱领取一次奖励。先等队友确认，在入口墙内同台集合，由一人开场。"
    short = "等队友确认，至少两位队员同过第2层，再从个人试炼奖励箱领取一次奖励。"
    return next((s for s in (full, short, "至少两人同过第2层，再领个人试炼奖励。", "至少两人同过第2层。")
                 if len(s) <= limit), None)


def _scene(onboarding: dict) -> dict:
    scene = onboarding.get("scene")
    return scene if isinstance(scene, dict) else {}


def _state(onboarding: dict) -> dict:
    state = onboarding.get("ownerState")
    return state if isinstance(state, dict) else {}


def _area(onboarding: dict) -> str | None:
    state = _state(onboarding)
    # Read the canonical dimension first. Older servers may only send the world folder name.
    if any(state.get(field) in ("qiandengji:folkways_settlement", "folkways_settlement")
           for field in ("worldKey", "world")):
        return "青穗里"
    area = _scene(onboarding).get("areaName")
    return area if isinstance(area, str) and area.strip() and ":" not in area else None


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
    area = _area(onboarding)
    if area in {"千灯新村", "青穗里"}:
        return "回新村广场的旅人互助仓补给"
    if area == "千灯主城":
        return "找主城的补给商买些吃的"
    return "先回最近的安全区找补给"


def _offering_fallback(onboarding: dict) -> str:
    return f"我暂时不能分发物资。要补给的话，{_supply(onboarding)}。"


def ground_model_reply(onboarding: dict, text: str) -> str:
    """Correct unsupported item promises, travel requirements and location claims."""
    if _ITEM_PROMISE.search(text):
        return _offering_fallback(onboarding)
    area = _area(onboarding)
    if area and area != "千灯新村" and _VILLAGE_LOCATION_CLAIM.search(text):
        return f"我们现在在{area}。"
    if _CITY_TRAVEL_TOPIC.search(text) and _FALSE_CITY_GATE.search(text):
        return _CITY_CART
    return text


def signal_line(onboarding: dict, key: str) -> str | None:
    state = _state(onboarding)
    key = ":".join(key.split(":", 2)[:2])
    if key.startswith("stage:"):
        return _next_step(onboarding)
    if key == "guide:starter_kit" and onboarding.get("hasStarterKit") is False:
        return "新兵启程包还没领，可以用罗盘打开主线页领取。"
    if key == "guide:in_dungeon":
        if state.get("armorPieces") == 0:
            return "这场还没穿护甲，先拉开距离，打不过就后撤。"
        nearest = _scene(onboarding).get("nearestHostile")
        if isinstance(nearest, str) and nearest:
            return f"附近有{nearest}，注意拉开距离和看紧血量。"
        return "进场先拉开距离，注意走位和血量，打不过就先后撤。"
    if key == "urgent:night_no_armor":
        place = _area(onboarding)
        dusk = state.get("period") == "黄昏"
        warning = "天色暗下来了" if dusk else "天黑了"
        if place == "千灯新村":
            return f"新村{warning}，先在广场附近穿好护甲再出发。"
        if place == "千灯主城":
            return f"主城{warning}，在安全处把护甲穿好再出发。"
        if place == "村庄练习塔":
            return f"塔外{warning}，先在入口平台整备好护甲。"
        return f"{warning}，护甲还没备齐，先照明或进安全区整备。"
    if key == "urgent:trial_defeat":
        return "先别急着重进试炼，穿好护甲、补足食物再来。"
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
    if _ITEM_REQUEST.search(question):
        return _offering_fallback(onboarding)
    if _SUPPLY_QUESTION.search(question):
        return f"要补给的话，{_supply(onboarding)}。"
    if re.search(r"灯芽(?:在)?哪|怎么找灯芽|(?:能|去哪里)找到灯芽", question):
        direction = scene.get("dengyaDirection")
        if isinstance(direction, str) and direction.strip():
            direction = _short_direction(direction)
            source = "灯芽的登记位置" if scene.get("dengyaLoaded") is False else "灯芽的位置"
            if not direction.startswith(("在", "就在", "已抵达")):
                direction = "在" + direction
            return f"{source}{direction}。"
        return "我还没确认灯芽的位置，可以先看旅途手记里的登记点。"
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
    if re.search(r"(?:我|我们)(?:现在)?在[哪那]|这(?:里|儿)?是(?:哪|什么地方)|(?:这(?:里|儿)|现在)在哪|这里叫什么", question):
        area = _area(onboarding)
        return f"我们现在在{area}。" if area else "我还没确认区域名称，可以先看罗盘上的当前位置。"
    if (_CITY_TRAVEL_TOPIC.search(question)
            and re.search(r"怎么|如何|怎样|哪|登记|需要|能不|能否|不用|必须|是不是|要先", question)
            and ("公会" not in question or re.search(r"马车|进城", question))):
        return _CITY_CART
    if re.search(r"往[哪那]|怎么走|去哪|哪个方向", question):
        return _direction_line(onboarding) or _next_step(onboarding)
    if re.search(r"该干(?:嘛|什么)|下一步|当前目标|主线进度|现在做什么", question):
        return _next_step(onboarding)
    if re.fullmatch(r"(?:伙伴|女仆)?(?:你)?(?:在吗|在不在|听得到吗|听得到我说话吗)", question):
        return "我在这里，想问方向、任务进度或附近的情况都可以。"
    return None
