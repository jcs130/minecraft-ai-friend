// ---------------------------------------------------------------------------
// PWSR 暂态骨架(Persona–World State Reconciliation;准则见 docs/worlds.md「Persona–World 状态对账」)
// ---------------------------------------------------------------------------

/**
 * 一张 realm 域暂态表的登记项。
 *
 * PWSR 管理运行时的可计算投影，不持有个人记忆。目标表另由 GoalCheckpointBook
 * 保存有限的意图恢复记录；其余表的持久化由各自实现负责。
 * 于是每张表只需要交代三件事 —— **叫什么、清的时候怎么说、现状一行贡献什么**;
 * 命名空间归骨架管(换世界即换空间,旧数据留在旧空间**不删**),内容归表自己管。
 *
 * `T` 是这张表的数据本体;骨架只按 realm 键存放它,不理解里面装的是什么。
 */
export interface PwsrTableDecl<T> {
  /** 机器层键,命名空间内唯一 */
  key: string;
  /** 空表长什么样;切到一个没见过的 realm 时现造一份 */
  create: () => T;
  /**
   * 换世界公告里这张表那一句(「2 条目标」)。**表当时是空的就返回 null** ——
   * 空表不进公告,「暂态已清:」后面不该跟一串零。它同时是「这张表空不空」的唯一判据。
   */
  cleared: (data: T) => string | null;
  /** 「暂态:」现状一行里这张表那一段(「目标 0 条」);空表照样报,零是有信息的 */
  status: (data: T) => string;
  /** 全空时那句指路里点它的名字(工具名);缺省不点名 */
  hint?: string;
}

/**
 * 按 realmKey 隔离的内存暂态表；切换世界保留旧命名空间，切回时恢复访问。
 * 注册的表自动进入公告、现状行与控制台存储项。
 */
export class PwsrTables {
  /** 当前命名空间键;空串 = 还没认过世界(她在连上之前就登记的东西落在这里) */
  protected current = '';
  protected readonly spaces = new Map<string, Map<string, unknown>>();
  protected readonly decls: Array<PwsrTableDecl<unknown>> = [];

  /**
   * 登记一张表,拿回一个「当前命名空间那一份」的取数句柄。
   *
   * 句柄每次现取:换过命名空间之后同一个句柄自动指向新空间的那一份,
   * 调用方不必知道换过 —— 世界性失效因此不依赖任何调用方记得做什么。
   */
  register<T>(decl: PwsrTableDecl<T>): () => T {
    this.decls.push(decl as unknown as PwsrTableDecl<unknown>);
    return () => this.dataOf(this.space(this.current), decl);
  }

  /** 当前命名空间键(诊断与测试用;她那边永远只看见存档名) */
  get realm(): string {
    return this.current;
  }

  /**
   * 切到 `key` 这个命名空间。返回旧空间里各表「随旧世界下桌」的那几句(公告用);
   * 没换、或旧空间本来就空,返回空数组。**旧空间原样留着。**
   */
  switchTo(key: string): string[] {
    if (key === this.current) return [];
    const old = this.spaces.get(this.current);
    this.current = key;
    if (!old) return [];
    return this.decls
      .map((d) => {
        const data = old.get(d.key);
        return data === undefined ? null : d.cleared(data);
      })
      .filter((s): s is string => s !== null);
  }

  /**
   * 进服那一行现状:告知 + 指路,不是开机仪式(PWSR 收紧第一条)。
   * 全空时才附那句指路 —— 有东西在的时候她要的是清单,不是被催着去恢复。
   */
  statusLine(): string | null {
    if (this.decls.length === 0) return null;
    const space = this.space(this.current);
    const parts = this.decls.map((d) => d.status(this.dataOf(space, d)));
    const allEmpty = this.decls.every((d) => d.cleared(this.dataOf(space, d)) === null);
    if (!allEmpty) return `暂态:${parts.join('、')}`;
    const hints = this.decls.map((d) => d.hint).filter(Boolean);
    return `暂态:${parts.join('、')}——要接着上次干,从你的笔记里读回来重新登记`
      + `${hints.length > 0 ? `(${hints.join('、')})` : ''}`;
  }

  /** 控制台存储项的规模一行 */
  stat(): string {
    const space = this.space(this.current);
    const here = this.decls.map((d) => d.status(this.dataOf(space, d))).join('、') || '没有登记表';
    const others = [...this.spaces.keys()].filter((k) => k !== this.current).length;
    return `当前世界:${here}${others > 0 ? `;另有 ${others} 个旧世界的命名空间留着` : ''}`;
  }

  /** 一键清空:所有命名空间一起没(旧世界那几份也不留) */
  clear(): string {
    const n = this.spaces.size;
    this.spaces.clear();
    return n > 0 ? `暂态已清空(${n} 个世界命名空间)` : '暂态本来就是空的';
  }

  protected space(key: string): Map<string, unknown> {
    let s = this.spaces.get(key);
    if (!s) {
      s = new Map();
      this.spaces.set(key, s);
    }
    return s;
  }

  protected dataOf<T>(space: Map<string, unknown>, decl: PwsrTableDecl<T>): T {
    let data = space.get(decl.key) as T | undefined;
    if (data === undefined) {
      data = decl.create();
      space.set(decl.key, data);
    }
    return data;
  }
}

/**
 * 语义写之后那句提醒(PWSR 生命周期第 3 条)。**只跟增/删/改**:进度数字、位置
 * 这类高频机械变化绝不催写 memory(收紧第二条),频繁 memory 操作伤实时性。
 *
 * 目标(mc_goal)与路标(mc_map)共用同一句:两张表在她那边是同一件事 ——
 * 系统这边的登记会丢,笔记那边才过夜。两处说法不一样只会让她以为规矩不一样。
 */
export const PWSR_OVERNIGHT_NOTE = '(临时登记,重启和换世界会丢;要过夜自己记进笔记。)';
