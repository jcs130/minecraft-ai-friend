/** Vanilla profession registry. A profession identifies neither an entity
 * nor an offer. Adapters can use this list to label observed metadata. */
export const villagerProfessions = Object.freeze([
  ['none','还没有职业'],['armorer','盔甲匠'],['butcher','屠夫'],['cartographer','制图师'],
  ['cleric','牧师'],['farmer','农民'],['fisherman','渔夫'],['fletcher','制箭师'],
  ['leatherworker','皮匠'],['librarian','图书管理员'],['mason','石匠'],['nitwit','傻子'],
  ['shepherd','牧羊人'],['toolsmith','工具匠'],['weaponsmith','武器匠'],
].map(([id,label])=>Object.freeze({id,label,trader:id!=='none'&&id!=='nitwit'})));

export function tradingProfession(input:string){
  const key=input.toLowerCase().replace(/^minecraft:/u,'');
  return villagerProfessions.find(p=>p.trader&&(p.id===key||p.label===key));
}
