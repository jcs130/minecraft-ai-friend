"""Original pixel scenes and layout glyphs for the three distinct native screens.

Nothing overrides a Minecraft texture or the default font. Each painted tile is at most
256 px wide. Images are inert. All hit targets live in the server's current dialog.
"""
import json
from folio import Tile
from pack import png

W, H = 312, 180
BRASS, IVORY, DARK, MINT = 'e3b473', 'ffe6ac', '0b1924', '94decf'


def blend(left, right, n, d):
    return bytes((x*(d-n)+y*n)//d for x, y in zip(bytes.fromhex(left), bytes.fromhex(right))) + b'\xff'


def line(t, x, y, u, v, ink, size=1, dash=0):
    steps = max(abs(u-x), abs(v-y), 1)
    for i in range(steps+1):
        if not dash or i//dash % 2 == 0:
            t.rect(x+(u-x)*i//steps, y+(v-y)*i//steps, size, size, ink)


def seal(t, x, y, color, shadow, r=4):
    t.star(x, y, shadow, r+1)
    t.star(x, y, color, r)
    t.star(x, y, shadow, r-2)
    t.star(x, y, color, r-4)


def border(t, inks):
    for n, ink in enumerate(inks):
        t.box(n, n, t.w-2*n, t.h-2*n, ink, max(1, 6-n))


def mountains(t, points, base, ink, ridge):
    for (x, y), (u, v) in zip(points, points[1:]):
        for i in range(x, u):
            j = y+(v-y)*(i-x)//(u-x)+(i*29 % 5)//4
            t.rect(i, j, 1, base-j, ink)
            if ridge and (i-x) % 9 < 5:
                t.rect(i, j, 1, 1, ridge)


def pagoda(t, x, y, width, tiers, stone, rim, lamp):
    """A silhouette with sloping roofs, raised eaves and lighted lattices."""
    for i in range(tiers):
        w = width-i*2
        h = y-i*8
        t.rect(x-w+3, h-5, 2*w-5, 6, stone)
        for j in range(x-w+5, x+w-3, 3):
            t.rect(j, h-3, 1, 2, lamp)
        t.rect(x-w+2, h, 2*w-3, 1, rim)
        for j in range(-w, w+1):
            z = h-5-int((w-abs(j))**2*4/(w*w))-(abs(j)>=w-1)
            t.rect(x+j, z, 1, h-3-z, stone)
            t.rect(x+j, z, 1, 1, rim)
        t.rect(x-w-1, h-7, 1, 2, rim)
        t.rect(x+w+1, h-7, 1, 2, rim)
    top = y-8*tiers-1
    t.rect(x, top-4, 1, 4, stone)
    t.star(x, top-4, rim, 1)


def landscape(t):
    for y in range(4, 52):
        color = blend('192b56', 'c27069', y-4, 47) if y <= 37 else blend('ae6766', 'ffc07f', y-38, 13)
        t.rect(4, y, W-8, 1, color)
    for i in range(65):
        x, y = 6+i*107 % 299, 6+(i*37 % 27)
        if x > 157:
            t.star(x, y, 'ffdb94' if i%4 else 'fbf0bf', int(i%8 == 0))
    for y in range(-10, 11):
        r = int((105-y*y)**.5)
        t.rect(219-r, 24+y, r*2+1, 1, 'ffe2ac')
    for x,y,w in ((184,20,24),(197,22,15),(225,29,17),(229,27,25),(274,12,24),(144,19,26)):
        t.rect(x,y,w,1,'b8797a')
    mountains(t,[(4,43),(36,29),(68,40),(91,24),(110,29),(145,17),(170,38),(190,28),
                 (227,42),(256,29),(264,33),(290,20),(308,32)],52,'715472','936579')
    mountains(t,[(4,40),(66,24),(90,40),(129,32),(143,36),(163,26),(183,39),(206,44),
                 (239,38),(265,41),(286,31),(308,40)],52,'443e5a','81596a')
    for y in range(51, 65):
        t.rect(4,y,W-8,1,blend('5e586b','162d42',y-51,13))
    for i in range(94):
        x = 130+i*47 % 168
        y = 51+(i*37 % 13)
        t.rect(x,y,1+i%5,1,'f4a775' if abs(x-218)<21 else '846172')
    for i in range(23):
        x=156+6*i
        h=4+(i*3)%7
        if not 192<x<232:
            t.rect(x,51-h,7,h,'232e46')
            t.rect(x+2,54,i%3+1,1,'c48768')
            t.rect(x+2,49-h//2,2,2,'ffbb65')
    for x,w,n in ((154,10,2),(177,9,2),(244,10,1),(273,15,4),(295,8,2)):
        pagoda(t,x,50,w,n,'172337','bb7c59','ffcf70')
    for x in range(173,245):
        y = 40+(x-209)**2//145
        t.rect(x,y,1,3,'182134')
        t.rect(x,y-3,1,1,'a76a5b')
        if x%6==0: t.rect(x,y-4,1,5,'1a263d')
        if x%12==0: t.star(x,y-5,'ffd482',1)
    # A dark ink wash leaves room on the west for the location and clock.
    for r in range(4,65):
        row=t.rows[r]
        for x in range(4,175):
            n=max(0,x-70)
            for k,target in enumerate((13,30,43)):
                row[4*x+k]=(target*(108-n)+row[4*x+k]*n)//108
    for x,y in ((136,18),(119,36),(100,13),(151,8),(145,53)):
        t.star(x,y,BRASS,1)
    t.rect(4,65,W-8,1,'ad825b')


def symbol(t, x, y, idx, ink):
    """Different silhouettes for compass, people, envelope, codex, satchel and inn."""
    shade='102c39'
    def stroke(a,b,c,d):
        line(t,x+a,y+b,x+c,y+d,ink)
    def rect(a,b,w,h,c=ink):
        t.rect(x+a,y+b,w,h,c)
    if idx==0:
        for j in range(-10,11):
            for k in range(-10,11):
                if 72<=j*j+k*k<=93:rect(j,k,1,1)
        for sign in (-1,1):
            rect(-1,sign*10,3,1)
            rect(sign*10,-1,1,3)
        stroke(5,-6,2,1);stroke(5,-6,-2,-1)
        stroke(-5,6,2,1);stroke(-5,6,-2,-1)
        stroke(4,-5,-4,5)
        t.star(x,y,IVORY,1)
    elif idx==1:
        for a,b in ((4,-4),(-4,-1)):
            t.box(x+a-4,y+b-5,9,9,ink,3)
            t.box(x+a-3,y+b-4,7,7,shade,2)
            t.box(x+a-7,y+b+5,15,6,ink,3)
            t.box(x+a-6,y+b+6,13,5,shade,2)
        rect(-10,9,13,1)
    elif idx==2:
        t.box(x-11,y-7,23,16,ink,2)
        t.box(x-10,y-6,21,14,shade,1)
        stroke(-10,-5,0,2);stroke(10,-5,0,2)
        stroke(-10,7,-4,0);stroke(10,7,4,0)
        t.star(x,y+1,IVORY,2)
    elif idx==3:
        for sign in (-1,1):
            stroke(sign*10,-7,0,-5)
            stroke(sign*10,7,0,9)
            rect(sign*10,-7,1,15)
            for yy in (-3,0,3):stroke(sign*7,yy,sign*3,yy+1)
        rect(0,-5,1,15)
        rect(5,-8,2,5)
    elif idx==4:
        for a,b,w,h in ((-4,-10,9,5),(-8,-6,17,16),(-10,-1,21,9),(-6,2,13,7)):
            t.box(x+a,y+b,w,h,ink,2)
            t.box(x+a+1,y+b+1,w-2,h-2,shade,1)
        rect(-7,-1,15,1);rect(-1,-2,3,4)
    else:
        pagoda(t,x,y+9,10,1,shade,ink,ink)
        stroke(-10,3,-1,-6);stroke(10,3,1,-6)
        rect(-7,4,1,6);rect(7,4,1,6)
        rect(-1,5,3,5)
        t.star(x,y-8,IVORY,2)


def hub():
    # Reserve only the sky and river for the body. The controls are real buttons.
    t=Tile(W,72)
    border(t,[DARK,'95724f','263443',bytes.fromhex('122335df')])
    landscape(t)
    return t.rows


def control(i):
    # Leave the game's focus border visible on all four sides.
    import traveller as tr
    dark,mid,light=tr.THEMES[i]
    t=Tile(96,18)
    tr.graded(t,0,0,96,18,mid,dark)
    t.rect(0,0,96,1,blend(light,mid,1,2))
    t.rect(0,17,96,1,'0c1927')
    t.rect(0,0,2,18,light)
    t.rect(20,4,1,10,blend(light,mid,2,3))
    t.star(89,9,light,1)
    return t.rows


def short_map(sky,lines):
    t=Tile(W,lines*9)
    border(t,['281b21','c5975b','4b342a','f4dfb2'])
    t.rows[0:-6]=journal(sky)[:t.h-6]
    return t.rows


def tree(t,x,y,ink):
    t.rect(x,y-7,1,8,ink)
    for i in range(3):
        t.star(x,y-8+2*i,ink,1+i)


def journal(sky):
    t=Tile(W,H)
    border(t,['281b21','c5975b','4b342a','f4dfb2'])
    for y in range(4,176):
        t.rect(4,y,304,1,blend('f5e1b7','dcb985',y-4,171))
        for i in range(8):
            t.rect(5+(y*97+i*31)%300,y,1,1,('ecd2a1','dfc18f')[i%2])
    t.rect(5,5,302,59,'b7c9be' if sky else 'dfcc9e')
    if not sky:
        mountains(t,[(5,32),(25,17),(41,29),(70,9),(86,19),(97,13),(119,33),(138,27),(161,36),
                     (193,23),(214,29),(247,13),(260,19),(299,8),(307,18)],39,'a4ab91','c3b98d')
        for y in range(5,64):
            left=125+(y-32)**2//55
            t.rect(left,y,11,1,'478a94'); t.rect(left+1,y,9,1,'88bdbe')
        for x in range(17,300):
            y=39-(x%54-27)**2//123
            t.rect(x,y,1,3,'cc9a63')
            if x%6<4:t.rect(x,y+1,1,1,'794734')
        for x in (120,132):
            t.rect(x,30,4,13,'895235')
        t.rect(117,33,23,6,'835237'); t.rect(118,34,21,2,'d79957')
        for x in (10,28,86,98,114,171,184,216,230,277,292,299):
            tree(t,x,27+x%6,'47726b')
        for x,n in ((54,2),(154,3),(256,2)):
            pagoda(t,x,38,12,n,'435353','944e33','f7b85e')
            seal(t,x,39,'ffcd78','9d4e37',4)
    else:
        for x,y in ((35,11),(277,29),(122,22),(204,10),(65,31),(247,14),(18,23),(163,36)):
            for i in range(3):
                t.box(x+6*i,y-2*(i%2),14,6,'f3ebd4',3)
        for x in range(35,276):
            if x%6<3:t.rect(x,27+abs(155-x)//9,2,1,'a2734b')
        for x,y,n in ((53,35,2),(110,29,1),(157,35,3),(215,29,1),(256,36,2)):
            for j in range(8):
                t.rect(x-14+j*2,y+j,29-4*j,1,'856951' if j>1 else '527972')
            pagoda(t,x,y,10,n,'35475a','945841','ffc56c')
        for x,y in ((78,15),(129,32),(238,26),(26,35),(186,13)):
            t.star(x,y,'fff0a8',2)
    for x in (54,155,256):
        t.box(x-36,44,72,15,'795338',3)
        t.box(x-35,45,70,13,'f0dca4',2)
    # The bottom panel reads as a stamped route card instead of a character sheet.
    t.rect(5,64,302,1,'976441')
    t.rect(5,65,302,1,'fff2cd')
    for x in (12,300):seal(t,x,76,'a65840','eccfa0',4)
    for x in range(12,300,4): t.rect(x,87,2,1,'b3895e')
    return t.rows


def desk():
    t=Tile(W,H)
    border(t,[DARK,'607985','162534','10212b'])
    t.rect(4,4,101,H-8,bytes.fromhex('0b1e2bea'))
    t.rect(105,4,1,H-8,'375363')
    t.rect(106,4,202,H-8,bytes.fromhex('08141fe0'))
    for x in (4,106):
        t.rect(x,4,101 if x==4 else 202,18,'1a3241')
    t.rect(4,22,304,1,'426073')
    t.rect(4,157,304,1,'314856')
    for x in (37,71): t.rect(x,8,1,10,'406475')
    for y in (49,76,103,130):
        t.rect(10,y,89,1,'233c48')
    for y in range(145,156):
        for x in range(228,305):
            if (x+3*y)%11<4 and (x+y)%3==0:t.rect(x,y,1,1,'152b38')
    return t.rows


def highlight():
    t=Tile(98,25)
    t.box(0,0,98,25,'225054',3)
    t.rect(0,3,2,19,MINT)
    t.rect(91,10,1,5,MINT)
    t.star(93,12,MINT,1)
    t.star(93,12,'225054',0)
    return t.rows


def bubble(n,mine):
    t=Tile(165,9*n+5)
    c='205052' if mine else '23394c'
    t.box(0,0,t.w,t.h,c,3)
    t.rect(4,0,t.w-8,1,'306960' if mine else '344e61')
    t.rect(8 if mine else 3,2,1,t.h-4,c)
    return t.rows


def chip(w):
    t=Tile(w,17)
    t.box(0,0,t.w,17,'ae8457',2)
    t.box(1,1,t.w-2,15,'faeac6',2)
    t.rect(2,16,t.w-4,1,'89603b')
    t.star(7,8,'ad6749',2)
    return t.rows


def friend(i):
    t=Tile(16,18)
    colors=['dda04f','cf8361','aa8fc4','6799b1','b16449','50967b']
    t.box(0,0,16,18,'11202a',3)
    t.box(1,1,14,16,colors[i],2)
    t.box(2,3,12,12,'173443',1)
    # Lamp, loaf, leaf, feather, bridge, evergreen.
    motif=['00100100/00111100/01000010/01111110/01011010/01011010/00111100/00011000',
           '00000110/00001001/00010101/00111001/01101110/10111000/10011000/01100000',
           '00000001/00011111/00110111/01101011/01110110/01011100/00110000/01000000',
           '00001110/00011111/00110100/01111000/01010000/01100000/01000000/10000000',
           '01100110/00111100/01000010/11111111/11111111/10011001/10011001/00000000',
           '00011000/00111100/01111110/00011000/00111100/01111110/11111111/00011000'][i]
    for y,row in enumerate(motif.split('/')):
        for x,b in enumerate(row):
            if b=='1':t.rect(4+x,5+y,1,1,IVORY)
    return t.rows


def resources():
    files,providers={},[]
    def glyph(name,code,rows,top=0):
        assert len(rows)<=256 and len(rows[0])<=1024
        address='desk/'+name+'.png'
        files['assets/qideng/textures/'+address]=png(rows)
        providers.append(dict(type='bitmap',file='qideng:'+address,ascent=7-top,height=len(rows),chars=[chr(code)]))
    for i,rows in enumerate((hub(),desk(),journal(False),journal(True))):
        glyph('panel%dw'%i,0xe400+i*2,[r[:624] for r in rows])
        glyph('panel%de'%i,0xe401+i*2,[r[624:] for r in rows])
    for i,lines in enumerate((11,11,17,17)):
        rows=short_map(bool(i%2),lines)
        glyph('map%dw'%i,0xe460+i*2,[r[:624] for r in rows])
        glyph('map%de'%i,0xe461+i*2,[r[624:] for r in rows])
    for i in range(6):
        glyph('key%d'%i,0xe470+i,control(i),-5)
    glyph('focus',0xe408,highlight(),-2)
    # Text bounds in 26.3 exclude runs of space glyphs. Register a drawable hit strip
    # for each real width, with only two alpha=1 corner pixels below the UI cutout.
    for i,w in enumerate((31,96,98)):
        t=Tile(w-1,9)
        t.rows[0][3]=t.rows[-1][-1]=1
        glyph('hit'+str(w),0xe409+i,t.rows)
    for i in range(1,5):
        for side in range(2):
            glyph('line%d_%d'%(i,side),0xe410+(i-1)*2+side,bubble(i,side),-2)
    glyph('choice',0xe418,chip(140),-4)
    glyph('control',0xe419,chip(91),-4)
    for i in range(6):glyph('buddy%d'%i,0xe420+i,friend(i))
    # Reuse the existing illustrations at icon size without duplicating any texture bytes.
    import models
    for i,(key,(_,index)) in enumerate(models.RESIDENTS.items()):
        assert i==index
        providers.append(dict(type='bitmap',file='qideng:folio/'+key+'.png',ascent=8,height=22,chars=[chr(0xe430+i)]))
    providers.append(dict(type='space',advances={chr(0xe800+i):i-320 for i in range(641)}))
    files['assets/qideng/font/desk.json']=json.dumps(dict(providers=providers),separators=(',',':')).encode()
    return files
