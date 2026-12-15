import com.elfmcys.yesstevemodel.resource.YSMBinarySerializer;
import com.elfmcys.yesstevemodel.resource.YSMFolderDeserializer;
import java.nio.file.*;
import java.util.*;

/** Build time only. Accept only the fixed, locally authored outfit files. */
public final class ModelCompiler {
    public static void main(String[] args) throws Exception {
        var root=Path.of(args[0]);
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
                    if (raw.length<2048 || raw.length>65536) throw new IllegalStateException("unexpected model length");
                    Files.write(root.resolve(key+".bin"),raw);
                    System.out.println("compiled "+key+" "+raw.length);
                }
            }
        }
    }
}
