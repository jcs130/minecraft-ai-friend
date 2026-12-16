package city.qideng.wardrobe;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import rip.ysm.security.YsmCrypt;

/** Bundled outfits plus an optional, offline-compiled owner collection. No client uploads. */
final class Rack {
    enum Look {
        JADE("竹雨"), DUSK("夜渡"), MAPLE("枫信");
        final String name, key, model;
        Look(String name) {
            this.name=name;
            this.key=name().toLowerCase(Locale.ROOT);
            this.model="qideng_"+key;
        }
        static Look find(String s) {
            for (Look l:values()) if(l.name.equals(s)||l.key.equalsIgnoreCase(s)||l.model.equals(s)) return l;
            return null;
        }
    }
    record Ref(long a,long b) {}
    record Cloth(Ref ref,String key,byte[] bytes) {}
    record Fitting(String digest,String title,String sex,String credit) {
        String key(){return "x"+digest.substring(0,15);}
    }
    final Map<String,Fitting> local=new LinkedHashMap<>();
    String skipped;
    final Map<Ref,Cloth> items=new LinkedHashMap<>();
    final Set<String> uniforms=new HashSet<>();
    final byte[] index,cache;
    final long directory;

    Rack(Path folder) throws Exception {
        Files.createDirectories(folder);
        // The client receives these stable cache identifiers. They are never proof of identity.
        Path id=folder.resolve("catalog.bin");
        if(Files.notExists(id)) {
            var raw=new byte[120];
            new SecureRandom().nextBytes(raw);
            Files.write(id,raw,StandardOpenOption.CREATE_NEW);
        }
        if(Files.size(id)!=120) throw new IOException("invalid catalog");
        var meta=ByteBuffer.wrap(Files.readAllBytes(id));
        directory=meta.getLong();
        index=new byte[56]; cache=new byte[56];
        meta.get(index).get(cache);
        var roster=new LinkedHashSet<String>();
        try(var in=Rack.class.getResourceAsStream("/outfits/roster.txt")){
            if(in==null)throw new IOException("use wardrobe/assemble.py");
            for(String key:new String(in.readNBytes(512),java.nio.charset.StandardCharsets.US_ASCII).split("\n")){
                if(!key.matches("[a-z0-9]{2,8}") || !roster.add(key))throw new IOException("invalid roster");
            }
        }
        if(roster.size()!=49)throw new IOException("incomplete roster");
        uniforms.addAll(roster);
        for(var l:Look.values())if(!uniforms.remove(l.key))throw new IOException("unknown outfit");
        for (String key:roster) {
            try(var in=Rack.class.getResourceAsStream("/outfits/"+key+".bin")) {
                if(in==null) throw new IOException("use wardrobe/assemble.py");
                byte[] raw=in.readNBytes(65537);
                if(raw.length<2048||raw.length>65536) throw new IOException("invalid model");
                var item=encode(key,raw,hash(raw),12288);
                if(items.put(item.ref(),item)!=null)throw new IOException("duplicate asset");
            }
        }
        Path path=folder.resolve("companions");
        if(!Files.notExists(path,LinkOption.NOFOLLOW_LINKS)){
            try { readPersonal(path); }
            catch(Exception ex){ skipped=ex.getClass().getSimpleName(); }
        }
    }
    private static String hash(byte[] data) throws GeneralSecurityException {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
    }
    private static byte[] bounded(Path p,int limit)throws IOException{
        if(!Files.isRegularFile(p,LinkOption.NOFOLLOW_LINKS)||Files.size(p)>limit)throw new IOException("invalid file");
        try(var input=Files.newInputStream(p,LinkOption.NOFOLLOW_LINKS)){
            byte[] data=input.readNBytes(limit+1);
            if(data.length>limit)throw new IOException("invalid length");
            return data;
        }
    }
    private Cloth encode(String key,byte[] raw,String sha,int limit)throws Exception{
        long[] h=YsmCrypt.calculateModelHashes(sha,index);
        var bytes=YsmCrypt.encryptServerCache(raw,index,h[0],h[1]);
        var ref=new Ref(h[0],h[1]);
        if(bytes.length>limit||!YsmCrypt.verifyServerCache(bytes,h[0],h[1]))throw new IOException("invalid model cache");
        return new Cloth(ref,key,bytes);
    }
    private void readPersonal(Path folder)throws Exception{
        if(!Files.isDirectory(folder,LinkOption.NOFOLLOW_LINKS))throw new IOException("invalid folder");
        var pending=new LinkedHashMap<Ref,Cloth>();
        var found=new LinkedHashMap<String,Fitting>();
        var names=new HashSet<String>();
        var rows=new String(bounded(folder.resolve("manifest.tsv"),8192),java.nio.charset.StandardCharsets.UTF_8).lines().toList();
        if(rows.isEmpty()||rows.size()>8||bounded(folder.resolve("NOTICE.txt"),262144).length==0)
            throw new IOException("invalid companion collection");
        for(var line:rows){
            var v=line.split("\t",-1);
            if(v.length!=4 || !v[0].matches("[0-9a-f]{64}") || !v[1].matches("[\\p{L}0-9· _-]{1,12}")
                    || v[1].isBlank() || !names.add(v[1]) || !v[2].matches("男|女|通用") || v[3].isBlank()
                    || !v[3].matches("[\\p{L}0-9· 　—+/._、，（）()-]{1,80}"))
                throw new IOException("invalid companion manifest");
            var fit=new Fitting(v[0],v[1],v[2],v[3]);
            var raw=bounded(folder.resolve(fit.digest()+".bin"),262144);
            if(raw.length<2048||!hash(raw).equals(fit.digest())||found.put(fit.key(),fit)!=null)
                throw new IOException("invalid companion asset");
            var item=encode(fit.key(),raw,fit.digest(),27648);
            if(items.containsKey(item.ref())||pending.put(item.ref(),item)!=null)
                throw new IOException("duplicate companion");
        }
        // Install only a complete set. A damaged optional package never hides the base outfits.
        items.putAll(pending);
        local.putAll(found);
        uniforms.addAll(found.keySet());
    }
}
