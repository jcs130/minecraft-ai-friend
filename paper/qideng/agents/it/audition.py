"""Owner-only calibration. Constant loopback Cormy URL and only the public lines shipped with the project."""
import argparse,collections,hashlib,http.client,io,json,time,wave,struct
from pathlib import Path
from contextlib import closing
ROOT=Path(__file__).resolve().parents[2]

def voices():
    cast={}
    indices=collections.Counter()
    for row in (ROOT/'cloud/speech/cast.tsv').read_text('utf8').splitlines()[1:]:
        speaker,sex,age,public,job,parent,digest=row.split('\t')
        if speaker=='-':
            speaker=parent+'_'+format(indices[parent],"x")
            indices[parent]+=1
        if public.startswith("qdj-public-"):cast[speaker]=(sex,age,public,job)
    assert len(cast)==71
    return cast

def render(voice,line,attempt=0):
    assert 0<len(line)<=24
    req=json.dumps(dict(model="Cormy-TTS",voice=voice,input=line,response_format="wav",
        instructions="轻松自然，像在身边和朋友说话，吐字清楚。"),ensure_ascii=False).encode()
    with closing(http.client.HTTPConnection("127.0.0.1",8017,timeout=14)) as c:
        c.request("POST","/v1/audio/speech",req,{"Content-Type":"application/json","Connection":"close"})
        res=c.getresponse()
        if res.status in (429,503) and attempt<3:
            c.close()
            time.sleep(2**(attempt+1))
            return render(voice,line,attempt+1)
        assert res.status==200,res.status
        data=res.read(1152045)
    with wave.open(io.BytesIO(data),'rb') as reader:
        assert reader.getparams()[:3]==(1,2,48000)
        n=reader.getnframes()
        assert 4800<=n<=576000 and 44+n*2==len(data)
        pcm=reader.readframes(n)
        peak=max(abs(v[0]) for v in struct.iter_unpack('<h',pcm))
        assert peak>250
    return data,pcm,round(n/48000,2),peak

def main(out,bank):
    out.mkdir()
    cast=voices()
    lines=[r.split('\t') for r in (ROOT/"wardrobe/presets.tsv").read_text("utf8").splitlines()[1:]]
    report=[]
    clips=[]
    if bank:(out/"greetings").mkdir()
    for idx in range(2 if bank else 1):
      audio=[]
      for title,alias,_,code,look,_,_,_,*text,reviewed in lines:
        first=text[idx]
        sex,age,key,job=cast[code]
        assert sex==("女" if int(look)<4 else "男")
        start=time.monotonic()
        data,pcm,secs,peak=render(key,first)
        expense=round(time.monotonic()-start,2)
        digest=hashlib.sha256(data).hexdigest()
        if bank:
            (out/'greetings'/(digest+'.wav')).write_bytes(data)
            clips.append('\t'.join((key,first,digest))+'\n')
        (out/(alias+('-again' if idx else '')+'.wav')).write_bytes(data)
        report.append(dict(name=alias,voice=key,sex=sex,age=age,origin=job,words=first,duration=secs,
                           peak=peak,elapsed=expense,sha256=hashlib.sha256(data).hexdigest()))
        print("PASS",alias,sex,job,key,secs,peak,expense,flush=True)
        audio.append(pcm)
      with wave.open(str(out/('again.wav' if idx else 'auditions.wav')),'wb') as wav:
        wav.setparams((1,2,48000,0,'NONE','not compressed'))
        wav.writeframes((b'\0\0'*30000).join(audio))
    assert len({a['voice'] for a in report})==len(lines)
    assert len({a['sha256'] for a in report})==len(report)
    if bank:(out/'greetings'/'manifest.tsv').write_text(''.join(clips),'utf8',newline='\n')
    (out/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf8')

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--output',type=Path,required=True)
    p.add_argument('--greetings',action='store_true',help='prepare an offline copy of the fixed public welcome lines')
    options=p.parse_args()
    main(options.output,options.greetings)
