package city.qideng.skyvoice;

import com.google.gson.JsonObject;
import java.io.*;
import java.net.*;
import java.nio.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.atomic.*;
import static java.nio.charset.StandardCharsets.*;

/** Partner output only. Never receives player messages, voice packets, owner IDs or world state. */
final class PartnerStudio implements AutoCloseable {
    private static final int MAX=576000, WIRE_MAX=2*MAX;
    private static final String MODEL="Cormy-TTS";
    private static final String DELIVERY="轻松自然，像在身边和朋友说话，吐字清楚。";
    private final URI endpoint;
    private final String mode;
    private final Path keyFile;
    private final Map<String,String> aliases;
    private final AtomicBoolean busy=new AtomicBoolean();
    private final AtomicLong good=new AtomicLong(),miss=new AtomicLong(),warm=new AtomicLong(),failure=new AtomicLong();
    private volatile long mutedUntil;
    private volatile boolean closed;
    private volatile HttpURLConnection active;
    // Tiny fixed soundboard. No generated dialogue, player content or variable facts can enter it.
    private static final List<String> CUES=List.of("我在，慢慢说。","我在，先给你看看行囊。",
        "好，我跟你走。","我在这里等你。","好，我先停下。","我先核对要用的材料。",
        "我先看看田里有什么能收。","我把要做的事写在这儿了。","饭还热着，我们一起吃吧。","你看，桥那头的灯亮了。");
    private record Sample(int cue,String voice) {}
    // Only the reviewed greeting sheet is indexed. No requests, chat, recordings or misses are stored.
    private record Greeting(String voice,String phrase) {}
    private final Map<Greeting,byte[]> welcome=new HashMap<>();
    private boolean brokenBank;
    private final Map<Sample,byte[]> fixed=new LinkedHashMap<>(32,.75f,true);
    private static Map<String,String> resolve(InputStream stream) throws IOException {
        var result=new HashMap<String,String>();
        var indices=new HashMap<String,Integer>();
        try(var reader=new BufferedReader(new InputStreamReader(stream,UTF_8))){
            reader.readLine();
            for(String row;(row=reader.readLine())!=null;){
                String[] v=row.split("\t");
                if(v.length!=7)throw new IOException("partner cast schema");
                var key=v[0];
                if(key.equals("-"))key=v[5]+"_"+Integer.toHexString(indices.merge(v[5],1,Integer::sum)-1);
                if(!v[3].matches("qdj-public-[a-z0-9-]{2,64}"))continue;
                if(result.put(key,v[3])!=null)throw new IOException("ambiguous public voice");
            }
        }
        if(result.size()!=71||new HashSet<>(result.values()).size()!=71)throw new IOException("public roster incomplete");
        return Map.copyOf(result);
    }
    static PartnerStudio open(IslandVoice plugin,Path folder){
        Path config=folder.resolve("partner.properties");
        if(!Files.isRegularFile(config,LinkOption.NOFOLLOW_LINKS))return null;
        try(var f=Files.newBufferedReader(config,UTF_8)){
            var options=new Properties();
            options.load(f);
            String mode=options.getProperty("backend","moss").strip();
            if("moss".equals(mode))return null;
            return new PartnerStudio(folder,mode,resolve(Objects.requireNonNull(plugin.getResource("cast.tsv"))));
        }catch(IOException|RuntimeException invalid){
            plugin.getLogger().warning("Partner renderer not available, using local voice bank.");return null;
        }
    }
    private PartnerStudio(Path folder,String mode,Map<String,String> aliases) throws IOException{
        this.mode=mode;
        this.aliases=aliases;
        // Fixed loopback only. LiteLLM may only use the local Cormy routing alias.
        endpoint=switch(mode){
            case "cormy" -> URI.create("http://127.0.0.1:8017/v1/audio/speech");
            case "litellm" -> URI.create("http://127.0.0.1:4000/v1/audio/speech");
            default -> throw new IOException("unknown renderer");
        };
        keyFile=mode.equals("litellm")?folder.resolve("litellm.key"):null;
        if(keyFile!=null&&!Files.isRegularFile(keyFile,LinkOption.NOFOLLOW_LINKS))throw new IOException("no dedicated local key");
        if("cormy".equals(mode)){
            try{loadCues(folder.resolve("greetings"));}
            catch(IOException|RuntimeException e){brokenBank=true;dropCues();}
        }
    }
    private void loadCues(Path root)throws IOException{
        if(!Files.exists(root,LinkOption.NOFOLLOW_LINKS))return;
        var file=root.resolve("manifest.tsv");
        if(!Files.isDirectory(root,LinkOption.NOFOLLOW_LINKS)||!Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS)
                ||Files.size(file)>16384)throw new IOException();
        var rows=Files.readAllLines(file);
        if(rows.isEmpty()||rows.size()>16)throw new IOException();
        var hashes=new HashSet<String>();
        var counts=new HashMap<String,Integer>();
        for(var line:rows){
            var v=line.split("\t",-1);
            if(v.length!=3||!aliases.containsValue(v[0])||counts.merge(v[0],1,Integer::sum)>2
                    ||v[1].isBlank()||v[1].length()>24||v[1].chars().anyMatch(Character::isISOControl)
                    ||!v[2].matches("[a-f0-9]{64}")||!hashes.add(v[2]))throw new IOException();
            var sound=root.resolve(v[2]+".wav");
            if(!Files.isRegularFile(sound,LinkOption.NOFOLLOW_LINKS)||Files.size(sound)>WIRE_MAX+44)throw new IOException();
            byte[] data=Files.readAllBytes(sound);
            try{
                var hash=HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(data));
                if(!hash.equals(v[2])||welcome.putIfAbsent(new Greeting(v[0],v[1]),decode(data))!=null)
                    throw new IOException();
            }catch(java.security.NoSuchAlgorithmException e){throw new IOException(e);}
            finally{Arrays.fill(data,(byte)0);}
        }
    }
    private void dropCues(){
        synchronized(welcome){for(var b:welcome.values())Arrays.fill(b,(byte)0);welcome.clear();}
    }
    String stats(){return "partner="+mode+" matched="+aliases.size()+" rendered="+good.get()+" cached="+warm.get()
        +" fallback="+miss.get()+" errors="+failure.get()+" greetings="+(brokenBank?"invalid":welcome.size());}
    private void remember(Sample sample,byte[] pcm){
        synchronized(fixed){
            if(closed)return;
            var prev=fixed.put(sample,pcm.clone());
            if(prev!=null)Arrays.fill(prev,(byte)0);
            if(fixed.size()>24){
                var victim=fixed.keySet().iterator().next();
                Arrays.fill(fixed.remove(victim),(byte)0);
            }
        }
    }

    byte[] render(String role,String text) throws InterruptedIOException {
        if(closed||Thread.currentThread().isInterrupted())throw new InterruptedIOException();
        String voice=aliases.get(role);
        if(voice==null||text==null||text.isBlank()||text.length()>24||text.chars().anyMatch(Character::isISOControl)){
            miss.incrementAndGet();return null;
        }
        synchronized(welcome){
            var clip=welcome.get(new Greeting(voice,text));
            if(clip!=null){warm.incrementAndGet();return clip.clone();}
        }
        Sample sample=new Sample(CUES.indexOf(text),voice);
        if(sample.cue>=0)synchronized(fixed){
            var ready=fixed.get(sample);
            if(ready!=null){warm.incrementAndGet();return ready.clone();}
        }
        if(System.nanoTime()-mutedUntil<0||!busy.compareAndSet(false,true)){miss.incrementAndGet();return null;}
        try{
            var pcm=request(voice,text);
            if(closed||Thread.currentThread().isInterrupted()){Arrays.fill(pcm,(byte)0);throw new InterruptedIOException();}
            good.incrementAndGet();
            if(sample.cue>=0)remember(sample,pcm);
            return pcm;
        }catch(IOException|RuntimeException error){
            if(closed||Thread.currentThread().isInterrupted())throw new InterruptedIOException();
            // Never substitute a different voice. Limit work during service restarts or GPU pressure.
            mutedUntil=System.nanoTime()+15_000_000_000L;
            failure.incrementAndGet();miss.incrementAndGet();return null;
        }finally{busy.set(false);}
    }
    private byte[] request(String voice,String text) throws IOException{
        var body=new JsonObject();
        body.addProperty("model",MODEL);body.addProperty("voice",voice);
        body.addProperty("input",text);body.addProperty("response_format","wav");
        if(keyFile==null)body.addProperty("instructions",DELIVERY);
        var bytes=body.toString().getBytes(UTF_8);
        HttpURLConnection c=(HttpURLConnection)endpoint.toURL().openConnection(Proxy.NO_PROXY);
        active=c;
        try{
            if(closed)throw new InterruptedIOException();
            c.setInstanceFollowRedirects(false);c.setUseCaches(false);
            c.setConnectTimeout(400);c.setReadTimeout(6700);
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type","application/json");
            c.setRequestProperty("Connection","close");
            if(keyFile!=null){
                if(!Files.isRegularFile(keyFile,LinkOption.NOFOLLOW_LINKS)||Files.size(keyFile)>1024)throw new IOException();
                var key=Files.readString(keyFile,US_ASCII).strip();
                if(!key.matches("[a-zA-Z0-9._-]{16,512}"))throw new IOException();
                c.setRequestProperty("Authorization","Bearer "+key);
            }
            c.setDoOutput(true);c.setFixedLengthStreamingMode(bytes.length);
            try(var out=c.getOutputStream()){out.write(bytes);}
            if(c.getResponseCode()!=200||c.getContentLengthLong()>WIRE_MAX+44)throw new IOException();
            var type=c.getContentType();
            if(type==null||!type.toLowerCase(Locale.ROOT).matches("audio/(x-)?wav(e)?(;.*)?|application/octet-stream"))throw new IOException();
            try(var in=c.getInputStream()){
                var data=in.readNBytes(WIRE_MAX+45);
                try{return decode(data);}
                finally{Arrays.fill(data,(byte)0);}
            }
        }finally{Arrays.fill(bytes,(byte)0);active=null;c.disconnect();}
    }
    /** Cormy 1.6 emits a canonical mono 48 kHz little-endian WAV. No partial or unbounded clips. */
    static byte[] decode(byte[] wav) throws IOException{
        int n=wav.length-44;
        if(n<19200||n>WIRE_MAX||(n&1)!=0)throw new IOException();
        var in=ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN);
        if(in.getInt()!=0x46464952||in.getInt()!=wav.length-8||in.getInt()!=0x45564157
                ||in.getInt()!=0x20746d66||in.getInt()!=16||in.getShort()!=1||in.getShort()!=1
                ||in.getInt()!=48000||in.getInt()!=96000||in.getShort()!=2||in.getShort()!=16
                ||in.getInt()!=0x61746164||in.getInt()!=n)throw new IOException();
        int peak=0;
        while(in.hasRemaining())peak=Math.max(peak,Math.abs((int)in.getShort()));
        if(peak<256)throw new IOException();
        // The high-fidelity worker can pad a short clause with several seconds of noise floor.
        // Keep the last voiced sample plus 220 ms. Never chop a still-voiced clip at six seconds.
        int end=n;
        int floor=Math.max(115,peak/64);
        while(end>=2 && Math.abs((int)in.getShort(44+end-2))<floor)end-=2;
        int length=Math.min(n,Math.max(19200,end+21120));
        if(length>MAX)throw new IOException();
        var pcm=Arrays.copyOfRange(wav,44,44+length);
        if(length<n){
            var fade=ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN);
            for(int i=0;i<480;i++){
                int pos=length-2-i*2;
                fade.putShort(pos,(short)(fade.getShort(pos)*i/480));
            }
        }
        return pcm;
    }
    @Override public void close(){
        closed=true;
        dropCues();
        var c=active;if(c!=null)c.disconnect();
        synchronized(fixed){for(var b:fixed.values())Arrays.fill(b,(byte)0);fixed.clear();}
    }
}
