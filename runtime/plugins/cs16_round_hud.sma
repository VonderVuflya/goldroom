#include <amxmodx>

new g_enabled, g_hud;

public plugin_init() {
    register_plugin("Round start HUD", "1.0", "CS16");
    g_enabled = create_cvar("cs16_round_hud", "0", .has_min = true, .min_val = 0.0,
        .has_max = true, .max_val = 1.0);
    g_hud = CreateHudSyncObj();
    register_logevent("show_round_start", 2, "1=Round_Start");
}

public show_round_start() {
    if (!get_pcvar_num(g_enabled)) {
        return;
    }
    new players[32], count;
    get_players(players, count, "ch");
    if (!count) {
        return;
    }
    set_hudmessage(90, 202, 255, -1.0, 0.22, 0, 0.0, 2.5, 0.1, 0.3);
    for (new index = 0; index < count; index++) {
        ShowSyncHudMsg(players[index], g_hud, "Round started");
    }
}
