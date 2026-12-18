type ProjectLabel = { key: string; name?: string; title: string };

// Only a declared name, exact design key or the subject of a goal title.
// Do not match arbitrary substrings of a design name or infer from proximity.
function labels(project: ProjectLabel): string[] {
  const subject = project.title.trim()
    .replace(/^(?:继续|完成|建造|搭建|补完|修建|修好|续建|补齐)\s*/u, '')
    .split(/[\s（(，,：:]|剩余|还剩|最后|补填|收尾|续建|施工|缺口|进度|未完成/u, 1)[0];
  const names = [project.key, project.name, project.title];
  if (subject && (!project.name || project.name.includes(subject))) names.push(subject);
  return names.flatMap(n => n && n.trim().length >= 2 ? [n.trim()] : []);
}

const question = /[?？“”「」"‘’]|吗|么|是不是|有没有|是否|要不要|能否|谁|还是缺|[吧呢]$/u;
const hypothetical = /如果|假如|要是|万一|一旦|的话|可能|好像|似乎|大概|估计|也许|不确定|不清楚|不知道|没核实|待确认|应该|恐怕|未必|不一定/u;
const indirect = /据说|听说|别人|[他她你]们?(?:说|提到|表示|的)|之前|以前|刚才|原本|本来|上次|曾经|刚刚|昨天/u;
const correction = /说错|看错|搞错|误会|更正|其实|并非|不是|不缺|不再缺|不对|说反了/u;
const shortage = /^(?:缺(?:料|材料|用料|物资)|(?:材料|用料|物资|料)(?:还|也|仍然|仍)?(?:不足|短缺|不够|没齐|没备齐))/u;
const ready = /^(?:材料|用料|物资|料)(?:都|已经|已|全|也|早已|现在|全部)*(?:够用|够了|备齐|准备好|备好|齐了|齐全|充足|足够|备够|到齐|凑齐)/u;

/** Recognise present first-party assertions only. Caller resolves project
 * uniqueness, world scope and current inventory before deciding delivery. */
export function projectSupplyClaim(text:string, project:ProjectLabel): 'short'|'ready'|undefined {
  const names = labels(project);
  for (const sentence of text.split(/[\n。！!；;]/u)) {
    if ([question,hypothetical,indirect,correction].some(re=>re.test(sentence.trim()))) continue;
    const clauses = sentence.split(/[，,]/u);
    for (const [i, raw] of clauses.entries()) {
      const clause = raw.trim().replace(/^(?:我(?:这边|的|在|自己|手上的)?|目前|现在|眼下|这边|至于)\s*/u, '');
      for (const name of names) {
        if (!clause.startsWith(name)) continue;
        const rest = clause.slice(name.length).trim().replace(/^(?:这边|那边|这里|那里|工地)?[：:]?\s*/u, '');
        const claim = (rest || clauses[i+1]?.trim() || '')
          .replace(/^(?:目前|现在|眼下|我|的|还|又|仍然|仍|已经|已|有点|因为)*/u, '');
        if (shortage.test(claim)) return 'short';
        if (ready.test(claim)) return 'ready';
      }
    }
  }
}
