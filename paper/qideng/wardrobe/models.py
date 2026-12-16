"""Original travel clothing and occupational uniforms. Geometry units are 1/16 block."""
import json
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'society'))
import pack as clothes

LOOKS = {
    "jade": ("竹雨", "云津里", "leaf", "262F35 F4BB98 236859 13685C 8AD9BD FFD184 203447", 0),
    "dusk": ("夜渡", "白石镇", "sail", "45374D CF896B 2D3862 364773 8FA2D9 F9B369 242030", 7),
    "maple": ("枫信", "杉岚宿", "banner", "51343C F1BC9E 75363F B13935 FFE1BA FBAE42 472838", 5)
}


RESIDENTS={row[0]:(row,i) for i,row in enumerate(clothes.sheet())}
ISLAND={
    'linxi':('林汐','云城接引官','lamp','3A2C32 F4BC9D 955F38 F0B454 4E485A FFE9A1 503243',0),
    'suli':('苏璃','茶饮与烘焙店主','leaf','5C3429 F1B897 407665 70BCA2 FFF1CB EBA342 573932',5),
    'vera':('薇拉','星光附魔与图书学者','star','2D2B45 D88E70 684C93 8C7CCC 483568 FFE69C 423050',10),
    'mia':('米娅','冒险者公会主管','quill','732F35 EDBA9A 617849 BB556D 482B46 FFE5AB 4C2937',2),
    'barton':('巴顿','锻造与炼金宗师','gear','372329 A56244 382420 805038 344454 F7AE54 291F1F',11),
    'allen':('艾伦','东斗技场首席裁判官','wave','272536 BF815D 306288 426B91 20314B C0DFED 263140',6),
}
for key,(name,title,badge,colors,hair) in ISLAND.items():
    RESIDENTS[key]=([key,name,title,'浮空岛','','','','',badge,colors,str(hair),key],len(RESIDENTS))
