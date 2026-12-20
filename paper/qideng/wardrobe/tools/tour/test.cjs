// Exercise only the display controller with in-memory test doubles. No browser, I/O playback, or network.
const fs=require('node:fs'), vm=require('node:vm'), path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'tour.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
function stub(){
 const listeners={};
 return {hidden:false,style:{},dataset:{},values:{},setAttribute(k,v){this.values[k]=v},addEventListener(k,f){listeners[k]=f},
 emit(k,arg={}){return listeners[k](arg)},focus(){this.focused=true},pause(){this.playing=false},async play(){this.playing=true}};
}
const mocks=n=>Array.from({length:n},stub);
const tabs=mocks(5),photos=mocks(5),voices=mocks(6),buttons=mocks(6),bars=mocks(6),label=stub(),document=stub(),window=stub();
const groups={'.tabs button':tabs,'figure':photos,'audio':voices,'.track':buttons,'.bar':bars};
document.querySelectorAll=q=>groups[q]; document.querySelector=q=>{assert.equal(q,'#playerstatus');return label};
buttons.forEach((x,i)=>x.dataset.name=['林汐','苏璃','薇拉','米娅','巴顿','艾伦'][i]);
const script=new vm.Script(source);script.runInNewContext({window,document});
(async()=>{
 for(let i=0;i<tabs.length;i++){
  tabs[i].emit('click');assert.equal(photos.filter(p=>!p.hidden).length,1);assert(!photos[i].hidden);
  assert.equal(tabs[i].values['aria-pressed'],'true');
 }
 tabs[4].emit('keydown',{key:'ArrowRight',preventDefault(){}});assert(tabs[0].focused&&!photos[0].hidden);
 tabs[0].emit('keydown',{key:'ArrowLeft',preventDefault(){}});assert(tabs[4].focused&&!photos[4].hidden);
 for(let i=0;i<voices.length;i++){
  await buttons[i].emit('click');assert.equal(voices.filter(x=>x.playing).length,1);assert(voices[i].playing);
  assert(label.textContent.includes(buttons[i].dataset.name));voices[i].currentTime=.5;voices[i].duration=2;voices[i].emit('timeupdate');assert.equal(bars[i].style.width,'25%');
 }
 const n=5;
 voices[n].ended=true;voices[n].emit('ended');assert.equal(voices.filter(x=>x.playing).length,0);assert(label.textContent.includes('结束'));
 await buttons[1].emit('click');await buttons[1].emit('click');assert(!voices[1].playing);
 await buttons[3].emit('click');document.hidden=true;document.emit('visibilitychange');assert(!voices[3].playing);
 await buttons[2].emit('click');document.emit('keydown',{key:'Escape'});assert(!voices[2].playing);
 await buttons[4].emit('click');window.emit('pagehide');assert(!voices[4].playing);
 voices[0].play=async()=>{throw new Error('test refusal')};await buttons[0].emit('click');assert(label.textContent.includes('未能播放'));assert(buttons.every(x=>x.values['aria-pressed']==='false'));
 console.log('PASS 5 choices, 2 keyboard wraps, 6 exclusive audio selections, progress, end, manual and hidden exit, refusal handling')
})().catch(e=>{console.error(e);process.exitCode=1});
