import { ActionWindow } from '../../core/action-feedback.ts';
import { DIRECTIONS, DIRECTION_ZH, type Direction } from '../../core/terrain.ts';
import { parseTypedChoice } from '../../core/support/typed-decision.ts';
import type { ToolDef, ToolOutcome, WorldHost, WorldRequestFacts } from './contracts.ts';

const headings = Object.keys(DIRECTIONS) as Direction[];
const schema = {
  type: 'object', additionalProperties: false, properties: {
    direction: { type: 'string', enum: headings, description: '探索方位，北−Z 南+Z 东+X 西−X。已知终点用 at。' },
    distance: { type: 'integer', minimum: 4, maximum: 256, description: '方位探索的距离（格），默认 32。' },
    at: { type: 'array', minItems: 2, maxItems: 3, items: { type: 'integer' }, description: '目的地 [x,z] 或精确落脚格 [x,y,z]，不是起点。容器用 take/stow/use，靠近用 goto.within。按方向探路省略 at。' },
    goal: { type: 'string', maxLength: 160, description: '本次探索意图，如寻找可落脚的林地。' },
  },
};
interface Destination { id: string; label: string; at: number[] }
type Parsed = { goal: string; destinations: Destination[] } | { error: string };
// Only an explicit numeric height is a clue. Preserve the documented [x,z]
// contract for deliberate travel, even if the user also mentions a height.
function heightRequest(goal:string) {
  const m=/(?:\by(?![a-z])|海拔|高度|标高|elevation|altitude)\s*(?:≥|>=|=|为|到|[:：]|至少|不低于|at least)?\s*(-?\d{1,4})(?![\d.])/iu.exec(goal);
  return m ? Number(m[1]) : undefined;
}
function heightAsDepth(intent:Extract<Parsed,{goal:string}>,position:readonly number[]):ToolOutcome|undefined {
  const target=intent.destinations[0],y=heightRequest(intent.goal);
  if(y===undefined||target?.id!=='destination'||target.at.length!==2||
     /\bz\s*[=:：]?\s*-?\d|[（(\[]\s*x\s*[,，]\s*z\s*[）)\]]|水平坐标|横坐标|纵坐标/iu.test(intent.goal))return;
  const [x,z]=target.at as [number,number];
  const dx=x-position[0]!,dz=z-position[2]!;
  if(Math.abs(dz)<128||Math.abs(dx)>32||Math.abs(z-y)>8||Math.abs(position[1]!-y)>64)return;
  const text='未出发。二维 [x,z] 的第二项是 Z='+z+'，会横走约 '+Math.round(Math.hypot(dx,dz))+
    ' 格，并不能指定 Y='+y+'。就近找坡可只传 explore.goal，已核实落脚格用 [x,y,z]。确要远行可在 goal 写明 Z='+z+'。';
  return {failed:true,text,data:{status:'invalid_arguments',executed:false,reason:'arguments.explore',
    errors:[{path:'/explore/at/1',expected:'z coordinate, not y',problem:'ambiguous_height'}]},
    meta:{admission:{accepted:false,dispatched:false,kind:'correction',rule:'arguments.explore'}}};
}
// A literal destination is evidence of conflicting intent, never authority
// to substitute a goto. Only challenge an unambiguous, near-opposite leg.
// Bearings, deliberate detours, multiple waypoints and explicit at stay exact.
function conflictingHeading(intent:Extract<Parsed,{goal:string}>,position:readonly number[]):ToolOutcome|undefined {
  const {goal,destinations}=intent, leg=destinations[0];
  if (destinations.length!==1 || !leg || leg.id==='destination' ||
      /绕|迂回|避开|避让|折返|途经|经由|中转|先向|先往|先退|反向|detour|\bvia\b|waypoint|avoid/iu.test(goal)) return;
  const match=/^(?:沿已知路线|按原路|直接|径直|现在|请)?(?:前往|返回|回到|直达|抵达|走到|go to|head to|return to)\s*([（(\[])\s*(-?\d{1,8})\s*[,，]\s*(-?\d{1,8})\s*(?:[,，]\s*(-?\d{1,8})\s*)?([）)\]])/iu.exec(goal);
  if (!match || !['()','（）','[]'].includes(match[1]!+match[5]!) ||
      /[（(\[]\s*-?\d/u.test(goal.slice(match[0].length))) return;
  const x=Number(match[2]), z=Number(match[4]??match[3]);
  if (Math.abs(x)>=30_000_000 || Math.abs(z)>=30_000_000) return;
  const sx=Math.floor(position[0]!), sz=Math.floor(position[2]!);
  const dx=x-sx, dz=z-sz, vx=leg.at[0]!-sx, vz=leg.at[1]!-sz;
  const distance=Math.hypot(dx,dz), stride=Math.hypot(vx,vz);
  if (Math.min(distance,stride)<16 || dx*vx+dz*vz> -0.85*distance*stride) return;
  const example={explore:{at:[x,z]}};
  const text='未出发。'+leg.label+'，与所写终点方向相反，水平距离将从约'+Math.round(distance)+
    '增至'+Math.round(Math.hypot(dx-vx,dz-vz))+'格。北−Z 南+Z 东+X 西−X。核实同世界后，接近终点可用 '+
    JSON.stringify(example)+'，只要求水平接近。确需绕行请写明绕行意图。';
  return {failed:true,text,data:{status:'invalid_arguments',executed:false,reason:'arguments.explore',
    correction_choices:[example], errors:[{path:'/explore/direction',expected:'bearing toward stated destination or an explicit detour',problem:'opposite_heading'}]},
    meta:{admission:{accepted:false,dispatched:false,kind:'correction',rule:'arguments.explore'}}};
}
function candidates(value: unknown, position: readonly number[]): Parsed {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'explore 需要对象' };
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !Object.hasOwn(schema.properties,k))
    || (v.goal !== undefined && (typeof v.goal !== 'string' || v.goal.length > 160)))
    return { error: 'explore 仅接受 goal、direction、distance 或 at' };
  const goal = typeof v.goal === 'string' && v.goal.trim() ? v.goal.trim() : '探查周边';
  if (v.at !== undefined) {
    if (v.direction !== undefined || v.distance !== undefined || !Array.isArray(v.at)
      || ![2,3].includes(v.at.length) || !v.at.every(Number.isSafeInteger)) return { error: '固定终点请单独给 at:[x,z] 或 [x,y,z]' };
    return { goal, destinations: [{ id:'destination', at:[...v.at], label:'前往指定位置 ' + v.at.join(',') }] };
  }
  const height=heightRequest(goal);
  const near=!v.direction&&height!==undefined&&height>position[1]!&&height-position[1]!<=12;
  const distance = v.distance === undefined ? (near?8:32) : v.distance;
  if (typeof distance !== 'number' || !Number.isInteger(distance) || distance < 4 || distance > 256)
    return { error:'distance 需要 4 到 256 之间的整数格数' };
  if (v.direction !== undefined && !headings.includes(v.direction as Direction)) return { error:'direction 需要标准罗盘方位' };
  const directions: Direction[] = v.direction ? [v.direction as Direction] : ['north','east','south','west'];
  return { goal, destinations: directions.map(id => {
    const [x,z] = DIRECTIONS[id], length = Math.hypot(x,z);
    const at = [Math.floor(position[0]!) + Math.round(distance*x/length), Math.floor(position[2]!) + Math.round(distance*z/length)];
    return { id, at, label:DIRECTION_ZH[id] + '，约' + distance + '格，到 ' + at.join(',') };
  }) };
}
type Sample = NonNullable<WorldRequestFacts['decisionStability']>;
function current(f: WorldRequestFacts | null): Sample | null {
  const s=f?.decisionStability;
  if (!s?.route || !s.dimension || s.position?.length!==3 || !s.position.every(Number.isFinite)
      || !Number.isFinite(s.sampledAtMs) || Date.now()-s.sampledAtMs>15_000 || s.sampledAtMs>Date.now()+1000
      || !Array.isArray(s.route.waiting) || !Number.isSafeInteger(s.route.generation)
      || !Number.isSafeInteger(s.route.positionEpoch)
      || (s.route.worldRevision!==undefined && (!Number.isSafeInteger(s.route.worldRevision) || s.route.worldRevision<0))) return null;
  return s;
}
function available(f: WorldRequestFacts | null): Sample | null {
  const s = current(f), r = s?.route;
  const action = f?.decision?.state.action as { task?:unknown; queued?:number } | undefined;
  if (!r || !action || action.task !== null || action.queued !== 0
    || r.task || r.waiting.length || r.hold || r.fighting || r.environment || r.windowOpen || r.cursorOccupied) return null;
  return s;
}
function refused(reason: string, failed = true): ToolOutcome {
  return { text:reason, ...(failed ? { failed:true as const } : {}), data:{ status:'not_dispatched', executed:false } };
}

