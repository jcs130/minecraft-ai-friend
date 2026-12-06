# Public beginner guide

The camp's welcome pavilion has a written book at `minecraft:overworld` `-1101 65 -601`. Right-click the lectern to open the guide in the client's book screen. The plugin keeps the guide in the lectern and retains the region's block and inventory protections. An older book without pages uses the four pages packaged in `resources/guide-pages.txt`.

The public reading handler applies to the single signed beginner guide at this position. Player books and other lecterns continue to use their usual handling. The source is compiled for Java 21 against the Minecraft 1.21.1 Bukkit API. Use the locked [self-host builder](../../self-host/README.md) with `build --component GuideLectern` to compile the plugin and package both resources. Install the resulting JAR during a normal restart.
