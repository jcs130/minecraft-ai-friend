package city.qideng.wardrobe;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import rip.ysm.security.YsmCrypt;

/** Only bundled, locally authored outfits. No client uploads or filesystem-selected model IDs. */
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
        if(roster.size()!=43)throw new IOException("incomplete roster");
        uniforms.addAll(roster);
        for(var l:Look.values())if(!uniforms.remove(l.key))throw new IOException("unknown outfit");
        for (String key:roster) {
            try(var in=Rack.class.getResourceAsStream("/outfits/"+key+".bin")) {
                if(in==null) throw new IOException("use wardrobe/assemble.py");
                byte[] raw=in.readNBytes(65537);
                if(raw.length<2048||raw.length>65536) throw new IOException("invalid model");
                String sha=HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(raw));
                long[] h=YsmCrypt.calculateModelHashes(sha,index);
                var bytes=YsmCrypt.encryptServerCache(raw,index,h[0],h[1]);
                var ref=new Ref(h[0],h[1]);
                if(bytes.length>12288 || !YsmCrypt.verifyServerCache(bytes,h[0],h[1])
                        ||items.put(ref,new Cloth(ref,key,bytes))!=null) throw new IOException("invalid model cache");
            }
        }
    }
}
