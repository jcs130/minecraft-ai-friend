"""Read-only, role-scoped authoritative lookup tools for Qiandengji smart NPCs.

No tool mutates game state or files. Data is read from live server plugin configs
with short TTL caching so NPCs answer with verified skills, commands, dungeons,
waypoints, guild rules, and village residents instead of hallucinating.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

try:
    import yaml
except ImportError:  # pragma: no cover - optional dependency in minimal installs
    yaml = None

_CACHE_TTL_SECONDS = 60.0
_CACHE_LOCK = threading.Lock()
_CACHE: dict[tuple[str, str], tuple[float, Any]] = {}
MAX_CONFIG_BYTES = 512 * 1024
MAX_WARP_FILES = 128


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


def trial_party_answer(text: str, *, names: tuple[str, ...] = ()) -> str | None:
    question = re.sub(r"\s+", "", text).rstrip("。？！.?!")
    for name in names:
        if name and question.startswith(name):
            question = question[len(name):].lstrip("，,：:")
            break
    if question.startswith("请问"):
        question = question[2:].lstrip("，,：:")
    return _TRIAL_PARTY_RULE if _TRIAL_PARTY_QUESTION.fullmatch(question) else None


def is_unc_path(value: str) -> bool:
    text = value.strip()
    return text.startswith(("\\\\", "//"))


def validate_local_plugins_dir(value: str, *, require_exists: bool = False) -> Path:
    text = value.strip()
    if not text or is_unc_path(text):
        raise ValueError("pluginsDir must be a local path, not a UNC network path")
    candidate = Path(text)
    if not candidate.is_absolute():
        raise ValueError("pluginsDir must be an absolute local directory path")
    if require_exists:
        if not candidate.is_dir():
            raise ValueError("pluginsDir must be an existing local directory")
        resolved = candidate.resolve(strict=True)
        if is_unc_path(str(resolved)) or not resolved.is_dir():
            raise ValueError("pluginsDir must resolve to a local directory")
        return resolved
    return candidate


def _plugins_dir(explicit: str | Path | None = None) -> Path:
    if explicit is not None:
        text = str(explicit).strip()
        if text:
            return validate_local_plugins_dir(text)
    raw = os.environ.get("QIANDENG_SERVER_PLUGINS_DIR", "").strip()
    if raw:
        return validate_local_plugins_dir(raw)
    return Path.cwd() / "plugins"


def _repo_resident_docs_dir() -> Path | None:
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "paper" / "integrations" / "resident-registry" / "resident-docs"
        if candidate.is_dir():
            return candidate
    return None


def _cached(root: Path, key: str, loader: Callable[[], Any]) -> Any:
    cache_key = (str(root), key)
    now = time.monotonic()
    with _CACHE_LOCK:
        hit = _CACHE.get(cache_key)
        if hit is not None and now - hit[0] < _CACHE_TTL_SECONDS:
            return hit[1]
    try:
        value = loader()
    except Exception:
        value = None
    with _CACHE_LOCK:
        _CACHE[cache_key] = (now, value)
    return value


def _resolve_contained_file(root: Path, path: Path) -> Path | None:
    try:
        resolved_root = root.resolve(strict=True)
        if is_unc_path(str(resolved_root)) or not resolved_root.is_dir():
            return None
        resolved_target = path.resolve(strict=True)
        if is_unc_path(str(resolved_target)) or not resolved_target.is_file():
            return None
        if not resolved_target.is_relative_to(resolved_root):
            return None
        return resolved_target
    except OSError:
        return None


def _read_bounded_text(root: Path, path: Path, *, encoding: str = "utf-8") -> str | None:
    resolved = _resolve_contained_file(root, path)
    if resolved is None:
        return None
    try:
        if resolved.stat().st_size > MAX_CONFIG_BYTES:
            return None
        with resolved.open("rb") as handle:
            raw = handle.read(MAX_CONFIG_BYTES + 1)
    except OSError:
        return None
    if len(raw) > MAX_CONFIG_BYTES:
        return None
    return raw.decode(encoding, errors="ignore")


def _load_yaml(root: Path, path: Path) -> Any:
    if yaml is None:
        return None
    text = _read_bounded_text(root, path, encoding="utf-8")
    if text is None:
        return None
    return yaml.safe_load(text)


def _load_json(root: Path, path: Path) -> Any:
    text = _read_bounded_text(root, path, encoding="utf-8-sig")
    if text is None:
        return None
    return json.loads(text)


def clear_cache() -> None:
    with _CACHE_LOCK:
        _CACHE.clear()


_UNIVERSAL_SPELLS: list[dict[str, Any]] = [
    {"id": "home", "name": "归乡术", "mana": "6（千灯云城免魔力）", "cooldown": "无特殊限制", "note": "回到个人重生点、领地或千灯新村；原地免耗魔"},
    {"id": "blink", "name": "闪现术", "mana": 4, "cooldown": "8秒", "note": "向准星或水平前方安全移动最多25格；主城/新村/试炼场/云城保护区禁用"},
    {"id": "selfheal", "name": "圣愈术", "mana": 5, "cooldown": "默认冷却", "note": "治疗自身"},
    {"id": "heal", "name": "范围治疗", "mana": 6, "cooldown": "短冷却", "note": "治疗8格内受伤友军"},
    {"id": "food", "name": "饱食术", "mana": 3, "cooldown": "默认冷却", "note": "恢复饥饿值"},
    {"id": "starbolt", "name": "星芒箭", "mana": 5, "cooldown": "短冷却", "note": "远程奥术攻击"},
    {"id": "frostnova", "name": "寒霜", "mana": 7, "cooldown": "默认冷却", "note": "范围减速控场，未命中敌人时不扣魔力"},
    {"id": "feather", "name": "羽落术", "mana": 4, "cooldown": "默认冷却", "note": "缓降免摔伤"},
    {"id": "night", "name": "夜视术", "mana": 3, "cooldown": "默认冷却", "note": "夜视效果"},
    {"id": "travel", "name": "传送点术", "mana": 6, "cooldown": "无", "note": "传送至公开传送点或个人家园"},
]

_RPG_CLASSES: list[dict[str, Any]] = [
    {
        "id": "knight",
        "name": "骑士",
        "weapons": "剑、盾牌（手持骑士剑时最大生命40）",
        "skills": ["fortify（坚守：自我强化防御，冷却8秒）", "war_stomp（战争践踏：近身范围震击）", "echoing_strikes（回响打击：剑技附加回响伤害）"],
        "note": "骑士职业技能是 fortify、war_stomp、echoing_strikes；不存在「盾击/重斩」技能。",
    },
    {
        "id": "mage",
        "name": "法师",
        "weapons": "法杖",
        "skills": ["arcane_bolt（奥术飞弹，冷却2秒）", "ember_lance（余烬长枪，Lv3解锁，冷却3.5秒）", "astral_convergence（星界汇聚，冷却7秒）"],
    },
    {
        "id": "ranger",
        "name": "游侠",
        "weapons": "弓",
        "skills": ["hunter_mark（猎手印记，冷却4.5秒）"],
    },
    {
        "id": "cleric",
        "name": "牧师",
        "weapons": "圣典",
        "skills": ["mend（愈合，冷却5秒）", "wardens_bloom（守望绽放，Lv4解锁，冷却6秒）"],
    },
    {
        "id": "beastmaster",
        "name": "驯兽师",
        "weapons": "图腾",
        "skills": ["beast_call（野性召唤，冷却9秒）"],
    },
    {
        "id": "engineer",
        "name": "工程师",
        "weapons": "战地工具包",
        "skills": ["deploy_turret（机巧锁击，冷却12秒）"],
    },
]

_VERIFIED_COMMANDS: list[dict[str, str]] = [
    {"cmd": "/mycli status", "desc": "查看个人生命、魔力、当前RPG职业等级与位置"},
    {"cmd": "/mycli profession list", "desc": "查看可选职业与说明"},
    {"cmd": "/mycli profession choose <ID>", "desc": "选定职业（如 knight/mage/ranger/cleric/beastmaster/engineer）；选定后不可自助重选"},
    {"cmd": "/mycli skills", "desc": "查看通用生存魔法、已学技能与剩余技能学习点（技能点）"},
    {"cmd": "/mycli skills learn <技能ID>", "desc": "消耗升级获得的技能学习点（技能点）学习或升级职业技能"},
    {"cmd": "/mycli skills info <技能ID>", "desc": "查看指定技能详情；注意没有 /mycli class info 命令"},
    {"cmd": "/mycli cast <技能ID>", "desc": "施放技能（如 blink、selfheal、home、starbolt、frostnova）"},
    {"cmd": "/mycli story status", "desc": "查看六章RPG主线编年史（第一章·千灯初燃至第六章·云城远征）与当前阶段进度"},
    {"cmd": "/mycli story menu", "desc": "打开冒险编年史面板，查看六章主线与14条支线图鉴"},
    {"cmd": "/mycli guild board", "desc": "查看公会委托看板"},
    {"cmd": "/mycli guild accept <ID>", "desc": "接取公会委托（同时最多进行1单，不可插队）"},
    {"cmd": "/mycli guild status", "desc": "查看当前在办的公会委托进度"},
    {"cmd": "/mycli guild claim", "desc": "交付已达标的公会委托"},
    {"cmd": "/mycli guild abandon", "desc": "放弃当前公会委托，空出接单槽"},
    {"cmd": "/mycli guild shared", "desc": "查看主城公会共享补给箱坐标 (-473, 69, -491)"},
    {"cmd": "/mycli guild travel <遗迹ID>", "desc": "远征传送至指定遗迹外围干地（消耗8魔力），例如 /mycli guild travel illager_camp 前往黑旗营地/黑旗林营西侧林道 (-1686, 66, -2552)"},
    {"cmd": "/mycli tasks status", "desc": "查看原生RPG任务与当前在办公会委托的汇总进度（六章RPG主线请用 /mycli story status，公会详情用 /mycli guild status）"},
    {"cmd": "/mycli dungeon list", "desc": "列出可用副本与遗迹"},
    {"cmd": "/mycli dungeon info <ID>", "desc": "查看副本入口坐标、状态与首领情报"},
    {"cmd": "/mycli dungeon travel <ID>", "desc": "传送至遗迹/副本入口（消耗8魔力），例如 /mycli dungeon travel illager_camp 直达黑旗营地地面外哨 (-1645, 65, -2547)"},
    {"cmd": "/mycli arena status", "desc": "查看试炼塔当前开放层数与挑战状态"},
    {"cmd": "/mycli waypoint", "desc": "列出官方公共传送点与个人标记"},
    {"cmd": "/mycli goto <地点ID或共享码>", "desc": "传送至公开地点（通常消耗6魔力）"},
]


def load_character_dossier_prompt(resident_id: str, *, plugins_dir: str | Path | None = None) -> str:
    """Load concise canonical world facts + per-character dossier for prompt grounding."""
    plugins = _plugins_dir(plugins_dir)
    docs_root = plugins
    docs_dir = plugins / "QiandengVoice" / "resident-docs"
    if _resolve_contained_file(docs_root, docs_dir / "dossiers.json") is None:
        fallback_dir = _repo_resident_docs_dir()
        if fallback_dir is not None:
            docs_root = fallback_dir
            docs_dir = fallback_dir
    dossiers = _cached(docs_dir, "resident_dossiers", lambda: _load_json(docs_root, docs_dir / "dossiers.json")) or {}
    entry = (dossiers.get("residents") or {}).get(resident_id)
    lines: list[str] = []
    if isinstance(entry, dict):
        zone = entry.get("zone")
        if zone:
            lines.append(f"常驻地点：{zone}")
        duties = entry.get("duties") or []
        if duties:
            lines.append("职责范围：" + "；".join(str(x) for x in duties[:4]))
        facts = entry.get("keyFacts") or []
        if facts:
            lines.append("本角色核实资料：" + "；".join(str(x) for x in facts[:6]))
        refs = entry.get("referrals") or []
        if refs:
            lines.append("可转介同村/同城角色：" + "；".join(str(x) for x in refs[:4]))
    return "\n".join(lines)


def lookup_classes_and_skills(query: str = "", *, plugins_dir: str | Path | None = None) -> str:
    q = (query or "").strip().lower()
    plugins = _plugins_dir(plugins_dir)
    spells_yml = _cached(plugins, "vortex_spells", lambda: _load_yaml(plugins, plugins / "VortexRPG" / "spells.yml")) or {}
    spells_map = spells_yml.get("spells", {}) if isinstance(spells_yml, dict) else {}
    af_skills_yml = _cached(plugins, "af_skills", lambda: _load_yaml(plugins, plugins / "AgentFriend" / "skills.yml")) or {}
    af_skills = af_skills_yml.get("skills", {}) if isinstance(af_skills_yml, dict) else {}
    sp_yml = _cached(plugins, "af_skill_points", lambda: _load_yaml(plugins, plugins / "AgentFriend" / "skill-points.yml")) or {}
    pool = sp_yml.get("pool", {}) if isinstance(sp_yml, dict) else {}
    sp_initial = pool.get("initial", 6)
    sp_cap = pool.get("cap", 30)
    sp_per_lvl = pool.get("aura-levels-per-point", 5)
    sp_respec_mana = pool.get("respec-mana", 10)
    sp_respec_cd = pool.get("respec-cooldown-seconds", 300)

    out: dict[str, Any] = {
        "rpgClasses": _RPG_CLASSES,
        "universalSpells": _UNIVERSAL_SPELLS,
        "skillPoints": {
            "enabled": True,
            "initial": sp_initial,
            "cap": sp_cap,
            "auraLevelsPerPoint": sp_per_lvl,
            "respecMana": sp_respec_mana,
            "respecCooldownSeconds": sp_respec_cd,
            "summary": f"千灯纪有完整技能点机制：初始{sp_initial}点，每升{sp_per_lvl}级Aura等级获得1点（上限{sp_cap}点），洗点消耗{sp_respec_mana}魔力（冷却{sp_respec_cd}秒）；通过罗盘「技能学习与升级」或 /mycli skills learn <ID> 加点升级，绝不可说没有技能点机制。",
        },
        "commands": [
            "/mycli profession list",
            "/mycli profession choose <ID>",
            "/mycli skills",
            "/mycli skills points",
            "/mycli skills learn <技能ID>",
            "/mycli skills info <技能ID>",
            "/mycli cast <技能ID>",
        ],
        "skillPointsNote": f"千灯纪有完整技能点机制（初始{sp_initial}点，每升{sp_per_lvl}级+1点，上限{sp_cap}点），可在罗盘「技能学习与升级」界面或通过 /mycli skills 与 /mycli skills learn <ID> 查看并消耗技能点学习职业技能；严禁说没有技能点机制。",
        "warning": "不存在 /mycli class info；没有「盾击/重斩」这类非骑士技能名称；未收录的技能不要猜测。",
    }
    if q:
        matched_spells = {}
        for sid, cfg in spells_map.items():
            if not isinstance(cfg, dict) or not cfg.get("enabled", True):
                continue
            label = str(cfg.get("display-name", ""))
            if q in sid.lower() or q in label.lower() or any(q in str(c).lower() for c in cfg.get("required-classes", [])):
                matched_spells[sid] = {
                    "name": label,
                    "classes": cfg.get("required-classes", []),
                    "minLevel": cfg.get("min-level", 1),
                    "cooldownMs": cfg.get("cooldown-millis"),
                }
        for sid, cfg in af_skills.items():
            if not isinstance(cfg, dict):
                continue
            title = str(cfg.get("title", ""))
            if q in sid.lower() or q in title.lower():
                matched_spells[sid] = {
                    "name": title,
                    "profession": cfg.get("profession"),
                    "mana": cfg.get("mana"),
                    "cooldownSeconds": cfg.get("cooldown-seconds"),
                }
        if matched_spells:
            out["matchedLiveSkills"] = dict(list(matched_spells.items())[:8])
    return json.dumps(out, ensure_ascii=False)


_DUNGEON_ALIASES: dict[str, tuple[str, ...]] = {
    "illager_camp": ("黑旗营地", "黑旗林营", "黑旗", "林道黑旗", "掠夺者营地", "顾风的黑旗营地密令", "illager", "camp"),
    "aincrad_01": ("艾恩葛朗特第一层", "第一层", "起始层", "狗头人领主", "伊尔芬格", "aincrad", "boss"),
    "undead_crypt": ("亡灵墓穴", "古墓", "墓穴", "undead", "crypt"),
    "creeping_crypt": ("蔓生墓穴", "女巫秘仪", "creeping"),
    "bunker": ("地下堡垒", "深板岩营地", "堡垒", "bunker"),
    "ember_foundry": ("熔火铸造厂", "熔火", "ember"),
    "deep_mineworks": ("深矿", "矿坑", "mineworks"),
    "sunken_dynasty": ("沙冕王陵", "王陵", "dynasty"),
    "corsair_cove": ("海盗湾", "corsair"),
}

_DUNGEON_TRAVEL_GUIDE: dict[str, dict[str, Any]] = {
    "illager_camp": {
        "aliases": ["黑旗营地", "黑旗林营", "林道黑旗"],
        "groundEntry": [-1645, 65, -2547],
        "expeditionApproach": [-1686, 66, -2552],
        "travelCommands": [
            "/mycli guild travel illager_camp（消耗8魔力，落西侧林道干地 -1686,66,-2552，向东步行约20格进入营地庭院）",
            "/mycli dungeon travel illager_camp（消耗8魔力，直达地面外哨入口 -1645,65,-2547）",
        ],
        "nearestPublicWarp": {
            "id": "oasis",
            "name": "绿洲",
            "command": "/mycli goto oasis",
            "pos": [-1887.5, 67.0, -1623.5],
            "distanceBlocks": 965,
        },
        "storyNote": "主线第三章《林道黑旗》与公会委托《顾风的黑旗营地密令》的正式目标地标，无需涉大片水域或造船。",
    },
    "aincrad_01": {
        "aliases": ["艾恩葛朗特第一层", "起始层攻略副本"],
        "travelCommands": ["/mycli dungeon travel aincrad_01（8魔力）", "/warp aincrad"],
    },
}

_WARP_ALIASES: dict[str, tuple[str, ...]] = {
    "oasis": ("绿洲", "沙漠绿洲", "黑旗", "最近"),
    "village": ("千灯主城", "主城", "村庄", "集市"),
    "spawn": ("出生点", "新村", "主城"),
    "arena": ("试炼塔", "练习塔", "试炼平台", "竞技场"),
    "aincrad": ("艾恩葛朗特", "起始之城", "浮游城"),
    "cloud": ("千灯云城", "云城", "浮空城"),
    "yellowstone": ("黄石", "温泉"),
    "cherry": ("樱花林", "樱花"),
    "snow": ("雪原", "雪山"),
    "lavender": ("薰衣草", "薰衣草谷"),
    "ship": ("海盗船", "大船"),
    "homestead": ("新宅区", "宅地", "建家"),
    "nether": ("下界", "地狱"),
    "end": ("末地", "水晶宫"),
}


def _matches_dungeon_query(q: str, sid: str, name: str) -> bool:
    if not q:
        return True
    if q in sid.lower() or q in name.lower():
        return True
    for alias in _DUNGEON_ALIASES.get(sid, ()):
        a = alias.lower()
        if q in a or a in q:
            return True
    return False


def lookup_dungeon_info(dungeon_id: str = "", *, plugins_dir: str | Path | None = None) -> str:
    q = (dungeon_id or "").strip().lower()
    plugins = _plugins_dir(plugins_dir)
    dy = _cached(plugins, "af_dungeons", lambda: _load_yaml(plugins, plugins / "AgentFriend" / "dungeons.yml")) or {}
    sites = dy.get("sites", {}) if isinstance(dy, dict) else {}
    rows: list[dict[str, Any]] = []
    for sid, cfg in sites.items():
        if not isinstance(cfg, dict):
            continue
        name = str(cfg.get("name", sid))
        if not _matches_dungeon_query(q, sid, name):
            continue
        bosses: list[str] = []
        rooms = cfg.get("rooms") or []
        for rm in rooms:
            if not isinstance(rm, dict):
                continue
            for m in rm.get("mobs") or []:
                if isinstance(m, dict) and (m.get("mythic") or "领主" in str(m.get("name", "")) or "首领" in str(m.get("name", "")) or "王" in str(m.get("name", ""))):
                    if m.get("name"):
                        bosses.append(str(m["name"]))
        row: dict[str, Any] = {
            "id": sid,
            "name": name,
            "world": cfg.get("world"),
            "entry": cfg.get("entry"),
            "hint": cfg.get("hint"),
            "stages": len(rooms),
            "bosses": bosses,
        }
        if sid in _DUNGEON_TRAVEL_GUIDE:
            row.update(_DUNGEON_TRAVEL_GUIDE[sid])
        rows.append(row)
    if not rows and not q:
        return json.dumps({"error": "no_dungeons_loaded"}, ensure_ascii=False)
    if not rows:
        available = [f"{k}({v.get('name', k)})" for k, v in list(sites.items())[:10] if isinstance(v, dict)]
        return json.dumps({"found": False, "query": dungeon_id, "availableSample": available, "note": "未查到该副本或首领名；不要编造名称或坐标。"}, ensure_ascii=False)
    return json.dumps({"found": True, "dungeons": rows[:6]}, ensure_ascii=False)


def lookup_guild_rules_and_quests(topic: str = "", *, plugins_dir: str | Path | None = None) -> str:
    plugins = _plugins_dir(plugins_dir)
    chests = _cached(plugins, "guild_chests", lambda: _load_json(plugins, plugins / "AgentFriend" / "guild-shared-chests.yml")) or {}
    quests_yml = _cached(plugins, "vortex_quests", lambda: _load_yaml(plugins, plugins / "VortexRPG" / "quests.yml")) or {}
    quests_map = quests_yml.get("quests", {}) if isinstance(quests_yml, dict) else {}
    field_kit = quests_map.get("qd_field_kit", {}) if isinstance(quests_map, dict) else {}

    info: dict[str, Any] = {
        "commissionSlotRule": "冒险者同时只能接取 1 单公会委托，不能插队接第二单；如需改接，必须先执行 /mycli guild abandon 放弃当前在办委托。",
        "guildCommands": {
            "board": "/mycli guild board（查看委托看板）",
            "accept": "/mycli guild accept <ID>（接单）",
            "status": "/mycli guild status（查看当前公会委托进度）",
            "claim": "/mycli guild claim（交付当前委托或阶段）",
            "abandon": "/mycli guild abandon（放弃当前公会委托）",
            "shared": "/mycli guild shared（查看主城公会补给箱）",
            "travel": "/mycli guild travel <遗迹ID>（远征传送至指定遗迹外围，8魔力，如 /mycli guild travel illager_camp 前往黑旗营地/黑旗林营）",
        },
        "mainlineLandmarks": {
            "illager_camp": {
                "names": ["黑旗营地", "黑旗林营", "林道黑旗"],
                "world": "world",
                "groundEntry": [-1645, 65, -2547],
                "expeditionApproach": [-1686, 66, -2552],
                "travelCommands": ["/mycli guild travel illager_camp", "/mycli dungeon travel illager_camp"],
                "nearestPublicWarp": "/mycli goto oasis（绿洲，距营地约965格）",
            },
            "aincrad_01": {
                "names": ["艾恩葛朗特第一层", "起始层攻略副本"],
                "world": "aincrad",
                "entry": [-315, 67, -5],
                "boss": "狗头人领主·伊尔芬格",
            },
        },
        "rpgStoryCommands": {
            "status": "/mycli story status（查看六章RPG主线进度：第一章·千灯初燃至第六章·云城远征）",
            "menu": "/mycli story menu（打开冒险编年史六章主线与14条支线图鉴面板）",
        },
        "rpgTaskCommandNote": "六章RPG主线（第一章·千灯初燃至第六章·云城远征）请用 /mycli story status 或 /mycli story menu 查询；公会委托详情用 /mycli guild status；/mycli tasks status 会同时显示原生RPG任务与当前在办公会委托；没有 /mycli guild guide 命令。",
        "supplyChests": {
            "guildSupplies": chests.get("extras", {}).get("supplies", [[-473, 69, -491]]),
            "note": "千灯主城公会大门内共享补给箱 (-473, 69, -491) 与试炼塔材料箱均存放铁锭和基础材料。",
        },
    }
    q = (topic or "").strip().lower()
    if field_kit and any(k in q for k in ("铁", "剑", "盾", "补给", "kit", "出征", "")):
        info["qd_field_kit"] = {
            "name": field_kit.get("name"),
            "description": field_kit.get("description"),
        }
    return json.dumps(info, ensure_ascii=False)


def lookup_waypoints(keyword: str = "", *, plugins_dir: str | Path | None = None) -> str:
    q = (keyword or "").strip().lower()
    plugins = _plugins_dir(plugins_dir)
    warps_dir = plugins / "Essentials" / "warps"

    def _load_warps() -> list[dict[str, Any]]:
        res = []
        try:
            resolved_plugins = plugins.resolve(strict=True)
            resolved_warps = warps_dir.resolve(strict=True)
            if not resolved_warps.is_dir() or not resolved_warps.is_relative_to(resolved_plugins):
                return res
        except OSError:
            return res
        entries: list[Path] = []
        with os.scandir(resolved_warps) as it:
            for entry in it:
                if entry.name.endswith(".yml"):
                    entries.append(Path(entry.path))
                    if len(entries) >= MAX_WARP_FILES:
                        break
        for fp in sorted(entries):
            d = _load_yaml(resolved_plugins, fp)
            if not isinstance(d, dict):
                continue
            name = str(d.get("name", fp.stem))
            wname = str(d.get("world-name", ""))
            if "folkways" in name.lower() or "folkways" in wname.lower() or "青穗里" in name:
                continue
            res.append({
                "id": name,
                "world": wname,
                "pos": [round(float(d.get("x", 0)), 1), round(float(d.get("y", 0)), 1), round(float(d.get("z", 0)), 1)],
            })
        return res

    warps = _cached(plugins, "warps_list", _load_warps) or []
    if "青穗" in q or "folkways" in q:
        return json.dumps({
            "exists": False,
            "note": "千灯纪不存在名为「青穗里」的地点或维度（已移除）。现居住区集中在「千灯新村」（出生点周边）与「千灯主城」(-543, 67, -439)。",
        }, ensure_ascii=False)

    if q:
        matched = []
        for w in warps:
            wid = w["id"].lower()
            aliases = _WARP_ALIASES.get(wid, ())
            if q in wid or q in w["world"].lower() or any(q in a.lower() or a.lower() in q for a in aliases):
                matched.append(w)
    else:
        matched = warps

    expedition_hits: list[dict[str, Any]] = []
    if not q or any(k in q for k in ("黑旗", "营地", "林营", "illager", "主线", "遗迹", "副本", "北")):
        expedition_hits.append({
            "id": "illager_camp",
            "names": ["黑旗营地", "黑旗林营", "林道黑旗"],
            "exists": True,
            "world": "world",
            "groundEntry": [-1645, 65, -2547],
            "expeditionApproach": [-1686, 66, -2552],
            "travelCommands": [
                "/mycli guild travel illager_camp（消耗8魔力，落西侧林道干地 -1686,66,-2552，向东步行约20格进营）",
                "/mycli dungeon travel illager_camp（消耗8魔力，直达地面外哨入口 -1645,65,-2547）",
            ],
            "nearestPublicWarp": "/mycli goto oasis（绿洲 -1887.5, 67, -1623.5，距营地约965格）",
        })
    return json.dumps({
        "warpUsage": "/mycli goto <地点ID>（消耗6魔力）；远征遗迹用 /mycli guild travel <遗迹ID> 或 /mycli dungeon travel <遗迹ID>（消耗8魔力）；从千灯云城用 /mycli cast home 归乡免耗魔。",
        "warps": matched[:15],
        "expeditionLandmarks": expedition_hits,
        "noFolkways": "没有青穗里，不要引导玩家往南去青穗里。",
    }, ensure_ascii=False)


def lookup_village_residents(keyword: str = "", *, plugins_dir: str | Path | None = None) -> str:
    q = (keyword or "").strip().lower()
    plugins = _plugins_dir(plugins_dir)
    roster = _cached(plugins, "roster", lambda: _load_json(plugins, plugins / "QiandengVoice" / "resident-roster.json")) or {}
    items = []
    for r in roster.get("residents", []):
        if not isinstance(r, dict):
            continue
        name = str(r.get("displayName", ""))
        body = r.get("body", {})
        rid = str(body.get("residentId", ""))
        world = str(body.get("world") or "minecraft:overworld")
        anchor = body.get("anchor")
        if q and q not in name.lower() and q not in rid.lower() and q not in str(r.get("personality", "")).lower():
            continue
        items.append({"id": rid, "name": name, "world": world, "anchor": anchor})
    special_npcs = [
        {
            "id": "route-ranger-gufeng",
            "name": "巡路人·顾风",
            "world": "minecraft:overworld",
            "anchor": [-1105.5, 64.0, -599.5],
            "note": "驻守千灯新村广场东侧，负责黑旗营地侦察、艾恩葛朗特一层与六章RPG主线引路。",
        }
    ]
    for sp in special_npcs:
        if not q or q in sp["name"].lower() or q in sp["id"].lower() or q in sp["note"].lower():
            items.insert(0, sp)
    return json.dumps({
        "hubNote": "千灯新村与千灯主城(world)及艾恩葛朗特起始之城(aincrad)均有各自居民、工坊和住宅；千灯云城目前暂不驻留NPC；没有青穗里。",
        "residents": items[:14],
    }, ensure_ascii=False)


def lookup_server_commands(topic: str = "", *, plugins_dir: str | Path | None = None) -> str:
    del plugins_dir
    q = (topic or "").strip().lower()
    matched = [c for c in _VERIFIED_COMMANDS if not q or q in c["cmd"].lower() or q in c["desc"].lower()]
    if not matched:
        matched = _VERIFIED_COMMANDS[:10]
    return json.dumps({
        "commands": matched[:12],
        "invalidCommands": ["/mycli class info（不存在）", "/mycli guild guide（不存在）"],
    }, ensure_ascii=False)


_TOOL_REGISTRY: dict[str, tuple[Callable[..., str], dict[str, Any]]] = {
    "lookup_classes_and_skills": (
        lookup_classes_and_skills,
        {
            "type": "function",
            "function": {
                "name": "lookup_classes_and_skills",
                "description": "查询服务器真实的RPG职业、技能名、冷却、通用生存魔法与可用技能指令。",
                "parameters": {
                    "type": "object",
                    "properties": {"query": {"type": "string", "description": "职业或技能关键词，如 knight、fortify、blink，可为空"}},
                },
            },
        },
    ),
    "lookup_dungeon_info": (
        lookup_dungeon_info,
        {
            "type": "function",
            "function": {
                "name": "lookup_dungeon_info",
                "description": "查询千灯纪真实副本与遗迹入口坐标、阶段数和准确首领名称（如 aincrad_01、illager_camp）。",
                "parameters": {
                    "type": "object",
                    "properties": {"dungeon_id": {"type": "string", "description": "副本ID或关键词，如 aincrad_01、起始层、illager_camp，可为空"}},
                },
            },
        },
    ),
    "lookup_guild_rules_and_quests": (
        lookup_guild_rules_and_quests,
        {
            "type": "function",
            "function": {
                "name": "lookup_guild_rules_and_quests",
                "description": "查询冒险者公会单槽接单规则、放弃/交付命令、tasks与guild区别、补给箱铁锭位置。",
                "parameters": {
                    "type": "object",
                    "properties": {"topic": {"type": "string", "description": "关键词，如 插队、abandon、铁锭、出征准备"}},
                },
            },
        },
    ),
    "lookup_waypoints": (
        lookup_waypoints,
        {
            "type": "function",
            "function": {
                "name": "lookup_waypoints",
                "description": "查询真实存在的公共传送点与坐标（并可核对某地名是否存在）。",
                "parameters": {
                    "type": "object",
                    "properties": {"keyword": {"type": "string", "description": "地点名或关键词，如 village、aincrad、cloud"}},
                },
            },
        },
    ),
    "lookup_village_residents": (
        lookup_village_residents,
        {
            "type": "function",
            "function": {
                "name": "lookup_village_residents",
                "description": "查询千灯新村、千灯主城与起始之城的真实居民分布、职务和位置。",
                "parameters": {
                    "type": "object",
                    "properties": {"keyword": {"type": "string", "description": "居民名、职业或地点关键词"}},
                },
            },
        },
    ),
    "lookup_server_commands": (
        lookup_server_commands,
        {
            "type": "function",
            "function": {
                "name": "lookup_server_commands",
                "description": "核对服务器真实有效的 /mycli 指令列表，避免提供不存在的命令。",
                "parameters": {
                    "type": "object",
                    "properties": {"topic": {"type": "string", "description": "功能关键词，如 guild、skills、dungeon"}},
                },
            },
        },
    ),
}

_ROLE_SCOPES: dict[str, tuple[str, ...]] = {
    "spawn-skill-guide": ("lookup_classes_and_skills", "lookup_dungeon_info", "lookup_server_commands"),
    "aincrad_mentor": ("lookup_classes_and_skills", "lookup_dungeon_info", "lookup_server_commands"),
    "trial-platform-manager": ("lookup_classes_and_skills", "lookup_dungeon_info", "lookup_server_commands"),
    "trial-recycle-merchant": ("lookup_classes_and_skills", "lookup_server_commands"),
    "guild-receptionist": ("lookup_guild_rules_and_quests", "lookup_dungeon_info", "lookup_waypoints", "lookup_server_commands", "lookup_village_residents"),
    "spawn-quest-guide": ("lookup_guild_rules_and_quests", "lookup_dungeon_info", "lookup_waypoints", "lookup_server_commands"),
    "spawn-welcome-guide": ("lookup_guild_rules_and_quests", "lookup_dungeon_info", "lookup_waypoints", "lookup_server_commands", "lookup_village_residents"),
    "xiaoyang": ("lookup_dungeon_info", "lookup_waypoints", "lookup_guild_rules_and_quests", "lookup_village_residents", "lookup_server_commands"),
    "aincrad_scout": ("lookup_dungeon_info", "lookup_waypoints", "lookup_server_commands"),
    "aincrad_archivist": ("lookup_dungeon_info", "lookup_waypoints", "lookup_server_commands"),
    "aincrad_guild": ("lookup_dungeon_info", "lookup_waypoints", "lookup_classes_and_skills"),
    "aincrad_blacksmith": ("lookup_dungeon_info", "lookup_waypoints", "lookup_classes_and_skills"),
    "botanist": ("lookup_village_residents", "lookup_waypoints", "lookup_dungeon_info", "lookup_guild_rules_and_quests"),
    "storyteller": ("lookup_village_residents", "lookup_waypoints", "lookup_dungeon_info", "lookup_guild_rules_and_quests", "lookup_server_commands"),
    "spawn-trade-guide": ("lookup_village_residents", "lookup_waypoints", "lookup_guild_rules_and_quests"),
}


def allowed_tool_names(resident_id: str) -> tuple[str, ...]:
    if resident_id in _ROLE_SCOPES:
        return _ROLE_SCOPES[resident_id]
    if resident_id.startswith("folkways-") or resident_id.startswith("village_") or resident_id.startswith("station_"):
        return ("lookup_village_residents", "lookup_waypoints", "lookup_dungeon_info", "lookup_server_commands")
    return ("lookup_village_residents", "lookup_waypoints", "lookup_dungeon_info", "lookup_server_commands")


def tool_schemas_for(resident_id: str) -> list[dict[str, Any]]:
    return [_TOOL_REGISTRY[name][1] for name in allowed_tool_names(resident_id) if name in _TOOL_REGISTRY]


def execute_tool(resident_id: str, name: str, raw_args: str | None, *, plugins_dir: str | Path | None = None) -> str:
    allowed = allowed_tool_names(resident_id)
    if name not in allowed or name not in _TOOL_REGISTRY:
        return json.dumps({"error": "tool_not_authorized_for_role", "tool": name}, ensure_ascii=False)
    fn = _TOOL_REGISTRY[name][0]
    arg_val = ""
    if raw_args:
        try:
            parsed = json.loads(raw_args)
            if isinstance(parsed, dict) and parsed:
                arg_val = str(next(iter(parsed.values())) or "")
        except Exception:
            arg_val = ""
    return fn(arg_val, plugins_dir=plugins_dir)
