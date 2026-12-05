#!/bin/sh
set -eu

for map in /run/cs16-room/maps/*.bsp; do
    if [ -f "$map" ]; then
        file=${map##*/}
        # A stock graph only belongs to the BSP it shipped with. The catalogue's
        # Dust II 2×2 BSP is the one additional map with a bundled graph.
        if [ "$file" = de_dust2x2.bsp ]; then
            echo "e57186338263df664480819f97730f1b2430f5c0ed73461c8dd2e265f7578c43  $map" |
                sha256sum --status -c || rm -f cstrike/addons/yapb/data/graph/de_dust2x2.graph
        elif ! cmp -s "$map" "cstrike/maps/$file"; then
            rm -f "cstrike/addons/yapb/data/graph/${file%.bsp}.graph"
        fi
        # The stock files belong to the base image user. Replacing the directory
        # entry lets a room choose an upload with the same basename as a stock map.
        rm -f "cstrike/maps/${map##*/}"
        cp "$map" "cstrike/maps/${map##*/}"
    fi
done
if [ ! -f "cstrike/maps/$1.bsp" ]; then
    printf 'Map unavailable: %s\n' "$1" >&2
    exit 1
fi
umask 077
if [ -f /run/cs16-room/.auth-key ]; then
    cp /run/cs16-room/.auth-key cstrike/addons/amxmodx/data/.cs16-auth.secret
fi
cp /run/cs16-room/room.cfg cstrike/cs16_room.cfg
cp /run/cs16-room/mapcycle.txt cstrike/cs16_mapcycle.txt
ln -sf /run/cs16-room/round.json cstrike/cs16_round.json
printf '%s\n' "$3" > cstrike/cs16_room.mode
amxx=cstrike/addons/amxmodx
config=$amxx/configs/plugins.ini
if [ -f /run/cs16-room/plugins.ini ]; then
    cp /run/cs16-room/plugins.ini "$config"
fi
while IFS= read -r plugin; do
    case "$plugin" in
        *[!A-Za-z0-9_.-]*|.*) printf 'Invalid AMXX plugin name\n' >&2; exit 1 ;;
        *.amxx) ;;
        *) printf 'Invalid AMXX plugin name\n' >&2; exit 1 ;;
    esac
    package=/opt/cs16/amxx/$plugin
    if [ -f "/run/cs16-room/plugins/$plugin" ]; then
        package=/run/cs16-room/plugins/$plugin
    fi
    cp "$package" "$amxx/plugins/$plugin"
done < "$config"
# Xash sizes its client and edict tables at map load. The live admission cap
# is independent of those tables and is applied by the room plugin.
exec ./xash +ip 0.0.0.0 -port 27015 -game cstrike "+maxplayers 32" "+map $1"
