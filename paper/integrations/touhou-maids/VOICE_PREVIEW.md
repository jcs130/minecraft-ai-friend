# Maid voice previews and voice pack build

The bridge offers a versioned Java resource pack on request. It waits for the player’s successful load receipt before playing the selected recording. It rechecks the original maid owner and distance before playback. Declined or failed pack loads can be retried. NeoForge’s native sound-picker reads the separate Touhou Little Maid pack.

The inputs and outputs are pinned in [maid-voice-pack.lock.json](maid-voice-pack.lock.json). Only use the server’s authorized source archives. The lock records digests and contains no audio. The output packs retain attribution. The native ZIP is a client modpack supplement. Java and NeoForge users can also use the in-game bridge menu with the immutable Java pack URL in the lock.

Build with Python 3 and the original platform and bridge JARs listed in the lock. The native archive directory should contain the 15 files listed in the lock.

```text
python build_voice_assets.py <platform-jar> <bridge-jar> <native-source-dir> <output-dir>
python build-voice-preview.py --baseline <bridge-jar> --classpath-file <deps.txt> --javac <jdk21-javac> --resource-pack <output-dir/qiandengji-maid-voice-java-20261207-r1.zip> --output <preview-jar>
```

The dependency file holds one platform-separated classpath line for the deployed Youer, Bukkit and NeoForge dependencies. The builder prepends the pinned bridge. The preview overlay was built separately before composition with the inventory and cross-world guide fixes. The combined branch’s bridge uses the same six preview classes and embedded Java ZIP. When replacing the preview package on a server, set `java-voice-resource-pack-url` to the matching public HTTPS artifact.

A readback of the rebuilt assets verified 102 catalogue voices, 398 registered sounds and 2,798 audio references. The Java and native ZIPs, platform JAR and standalone bridge reproduced their frozen SHA-256 digests. The six class entries and embedded ZIP also matched the combined server candidate.