PARTNERS={row[0]:(row,i) for i,row in enumerate(clothes.companions(),42)}
ROSTER=tuple(LOOKS)+tuple(RESIDENTS)+tuple(PARTNERS)
STYLES={
    'knot':'jade r01 r03 s01 s04 s11 ward linxi buddy0',
    'loops':'maple r06 r11 s10 s13 sheep mia buddy3',
    'sail':'dusk r02 r05 s02 s03 s12 flag allen buddy5',
    'straw':'r04 r07 s00 fletch',
    'linen':'r10 s21 suli buddy1',
    'visor':'r08 r09 s14 s20 s22 s23 smith armor barton buddy4',
    'plume':'r12 s24 cleric vera buddy2',
}
SHAPE={k:t for t,group in STYLES.items() for k in group.split()}
assert set(SHAPE)==set(ROSTER) and len(ROSTER)==49
HAIR,COAT,CUFF,TRIM,BOOT,CREAM,PANEL,CREST=([64+32*(i%2),16*(i//2)] for i in range(8))


def cloth(row,index):
    pixels=clothes.skin_pixels(row,index)
    hair,_,_,coat,cuff,trim,boot=[tuple(bytes.fromhex(c)) for c in row[9].split()]
    cream=(255,236,191)
    # Keep original skin UVs unchanged. Additional 32×16 tiles contain opaque folds,
    # edge piping, and the resident's own 5×5 guild crest in the back panel UV.
    for y,line in enumerate(pixels):
        for x in range(64):
            u,v=x%32,y%16
            tile=x//32+2*(y//16)
            rgb=[hair,coat,cuff,trim,boot,cream,coat,coat][tile]
            if tile==6:
                if u in (1,4,6,9):rgb=cuff
                if v in (6,10,13):rgb=trim
            if tile==7 and 8<=u<13 and 2<=v<7 and clothes.CRESTS[row[8]][v-2]&(16>>(u-8)):
                rgb=trim
            grain=(u*13+v*7+index*3)%9-4
            line.extend((*clothes.shade(rgb,grain+(10 if v==0 else -8 if u%5==0 else 0)),255))
    return clothes.png(pixels)


def box(origin, size, uv, grow=0.0, **kw):
    w,h,d=size
    assert uv[0]+(w+d)*2<=128 and uv[1]+d+h<=64
    return dict(origin=origin, size=size, uv=uv, inflate=grow, **kw)


def geometry(key, hands=False):
    form=SHAPE[key]
    bones=[]
    def bone(name, pivot, parent, *boxes):
        b=dict(name=name,pivot=pivot)
        if parent: b['parent']=parent
        if boxes: b['cubes']=boxes
        bones.append(b)
    bone('root',[0,0,0],None)
    bone('waist',[0,12,0],'root')
    body=[] if hands else [box([-4,12,-2],[8,12,4],[16,16]),box([-4,12,-2],[8,12,4],[16,32],.18)]
    bone('Body',[0,12,0],'waist',*body)
    for side,sign in [('Left',1),('Right',-1)]:
        arm=[4 if sign==1 else -8,12,-2]
        uv1,uv2=(([32,48],[48,48]) if sign==1 else ([40,16],[40,32]))
        bone(side+'Arm',[sign*5,22,0],'Body',box(arm,[4,12,4],uv1),box(arm,[4,12,4],uv2,.2))
        bone(side+'HandLocator',[sign*6,13.5,-1],side+'Arm')
        if not hands:
            bone(side+'ShoulderLocator',[sign*5,24,0],'Body')
            leg=[0 if sign==1 else -4,0,-2]
            uv1,uv2=(([16,48],[0,48]) if sign==1 else ([0,16],[0,32]))
            bone(side+'Leg',[sign*2,12,0],'waist',box(leg,[4,12,4],uv1),box(leg,[4,12,4],uv2,.13))
    if not hands:
        bone('ElytraLocator',[0,23,4],'Body')
        bone('Head',[0,24,0],'Body',box([-4,24,-4],[8,8,8],[0,0]),box([-4,24,-4],[8,8,8],[32,0],.25))
        bone('ViewLocator',[0,26,-1],'Head')
        # A folded travelling mantle and a clasp. Long cloth panels have an independent sway.
        bone('Mantle',[0,23,2.45],'Body',
             box([-4.5,21,2.3],[9,3,1],COAT),
             box([-4.5,20,2.3],[9,1,1],CUFF),
             box([-4.5,21,-3.1],[9,2,1],COAT),
             box([-1,20.5,-3.5],[2,2,1],TRIM))
        if form=='knot':
            bone('Knot',[0,30,3],'Head',box([-2,29,3],[4,4,3],HAIR),box([-2,29,3],[4,1,3],CUFF,.16),
                 box([-3,31,4],[6,1,1],TRIM))
            bone('Cord',[1,30,5.8],'Knot',box([.1,20,5.6],[1,10,1],CUFF),box([0,19,5.5],[1,1,1],TRIM,.12))
        elif form=='loops':
            for sign in (-1,1):
                bone('Loop'+str(sign+2),[sign*3.8,30.2,1],'Head',
                     box([sign*4-1,29.2,0],[2,2,3],CUFF,.16,rotation=[0,0,sign*23],pivot=[sign*3.8,30,1]),
                     box([sign*4-1,29,0],[2,1,2],TRIM,.08))
        elif form=='sail':
            bone('Cap',[0,30,-2],'Head',box([-5,30,-5.6],[10,1,6],COAT),
                 box([-4,30,-4],[8,2,8],COAT,.4),box([-4,31,-4],[8,1,8],CUFF,.44))
        elif form=='straw':
            bone('Brim',[0,30,0],'Head',box([-6,30,-6],[12,1,4],CREAM),
                 box([-6,30,-2],[12,1,4],CREAM),box([-6,30,2],[12,1,4],CREAM),
                 box([-4,31,-4],[8,1,8],COAT,.33),box([-3,32,-3],[6,1,6],CREAM))
        elif form=='linen':
            bone('Cloth',[0,30,0],'Head',box([-4,30,-4],[8,3,8],CREAM,.4),
                 box([-4,29,-4],[8,1,8],CUFF,.3),box([-1,28,4],[2,3,2],CREAM))
        elif form=='visor':
            bone('Goggles',[0,30,-4.5],'Head',box([-4,30,-4],[8,1,8],BOOT,.36),
                 *[box([x,29,-5.4],[3,2,1],TRIM) for x in (-3.5,.5)],
                 *[box([x,29.5,-5.6],[2,1,1],CUFF) for x in (-3,1)])
        elif form=='plume':
            bone('Beret',[0,30,0],'Head',box([-4,30,-4],[8,2,8],COAT,.53),
                 box([-4,30,-4],[8,1,8],CUFF,.6),box([3.3,31,-3],[1,4,1],CREAM,
                 rotation=[0,0,22],pivot=[3.3,31,-3]))
        if key in ('r01','s04','cleric'):
            bone('Herbs',[2.5,15,-2.5],'Body',box([1,12,-4],[3,3,2],BOOT),
                 box([1,14,-4.2],[3,1,2],CUFF),box([2,13,-4.3],[1,1,1],TRIM),
                 box([2,15,-3.5],[1,2,1],CUFF),box([3,15,-3.5],[1,1,1],CREAM))
        if form=='visor':
            bone('Apron',[0,17,-2],'Body',box([-3,10,-2.4],[6,6,1],BOOT),
                 box([-2,12,-2.6],[4,2,1],COAT),box([-2,14,-2.7],[4,1,1],TRIM))
        length={'knot':10,'loops':6,'sail':13,'straw':6,'linen':6,'visor':6,'plume':13}[form]
        bone('Panels',[0,19.8,2.8],'Body',*[box([x,20-length,2.65],[4,length,1],PANEL) for x in (-4.3,.3)])
        bone('Sigil',[0,21,3.2],'Body',box([-2.5,16.7,3.4],[5,6,1],CREST))
    desc=dict(identifier='geometry.qideng.'+key,texture_width=128,texture_height=64,
              visible_bounds_width=3,visible_bounds_height=3,visible_bounds_offset=[0,1,0])
    return {'format_version':'1.12.0','minecraft:geometry':[dict(description=desc,bones=bones)]}


def animations(key):
    moves={}
    for name,period,swing,lean in [('idle',3.6,2,0),('walk',1,24,4),('run',.64,39,10),
                                   ('sneak',1.6,3,17),('sneak_walk',1.4,14,18),
                                   ('jump',.72,17,5),('fall',1.4,9,0),('swim',1.2,23,45)]:
        def arc(x0,x1,z=0):
            return {'rotation':{'0':[x0,0,z],str(period/2):[x1,0,z],str(period):[x0,0,z]}}
        bones={'Body':arc(lean,lean+1),'Panels':arc(-6-swing*.48,-12-swing*.62)}
        if SHAPE[key]=='knot': bones['Cord']=arc(-3,-8,4)
        for side,sign in [('Left',1),('Right',-1)]:
            a=swing*sign
            bones[side+'Arm']=arc(a,-a,-sign*4)
            if name!='idle': bones[side+'Leg']=arc(-a,a)
        moves[name]=dict(loop=True,animation_length=period,bones=bones)
    return {'format_version':'1.8.0','animations':moves}


def outfit(key):
    if key in LOOKS:
        title,district,badge,colors,hair=LOOKS[key]
        row=['',title,'',district,'','','','',badge,colors,str(hair),'']
        index=12+hair
        tip=district+'的行旅衣装'
    elif key in PARTNERS:
        row,index=PARTNERS[key]
        title=row[1]
        tip="个人伙伴的行装，右键伙伴后选择外观"
    else:
        row,index=RESIDENTS[key]
        title=row[1]
        tip=row[3]+' · '+row[2]+'的专属衣装，仅供居民使用'
    def data(obj): return json.dumps(obj,ensure_ascii=False,separators=(',',':')).encode()
    return {'main.json':data(geometry(key)), 'arm.json':data(geometry(key,True)),
            'info.json':data(dict(name='栖灯 · '+title,authors=['栖灯云城'],tips=tip)),
            'main.animation.json':data(animations(key)), 'cloth.png':cloth(row,index)}
