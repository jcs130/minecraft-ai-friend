"""Make a local, self-contained preview from opt-in lab screenshots and scripted voice samples.
Use the isolated partner_views.py and audition.py outputs, never a user's screenshots or recordings.
No server directories, authentication data, model archives or online services are used.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import struct

def build(shots:Path,voices:Path,roles:Path):
    cards={}
    for line in (Path(__file__).resolve().parents[2]/'wardrobe/presets.tsv').read_text('utf8').splitlines()[1:]:
        title,*details,pin=line.split('\t')
        cards[pin]=(title,details)
    entries=[row.split('\t') for row in roles.read_text('utf8').splitlines()]
    if len(entries)!=len(cards) or len({r[0] for r in entries})!=len(cards):
        raise ValueError('capture each reviewed profile exactly once')
    clips=json.loads((voices/'report.json').read_text('utf8'))
    def image(label):
        path=shots/f'shot-{label}.png'
        if path.is_symlink() or path.stat().st_size>3200000:
            raise ValueError(label)
        raw=path.read_bytes()
        if raw[:8]!=b'\x89PNG\r\n\x1a\n' or struct.unpack('>II',raw[16:24])!=(1100,680):
            raise ValueError('expected native 1100 x 680 lab screenshots')
        return 'data:image/png;base64,'+base64.b64encode(raw).decode()
    tone={'WITTY':'俏皮','STEADY':'沉稳','CURIOUS':'好奇','KIND':'温柔','BRIEF':'寡言','SUNNY':'开朗'}
    result=[]
    for i,(pin,*row) in enumerate(entries):
        title,review=cards[pin]
        alias,manner,voice,_,story,wish,_,first,again,*_=row
        if row!=review or not re.fullmatch('[一-龥]{2,6}',alias):
            raise ValueError('only reviewed public lines are supported')
        tracks=[]
        for j,(key,line) in enumerate([('初见',first),('重逢',again)]):
            info=clips[i+len(entries)*j]
            if info['name']!=alias or info['words']!=line:
                raise ValueError('voice schedule does not match presets')
            path=voices/(alias+('-again' if j else '')+'.wav')
            wav=path.read_bytes()
            if not wav.startswith(b'RIFF') or hashlib.sha256(wav).hexdigest()!=info['sha256']:
                raise ValueError('unexpected recording')
            tracks.append(dict(label=key,words=line,src='data:audio/wav;base64,'+base64.b64encode(wav).decode()))
        tag='set'+chr(97+i)
        pictures=[['在身边',image('peer'+tag)],['试衣间',image('card'+tag)],['伙伴手册',image('home'+tag)]]
        if all((shots/f'shot-{s}{tag}.png').exists() for s in ('bag','chatface')):
            pictures.extend([['行囊',image('bag'+tag)],['聊天',image('chatface'+tag)]])
        result.append(dict(name=alias,wardrobe=title,tone=tone[manner],story=story,wish=wish,
            parts=' · '.join((info['sex'],info['age'],info['origin'])),tracks=tracks,pics=pictures))
    extra=[[title,image(label)] for title,label in [
        ('模型与人设','sets'),('自由定制','studio'),('工作模式','work'),('伙伴工坊','cook'),('接引小亭','skybooth')]]
    return PAGE.replace('@@DATA@@',json.dumps([result,extra],ensure_ascii=False,separators=(',',':')).replace('<',r'\u003c'))

PAGE=r'''<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>千灯纪 · 同行图鉴</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#213d45;background:radial-gradient(ellipse at 86% 0,#e4ecdf,transparent 42em),#f6f2e8;font:16px/1.6 "Microsoft YaHei UI","PingFang SC",sans-serif}
main{max-width:1410px;width:93%;margin:auto;padding:27px 0 21px}
header,.line,nav,.tool{display:flex;align-items:center;gap:.6rem;flex-wrap:wrap}header,.line{justify-content:space-between}
.brand{letter-spacing:.22em;font-size:14px;color:#89642f}.mute,small{color:#516763}
h1,h2{margin:0;font-family:"Songti SC",SimSun,serif;letter-spacing:.07em;font-size:clamp(1.8rem,2.5vw,2.8rem)}h2{font-size:2.05rem}
nav{border-top:1px solid #b4bfb2;margin:15px 0 18px;padding-top:15px;gap:8px}
button{font:inherit;border:1px solid #b2beb9;border-radius:9px;color:#22474b;padding:8px 18px;background:#fffaf2;cursor:pointer;transition:background .12s}
button[aria-pressed=true]{background:#214a4c;color:white;border-color:#214a4c}button:hover{border-color:#8e5b1b;box-shadow:0 1px 5px #1232}button:focus-visible,audio:focus-visible{outline:3px solid #b9772c;outline-offset:3px}
nav button{flex:1 0 auto;min-height:42px}nav b{font:12px/1.4 monospace;margin-right:8px;opacity:.7}
.grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(313px,30%);gap:23px;align-items:start}
article{background:#fffdf8;border:1px solid #d4d4c6;border-radius:17px;padding:20px 24px 12px;box-shadow:0 4px 16px #1839370a}
figure{margin:0}#view{width:100%;display:block;padding:0;overflow:hidden;background:#233a3d;border-radius:14px;border:none}
img{width:100%;display:block;aspect-ratio:1100/680;object-fit:contain}
.tag{background:#f9ecd4;color:#79522d;font-size:14px;padding:3px 14px;border-radius:100px}
p{margin:10px 0 15px}#wish{border-left:3px solid #d59d57;padding-left:12px;color:#506e6d}
.line span{font-size:14px}.tool{margin:12px 0 0;gap:7px}.tool button{font-size:14px;padding:6px 15px}
.sample{border-top:1px solid #dedbcf;padding:10px 0 4px}.sample p{font-size:15px;margin:0 0 6px}.sample b{color:#855324;letter-spacing:.07em;margin-right:9px}
audio{width:100%;height:38px}footer{border-top:1px solid #bdc8bc;margin-top:22px;padding-top:13px;color:#496461;font-size:13px}
.extra{margin-top:22px}#caption{color:#425e5e;font-size:14px;margin-top:9px}
dialog{border:none;border-radius:13px;background:#12262b;color:white;width:min(95vw,142vh);max-width:1300px;padding:12px}
dialog::backdrop{background:#0d242bdc}dialog button{padding:3px 18px}dialog img{margin:9px 0 0}
@media(max-width:935px){.grid{grid-template-columns:1fr}main{width:94%;padding-top:14px}nav button{padding:7px 11px}h1{font-size:1.86rem}article{padding:16px 18px}.extra{margin-top:13px}nav{margin:12px 0}header small{font-size:12px}}
@media(prefers-reduced-motion:reduce){button{transition:none}}
</style>
</head>
<body>
<main>
<header><div><div class="brand">千灯纪　·　栖灯云城</div><h1>与谁同行</h1></div><small>Paper 26.3　 /　实机画面与试听　 /　qd22</small></header>
<nav aria-label="选择伙伴" id="cast"></nav>
<div class="grid">
<section>
<figure><button id="view" type="button" aria-label="放大当前画面"><img id="shot" alt=""></button>
<figcaption id="caption" aria-live="polite"></figcaption></figure>
<div class="tool" id="views" role="group" aria-label="当前伙伴的画面"></div>
<div class="extra"><div class="brand">也去看看</div><div class="tool" id="more" role="group" aria-label="其他玩法"></div></div>
</section>
<article><div class="line"><h2 id="name"></h2><span class="tag" id="mood"></span></div>
<p id="story"></p><p id="wish"></p>
<div class="line"><b>听听声音</b><span class="mute" id="voice"></span></div><div id="clips"></div>
</article>
</div>
<footer>用左右方向键切换伙伴，点画面可放大。右键伙伴进入「预设伙伴」或「自由定制」，潜行右键看行囊。整套采用保留职业与物品。<br>
画面来自独立测试世界，立体行装使用 ModernYSM。试听为本机 Cormy-TTS 根据角色资料合成。大肥鱼模型由 cc 制作，夜灯医师采用哥斯拉 / Fllz 的 Plague Doctor。其余为千灯纪原创。此页仅供服主核对，未包含模型原包。</footer>
</main>
<dialog id="zoom"><div class="line"><b id="zoomTitle"></b><button type="button" id="close">关闭</button></div><img alt="" id="large"></dialog>
<noscript>本地切换角色和试听需要启用 JavaScript。</noscript>
<script>
'use strict';
const [people,extra]=@@DATA@@;
const $=id=>document.getElementById(id);
let current=0;
function option(node,text,index,fn){const el=document.createElement('button');el.type='button';el.setAttribute('aria-pressed','false');
if(index>=0){const num=document.createElement('b');num.textContent=('0'+(index+1)).slice(-2);el.append(num)}
el.append(document.createTextNode(text));el.onclick=()=>fn(el);node.append(el)}
function highlight(list,el){for(const item of list)item.setAttribute('aria-pressed',item===el?'true':'false')}
function display(pic,b,who){$('shot').src=pic[1];$('shot').alt=$('caption').textContent=who+'　·　'+pic[0];
highlight(document.querySelectorAll('.tool button'),b)}
function select(i){current=i;const obj=people[i];highlight($('cast').children,$('cast').children[i]);
$('name').textContent=obj.name;$('mood').textContent=obj.tone;$('voice').textContent=obj.parts;
$('story').textContent=obj.story;$('wish').textContent='心愿　'+obj.wish;
$('views').replaceChildren();obj.pics.forEach(p=>option($('views'),p[0],-1,b=>display(p,b,obj.name)));
$('views').firstElementChild.click();
for(const a of document.querySelectorAll('audio'))a.pause();
$('clips').replaceChildren();
for(const t of obj.tracks){const div=document.createElement('div');div.className='sample';const line=document.createElement('p'),l=document.createElement('b');
l.textContent=t.label;line.append(l,document.createTextNode(t.words));const player=document.createElement('audio');player.preload='metadata';player.controls=true;
player.setAttribute('aria-label',obj.name+' '+t.label);player.src=t.src;
player.onplay=()=>document.querySelectorAll('audio').forEach(a=>{if(player!==a)a.pause()});div.append(line,player);$('clips').append(div)}}
people.forEach((p,i)=>option($('cast'),p.name,i,()=>select(i)));
extra.forEach(p=>option($('more'),p[0],-1,b=>display(p,b,'栖灯云城')));
$('view').onclick=()=>{$('large').src=$('shot').src;$('large').alt=$('zoomTitle').textContent=$('caption').textContent;$('zoom').showModal()};
$('close').onclick=()=>$('zoom').close();$('zoom').onclick=e=>{if(e.target===$('zoom'))$('zoom').close()};
document.addEventListener('keydown',e=>{if(e.defaultPrevented||e.target.tagName==='AUDIO'||$('zoom').open||e.altKey||e.ctrlKey||e.shiftKey||e.metaKey)return;
let step=e.key==='ArrowLeft'?-1:e.key==='ArrowRight'?1:0;
if(step){e.preventDefault();select((current+people.length+step)%people.length);$('cast').children[current].focus({preventScroll:true})}});
select(0);
</script></body></html>'''

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for flag in ['shots','voices','roles','output']:
        p.add_argument('--'+flag,type=Path,required=True)
    a=p.parse_args()
    page=build(a.shots,a.voices,a.roles)
    with a.output.open('x',encoding='utf8',newline='\n') as w:
        w.write(page)
    print('PASS offline player preview',a.output.stat().st_size,'bytes')
