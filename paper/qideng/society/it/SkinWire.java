import com.mojang.blaze3d.platform.NativeImage;
import io.netty.buffer.Unpooled;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import net.minecraft.SharedConstants;
import net.minecraft.client.resources.DefaultPlayerSkin;
import net.minecraft.core.RegistryAccess;
import net.minecraft.network.RegistryFriendlyByteBuf;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.game.ClientboundSetEntityDataPacket;
import net.minecraft.server.Bootstrap;
import net.minecraft.server.packs.*;
import net.minecraft.server.packs.repository.*;
import net.minecraft.server.packs.resources.MultiPackResourceManager;
import net.minecraft.world.entity.player.PlayerModelType;
import net.minecraft.world.item.component.ResolvableProfile;

/** Client distribution APIs only. Does not initialize a player, window, network or token. */
public final class SkinWire {
    static Pack open(String name,String filename) {
        var info=new PackLocationInfo(name,Component.literal(name),PackSource.SERVER,Optional.empty());
        var supplier=new FilePackResources.FileResourcesSupplier(Path.of(filename));
        var p=Pack.readMetaAndCreate(info,supplier,PackType.CLIENT_RESOURCES,
            new PackSelectionConfig(false,Pack.Position.TOP,false));
        if(p==null || !p.getCompatibility().isCompatible()) throw new AssertionError("incompatible "+name);
        return p;
    }
    static void image(InputStream input) throws IOException {
        try(input;var img=NativeImage.read(input)) {
            assert img.getWidth()==64 && img.getHeight()==64;
        }
    }
    public static void main(String[] args) throws Exception {
        if(!SkinWire.class.desiredAssertionStatus()) throw new IllegalStateException();
        SharedConstants.tryDetectVersion();
        assert SharedConstants.getProtocolVersion()==777;
        Bootstrap.bootStrap();
        Pack folk=open("folio",args[1]),sky=open("sky",args[2]);
        var defaults=new HashSet<String>();
        var files=new HashSet<String>();
        var keys=new HashMap<String,UUID>();
        for(int k=0;k<2;k++) {
            var layers=new ArrayList<PackResources>();
            for(Pack pack:k==0?List.of(sky,folk):List.of(folk,sky)) pack.open().forEach(layers::add);
            try(var all=new MultiPackResourceManager(PackType.CLIENT_RESOURCES,layers);
                var names=Files.list(Path.of(args[0]))) {
                var paths=names.filter(p->p.toString().endsWith(".bin")).sorted().toList();
                assert paths.size()==68;
                for(Path path:paths) {
                    String filename=path.getFileName().toString();
                    boolean custom=filename.startsWith("folk-");
                    assert filename.matches("(base|folk)-[a-z0-9]{2,8}\\.bin");
                    String id=filename.substring(5,filename.length()-4);
                    var buf=new RegistryFriendlyByteBuf(Unpooled.wrappedBuffer(Files.readAllBytes(path)),RegistryAccess.EMPTY);
                    try {
                        var packet=ClientboundSetEntityDataPacket.STREAM_CODEC.decode(buf);
                        assert !buf.isReadable() && packet.id()>0;
                        var fields=new HashMap<Integer,Object>();
                        for(var item:packet.packedItems()) assert fields.put(item.id(),item.value())==null;
                        assert fields.keySet().equals(Set.of(2,3,16,17,19)) && Boolean.TRUE.equals(fields.get(3));
                        var component=(Component)((Optional<?>)fields.get(2)).orElseThrow();
                        assert component.getString().contains(" · ") && Byte.valueOf((byte)127).equals(fields.get(16));
                        assert ((Optional<?>)fields.get(19)).isEmpty();
                        var profile=(ResolvableProfile)fields.get(17);
                        var account=profile.partialProfile();
                        assert account.name().equals("qd_"+id);
                        assert keys.computeIfAbsent(id,x->account.id()).equals(account.id());
                        var skin=DefaultPlayerSkin.get(account).with(profile.skinPatch());
                        assert skin.model()==PlayerModelType.WIDE;
                        var texture=skin.body().texturePath();
                        if(custom) {
                            assert texture.toString().equals("qideng:textures/entity/resident/"+id+".png"):texture;
                            assert all.getResourceStack(texture).size()==1;
                            image(all.getResource(texture).orElseThrow().open());
                            files.add(texture.toString());
                        } else {
                            assert texture.toString().startsWith("minecraft:textures/entity/player/wide/"):texture;
                            image(SkinWire.class.getResourceAsStream("/assets/minecraft/"+texture.getPath()));
                            defaults.add(texture.toString());
                        }
                    } finally { buf.release(); }
                }
            }
            assert files.size()==34 && keys.size()==34 && new HashSet<>(keys.values()).size()==34 && defaults.size()==9;
            System.out.println("PASS client 777 codec, 68 packet bodies, 34 distinct costumes, 9 default bases, PNG decode, layer order "+k);
        }
    }
}
