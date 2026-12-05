ARG CS16_BASE_IMAGE=ghcr.io/balintsoos/cs16-web-server@sha256:75a410e3406cbc525329df93216c740ca76d92d45b0da7e850ef762b4f106148
FROM ${CS16_BASE_IMAGE}
USER root
WORKDIR /xashds

COPY --from=engine xash filesystem_stdio.so ./
COPY --from=deps metamod_i386.so amxx-base.tar.gz amxx-cstrike.tar.gz yapb.tar.gz de_dust2x2.graph /tmp/cs16-deps/
COPY plugins/cs16_room.sma /tmp/cs16_room.sma
COPY plugins/cs16_auth.sma /tmp/cs16_auth.sma
COPY plugins/cs16_round_hud.sma /tmp/cs16_round_hud.sma
COPY plugins/cs16_damage_hud.sma /tmp/cs16_damage_hud.sma
RUN set -eu; \
    cd cstrike; \
    tar -xzf /tmp/cs16-deps/amxx-base.tar.gz; \
    tar -xzf /tmp/cs16-deps/amxx-cstrike.tar.gz; \
    tar -xzf /tmp/cs16-deps/yapb.tar.gz; \
    install -m644 /tmp/cs16-deps/de_dust2x2.graph addons/yapb/data/graph/de_dust2x2.graph; \
    install -Dm644 /tmp/cs16-deps/metamod_i386.so addons/metamod/metamod_i386.so; \
    printf 'gamedll dlls/cs.so\n' > addons/metamod/config.ini; \
    printf '%s\n' 'linux addons/amxmodx/dlls/amxmodx_mm_i386.so' 'linux addons/yapb/bin/yapb.so' > addons/metamod/plugins.ini; \
    sed -i 's|^gamedll_linux.*|gamedll_linux "addons/metamod/metamod_i386.so"|' liblist.gam; \
    grep -q '^gamedll_linux.*metamod_i386' liblist.gam; \
    sed -i -e 's/^yb_quota .*/yb_quota "0"/' \
      -e 's/^yb_autovacate .*/yb_autovacate "0"/' \
      -e 's/^yb_difficulty .*/yb_difficulty "1"/' \
      -e 's/^yb_name_prefix .*/yb_name_prefix "[BOT]"/' \
      -e 's/^yb_chat .*/yb_chat "0"/' \
      -e 's/^yb_radio_mode .*/yb_radio_mode "0"/' \
      -e 's/^yb_ignore_cvars_on_changelevel .*/yb_ignore_cvars_on_changelevel ""/' \
      -e 's/^yb_graph_analyze_auto_start .*/yb_graph_analyze_auto_start "0"/' \
      -e 's/^yb_graph_url .*/yb_graph_url ""/' addons/yapb/conf/yapb.cfg; \
    cd addons/amxmodx/scripting; \
    LD_LIBRARY_PATH=.:/xashds ./amxxpc /tmp/cs16_room.sma -o../plugins/cs16_room.amxx; \
    LD_LIBRARY_PATH=.:/xashds ./amxxpc /tmp/cs16_auth.sma -o../plugins/cs16_auth.amxx; \
    LD_LIBRARY_PATH=.:/xashds ./amxxpc /tmp/cs16_round_hud.sma -o../plugins/cs16_round_hud.amxx; \
    LD_LIBRARY_PATH=.:/xashds ./amxxpc /tmp/cs16_damage_hud.sma -o../plugins/cs16_damage_hud.amxx; \
    cd ../../..; \
    mkdir -p /opt/cs16/amxx; \
    mv addons/amxmodx/plugins/*.amxx /opt/cs16/amxx/; \
    printf '%s\n' admincmd.amxx adminhelp.amxx multilingual.amxx menufront.amxx mapsmenu.amxx adminvote.amxx cs16_auth.amxx cs16_room.amxx cs16_round_hud.amxx > addons/amxmodx/configs/plugins.ini; \
    : > addons/amxmodx/configs/users.ini; \
    printf '\n%s\n' 'log on' 'exec cs16_room.cfg' >> server.cfg; \
    mkdir -p logs download addons/yapb/data/train; \
    chmod u+rwx addons/yapb/data/train; \
    chown xashds:xashds . maps logs download; \
    chown -R xashds:xashds addons; \
    rm -rf /tmp/cs16-deps /tmp/cs16_room.sma /tmp/cs16_auth.sma /tmp/cs16_round_hud.sma /tmp/cs16_damage_hud.sma
COPY --chmod=755 room-entrypoint.sh /usr/local/bin/cs16-room
USER xashds
ENTRYPOINT ["/usr/local/bin/cs16-room"]
CMD ["de_dust2", "16", "classic"]
