package org.qiandengji.folkways.appearance;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

public final class ResidentAppearancesTest {
    public static void main(String[] args) throws Exception {
        String nativeBody = "00000000-0000-0000-0000-000000000001";
        String serviceBody = "00000000-0000-0000-0000-000000000002";
        String nativeRow = """
                {"driver":"folkways_native","appearance":{"skin":"afu_anime_boy"},
                 "body":{"kind":"folkways","residentId":"farmer-01","uuid":"%s","world":"qiandengji:folkways_settlement"}}
                """.formatted(nativeBody);
        String serviceRow = """
                {"driver":"service_villager",
                 "body":{"kind":"villager","residentId":"botanist","uuid":"%s","world":"minecraft:overworld","anchor":[3,66,7]}}
                """.formatted(serviceBody);
        Path file = Files.createTempFile("qd-resident-appearance-", ".json");
        try {
            Files.writeString(file, "{\"schema\":1,\"residents\":[" + nativeRow + "," + serviceRow + "]}");
            var bindings = ResidentAppearances.read(file);
            require(bindings.size() == 1 && bindings.get(UUID.fromString(nativeBody)).skin().equals("afu_anime_boy"));
            require(!bindings.containsKey(UUID.fromString(serviceBody)));
            Files.writeString(file, "{\"schema\":1,\"residents\":[" + nativeRow + "," + serviceRow.replace(serviceBody, nativeBody) + "]}");
            try {
                ResidentAppearances.read(file);
                throw new AssertionError("duplicate physical body accepted");
            } catch (IllegalArgumentException expected) {
                require(expected.getMessage().contains("duplicate"));
            }
        } finally {
            Files.deleteIfExists(file);
        }
        if (args.length == 3) {
            var bindings = ResidentAppearances.read(Path.of(args[0]));
            var presets = new SkinPresets(Path.of(args[1]));
            require(bindings.size() == Integer.parseInt(args[2]));
            for (var binding : bindings.values()) presets.load(binding.skin());
            System.out.println("Dispatched signed presets: " + bindings.size());
        }
        System.out.println("Resident appearance roster checks passed");
    }

    private static void require(boolean check) {
        if (!check) throw new AssertionError("unexpected resident projection");
    }
}
