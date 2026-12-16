import com.elfmcys.yesstevemodel.resource.YSMBinaryDeserializer;
import com.elfmcys.yesstevemodel.resource.YSMBinarySerializer;
import rip.ysm.security.YsmCrypt;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Set;
import java.util.HexFormat;

/** Offline preflight using the same pack reader and cache builder as the pinned client.
 * No scripts or animations run here. Reviewed CC0 inputs are serialized to the v32 server format. */
public final class PackCheck {
    public static void main(String[] args)throws Exception {
        var file=Path.of(args[0]);
        if(Files.size(file)>2097152)throw new IllegalArgumentException("pack size");
        var data=Files.readAllBytes(file);
        var digest=HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
        if(!digest.equals(args[1]))throw new IllegalArgumentException("pack changed");
        var content=YsmCrypt.decryptYsmFile(data);
        try(var reader=new YSMBinaryDeserializer(content)){
            if(content.length>8388608)throw new IllegalArgumentException("model size");
            var model=reader.deserializeKeepOpen();
            reader.parseYSMFooter(model);
            var p=model.properties;
            boolean legacy=args.length==5;
            if((!legacy&&model.formatVersion!=32)||!p.isFree||!(p.widthScale>=.3&&p.widthScale<=1.5)
                    ||!(p.heightScale>=.3&&p.heightScale<=1.5)||!model.mainEntity.textures.containsKey(args[2]))
                throw new IllegalArgumentException("require a compatible available companion and exact texture");
            if(legacy&&(!(model.formatVersion==15&&"v15-cc0".equals(args[4])||model.formatVersion==4&&"v4-cc0".equals(args[4])
                    &&digest.equals("1c7f927ac6857c8e168ea138b9c51c8766a049c0d9d5314b44b8982ca82c05bb"))||!Set.of("CC0","CC 0","CC0-1.0").contains(model.metadata.licenseType)
                    ||!model.functionFiles.isEmpty()))throw new IllegalArgumentException("only a reviewed CC0 input");
            // A .ysm archive and a client sync payload have different framing, even for v32.
            // Reproduce ServerModelManager's normal network serialization. Never export model parts.
            try(var normalized=YSMBinarySerializer.serialize(model,32,true)){
                byte[] packet=normalized.toArray();
                if(packet.length<2048||packet.length>8388608)throw new IllegalArgumentException("transfer budget");
                try(var probe=new YSMBinaryDeserializer(packet,32)){
                    var result=probe.deserializeKeepOpen();
                    if(!result.mainEntity.textures.containsKey(args[2])
                            ||!result.mainEntity.animationFiles.keySet().equals(model.mainEntity.animationFiles.keySet())
                            ||!result.soundFiles.keySet().equals(model.soundFiles.keySet()))
                        throw new IllegalArgumentException("incomplete client payload");
                }
                var key=new byte[56];
                var hash=YsmCrypt.calculateModelHashes(digest,key);
                var encoded=YsmCrypt.encryptServerCache(packet,key,hash[0],hash[1]);
                if(encoded.length>2097152||!YsmCrypt.verifyServerCache(encoded,hash[0],hash[1]))
                    throw new IllegalArgumentException("cache or size");
                var cache=YsmCrypt.encryptYsmFile(packet);
                if(cache.length>2097152||!Arrays.equals(packet,YsmCrypt.decryptYsmFile(cache)))
                    throw new IllegalArgumentException("cache round trip");
                Files.write(Path.of(args[3]),cache,java.nio.file.StandardOpenOption.CREATE_NEW);
                System.out.println("PASS original format="+model.formatVersion+" cache="+encoded.length+" motions="+model.properties.extraAnimations.size()
                    +" textures="+model.mainEntity.textures.size()+" audio="+model.soundFiles.size());
                Arrays.fill(packet,(byte)0);
            }
        }finally{Arrays.fill(content,(byte)0);}
    }
}
