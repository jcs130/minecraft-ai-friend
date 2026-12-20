"""Offline read-only verification of a stopped Paper 26.3 sky world against the pinned v3 schematic."""
import argparse, array, collections, gzip, hashlib, io, json, struct, zlib
from pathlib import Path

SHA = '44dd2468b161e8e0029c5b6a86fbf5174259f21b61932966518a89e8533d1be7'

def nbt(raw):
    stream = io.BytesIO(raw)
    def number(fmt):
        return struct.unpack('>'+fmt, stream.read(struct.calcsize('>'+fmt)))[0]
    def string():
        return stream.read(number('H')).decode('utf-8','replace')
    def tag(t):
        if t == 10:
            d = {}
            while (v:=number('B')):
                k = string()
                d[k] = tag(v)
            return d
        if t in range(1,7): return number('bhiqfd'[t-1])
        if t == 7: return stream.read(number('i'))
        if t == 8: return string()
        if t == 9:
            v = number('B')
            return [tag(v) for _ in range(number('i'))]
        if t in (11,12):
            n = number('i')
            return struct.unpack('>'+str(n)+('i' if t == 11 else 'Q'), stream.read(n*(4 if t == 11 else 8)))
        raise ValueError(f'unknown NBT {t}')
    kind = number('B')
    string()
    return tag(kind)

def chunks(folder):
    for region in sorted(folder.glob('r.*.*.mca')):
        _, rx, rz, _ = region.name.split('.')
        with region.open('rb') as f:
            table = struct.unpack('>1024I', f.read(4096))
            for index, loc in enumerate(table):
                if not loc: continue
                x = int(rx) * 32 + index % 32
                z = int(rz) * 32 + index // 32
                f.seek((loc >> 8)*4096)
                size, codec = struct.unpack('>IB', f.read(5))
                if codec & 128: raise ValueError(f'external MCA chunk {x} {z}')
                payload = f.read(size-1)
                if codec == 1: raw = gzip.decompress(payload)
                elif codec == 2: raw = zlib.decompress(payload)
                elif codec == 3: raw = payload
                else: raise ValueError(f'MCA codec {codec}')
                yield (x,z), nbt(raw)

def read_plan(path):
    blob = path.read_bytes()
    if hashlib.sha256(blob).hexdigest() != SHA: raise ValueError('unexpected schematic SHA-256')
    s = nbt(gzip.decompress(blob))['Schematic']
    if (s['Width'],s['Height'],s['Length'],s['Offset']) != (164,133,199,(-84,42,-88)):
        raise ValueError('unexpected schematic extent')
    palette = [None]*len(s['Blocks']['Palette'])
    for k,v in s['Blocks']['Palette'].items():
        mat, _, props = k.partition('[')
        palette[v] = (mat, dict(pair.split('=') for pair in props.strip(']').split(',') if pair))
    raw = iter(s['Blocks']['Data'])
    cells = array.array('H', (i if i < 128 else (i & 127) | (next(raw)<<7) for i in raw))
    if len(cells) != 164*133*199 or palette[0] != ('minecraft:air',{}): raise ValueError('unexpected data')
    return s,palette,cells

