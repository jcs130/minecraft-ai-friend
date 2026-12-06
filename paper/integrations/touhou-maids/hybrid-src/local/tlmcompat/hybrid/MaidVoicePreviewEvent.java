package local.tlmcompat.hybrid;

import com.google.gson.JsonObject;

final class MaidVoicePreviewEvent {
    private static final String IDLE = "touhou_little_maid:maid.mode.idle";

    static String sample(JsonObject pack) {
        String preferred = pack.has("preferredPreviewEvent") ? pack.get("preferredPreviewEvent").getAsString() : IDLE;
        String firstAvailable = null;
        for (var row : pack.getAsJsonArray("events")) {
            var event = row.getAsJsonObject();
            if (event.getAsJsonArray("files").isEmpty()) continue;
            String transport = event.get("transport").getAsString();
            if (preferred.equals(event.get("id").getAsString())) return transport;
            if (firstAvailable == null) firstAvailable = transport;
        }
        return firstAvailable;
    }

    private MaidVoicePreviewEvent() {}
}