/** Only reconstruct verified geometry. Do not reflect free text, discard other
 * steps/queue instructions, or silently convert movement into a decision. */
type RouteShape = {explore:Record<string,unknown>};
function routeAlternatives(value: unknown): RouteShape[] | undefined {
  if (!value || typeof value!=='object' || Array.isArray(value)) return;
  const {at,goal,...heading}=value as Record<string,unknown>;
  if (at===undefined || (heading.direction===undefined && heading.distance===undefined)) return;
  // Reuse the parser on both alternatives. No copied goal, guessed distance,
  // dropped unknown fields or implied dispatch when the caller must choose.
  if ('error' in candidates({at,goal},[0,0,0]) || 'error' in candidates({...heading,goal},[0,0,0])) return;
  return [{explore:{at}},{explore:heading}];
}
function isOrigin(at: unknown, position: readonly number[]) {
  if (!Array.isArray(at) || (at.length!==2 && at.length!==3)) return false;
  const feet=position.map(Math.floor);
  return at[0]===feet[0] && at.at(-1)===feet[2] && (at.length===2 || at[1]===feet[1]);
}
function invalidExplore(hint: string, path: string, value?: unknown, position?: readonly number[]): ToolOutcome {
  const choices=routeAlternatives(value);
  if (choices && position && isOrigin(choices[0]!.explore.at,position)) {
    const example=choices[1]!;
    return {failed:true,
      text:'at 是终点，所填坐标就在脚下。起点自动读取。按所填方向探索可用 '+JSON.stringify(example)+'，保留原意再提交。本次未执行。',
      data:{status:'invalid_arguments',executed:false,reason:'arguments.explore',correction_choices:[example],
        errors:[{path,expected:'omit at for directional travel',problem:hint}]},
      meta:{admission:{accepted:false,dispatched:false,kind:'correction',rule:'arguments.explore'}}};
  }
  if(choices) return {
    failed:true,
    text:'探路只能选一个顶层写法。固定落点用 '+JSON.stringify(choices[0])+'，按方位找路用 '+JSON.stringify(choices[1])
      +'。按原意二选一，可在 explore 内保留 goal。不要放进 steps。未执行。',
    data:{status:'invalid_arguments',executed:false,reason:'arguments.explore',correction_choices:choices,
      errors:[{path,expected:'explore.at OR explore.direction/distance',problem:hint}]},
    meta:{admission:{accepted:false,dispatched:false,kind:'correction',rule:'arguments.explore'}},
  };
  let example: {explore:Record<string,unknown>} | undefined;
  if (value && typeof value === 'object' && !Array.isArray(value) && !('error' in candidates(value,[0,0,0]))) {
    const v=value as Record<string,unknown>;
    const geometry=Object.fromEntries(Object.entries(v).filter(([k])=>k!=='goal'));
    if (Object.keys(geometry).length) example={explore:geometry};
  }
  return {failed:true,text:hint+(example ? ' 仅格式参考 '+JSON.stringify(example) : ' 传 direction 与 distance，或单独传 at。'),
    data:{status:'invalid_arguments',executed:false,reason:'arguments.explore',
      errors:[{path,expected:'top-level explore',problem:hint}],
      ...(example?{minimal_legal_example:example}:{})},
    meta:{admission:{accepted:false,dispatched:false,kind:'correction',rule:'arguments.explore'}}};
}

