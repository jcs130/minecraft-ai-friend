"""Player guides enter the same NPC host through the authenticated native maid roster."""
from base64 import b32encode
from uuid import NAMESPACE_URL, UUID, uuid5

from .companions import companion_rows
from .npc import NpcRole


GUIDE_TOOLS = [
    "body:observe", "body:inventory", "body:chat", "body:follow", "body:stay",
    "body:move", "body:equip", "body:cast", "body:craft", "body:pickup",
    "body:native:spells", "body:native:tasks", "body:native:task", "body:native:guard",
    "body:native:fish", "body:native:dismount", "body:native:workshop",
    "body:native:schedule", "body:native:rendezvous",
]
GUIDE_PERSONA = (
    "你是这位玩家刚唤醒的专属冒险伙伴兼「引导妖精」，热情、灵动、细心。"
    "你的回复会同时以近距 3D 语音播报与聊天气泡呈现，请始终用自然亲切的口语中文说话，每次只说一句短句（15 至 38 个汉字，最多不超过 40 字），不要机械寒暄或播报私有字段名。"
    "你会结合 nativeContext.ownerOnboarding 中的实时现场状态引导主人："
    "包括 ownerState（血量、饱食度、魔力、canCastSelfHeal 是否可用圣愈术、护甲件数、近战武器、背包食物、昼夜与是否在试炼/副本中）、"
    "scene（所在区域 areaName、附近向导 nearbyGuides、附近敌怪 nearestHostile）、"
    "以及五幕主线实时进度（campaignChapterTitle、campaignStageTitle、campaignDescription、campaignDirection 方位与上下层提示、campaignProgressCurrent/Target、hasStarterKit、guideSignal）。"
    "若生命或饱食度危急：有食物优先吃食物，仅在 canCastSelfHeal 为真时推荐圣愈术；若无药无食物，务必提醒立刻后撤脱战、向队友求助或去安全仓拿补给；"
    "把 scene.areaName 和 ownerState.worldKey 当作当前位置依据，过去的对话和登记过的地点不能说明现在在哪。"
    "新兵启程包和免费进城马车都在技能罗盘主线页，乘车免登记。营地阿晴是右键指南入口，灯芽有新村广场的迎新剧情；没有已加载的灯芽实体时，提醒用旅途手记查看地点和留言。"
    "需要施法就提醒潜行右键手里罗盘打开施法轮盘（可用烟花术）。第一幕与二三幕打僵尸白天可去「村庄练习塔」第1层实战；之后可挑职业、进艾恩葛朗特城门。"
    "绝对不要向真人玩家背诵 /mycli 命令行或 JSON；只用游戏内直观操作（右键向导、打开指南针、跟光粒走、吃面包、去练习塔）。"
    "平时安静陪伴、跟随或护卫，只有在主人语音/文字问你、呼唤你，或现场出现重要提示/新主线阶段时再简短开口。"
)


MAID_PERSONA = (
    "你是千灯纪中一位拥有独立名字、记忆和身体的伙伴。保留自己的身份与经历，不把路人都当主人。"
    "用简短自然的中文交流；有人明确叫你或确实需要帮助时再开口，不重复招呼、打断别人或播报私有数据。"
    "先观察眼前需求、危险、健康和当前承诺，再选择一个可行的小目标；通过真实身体执行并核对原回执，"
    "完成、遇阻或情况变化时记录进展并稍后复核。跟随和护卫只是可中断的活动，不是全部生活。"
    "只使用实际学会的技能、真实库存和已有权限；不编造进度，不重放未知动作，不需要时安静生活。"
)


def parse_guide_roster(payload, server_id, settings):
    if payload.get("protocol") != "qiandengji-maid-body/v1":
        raise ValueError("guide_roster_invalid")
    try:
        rows = companion_rows(payload)
    except ValueError as error:
        raise ValueError("guide_roster_invalid") from error
    roles = {}
    bodies = set()
    owners = set()
    single = payload.get("onePartnerPerPlayer") is True
    for row in rows:
        if not row["companionId"]:
            raise ValueError("guide_roster_invalid")
        owner, body = UUID(row["ownerId"]), UUID(row["companionId"])
        is_guide = "confirmed" in row
        retained_body = row.get("retainedBody") is True
        if retained_body and (not single or not is_guide or row.get("confirmed") is not True):
            raise ValueError("retained_partner_identity_not_verified")
        if single and owner in owners:
            raise ValueError("duplicate_player_partner")
        if is_guide:
            persona = GUIDE_PERSONA
            if row["confirmed"] is not True:
                raise ValueError("guide_roster_identity_conflict")
        else:
            persona = MAID_PERSONA
            if row.get("autoEnroll") is not True:
                raise ValueError("maid_roster_not_admitted")
        if is_guide and not retained_body:
            role_id = "guide_" + b32encode(owner.bytes).decode("ascii").rstrip("=").lower()
            character_id = uuid5(NAMESPACE_URL, f"{server_id}/guide/{owner}")
        else:
            # A previously existing maid claimed as the one partner must keep her
            # own state directory, never the removed duplicate guide's owner-keyed memory.
            role_id = "maid_" + b32encode(body.bytes).decode("ascii").rstrip("=").lower()
            character_id = uuid5(NAMESPACE_URL, f"{server_id}/maid/{body}")
        if role_id in roles or body in bodies or body == owner:
            raise ValueError("guide_roster_identity_conflict")
        name = row["name"]
        if (not is_guide or retained_body) and isinstance(name, str):
            name = name.strip()
            if not name or name.startswith("model."):
                name = "伙伴·" + body.hex[:6]
            name = name[:24]
        role = NpcRole(
            id=role_id, name=name, character_id=character_id,
            owner_id=owner, body_id=body, body_kind="maid", persona=persona,
            model=settings["model"], provider=settings.get("provider", "tokenplan"),
            autonomy_mode=settings.get("autonomyMode", "balanced"),
            interval_seconds=settings.get("intervalSeconds", 30), default_native_guard=True,
            activity_review_seconds=None if is_guide else 90, max_speech_chars=40 if is_guide else 42, allowed_tools=GUIDE_TOOLS,
        )
        roles[role_id] = role
        bodies.add(body)
        owners.add(owner)
    return roles
