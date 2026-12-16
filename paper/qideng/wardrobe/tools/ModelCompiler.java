import com.elfmcys.yesstevemodel.resource.YSMBinarySerializer;
import com.elfmcys.yesstevemodel.resource.YSMFolderDeserializer;
import java.nio.file.*;
import java.util.*;
import rip.ysm.security.YsmCrypt;

/** Build time only. Accept only the fixed, locally authored outfit files. */
public final class ModelCompiler {
    public static void main(String[] args) throws Exception {
        var root=Path.of(args[0]);
        int total=0;
        for (var key:Arrays.copyOfRange(args,1,args.length)) {
            if(!key.matches("[a-z0-9]{2,8}")) throw new IllegalArgumentException("roster");
            var data=new TreeMap<String,byte[]>();
            for (var name:List.of("main.json","arm.json","main.animation.json","cloth.png","info.json"))
                data.put(name,Files.readAllBytes(root.resolve(key).resolve(name)));
            try(var reader=new YSMFolderDeserializer(data)) {
                var model=reader.deserialize();
                // The original geometry already uses 16 units per block.
                model.properties.heightScale=1.0f;
                model.properties.widthScale=1.0f;
                if (!model.mainEntity.textures.keySet().equals(Set.of("cloth")))
                    throw new IllegalStateException("cloth texture required "+model.mainEntity.textures.keySet());
                try(var buf=YSMBinarySerializer.serialize(model,32,true)) {
                    var raw=buf.toArray();
                    boolean custom=key.matches("model[0-7]");
                    if (raw.length<2048 || raw.length>(custom?4*1024*1024:65536))
                        throw new IllegalStateException("unexpected model length "+raw.length);
                    if(custom){
                        var index=new byte[56];
                        var sha=HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(raw));
                        long[] h=YsmCrypt.calculateModelHashes(sha,index);
                        int bytes=YsmCrypt.encryptServerCache(raw,index,h[0],h[1]).length;
                        System.out.println("model bytes="+raw.length+" cache="+bytes);
                        total+=bytes;
                        if(bytes>1048576||total>3145728)throw new IllegalStateException("companion transfer budget exceeded");
                    }
                    Files.write(root.resolve(key+".bin"),raw);
                    System.out.println("compiled "+key+" "+raw.length);
                }
            }
        }
    }
}
