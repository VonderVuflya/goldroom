#!/bin/sh
set -eu

for map in /run/cs16-room/maps/*.bsp; do
    if [ -f "$map" ]; then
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
printf '%s\n' "$3" > cstrike/cs16_room.mode
exec ./xash +ip 0.0.0.0 -port 27015 -game cstrike "+maxplayers $2" "+map $1"
