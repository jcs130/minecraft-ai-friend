"""本地玩具场景。只有模拟的计划、体力、学习记录和事件，没有模型或服务器连接。"""
from dataclasses import dataclass, replace

@dataclass(frozen=True)
class Snapshot:
    generation: int = 4
    revision: int = 8
    fraction: float = 0.35
    ally: str = 'crew_02'
    consent: bool = True
    in_range: bool = True
    has_sight: bool = True
    available: bool = True
    mana: int = 20
    ready: bool = True
    learned: tuple = ('care',)
    equipped: str = 'raincoat_7'

# 模拟模型从服务器提供的选项中选出这份计划。
# 选课与换装是独立请求，此处演示完成两者后的临场行动。
PLAN = dict(generation=4, revision=8, valid_until=170, ally='crew_02',
            reaction='care_at_40', item='raincoat_7')
STYLES = {'care_at_40': 0.4, 'care_at_60': 0.6, 'hold': 0.0}

def decision(p, s, tick):
    if tick >= p['valid_until'] or (p['generation'], p['revision']) != (s.generation, s.revision):
        return 'old_plan'
    if p['reaction'] not in STYLES or p['item'] != s.equipped or 'care' not in s.learned:
        return 'unavailable'
    if not s.available or not s.consent or s.ally != p['ally']:
        return 'denied'
    if not s.in_range or not s.has_sight or not s.ready or s.mana < 8:
        return 'wait'
    if not (0 < s.fraction <= STYLES[p['reaction']]):
        return 'wait'
    return 'reserve'

class Ledger:
    # 单角色、单线程演示。正式服需要数据库事务、请求参数指纹、控制代次与超时对账。
    def __init__(self):
        self.mana = 20
        self.records = {}
        self.pending = None
        self.until = 0

    def reserve(self, key, p, s, tick):
        if key in self.records:
            return 'seen'
        if self.pending or self.until > tick:
            return 'busy'
        status = decision(p, replace(s, mana=self.mana), tick)
        if status == 'reserve':
            self.pending = (key, s.generation, s.ally)
            self.records[key] = 'pending'
            self.mana -= 8
            self.until = tick + 40
        return status

    def observe(self, key, generation, ally, signal, health_gain):
        # signal 假定桥接端已经验证施法者、技能与请求号。API 返回 true 不构成 signal。
        if self.pending != (key, generation, ally):
            return 'unrelated'
        if signal == 'confirmed_no_effect' and health_gain == 0:
            self.mana += 8
            result = 'cancelled'
        elif signal == 'matched_effect' and health_gain > 0:
            result = 'applied'
        else:
            return 'reconcile'
        self.records[key] = result
        self.pending = None
        return result

def check():
    s = Snapshot()
    cases = [('old_plan',dict(generation=5)), ('old_plan',dict(revision=9)),
             ('unavailable',dict(learned=())), ('unavailable',dict(equipped='')),
             ('denied',dict(ally='stranger')), ('denied',dict(consent=False)),
             ('denied',dict(available=False)), ('wait',dict(fraction=0.95)),
             ('wait',dict(fraction=0)), ('wait',dict(in_range=False)),
             ('wait',dict(has_sight=False)), ('wait',dict(ready=False)), ('wait',dict(mana=7))]
    for expected, changes in cases:
        assert decision(PLAN, replace(s, **changes), 100) == expected
    assert decision(PLAN,s,170) == 'old_plan'
    assert decision(dict(PLAN, reaction='unknown'), s, 100) == 'unavailable'
    assert decision(dict(PLAN, reaction='hold'), s, 100) == 'wait'
    assert decision(dict(PLAN, reaction='care_at_60'),replace(s, fraction=0.54),100) == 'reserve'
    book = Ledger()
    assert book.reserve('a', PLAN, s, 100) == 'reserve' and book.mana == 12
    assert book.reserve('a', PLAN, s, 101) == 'seen'
    assert book.reserve('b', PLAN, s, 103) == 'busy'
    assert book.observe('a', 4, s.ally, 'api_true', 0) == 'reconcile'
    assert book.observe('a', 5, s.ally, 'matched_effect', 4) == 'unrelated'
    assert book.observe('a', 4, 'other', 'matched_effect', 4) == 'unrelated'
    assert book.observe('a', 4, s.ally, 'matched_effect', 0) == 'reconcile'
    assert book.observe('a', 4, s.ally, 'matched_effect', 4) == 'applied'
    assert book.observe('a', 4, s.ally, 'matched_effect', 4) == 'unrelated'
    assert book.reserve('b', PLAN, s, 112) == 'busy'
    assert book.reserve('b', PLAN, s, 145) == 'reserve' and book.mana == 4
    assert book.observe('b', 4, s.ally, 'confirmed_no_effect', 0) == 'cancelled'
    assert book.mana == 12 and book.pending is None
    print('PASS', book.records, 'mana', book.mana)

if __name__ == '__main__':
    check()
