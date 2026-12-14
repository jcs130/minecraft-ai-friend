#!/bin/sh
set -eu

root="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
out_dir="${OUT_DIR:-$root/build}"
java_bin="${JAVA_HOME:-}"

if [ -n "$java_bin" ] && [ -x "$java_bin/bin/javac" ]; then
    javac_cmd="$java_bin/bin/javac"
    java_cmd="$java_bin/bin/java"
    jar_cmd="$java_bin/bin/jar"
else
    javac_cmd="$(command -v javac)"
    java_cmd="$(command -v java)"
    jar_cmd="$(command -v jar)"
fi

if [ -n "${PAPER_CLASSPATH:-}" ]; then
    cp="$PAPER_CLASSPATH"
elif [ -n "${PAPER_SERVER_DIR:-}" ]; then
    cp="$(find "$PAPER_SERVER_DIR" -name '*.jar' ! -name 'QiandengHudPilot*.jar' | paste -sd ':' -)"
else
    echo "ERROR: Set PAPER_SERVER_DIR (containing Paper server libraries/versions jars) or PAPER_CLASSPATH." >&2
    exit 1
fi

pe_jar="${PACKETEVENTS_JAR:-}"
if [ -z "$pe_jar" ] && [ -n "${PAPER_SERVER_DIR:-}" ] && [ -d "$PAPER_SERVER_DIR/plugins" ]; then
    pe_jar="$(find "$PAPER_SERVER_DIR/plugins" -maxdepth 1 -name 'packetevents*.jar' | head -n 1 || true)"
fi
if [ -n "$pe_jar" ] && [ -f "$pe_jar" ]; then
    cp="$cp:$pe_jar"
else
    echo "ERROR: PacketBridge.java requires PacketEvents Spigot API jar at compile time (set PACKETEVENTS_JAR or place it in PAPER_SERVER_DIR/plugins)." >&2
    exit 1
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/qiandeng-hud-build.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT

mkdir -p "$out_dir" "$work/gen" "$work/plugin"

"$javac_cmd" --release 21 -encoding UTF-8 -proc:none -d "$work/gen" \
    "$root/src/VfxPackBuilder.java" \
    "$root/src/HudPackGenerator.java"
"$java_cmd" -cp "$work/gen" org.qiandengji.hudpilot.HudPackGenerator "$out_dir/qiandeng-hud.zip"

pack_size=$(wc -c < "$out_dir/qiandeng-hud.zip" | tr -d ' ')
if [ "$pack_size" -ge 524288 ]; then
    echo "ERROR: qiandeng-hud.zip exceeds 512 KB budget ($pack_size bytes)" >&2
    exit 1
fi

"$javac_cmd" --release 21 -encoding UTF-8 -proc:none -cp "$cp" -d "$work/plugin" \
    "$root/src/WeaponArchetype.java" \
    "$root/src/PacketBridge.java" \
    "$root/src/VfxDirector.java" \
    "$root/src/CombatEngine.java" \
    "$root/src/HubConfig.java" \
    "$root/src/HubStore.java" \
    "$root/src/ContentRegistry.java" \
    "$root/src/EquipmentEngine.java" \
    "$root/src/SafeDeliveryService.java" \
    "$root/src/CloudMcpServer.java" \
    "$root/src/MyCliCommand.java" \
    "$root/src/HubWorldController.java" \
    "$root/src/HubGameplayMenus.java" \
    "$root/src/QiandengHudPlugin.java"
cp "$root/plugin.yml" "$work/plugin/"
cp "$root/config.yml" "$work/plugin/"
cp "$root/content.yml" "$work/plugin/"
cp "$out_dir/qiandeng-hud.zip" "$work/plugin/qiandeng-hud.zip"
"$jar_cmd" --create --file "$out_dir/QiandengHudPilot.jar" -C "$work/plugin" .

ls -lh "$out_dir/qiandeng-hud.zip" "$out_dir/QiandengHudPilot.jar"
if command -v shasum >/dev/null 2>&1; then
    shasum -a 1 "$out_dir/qiandeng-hud.zip" "$out_dir/QiandengHudPilot.jar"
elif command -v sha1sum >/dev/null 2>&1; then
    sha1sum "$out_dir/qiandeng-hud.zip" "$out_dir/QiandengHudPilot.jar"
fi
