"""Build four original travel companions for ModernYSM, using only authored geometry and swatches.

No external texture, executable expression, library character, voice sample or player data is read.
The resulting Bedrock folders feed companion_import.py. They do not replace anyone's appearance.
"""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import struct
import zlib

# Name, gender, hair/shadow/glint, iris/light, coat, lining, accent, trim, trousers, boots.
CAST={
 "moon":("星砂","女","d7ccf6 8678ae f8eaff 733ba7 e2a8ff 252654 514587 f3d279 eca846 433a69 292441"),
 "orange":("栖柚","女","ec8434 a9451d ffbd68 21753b aee95b 48865a fef1cc f79825 f6d977 493a31 713e29"),
 "jade":("砚雪","男","253047 101829 50627a 127364 86efd1 16464a 247773 b23129 cba45d 202e40 101828"),
 "wing":("南弦","男","aa4525 612328 ed7936 a25116 ffcc61 57372b 322938 fe7629 fec65b 3b3540 392624")
}
CREAM='fff3dc'
GLOW='ffd672'
WHITE='fffaf5'
ROSE='f39889'
BLACK='382132'

def dump(path,data):
    path.write_text(json.dumps(data,ensure_ascii=False,separators=(',',':'))+'\n','utf8',newline='\n')

class Loom:
    """Bedrock units. Each swatch owns a padded 8x8 UV island shared by all its faces."""
    def __init__(self,key):
        self.key=key
        title,sex,colors=CAST[key]
        self.title=title
        self.sex=sex
        self.colors=colors.split()
        self.swatches=[]
        self.bones={}
    def bone(self,name,par,x,y,z):
        assert name not in self.bones
        item=dict(name=name,pivot=[x,y,z])
        if par:
            assert par in self.bones
            item['parent']=par
        self.bones[name]=item
    def uv(self,color):
        if color not in self.swatches:self.swatches.append(color)
        idx=self.swatches.index(color)
        assert idx<64
        return dict(uv=[(idx%8)*8+1,(idx//8)*8+1],uv_size=[6,6])
    def tile(self,b,x,y,z,w,h,d,color,roll=0,pitch=0,yaw=0):
        uv=self.uv(color)
        def point(*xyz):return [round(v,4) for v in xyz]
        box=dict(origin=point(x-w/2,y-h/2,z-d/2),size=point(w,h,d),
                 uv=dict.fromkeys(('north','west','up','south','east','down'),uv))
        if roll or pitch or yaw:
            box.update(pivot=point(x,y,z),rotation=point(pitch,yaw,roll))
        self.bones[b].setdefault('cubes',[]).append(box)
    def shell(self,b,x,y,z,w,h,d,color,roll=0,pitch=0,yaw=0,*,corner=.27):
        """Three depth planes bevel a turned piece around one common pivot."""
        rad=corner*min(w,d)
        for layer,(inset,depth) in enumerate(((0,1),(.34,.29),(1,0))):
            self.tile(b,x,y,z,w-2*rad*inset,h-.008*layer,d-2*rad*depth,color,roll,pitch,yaw)
    def flare(self,b,x,y,z,sizes,color,thin=.16):
        """Lofted layers. Consecutive widths and offsets allow an asymmetric fabric fold."""
        for i,(dx,dy,dz,w,d) in enumerate(sizes):
            half=thin if i==0 else (dy-sizes[i-1][1])/2
            upper=thin if i==len(sizes)-1 else (sizes[i+1][1]-dy)/2
            self.shell(b,x+dx,y+dy+(upper-half)/2,z+dz,w,upper+half+.006,d,color)
    def fringe(self,b,x,y,z,w,length,color,dx=0,dz=0,depth=.79):
        """Layered locks that taper to different points, attached only to the parent bone."""
        import math
        n=5
        for j in range(n):
            u=j/(n-1)
            width=w*(1-u*.81)
            self.tile(b,x+dx*u*u,y-length*u,z+dz*u-.06*j,width,length/(n-1)+.26,
                      depth*(1-u*.52),color,math.degrees(math.atan2(2*dx*u,length)))
    def finish(self):
        """Edge bands, button threads and individual loose locks seen at conversational distance."""
        hair,shade,hi,eye,light,coat,lining,accent,trim,pants,boot=self.colors
        H='Head'
        P=self.tile
        girl=self.sex=='女'
        for i,side in ((1,'Left'),(-1,'Right')):
            if self.key=='wing':
                self.fringe(H,4.61*i,27.24,-3.62,1.34,3.57,hair,i*.89,-.41)
                self.fringe(H,3.12*i,31.56,-1.36,1.37,2.47,hair,i*2.29,-.34)
            else:
                self.fringe(H,4.34*i,28.17,-4.16,1.39,4.82,hair,-.33*i,-.25)
                self.fringe(H,4.63*i,27.75,-3.11,1.92,5.12,hair,i*.87,.14)
                self.fringe(H,4.63*i,27.13,-3.91,.37,3.88,hi,i*.86,.13,.28)
                self.fringe(H,5.13*i,27.57,-2.06,1.19,4.75,shade,i*1.07,-.53)
                self.fringe(H,5.08*i,27.35,-2.58,.96,4.15,hair,i*.81,-.18)
                self.fringe(H,4.69*i,27.11,2.36,2.57,5.27,hair,i*.77,.62)
                self.fringe(H,4.69*i,27.11,1.85,1.23,5.18,hi,i*1.26,-.63)
            if self.key=='jade':
                self.fringe(H,i*3.73,28.15,-3.99,.64,7.32,hair,i*.31,-.48)
                P(H,i*1.79,31.19,-4.32,3.08,.37,.51,hi,i*15)
                for j in range(6):
                    P('Body',i*(1.75+j*.23),11.63-j*.74,-2.38,.81,.22,.19,'598f88',i*32)
            if self.key=='orange':
                P(side+'Arm',i*4.55,16.24,-1.84,1.74,.24,.33,'d0e695')
            if self.key=='moon':
                for j in range(3):
                    P('Body',i*(3.18-j*.56),10.18+j*.21,-3.24,.33,.36,.19,trim,45)
            leg=side+'Leg'
            for j in range(3):
                P(leg,i*1.65,2.1+.61*j,-2.01,1.4,.14,.23,'f1d198',-i*21)
                P(leg,i*1.65,2.1+.61*j,-2.03,1.4,.14,.24,'f4dbaf',i*21)
            for k in (-1,1):
                P(leg,i*1.65+k*.87,3.29,-1.92,.26,.28,.25,trim)
        # Allow clearance below the native nameplate including ears, hair and ornaments.
        ratio={'moon':.875,'orange':.874,'jade':.925,'wing':.933}[self.key]
        for bone in self.bones.values():
            for item in [bone,*bone.get('cubes',[])]:
                for k in ('origin','size','pivot'):
                    if k in item:item[k]=[round(v*ratio,5) for v in item[k]]
    def palette(self):
        # This is a material lookup table, generated from the palette declared above.
        def rgb(index,x,y):
            if index>=len(self.swatches):return bytes(3)
            value=bytes.fromhex(self.swatches[index])
            f=(.945,.958,.978,.992,1.,1.01,1.028,1.045)[y]
            if x in (1,6):f-=.014
            if self.swatches[index] in ("ffdec9","ffd1ab","ffd5bc","ffc498"):f=1.
            return bytes(min(255,round(n*f)) for n in value)
        def segment(code,chunk):
            return struct.pack('>I',len(chunk))+code+chunk+struct.pack('>I',zlib.crc32(code+chunk))
        raw=b''.join(b'\0'+b''.join(rgb(x//8+8*(y//8),x%8,7-y%8) for x in range(64)) for y in range(64))
        hdr=struct.pack('>2I5B',64,64,8,2,0,0,0)
        return (b'\x89PNG\r\n\x1a\n'+segment(b'IHDR',hdr)+segment(b'IDAT',zlib.compress(raw,9))+segment(b'IEND',b''))
    def make(self,path):
        path.mkdir()
        self.frame()
        self.expression()
        getattr(self,self.key)()
        self.finish()
        shape={'description':dict(identifier='geometry.'+self.key,texture_width=64,texture_height=64),
               'bones':list(self.bones.values())}
        dump(path/'main.json',{'format_version':'1.12.0','minecraft:geometry':[shape]})
        (path/'cloth.png').write_bytes(self.palette())
        about='千灯纪原创造型。'
        (path/'CREDIT.txt').write_text(self.title+' · '+about+'纸样设计与制作 jcs130 / Codex。\n','utf8',newline='\n')
        return dict(name=self.title,gender=self.sex,source=self.key,geometry='main.json',texture='cloth.png',
                    notice='CREDIT.txt',credit='千灯纪 · jcs130 / Codex')
    def frame(self):
        hair,shade,hi,eye,light,coat,lining,accent,trim,pants,boot=self.colors
        girl=self.sex=='女'
        chest=6.5 if girl else 7.15
        B=self.bone
        P=self.tile
        R=self.shell
        skin='ffd5bc' if self.key!='wing' else 'ffc498'
        B('root',None,0,0,0)
        B('waist','root',0,12,0)
        B('Body','waist',0,12,0)
        B('Head','Body',0,22,0)
        B('ViewLocator','Head',0,25.5,-3.7)
        B('ElytraLocator','Body',0,20,2.6)
        self.flare('Body',0,17,0,[(0,-4.64,0,chest+.29,4.26),(0,-3.04,0,chest,4.16),
            (0,-1.86,0,chest-.38,3.94),(0,-.85,0,chest-.28,3.98),(0,.81,0,chest,4.13),
            (0,2.6,0,chest+.13,4.16),(0,4.52,0,chest-.32,3.93)],coat)
        P('Body',0,21.8,0,3.1,1.6,2.7,skin)
        P('Body',0,18,-2.01,3.65,6.4,.17,lining)
        P('Body',0,14.4,0,chest+.21,1.09,4.43,boot)
        P('Body',0,14.4,-2.29,1.72,1.12,.28,trim)
        P('Body',0,14.4,-2.49,.96,.59,.16,boot)
        P('Body',0,21.35,0,chest+.31,1.41,4.57,lining)
        # Tailored panels, lacing, shoulder seams, broad cuffs, walking boots.
        for i,direction in ((1,'Left'),(-1,'Right')):
            arm=direction+'Arm'
            ax=i*(chest/2+1.27)
            leg=direction+'Leg'
            lx=i*1.65
            long=self.key=='jade'
            P('Body',1.92*i,18,-2.22,.28,6.54,.2,trim,i*6)
            P('Body',2.68*i,14,-2.4,.48,1.3,.23,trim)
            B(arm,'Body',ax,21,0)
            R(arm,ax,17.5,0,2.71,8.18,3.41,coat)
            self.flare(arm,ax,19.8,0,[(0,-1.44,0,2.82,3.51),(0,-.61,0,3.03,3.8),(0,.68,0,3.03,3.72),
                (-.05*i,1.45,0,2.72,3.51),(-.19*i,1.89,0,2.26,2.99)],coat)
            self.flare(arm,ax,14.65,0,[(0,-1.61,0,3.19,4.32 if long else 3.51),(0,-.83,0,3.42,4.36 if long else 3.82),
                (0,.34,0,3.22,4.05 if long else 3.65),(0,1.18,0,2.99,3.6),(0,1.84,0,2.75,3.39)],coat)
            R(arm,ax,13.23,0,3.41,1.1,4.56 if long else 3.84,lining)
            R(arm,ax,13.84,0,3.43,.25,4.6 if long else 3.9,trim)
            R(arm,ax,11.94,-.44,2.18,2.03,2.61,skin)
            P(arm,ax-i*.94,12.1,-1.22,.74,1.25,1.6,skin,i*18)
            R(arm,ax,18.87,-1.995,.91,.91,.21,accent,45)
            B(direction+'HandLocator',arm,ax,12,-1)
            B(direction+'ShoulderLocator','Body',ax,22.3,0)
            B(leg,'waist',lx,12.7,0)
            R(leg,lx,8.11,0,2.58,9.4,3.05,pants)
            R(leg,lx,4.8,0,2.95,1.88,3.19,CREAM if girl else lining)
            R(leg,lx,2.39,0,3.1,4.55,3.66,boot)
            R(leg,lx,1.08,-.68,3.13,1.69,4.98,boot)
            R(leg,lx,.31,-.68,3.22,.62,5.11,'221e29')
            R(leg,lx,4.42,0,3.27,.66,3.8,accent)
            for j in range(2):R(leg,lx,2.33+j*.85,-1.94,1.84,.27,.26,trim,i*(1-2*j)*14)
        for j in range(3):P('Body',0,15.8+j*1.22,-2.33,.45,.45,.25,trim,45)
        B('Satchel','Body',-3.28,14.38,1.6)
        P('Satchel',-3.07,12.79,1.54,2.43,3.28,2.34,boot)
        P('Satchel',-3.07,13.8,1.54,2.68,1.44,2.58,lining)
        P('Satchel',-3.07,13.3,.17,.75,.78,.31,trim)
    def expression(self):
        hair,shade,hi,eye,light,coat,lining,accent,trim,pants,boot=self.colors
        girl=self.sex=='女'
        H='Head'
        P=self.tile
        skin='ffdec9' if self.key!='wing' else 'ffd1ab'
        self.flare(H,0,22,0,[(0,.47,-.19,4.02,6.34),(0,.7,-.13,5.66,6.86),
                  (0,.99,-.11,6.79,7.34),(0,1.37,0,7.98,7.88),(0,1.97,.02,8.72,7.91),
                  (0,2.71,0,9.02,7.91),(0,5.44,0,9.2,7.89),(0,7.99,0,8.89,7.72)],skin)
        self.flare(H,0,30,0,[(0,-1.27,0,10.4,8.95),(0,-.6,0,10.39,9.01),(0,.5,0,10.27,8.97),
                  (0,1.02,0,9.58,8.56),(0,1.56,0,8.48,7.88),(0,2.03,.06,7.32,7.06),
                  (0,2.45,.14,5.52,5.84),(0,2.67,.24,3.7,4.41)],hair)
        self.shell(H,0,26.19,3.6,9.34,9.37,2.04,shade)
        self.shell(H,0,26.57,4.54,7.89,8.34,1.05,hair)
        P(H,0,23.95,-3.99,1.01,.161,.17,'ae594b')
        if self.key in ('orange','wing'):
            P(H,0,23.72,-3.98,.76,.43,.18,'c35846')
            P(H,0,23.57,-4.095,.57,.18,.07,'ff9a7b')
        for i,direction in ((1,'Left'),(-1,'Right')):
            x=2.07*i
            height=2.1 if girl else 1.66
            P(H,x,25.87,-3.985,2.63,height-.37,.16,WHITE)
            P(H,x,26.1,-4.01,2.49,height-.42,.17,WHITE)
            P(H,x-.1*i,25.88,-4.09,1.89,height-.12,.18,eye)
            P(H,x-.1*i,25.42,-4.21,1.52,.83 if girl else .56,.12,light)
            P(H,x-.1*i,26.11,-4.26,.78,height*.62,.14,shade if self.key=='jade' else BLACK)
            P(H,x-.42,26.29,-4.37,.55,.57,.15,WHITE)
            P(H,x+.43,25.42,-4.34,.32,.33,.13,WHITE)
            P(H,x-.09*i,25.14,-4.29,1.29,.24,.16,light)
            P(H,x-.05*i,25.26,-4.32,.63,.19,.15,WHITE)
            P(H,x+1.01*i,25.22,-4.12,.6,.18,.15,shade,-i*14)
            lash=25.91+height/2
            P(H,x,lash,-4.21,2.78,.32,.24,BLACK,i*(4 if girl else 6))
            P(H,x+1.21*i,lash-.21,-4.16,.36,.8,.27,BLACK)
            P(H,x+1.39*i,lash+.13,-4.24,.71,.27,.21,BLACK,23*i)
            P(H,x+.16*i,27.72,-4.01,1.91,.22,.2,shade,i*10)
            P(H,x+.65*i,24.53,-4,1.46,.29,.17,'ffb4a0')
            for u in (-1,0,1):P(H,x+.65*i+.38*u,24.56,-4.1,.12,.31,.11,'e8897b',21)
            lid='Closed'+direction+'Eye'
            self.bone(lid,H,x,25.89,-4.38)
            P(lid,x,25.96,-4.45,3.28,2.76,.2,skin)
            P(lid,x,25.47,-4.61,2.25,.24,.19,BLACK,-i*5)
            self.shell(H,i*4.61,26.48,.56,1.37,7.7,6.15,hair)
            self.shell(H,i*4.21,27.03,-3.39,1.31,6.51,1.83,hair,6*i)
            P(H,i*4.12,24.01,-3.81,.82,3.31,1.21,hair,-11*i)
            P(H,i*4.16,27.12,-4.43,.3,2.19,.22,hi,-6*i)
            P(H,i*5.03,25.56,.24,.69,6.52,4.93,shade,-4*i)
            P(H,i*4.73,28.45,.28,1.45,5.59,6.31,hair,i*4)
            self.shell(H,i*4.9,30.12,.07,1.1,2.28,5.01,hair,20*i)
            P(H,i*5.11,30.47,-.08,.42,1.73,4.63,hi,20*i)
        for j,(x,y,h,r) in enumerate(((-3.74,29.29,4.14,-22),(-2.37,29.53,4.16,-26),(-.79,29.36,5.12,-18),(.81,29.41,4.72,14),(2.4,29.58,3.85,24),(3.81,29.27,4.06,21))):
            col=hair
            z=-4.34-j%2*.13
            offset=(.61,.82,.83,-.11,-.78,-.67)[j]
            tint=shade if self.key=='jade' and j%2 else col
            P(H,x,y+.38,z,1.89,h*.72,.97,tint,r*.56)
            self.fringe(H,x,y+.94,z-.24,1.99,h*.62,tint,offset,-.12,1.04)
            self.fringe(H,x+.61,y+1.1,z-.12,.93,h*.76,hair,offset*.8,-.17,.78)
            P(H,x,y+.62,z-.86,.63,.27,.16,hi,r*.55)
            P(H,x+.54,y+.49,z-.87,.27,.13,.11,hi,r*.55)
    def cloak(self,long,split,drop):
        hair,shade,hi,eye,light,coat,lining,accent,trim,pants,boot=self.colors
        P=self.tile
        self.bone('Panels','Body',0,20.6,2.44)
        for i in (-1,1):
            for j in range(3):
                h=long-j*drop
                x=i*(.83+j*1.56+split)
                P('Panels',x,20.76-h/2,2.95-j*.12,1.97,h,.74,coat,i*(3+j*3))
                P('Panels',x,21.33-h,3.36-j*.12,1.96,.36,.31,trim,i*4)
                P('Panels',x,23-h,3.36-j*.12,.62,.62,.27,accent,45)
            P('Body',i*3.64,20.5,-.39,3.19,2.4,4.09,coat,i*29)
            P('Body',i*3.76,19.59,-.66,3.27,.45,4.33,trim,i*29)
        P('Body',0,20.3,-2.69,1.83,1.83,.39,trim,45)
        P('Body',0,20.3,-2.97,1.34,1.34,.36,light,45)
    def moon(self):
        hair,shade,hi,eye,light,coat,lining,accent,trim,pants,boot=self.colors
        P=self.tile
        self.cloak(15.4,.06,1.92)
        for j in range(4):
            P('Body',0,13.05-j*1.28,0,7.21+j*.76,1.35,4.52+.52*j,lining if j==3 else coat)
            P('Body',0,12.4-j*1.28,0,7.28+j*.76,.29,4.65+.52*j,trim if j==3 else lining)
        self.bone('Tress','Head',-3.31,31.02,2.96)
        for j,(x,y,z,w,h,a) in enumerate(((-4.11,32.25,3.6,3.66,4.36,-32),(-5.55,30.94,4.5,3.99,4.83,36),
                    (-6.47,27.82,5.46,3.42,5.08,11),(-6.77,23.62,5.24,3.28,5.43,-5),
                    (-6.36,19.64,5.08,2.93,4.43,-13),(-6.53,16.36,5.48,2.42,4.07,14),(-7.73,14.24,5.82,1.31,3.48,41))):
            self.shell('Tress',x,y,z,w,h,w,hair if j<5 else 'b19bec',a)
            P('Tress',x-.49,y,z-w/2,.52,h*.75,.2,hi,a)
        for i in (-1,1):
            P('Head',-4.69+i*1.26,31.12,1.75,2.41,2.86,1.76,lining,i*31)
        P('Head',-4.64,31.31,1.09,1.23,1.23,1.46,trim,45)
        for x,y,w,r in ((-4.9,30.7,.69,21),(-5.1,29.77,.81,-8),(-4.71,28.94,.8,-42),(-3.94,28.49,.72,-67),(-3.29,28.59,.36,-110)):
            P('Head',x,y,-4.98,w,1.1,.62,accent,r)
        for x,y in ((-5.24,27.51),(3.54,29.46),(4.49,28.39)):
            P('Head',x,y,-4.78,.25,1.24,.42,trim)
            P('Head',x,y,-4.79,.94,.21,.45,GLOW)
    def orange(self):
        hair,shade,hi,eye,light,coat,lining,accent,trim,pants,boot=self.colors
        P=self.tile
        self.cloak(10.7,.03,1.03)
        P('Body',0,11.81,0,7.83,4.37,4.78,lining)
        P('Body',0,9.55,0,8.26,.77,4.86,trim)
        P('Body',0,9.02,0,8.52,.47,5.02,CREAM)
        for i,key in ((1,'PlaitL'),(-1,'PlaitR')):
            self.bone(key,'Head',i*4.64,25.5,1.53)
            for j in range(6):
                self.shell(key,i*(5.21+j*.23),24.41-j*1.39,1.34,2.69-j*.10,2.31,2.53,hair,i*(1-2*(j%2))*37)
                P(key,i*(5.3+j*.22),24.54-j*1.39,-.03,1.68,.46,.19,hi,i*(1-2*(j%2))*37)
            P(key,6.59*i,16.07,1.31,2.45,.98,2.39,coat)
            P(key,6.72*i,14.92,1.3,1.81,1.94,2.03,hair,-18*i)
        for i in (-1,1):
            P('Head',3.86+i*1.33,31.41,-2.97,1.47,3.53,1.03,coat,i*44)
            P('Head',3.86+i*1.33,31.41,-3.54,.19,3.35,.21,'b7da73',i*44)
        for x,y in ((3.48,29.63),(5.17,28.97)):
            for j,k in ((1,0),(-1,0),(0,1),(0,-1)):
                P('Head',x+j*.74,y+k*.74,-4.91,.73,.75,.28,WHITE,38)
            P('Head',x,y,-5.12,.95,.96,.56,'ffba26',16)
        for i in range(3):
            P('Satchel',-3.68+i*.69,14.85,1.21,.34,1.83,.35,'4e7137',15*(1-i))
            P('Satchel',-3.68+i*.69,15.78-abs(i-1)*.35,1.21,.92,.92,.92,accent,45)
    def jade(self):
        hair,shade,hi,eye,light,coat,lining,accent,trim,pants,boot=self.colors
        P=self.tile
        self.cloak(17.19,.08,.49)
        self.shell('Head',0,32.94,2.13,4.98,4.15,4.35,hair,4)
        P('Head',0,32.05,2.5,5.16,.92,4.55,lining,4)
        P('Head',-1.19,32.54,2.69,10.71,.36,.47,trim,9)
        P('Head',-6.05,31.75,.15,1.46,1.46,1.42,light,45)
        self.bone('Ribbon','Head',-6.05,31.75,.15)
        P('Ribbon',-6.03,29.36,2.62,.21,4.56,.27,accent)
        P('Ribbon',-6.04,26.83,2.56,.7,1.28,.69,trim)
        P('Ribbon',-6.06,24.63,2.54,.69,3.48,.58,accent)
        self.bone('Tress','Head',0,28.72,4.48)
        for i in (-1,1):
            P('Tress',i*1.77,20.6,5.17,3.63,17.6,2.01,hair,i*3,-4)
            P('Tress',i*2.78,18.7,6.56,.38,13.43,.26,hi,i*5,-4)
            P('Head',i*4.29,23.27,-3.66,.77,6.87,.96,hair,2*i)
            P('Body',2.24*i,9.68,0,4.11,9.74,4.5,coat,i*4)
            P('Body',1.1*i,18.97,-2.83,1.31,6.72,.3,CREAM,i*42)
            P('Body',1.84*i,18.52,-2.94,.13,5.52,.23,trim,i*42)
            P('Body',3.67*i,9.34,-2.35,.27,9.48,.21,lining,i*4)
            P('Body',3.95*i,6.72,-2.35,1.02,1.02,.24,trim,45)
        P('Body',-2.12,11.19,-2.83,.36,6.14,.25,accent,-8)
        P('Body',-2.48,7.95,-2.88,1.42,1.41,.41,light,45)
        for i in (-1,1):
            P('Satchel',-3.05+.51*i,15.73,1.46,.57,5,.58,CREAM,11*i)
            P('Satchel',-3.55+.76*i,17.68,1.51,.65,.51,.63,trim,11*i)
    def wing(self):
        hair,shade,hi,eye,light,coat,lining,accent,trim,pants,boot=self.colors
        P=self.tile
        P('Head',0,29.91,0,10.85,1.44,9.15,boot)
        P('Head',0,29.98,-4.72,8.51,.68,1.87,trim)
        for i in (-1,1):
            P('Head',i*2.3,30.31,-4.93,3.94,3.71,1.94,lining,5*i)
            P('Head',i*2.3,30.31,-5.36,3.63,3.49,1.45,trim,5*i)
            P('Head',i*2.3,30.31,-5.97,2.96,2.89,.54,'10779c',5*i)
            P('Head',i*2.3,29.88,-6.27,2.83,1.75,.21,'24c5df',5*i)
            P('Head',i*2.3-.55,30.77,-6.39,1.16,.52,.18,'effbff',35)
            P('Head',i*3.27,31.85,.56,1.71,3.4,4.7,hair,32*i)
            P('Head',i*5.08,28.06,.54,1.43,3.5,3.18,boot)
            P('Head',i*5.8,28.06,.54,.65,2.4,2.39,trim)
            P('Head',i*5.75,26.13,2.27,1.38,2.08,2.57,hair,38*i)
            P('Body',i*2.2,19.43,-2.41,1.69,4.41,.5,CREAM,-29*i)
            P('Body',i*2.04,16.26,-2.46,1.78,1.59,.72,boot)
            P('Body',i*2.04,16.65,-2.88,1.29,.39,.29,trim)
        P('Body',0,21.49,0,8.35,2.02,5.31,accent,-4)
        P('Body',2.04,19.46,-2.89,2.29,4.23,.52,accent,27)
        self.bone('Ribbon','Body',2.13,21.38,2.36)
        for j in (0,1):
            P('Ribbon',3.76+j*1.88,18.89,3.81,1.54,6.15+j*1.51,.46,accent,j*17+21,-24)
            P('Ribbon',4.87+j*2.82,16.31,5.03,1.47,.44,.47,GLOW,j*17+21,-24)
        P('Body',0,17.03,3.31,6.16,7.51,2.91,boot)
        P('Body',0,19.5,3.41,6.62,3.29,3.37,lining)
        P('Body',0,18.53,5.15,1.71,1.73,.59,trim,45)
        P('Body',0,14.28,4.66,7.61,2.02,2.14,'99c5b9')
        for i in (-1,1):P('Body',i*2.38,14.28,4.7,.79,2.12,2.23,lining)

def collection(target):
    target.mkdir()
    models=[Loom(key).make(target/key) for key in CAST]
    dump(target/'plan.json',dict(models=models))

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--output',type=Path,required=True)
    collection(cli.parse_args().output)
