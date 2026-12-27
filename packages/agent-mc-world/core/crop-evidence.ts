/** Pure projections. Read only a visible target (or visible plant above
 * the requested farmland), never estimate readiness from elapsed time. */
export const CROP_MAX_AGE: Record<string,number>={wheat:7,carrots:7,potatoes:7,beetroots:3};
export const CROP_SCAN_DISTANCE=16;

export function observedCropAge(name:string,age:unknown) {
  if (!Object.hasOwn(CROP_MAX_AGE,name)) return null;
  const max=CROP_MAX_AGE[name]!;
  const value=typeof age==='string' && /^[0-9]$/.test(age) ? Number(age) : age;
  return typeof value==='number' && Number.isInteger(value) && value>=0 && value<=max
    ? {value,max} : null;
}

type Cell=[number,number,number];
type CropSample={at:Cell;block:string;age:number;max:number;mature:boolean};

export function observedCrop(at:Cell,block:string,age:unknown):CropSample|undefined {
  const reading=observedCropAge(block,age);
  if (reading) return {at,block,age:reading.value,max:reading.max,mature:reading.value===reading.max};
}

/** The plant changes the observation revision. Bag contents are a different
 * read, so never put them in that revision or a reusable observation. */
export function cropDecision(summary:Record<string,unknown>,heldWheat:()=>{count:number;reserved:number}|undefined):string|undefined {
  if (summary.kind!=='sites' || !Array.isArray(summary.sites)) return;
  const rows=summary.sites as {crop?:CropSample}[];
  const sample=rows.find(r=>r.crop?.mature)?.crop??rows.find(r=>r.crop)?.crop;
  if (!sample) return;
  const stage=sample.block+' ['+sample.at+'] '+sample.age+'/'+sample.max;
  const action=sample.mature ? '可收。核对权限后 harvest 用此格，留种补种'
    : '未熟。先做附近别的事，别踩跳。'+CROP_SCAN_DISTANCE+'格内成熟会随下一批报告，再核对';
  if (sample.block!=='wheat') return stage+'，'+action+'。';
  const stock=heldWheat();
  let bag='';
  if (stock && [stock.count,stock.reserved].every(n=>Number.isSafeInteger(n)&&n>=0)) {
    const free=Math.max(0,stock.count-stock.reserved);
    bag='随身小麦'+stock.count+(stock.reserved?'，目标预留'+stock.reserved:'')+
      (free<3?'，另做一份还差'+(3-free):'，余量够一份原料')+'。';
  }
  return stage+'，'+action+'。'+bag+'原版面包用3小麦 craft，勿烧小麦；以本服配方为准。';
}