/** Short syntax for hosts that enable this decorator and budget their own catalog. */
export const EXPLORATION_ACTION_OUTLINE = 'steps非空含skill。No steps[i].queue. standalone explore 顶层禁queue。{"explore":{"direction":"east","distance":32}}或只传 at {"explore":{"at":[12,34]}}。';

/** The chooser supplies one endpoint. The ordinary native body task owns every pathfinder waypoint and terminal. */
export function explorationActions(getHost: () => WorldHost | null, facts: () => WorldRequestFacts | null,
  getProvider: () => string | undefined) {
  let deciding = false;
  const gate = new ActionWindow();
  return (tool: ToolDef): ToolDef => {
    const properties = tool.parameters.properties as Record<string,unknown>;
    // Preserve the native skill prefix for narrow MCP description budgets.
    return { ...tool, description: tool.description + ' ' + EXPLORATION_ACTION_OUTLINE,
      parameters: { ...tool.parameters, required: [], properties: { ...properties, explore:schema } },
      handler: async (args,ctx) => {
        // The optional exploration decorator owns this syntax. Never suggest
        // this option on hosts where only native steps are available.
        if (Array.isArray(args.steps) && !Object.hasOwn(args, 'explore')) {
          const index=args.steps.findIndex(step=>step && typeof step==='object' && !Array.isArray(step)
            && (step.skill==='explore' || (step.skill==='goto' && !Object.hasOwn(step,'at') && Object.hasOwn(step,'direction'))));
          if (index>=0) {
            const step=args.steps[index];
            if (args.steps.length!==1 || Object.keys(args).some(key => key !== 'steps')) {
              // Replacing a queued step with a chooser request could silently lose
              // the caller's priority, preconditions or mode. No runnable substitute.
              return invalidExplore('探路只收顶层 explore，不能与 steps、queue 同传。保留分步或排队意图时请用真实坐标的 goto。整单未执行。',`/steps/${index}/skill`);
            }
            const {skill:_,...v}=step;
            const value=Object.keys(v).length===1 && Object.hasOwn(v,'explore') ? v.explore : v;
            return invalidExplore('探路是顶层 explore，不能写成 steps 中的技能。goto 只收坐标。本次未执行。','/steps/0/skill',value);
          }
        }
        if (!Object.hasOwn(args,'explore')) {
          if (Object.hasOwn(args,'direction') && Object.keys(args).every(k=>Object.hasOwn(schema.properties,k))) {
            return invalidExplore('方向和距离放在顶层 explore 对象内。本次未执行。','/direction',args);
          }
          return tool.handler(args,ctx);
        }
        if (Object.keys(args).some(k=>k!=='explore' && k!=='lessonRef')) {
          return invalidExplore('探路单独传 explore，不混入 steps 或 queue。本次未执行。','/explore');
        }
        const host=getHost(), initial=facts(), scene=available(initial);
        // Exploration is a decision decorator, ahead of the native mc_do
        // handler. Account for its own denials without inventing a task ID.
        const snapshot=scene??current(initial), route=snapshot?.route;
        const scope=JSON.stringify([snapshot?.identity,snapshot?.dimension,route?.generation,route?.positionEpoch,route?.worldRevision]);
        const action=initial?.decision?.state.action as {task?:unknown;queued?:number}|undefined;
        const pendingRoute=!!(route?.task || route?.waiting.length || action?.task || (action?.queued??0)>0);
        // A running or queued task promises a terminal event. A window, combat
        // or a reflex may need intervention even while the same task is held.
        const recovery=route && (route.windowOpen || route.cursorOccupied
          ? '窗口或光标被占用，先核实并处理窗口'
          : route.fighting || route.environment || route.hold
            ? '身体正由自动动作占用，保留现有任务，等解除后再判断' : undefined);
        const awaitingRoute=!scene && !!route && !recovery && pendingRoute;
        const obstruction=recovery ?? (awaitingRoute ? '已有任务进行或排队，终态会主动送达' : undefined);
        const blocked=gate.check(scope,'explore',!!obstruction);
        if(blocked)return blocked;
        if(obstruction) {
          const outcome:ToolOutcome={failed:true,text:obstruction+'。本次未探路，无需轮询或重交。',
            data:{status:'not_dispatched',code:'body_busy',executed:false,sent:false,retryable:false,
              ...(awaitingRoute?{terminal:true}:{}),goal_completed:false}};
          return {...outcome,feedback:gate.note(scope,'explore',outcome)};
        }
        if (!scene) return refused('当前身体或位置未就绪；沿用现有动作。');
        const before=structuredClone(scene);
        if (!before.position || !before.route) return refused('当前缺少探路起点。');
        const intent=candidates(args.explore,before.position);
        if ('error' in intent) return invalidExplore(intent.error,'/explore',
          Object.keys(args).length===1 ? args.explore : undefined,before.position);
        const correction=heightAsDepth(intent,before.position) ?? conflictingHeading(intent,before.position);
        if(correction)return correction;
        // Preserve explicit travel. A matching vertical goal with no geometry
        // may also consider the same verified rise as an open survey.
        const rise=initial?.higherGround,keys=Object.keys(args.explore as object);
        const open=keys.length===0;
        const matching=rise&&keys.length===1&&keys[0]==='goal'&&heightRequest(intent.goal)===rise.minimumY;
        if(rise&&(open||matching)&&Array.isArray(rise.at)&&
          rise.at.length===3&&rise.at.every(Number.isSafeInteger)&&rise.at[1]>before.position[1]!&&
          Number.isSafeInteger(rise.minimumY)&&rise.minimumY>before.position[1]!&&
          Math.hypot(rise.at[0]-before.position[0]!,rise.at[1]-before.position[1]!,rise.at[2]-before.position[2]!)<=20){
          intent.destinations.unshift({id:'uphill',at:[...rise.at],label:'登高途中可见较高落点 ['+rise.at+']，通路待验'});
          if(open)intent.goal='探索通往 Y≥'+rise.minimumY+' 的坡面，优先升高，不推定已到达';
        }
        const target=intent.destinations[0];
        if (target?.id==='destination' && isOrigin(target.at,before.position)) {
          const key='origin/'+target.at.join(',');
          const stop=gate.check(scope,key,true);
          if (stop) return stop;
          const result: ToolOutcome={failed:true,text:'at 是目的地，当前位置已经满足。本次未选路或移动。按方位探路时省略 at，另传 direction 和 distance。',
            data:{status:'noop',executed:false,code:'navigation.already-satisfied',reason:'at_current_position',goal_completed:false}};
          return {...result,feedback:gate.note(scope,key,result)};
        }
        if (deciding) return refused('上一条探路选择正在进行。');
        if (!host?.decisions) return refused('当前宿主没有快决策服务；可直接用 goto 前往指定位置。');
        deciding=true;
        let submitted=false;
        try {
          const timeout=AbortSignal.timeout(3500);
          const signal=ctx.signal ? AbortSignal.any([ctx.signal,timeout]) : timeout;
          signal.throwIfAborted();
          const options=Object.fromEntries(intent.destinations.map(d=>[d.id,d.label]));
          const criteria={...options,hold:'当前条件需要先处理别的事情，暂缓出发'};
          const terrain=initial?.parts?.find(p=>p.key==='terrain')?.text.slice(0,450) ?? null;
          const request=host.decisions.request({state:{ goal:intent.goal, origin:before.position, dimension:before.dimension,
            terrain, risks:before.route.risks, health:before.health, destinations:intent.destinations },
            questions:{ action:{type:'choice',instructions:'根据探索意图和实测地形选择一个方向或终点。未观测地区由寻路器探索；有当前阻碍需处理才暂缓。',criteria} } },
            {provider:getProvider(),timeoutMs:3500,signal,correlationId:ctx.callId});
          let cancel: () => void = () => {};
          const abort = new Promise<never>((_,reject)=>{ cancel=()=>reject(signal.reason);signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel(); });
          const result=await Promise.race([request,abort]).finally(()=>signal.removeEventListener('abort',cancel));
          const choice=parseTypedChoice(result.answers.action,Object.keys(criteria));
          if (!choice) return refused('系统一返回了无效方向，尚未出发。');
          if (choice.choice==='hold') return refused('系统一选择暂缓；身体没有出发。',false);
          const endpoint=intent.destinations.find(d=>d.id===choice.choice)!;
          const updated=facts(), now=available(updated);
          if (signal.aborted || getHost()!==host || !now?.position || !now.route || now.dimension!==before.dimension
            || (endpoint.id==='uphill' && (updated?.higherGround?.minimumY!==rise?.minimumY ||
               JSON.stringify(updated?.higherGround?.at)!==JSON.stringify(endpoint.at)))
            || JSON.stringify(now.identity)!==JSON.stringify(before.identity) || now.route.generation!==before.route.generation
            || now.route.positionEpoch!==before.route.positionEpoch || now.route.worldRevision!==before.route.worldRevision
            || JSON.stringify(now.route.risks)!==JSON.stringify(before.route.risks)
            || Math.hypot(...now.position.map((x,i)=>x-before.position![i]!))>1.5)
            return refused('选择期间位置、连接或身体状态已改变；旧目的地未提交。');
          const info={ skill:'goto', choice:choice.choice, at:endpoint.at, origin:before.position, dimension:before.dimension, model:result.model??null };
          submitted=true;
          const reply=await tool.handler({...(args.lessonRef!==undefined ? {lessonRef:args.lessonRef} : {}),steps:[{skill:'goto',at:endpoint.at,dimension:before.dimension,
            ...(endpoint.at.length===3 ? {exact:true} : {})}],queue:'append',explorationOrigin:{
              position:before.position,dimension:before.dimension,generation:before.route.generation,epoch:before.route.positionEpoch,
              ...(endpoint.id!=='destination' && {directional:true}),
              ...(Object.hasOwn(args.explore as object,'goal') && endpoint.id!=='destination' && endpoint.id!=='uphill'
                && intent.goal.length<=64 && {landmarkName:intent.goal}),
              ...(before.route.worldRevision!==undefined && {worldRevision:before.route.worldRevision})
            }}, {...ctx,attribution:{...ctx.attribution,controller:'system1'}});
          const outcome=typeof reply==='string' ? {text:reply} : reply;
          return {...outcome,text:'快决策选择 '+endpoint.label+'。'+outcome.text,
            data:{...outcome.data,exploration:info}};
        } catch (error) {
          const reason=error instanceof Error ? error.message : String(error);
          if (submitted) return {text:'寻路受理回执中断，请核对现有任务后再决定是否重试。'+reason,
            failed:true,data:{status:'admission_unknown',executed:null}};
          return refused('系统一选路未完成：'+reason);
        } finally { deciding=false; }
      } };
  };
}
