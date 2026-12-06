package org.qiandengji.folkways.appearance;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;

final class SkinPresets {
    record Skin(String name, String signature, String texture) {}

    private final Path directory;

    SkinPresets(Path directory) {
        this.directory = directory;
    }

    Skin load(String name) {
        if (!name.matches("[a-z0-9_]{1,48}")) throw new IllegalArgumentException("预设 ID 格式不对");
        Path file = directory.resolve(name + ".customskin");
        try {
            if (!Files.isRegularFile(file) || Files.isSymbolicLink(file) || Files.size(file) > 16384) {
                throw new IllegalArgumentException("服务器没有这个皮肤预设");
            }
            JsonObject parsed = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
            String texture = parsed.get("value").getAsString();
            String signature = parsed.get("signature").getAsString();
            if (!name.equals(parsed.get("skinName").getAsString()) || signature.length() > 2048
                    || Base64.getDecoder().decode(signature).length < 128) {
                throw new IllegalArgumentException("皮肤属性无效");
            }
            var payload = JsonParser.parseString(new String(Base64.getDecoder().decode(texture), StandardCharsets.UTF_8)).getAsJsonObject();
            URI uri = URI.create(payload.getAsJsonObject("textures").getAsJsonObject("SKIN").get("url").getAsString());
            if (!("https".equals(uri.getScheme()) || "http".equals(uri.getScheme()))
                    || !"textures.minecraft.net".equals(uri.getHost()) || uri.getUserInfo() != null || uri.getPort() != -1
                    || uri.getQuery() != null || uri.getFragment() != null
                    || !uri.getRawPath().matches("/texture/[a-f0-9]{32,128}")) {
                throw new IllegalArgumentException("未找到 Minecraft 签名皮肤地址");
            }
            return new Skin(name, signature, texture);
        } catch (IOException | NullPointerException | IllegalStateException | com.google.gson.JsonParseException error) {
            throw new IllegalArgumentException("皮肤预设内容不完整", error);
        }
    }
}