def section_indices(b):
    count = len(b['palette'])
    if count==1:
        for _ in range(4096): yield 0
        return
    bits = max(4,(count-1).bit_length())
    mask = (1<<bits)-1
    per = 64//bits
    data = b['data']
    if len(data) != (4095//per+1): raise ValueError('bad section length')
    for i in range(4096):
        yield (data[i//per] >> ((i%per)*bits)) & mask

def defaults(kind):
    # Paper 26.3 BlockState.CODEC emits just a name for a block's default state.
    # Only expand defaults explicitly requested by this pinned schematic.
    if kind.endswith('_slab'): return {'type':'bottom'}
    if kind.endswith('_stairs'): return {'facing':'north','half':'bottom'}
    if kind.endswith(('_wall_banner','_wall_sign')): return {'facing':'north'}
    if kind.endswith('_wall'): return {'north':'none','east':'none','south':'none','west':'none','up':'true'}
    if kind.endswith('_fence'): return {'north':'false','east':'false','south':'false','west':'false'}
    if kind in ('minecraft:lectern','minecraft:stonecutter','minecraft:chest'): return {'facing':'north'}
    if kind in ('minecraft:amethyst_cluster','minecraft:end_rod','minecraft:lightning_rod'): return {'facing':'up'}
    return {'minecraft:water':{'level':'0'},'minecraft:pink_petals':{'flower_amount':'1'},
            'minecraft:bell':{'attachment':'floor','facing':'north'},'minecraft:campfire':{'lit':'true'}}.get(kind,{})

def verify(folder, schematic):
    s, source, expected = read_plan(schematic)
    x0,y0,z0 = s['Offset']
    w,h,l = s['Width'],s['Height'],s['Length']
    x1,y1,z1 = x0+w,y0+h,z0+l
    targets = {(x,z) for x in range(x0//16, (x1-1)//16+1) for z in range(z0//16,(z1-1)//16+1)}
    statuses, tiles, pictures = {}, {}, []
    states = [('minecraft:air',{})]
    state_ids = {('minecraft:air',()):0}
    actual = array.array('H',[0])*len(expected)
    outside = collections.Counter()
    starts = collections.Counter()
    for (cx,cz), chunk in chunks(folder/'region'):
        if (cx,cz) != (chunk['xPos'],chunk['zPos']): raise ValueError('misplaced chunk')
        statuses[cx,cz] = chunk['Status'].removeprefix('minecraft:')
        starts.update(k for k,v in chunk.get('structures',{}).get('starts',{}).items() if v.get('id')!='INVALID')
        for tile in chunk.get('block_entities',[]):
            point = tuple(tile[k] for k in 'xyz')
            if point in tiles: raise ValueError('duplicate tile')
            tiles[point]=tile
        for section in chunk.get('sections',[]):
            b=section.get('block_states')
            if not b: continue
            palette=[]
            for item in b['palette']:
                if isinstance(item,str): name, props = item, {}
                else: name, props = item.get('id', item.get('',item.get('Name'))), item.get('properties',item.get('Properties',{}))
                if not name: raise ValueError(str(item))
                key = name,tuple(sorted(props.items()))
                if key not in state_ids:
                    state_ids[key] = len(states)
                    states.append((name,props))
                palette.append(state_ids[key])
            if palette == [0]: continue
            for i,p in enumerate(section_indices(b)):
                if not palette[p]: continue
                x = cx*16 + (i&15)
                z = cz*16 + ((i>>4)&15)
                y = section['Y']*16 + (i>>8)
                if x0<=x<x1 and y0<=y<y1 and z0<=z<z1:
                    actual[((y-y0)*l+(z-z0))*w+(x-x0)] = palette[p]
                else:
                    outside[states[palette[p]][0]] += 1
    for _, group in chunks(folder/'entities'):
        for ent in group.get('Entities',[]):
            if ent['id']=='minecraft:painting':
                pictures.append((ent['block_pos'],ent['variant'],ent['facing'],ent['Invulnerable']))

    def offset(p): return tuple(a+b for a,b in zip(s['Offset'],p))
    artworks=[]
    for e in s['Entities']:
        a=e['Data']
        artworks.append((offset(tuple(a['Tile'+k] for k in 'XYZ')),a['variant'],a['facing'],a['Invulnerable']))
    stats=collections.Counter()
    errors=[]
    for item in s['Blocks']['BlockEntities']:
        loc=offset(item['Pos'])
        t=tiles.get(loc)
        if not t or t['id'] != item['Id']:
            errors.append([loc,'block entity id'])
            continue
        stats['matching_block_entities']+=1
        if item['Id']=='minecraft:banner':
            patterns=item['Data'].get('patterns',[])
            if t.get('patterns',[])!=patterns: errors.append([loc,'pattern'])
            else: stats['matching_patterned_banners' if patterns else 'matching_plain_banners']+=1
        if item['Id']=='minecraft:sign':
            data=item['Data']
            matches=t.get('is_waxed',0)==data['is_waxed']
            for side in ('front_text','back_text'):
                want=data[side].copy()
                want['messages']=[json.loads(a)['text'] for a in want['messages']]
                matches &= all(t.get(side,{}).get(k)==v for k,v in want.items())
            if not matches: errors.append([loc,'sign'])
            else: stats['matching_signs']+=1

    pending = sorted(p for p in targets if statuses.get(p) not in ('terrain','initialize_light','light','spawn','full'))
    terrain=targets-set(pending)
    counts=collections.Counter()
    if not pending:
        counts.update(zip(expected,actual))
    else:
        for cx,cz in terrain:
            left,right = max(x0,cx*16),min(x1,cx*16+16)
            for z in range(max(z0,cz*16), min(z1,cz*16+16)):
                for y in range(h):
                    start=(y*l+z-z0)*w+left-x0
                    end=start+right-left
                    counts.update(zip(expected[start:end],actual[start:end]))
    total=sum(counts.values())
    source_solid=len(expected)-expected.count(0)
    expected_here=sum(n for (a,b),n in counts.items() if a)
    actual_here=sum(n for (a,b),n in counts.items() if b)
    diffs=collections.Counter()
    default_count=0
    wrong_materials=0
    for (a,b), n in counts.items():
        kind,props=source[a]
        name,values=states[b]
        if not values and props:
            values=defaults(name)
            default_count+=n
        if kind!=name:
            diffs[f'{kind} -> {name}']+=n
            wrong_materials+=n
        elif not all(values.get(k)==v for k,v in props.items()):
            diffs[f'{kind} {props} -> {values}']+=n
    return {
        'all_mca_chunk_status':collections.Counter(statuses.values()),'stored_structures':starts,
        'blueprint_chunk_range':{'x':[x0//16,(x1-1)//16],'z':[z0//16,(z1-1)//16]},
        'blueprint_chunk_status':collections.Counter(statuses.get(p,'absent') for p in targets),
        'unverified_chunks':pending,
        'blueprint_cells':len(expected),'verified_cells':total,'matching_cells':total-sum(diffs.values()),
        'material_mismatches':wrong_materials,'expanded_default_states':default_count,
        'blueprint_non_air':source_solid,'expected_non_air_in_verified_chunks':expected_here,
        'actual_non_air_in_verified_chunks':actual_here,'not_yet_generated_non_air':source_solid-expected_here,
        'outside_non_air':dict(outside.most_common(10)),'differences':dict(diffs.most_common(15)),
        'block_entities':len(tiles),**stats,'block_entity_errors':errors,
        'paintings':len(pictures),'painting_anchors_facing_variants_invulnerable_match':sorted(artworks)==sorted(pictures)
    }

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('world',type=Path,help='stopped dimensions/qideng/sky directory')
    parser.add_argument('schematic',type=Path,nargs='?',default=Path(__file__).resolve().parents[3]/'assets/cloud-city/qiandeng-v3.schem')
    args=parser.parse_args()
    result=verify(args.world,args.schematic)
    print(json.dumps(result,indent=2,ensure_ascii=False))
    if (result['differences'] or result['outside_non_air'] or result['stored_structures'] or result['block_entity_errors']
            or result['not_yet_generated_non_air'] or result['block_entities']!=result.get('matching_block_entities')
            or not result['painting_anchors_facing_variants_invulnerable_match']):
        raise SystemExit(1)
