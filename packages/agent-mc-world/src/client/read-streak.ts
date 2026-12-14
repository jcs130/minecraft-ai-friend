/** Bounded information progress shared by tool protocols. Selectors and
 * revisions are hashes of attested inputs and facts, never chat or timestamps. */
export class ReadStreak {
  private entries=new Map<string,{revision:string;requestId:string;attempts:number;at:number}>();
  streak=0;
  constructor(private options:{limit?:number;window?:number;ttlMs?:number}={}) {
    for(const key of ['limit','window','ttlMs'] as const) {
      const n=options[key];
      if(n!==undefined && (!Number.isSafeInteger(n)||n<1)) throw new Error('Invalid read-progress bound: '+key);
    }
  }
  get size(){return this.entries.size;}
  reset(){this.entries.clear();this.streak=0;}
  observe(selectorHash:string,revision:string,requestId:string,now:number) {
    if(!selectorHash || !revision || !requestId || !Number.isFinite(now)) return null;
    for(const[k,v]of this.entries) if(now<v.at || now-v.at>(this.options.ttlMs??900000))this.entries.delete(k);
    const previous=this.entries.get(selectorHash);
    if(previous?.requestId===requestId)return null;
    const same=previous?.revision===revision,attempts=same?previous.attempts+1:1;
    this.streak=same?this.streak+1:0;
    this.entries.delete(selectorHash);
    this.entries.set(selectorHash,{revision,requestId,attempts,at:now});
    while(this.entries.size>(this.options.limit??32))this.entries.delete(this.entries.keys().next().value!);
    return {attempts,streak:this.streak,repetitive:this.streak>=(this.options.window??4),newInformation:!same};
  }
}
