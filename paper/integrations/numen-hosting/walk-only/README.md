# Hosted Numen terrain-safe walking

Apply [the source patch](numen-v0.1.5-walk-only.patch) to upstream Minecraft 1.21.1 at commit `06422d1847e0782f91a1bacc5997e74a0249b6c0`. Use git apply --unidiff-zero for the patch. Build with `python build.py <patched-source> <server-libraries> <jdk21-javac> <new-jar-path>`. The builder verifies both deployed Hosted 0.1.5 binaries before compiling. It replaces three outer classes, the matching compiler-generated movement switch map, and the version field in the hosted plugin descriptor.

The Lua method `numen_hosted.move.walk_only(position, radius)` uses the original pathfinder with terrain edits disabled for that trip. The controller still independently verifies the body pose and, for a dungeon room, the original run and stage readback. License follows the corresponding upstream sources.
