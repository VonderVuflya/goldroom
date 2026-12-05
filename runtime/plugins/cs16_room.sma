#include <amxmodx>
#include <cstrike>
#include <fakemeta>
#include <fun>
#include <hamsandwich>
#include <json>

native cs16_apply_game_roles(sequence);

new const MODE_NAMES[][] = { "classic", "deathmatch", "gungame", "zombie" };
enum { CLASSIC, DEATHMATCH, GUNGAME, ZOMBIE };
new const WEAPONS[][] = {
    "weapon_glock18", "weapon_usp", "weapon_deagle", "weapon_mp5navy",
    "weapon_p90", "weapon_m3", "weapon_m4a1", "weapon_ak47", "weapon_awp", "weapon_knife"
};
new const AMMO[] = {
    CSW_GLOCK18, CSW_USP, CSW_DEAGLE, CSW_MP5NAVY, CSW_P90, CSW_M3, CSW_M4A1, CSW_AK47, CSW_AWP, CSW_KNIFE
};
new const TEAM_NAMES[][] = { "UNASSIGNED", "T", "CT", "SPEC" };
const RESPAWN_TASK = 100;
const ZOMBIE_TASK = 201;

new g_mode, g_slots, g_limit, g_limit_cvar;
new Float:g_last_round_apply = -1.0;
new g_round_sequence;
new bool:g_round_ended, bool:g_round_started;
new bool:g_round_has_opponents;
new g_money, g_freeze, g_gravity, g_friendly, g_password;
new bool:g_voice_enabled;
new g_bot_auto, g_bot_quota, g_bot_difficulty, g_held_slots;
new bool:g_graph_available, bool:g_bot_kick_pending[33];
new Float:g_bomb_deadline;
new g_winner[8], g_levels[33];
new bool:g_infected[33], bool:g_bot[33], bool:g_zombies_active, bool:g_mode_over;
new CsTeams:g_original_team[33];

public plugin_init() {
    register_plugin("Room control and modes", "1.0", "CS16");
    g_money = get_cvar_pointer("mp_startmoney");
    g_freeze = get_cvar_pointer("mp_freezetime");
    g_gravity = get_cvar_pointer("sv_gravity");
    g_friendly = get_cvar_pointer("mp_friendlyfire");
    g_password = get_cvar_pointer("sv_password");
    g_slots = get_maxplayers();
    g_limit = g_slots;
    g_limit_cvar = register_cvar("cs16_player_limit", "0", FCVAR_PROTECTED);
    g_bot_auto = register_cvar("cs16_auto_bots", "0", FCVAR_PROTECTED);
    g_round_sequence = register_cvar("cs16_round_sequence", "0", FCVAR_PROTECTED | FCVAR_SPONLY);
    register_cvar("cs16_bot_displace", "1", FCVAR_PROTECTED);

    register_event("DeathMsg", "on_kill", "a");
    register_srvcmd("cs16_kick", "kick_player");
    register_srvcmd("cs16_bot_kick", "kick_bot");
    register_event("SendAudio", "on_ct_win", "a", "2=%!MRAD_ctwin");
    register_event("SendAudio", "on_t_win", "a", "2=%!MRAD_terwin");
    register_logevent("on_plant", 3, "2=Planted_The_Bomb");
    register_logevent("on_round_start", 2, "1=Round_Start");
    register_logevent("on_round_end", 2, "1=Round_End");
    RegisterHam(Ham_Spawn, "player", "on_spawn", 1, true);
    RegisterHam(Ham_TakeDamage, "player", "on_damage", 0, true);
    RegisterHam(Ham_AddPlayerItem, "player", "on_add_item", 0, true);

    register_clcmd("buy", "block_buy");
    register_clcmd("buyequip", "block_buy");
    register_clcmd("autobuy", "block_buy");
    register_clcmd("rebuy", "block_buy");
}

public plugin_cfg() {
    new wanted[16];
    new file = fopen("cs16_room.mode", "rt");
    if (file) {
        fgets(file, wanted, charsmax(wanted));
        fclose(file);
        trim(wanted);
    }
    for (new mode = 0; mode < sizeof MODE_NAMES; mode++) {
        if (equal(wanted, MODE_NAMES[mode])) {
            g_mode = mode;
            break;
        }
    }
    if (g_mode != CLASSIC) {
        set_cvar_num("mp_autoteambalance", 0);
        set_cvar_num("mp_limitteams", 0);
    }
    new map[48], graph[96];
    get_mapname(map, charsmax(map));
    formatex(graph, charsmax(graph), "addons/yapb/data/graph/%s.graph", map);
    g_graph_available = bool:file_exists(graph, true);
    g_bot_quota = get_cvar_pointer("yb_quota");
    g_bot_difficulty = get_cvar_pointer("yb_difficulty");
    apply_round_settings();
    register_forward(FM_CVarGetFloat, "on_round_cvar");
    set_task(1.0, "publish_state", .flags = "b");
}

public on_round_cvar(const name[]) {
    // The pinned CS game DLL queries this only inside RestartRound, before a
    // complete reset assigns start money or the next freeze period is read.
    // It may query twice in the same frame while balancing teams.
    if (equal(name, "mp_autoteambalance")) {
        new Float:now = get_gametime();
        if (now != g_last_round_apply) {
            g_last_round_apply = now;
            // A manual restart can skip the Round_End log event.
            if (!g_round_ended) apply_game_role_boundary(g_round_started);
            g_round_ended = g_round_started = false;
            g_round_has_opponents = has_opponents();
            apply_round_settings();
        }
    }
    return FMRES_IGNORED;
}

stock apply_round_settings() {
    new JSON:intent = json_parse("cs16_round.json", true);
    if (intent == Invalid_JSON) {
        return;
    }
    set_pcvar_num(g_money, json_object_get_number(intent, "startMoney"));
    set_pcvar_num(g_freeze, json_object_get_number(intent, "freezeTime"));
    set_pcvar_num(g_gravity, json_object_get_number(intent, "gravity"));
    set_pcvar_num(g_friendly, json_object_get_bool(intent, "friendlyFire"));
    g_voice_enabled = json_object_get_bool(intent, "voiceEnabled");
    new password[65], previous[65];
    json_object_get_string(intent, "password", password, charsmax(password));
    get_pcvar_string(g_password, previous, charsmax(previous));
    if (!equal(password, previous)) {
        set_pcvar_string(g_password, password);
        new digest[65];
        access_digest(password, digest, charsmax(digest));
        server_print("CS16_ACCESS %s", digest);
    }
    g_limit = clamp(json_object_get_number(intent, "maxPlayers"), 4, g_slots);
    set_pcvar_num(g_limit_cvar, g_limit);
    if (g_bot_difficulty) {
        set_pcvar_num(g_bot_difficulty, json_object_get_number(intent, "difficulty"));
    }
    new enabled = _:json_object_get_bool(intent, "autoBots");
    json_free(intent);
    if (get_pcvar_num(g_bot_auto) != enabled) {
        set_pcvar_num(g_bot_auto, enabled);
        g_held_slots = 0;
        if (g_bot_quota && !enabled) {
            set_pcvar_num(g_bot_quota, 0);
        }
    }
    g_held_slots = min(g_limit, g_held_slots);
    trim_bots(update_quota());
}

stock bool:room_bot(id) {
    return g_bot[id] || bool:is_user_bot(id);
}

stock bool:has_opponents() {
    new bool:t, bool:ct;
    for (new id = 1; id <= g_slots; id++) {
        if (is_user_connected(id)) {
            new CsTeams:team = cs_get_user_team(id);
            t = t || team == CS_TEAM_T;
            ct = ct || team == CS_TEAM_CT;
            if (t && ct) {
                return true;
            }
        }
    }
    return false;
}

stock update_quota() {
    if (!g_bot_quota || !g_graph_available) {
        return 0;
    }
    new humans;
    new bool:has_player;
    for (new id = 1; id <= g_slots; id++) {
        if ((is_user_connected(id) || is_user_connecting(id)) && !room_bot(id)) {
            humans++;
            if (is_user_connected(id) && !is_user_hltv(id)) has_player = true;
        }
    }
    new available = max(0, g_limit - humans);
    new current = get_pcvar_num(g_bot_quota);
    new quota = min(available, current);
    if (get_pcvar_num(g_bot_auto)) {
        quota = has_player ? max(0, available - g_held_slots) : 0;
    }
    if (current != quota) {
        set_pcvar_num(g_bot_quota, quota);
    }
    return quota;
}

stock trim_bots(quota) {
    for (new id = 1; id <= g_slots; id++) {
        if (!is_user_connected(id) || !room_bot(id) || g_bot_kick_pending[id]) {
            continue;
        }
        if (quota > 0) {
            quota--;
        } else {
            g_bot_kick_pending[id] = true;
            server_cmd("kick #%d", get_user_userid(id));
        }
    }
}

stock kick_room_client(bool:bot) {
    new target[16];
    read_argv(1, target, charsmax(target));
    new userid = str_to_num(target[1]);
    if (target[0] != '#' || userid < 1) {
        return;
    }
    for (new id = 1; id <= g_slots; id++) {
        if (is_user_connected(id) && get_user_userid(id) == userid && room_bot(id) == bot) {
            if (bot && g_bot_quota) {
                if (g_bot_kick_pending[id]) {
                    return;
                }
                g_bot_kick_pending[id] = true;
                if (get_pcvar_num(g_bot_auto)) {
                    g_held_slots = min(g_limit, g_held_slots + 1);
                }
                set_pcvar_num(g_bot_quota, max(0, get_pcvar_num(g_bot_quota) - 1));
            }
            server_cmd("kick #%d", userid);
            return;
        }
    }
}

public kick_player() { kick_room_client(false); }
public kick_bot() { kick_room_client(true); }

stock send_json(const marker[], JSON:message) {
    new text[512];
    json_serial_to_string(message, text, charsmax(text));
    server_print("%s %s", marker, text);
    json_free(message);
}

stock bool:access_digest(const password[], digest[], length) {
    if (!password[0] || equali(password, "none")) {
        copy(digest, length, "-");
        return false;
    }
    hash_string(password, Hash_Sha256, digest, length);
    strtolower(digest);
    return true;
}

// Goldroom clients opt in to private reliable HUD messages.
stock send_goldroom_value(const format[], const value[]) {
    new enabled[3], message = get_user_msgid("TextMsg");
    if (!message) return;
    for (new id = 1; id <= g_slots; id++) {
        if (!is_user_connected(id) || room_bot(id) || is_user_hltv(id)) continue;
        get_user_info(id, "_grhud", enabled, charsmax(enabled));
        if (!equal(enabled, "1")) continue;
        message_begin(MSG_ONE, message, _, id);
        write_byte(1);
        write_string(format);
        write_string(value);
        message_end();
    }
}

stock send_bomb_clock(seconds) {
    new value[12];
    num_to_str(seconds, value, charsmax(value));
    send_goldroom_value("#Goldroom_BombClock", value);
}

stock apply_game_role_boundary(bool:notify) {
    // Keep the sequence distinct across maps within the same engine instance.
    new value[12];
    get_pcvar_string(g_round_sequence, value, charsmax(value));
    new sequence = str_to_num(value) + 1;
    num_to_str(sequence, value, charsmax(value));
    set_pcvar_string(g_round_sequence, value);
    cs16_apply_game_roles(sequence);
    if (notify) send_goldroom_value("#Goldroom_RoundEnd", value);
}

public on_plant() {
    g_bomb_deadline = get_gametime() + get_cvar_float("mp_c4timer");
    send_bomb_clock(floatround(g_bomb_deadline - get_gametime(), floatround_ceil));
}

stock stop_bomb_clock() {
    if (g_bomb_deadline > 0.0) send_bomb_clock(0);
    g_bomb_deadline = 0.0;
}

public publish_state() {
    if (g_bomb_deadline > 0.0) {
        new seconds = floatround(g_bomb_deadline - get_gametime(), floatround_ceil);
        if (seconds > 0) send_bomb_clock(seconds);
        else stop_bomb_clock();
    }
    // A room waiting for opponents may never end its warm-up. In particular,
    // enabling autofill must be able to supply the missing team.
    new bool:waiting = !g_round_has_opponents && !has_opponents();
    if (waiting) {
        apply_round_settings();
    }
    new map[48], password[65], digest[65];
    get_mapname(map, charsmax(map));
    get_pcvar_string(g_password, password, charsmax(password));
    new JSON:snapshot = json_init_object();
    json_object_set_string(snapshot, "map", map);
    json_object_set_string(snapshot, "mode", MODE_NAMES[g_mode]);
    json_object_set_bool(snapshot, "waitingForOpponents", waiting);
    json_object_set_bool(snapshot, "voiceEnabled", g_voice_enabled);
    json_object_set_number(snapshot, "maxPlayers", g_limit);
    new quota = update_quota();
    if (get_pcvar_num(g_bot_auto) && quota == 0) trim_bots(0);
    new JSON:bots = json_init_object();
    json_object_set_bool(bots, "auto", get_pcvar_num(g_bot_auto) != 0);
    if (g_bot_difficulty) {
        json_object_set_number(bots, "difficulty", get_pcvar_num(g_bot_difficulty));
    }
    json_object_set_number(bots, "heldSlots", g_held_slots);
    json_object_set_string(bots, "status", !g_bot_quota ? "unavailable" : (g_graph_available ? "ready" : "missing_graph"));
    json_object_set_bool(snapshot, "pluginInventory", true);
    new round_hud = get_cvar_pointer("cs16_round_hud");
    if (round_hud) {
        json_object_set_bool(snapshot, "roundHud", get_pcvar_num(round_hud) != 0);
    }
    new JSON:settings = json_init_object();
    json_object_set_number(settings, "startMoney", get_pcvar_num(g_money));
    json_object_set_number(settings, "freezeTime", get_pcvar_num(g_freeze));
    json_object_set_number(settings, "gravity", get_pcvar_num(g_gravity));
    json_object_set_bool(settings, "friendlyFire", get_pcvar_num(g_friendly) != 0);
    json_object_set_bool(settings, "private", access_digest(password, digest, charsmax(digest)));
    json_object_set_value(snapshot, "settings", settings);
    json_free(settings);
    // Keep each record within the engine's console line limit.
    send_json("CS16_STATE", snapshot);
    send_json("CS16_BOTS", bots);
    server_print("CS16_ACCESS %s", digest);

    for (new id = 1; id <= g_slots; id++) {
        if (!is_user_connected(id) || is_user_hltv(id) || get_user_userid(id) < 1) {
            continue;
        }
        new name[32], ping, loss;
        get_user_name(id, name, charsmax(name));
        get_user_ping(id, ping, loss);
        new JSON:player = json_init_object();
        json_object_set_number(player, "id", get_user_userid(id));
        json_object_set_string(player, "name", name);
        json_object_set_string(player, "team", TEAM_NAMES[_:cs_get_user_team(id)]);
        json_object_set_number(player, "ping", max(ping, 0));
        g_bot[id] = room_bot(id);
        json_object_set_bool(player, "bot", g_bot[id]);
        send_json("CS16_PLAYER", player);
    }
    new file[96], status[24], count = get_pluginsnum();
    for (new index = 0; index < count; index++) {
        get_plugin(index, file, charsmax(file), .status = status, .len5 = charsmax(status));
        new JSON:plugin = json_init_object();
        json_object_set_string(plugin, "file", file);
        json_object_set_string(plugin, "status", status);
        send_json("CS16_AMXX", plugin);
    }
    server_print("CS16_END");
}

stock JSON:new_event(const kind[]) {
    new JSON:event = json_init_object();
    json_object_set_string(event, "type", kind);
    return event;
}

stock player_event(const kind[], id) {
    new name[32];
    get_user_name(id, name, charsmax(name));
    new JSON:event = new_event(kind);
    json_object_set_string(event, "name", name);
    json_object_set_number(event, "id", get_user_userid(id));
    json_object_set_bool(event, "bot", g_bot[id]);
    if (g_mode == GUNGAME && equal(kind, "weapon_level")) {
        json_object_set_number(event, "level", g_levels[id] + 1);
        json_object_set_string(event, "weapon", WEAPONS[g_levels[id]][7]);
    }
    send_json("CS16_EVENT", event);
}

public client_putinserver(id) {
    g_levels[id] = 0;
    g_infected[id] = false;
    g_original_team[id] = CS_TEAM_UNASSIGNED;
    g_bot[id] = bool:is_user_bot(id);
}

// Xash lacks the AMXX gamedata required for client_disconnected.
public client_disconnect(id) {
    remove_task(RESPAWN_TASK + id);
    g_levels[id] = 0;
    g_infected[id] = false;
    g_original_team[id] = CS_TEAM_UNASSIGNED;
    g_bot[id] = false;
    g_bot_kick_pending[id] = false;
}

public on_ct_win() { copy(g_winner, charsmax(g_winner), "CT"); }
public on_t_win() { copy(g_winner, charsmax(g_winner), "T"); }

public on_round_start() {
    g_round_started = true;
    stop_bomb_clock();
    g_winner[0] = 0;
    send_json("CS16_EVENT", new_event("round_start"));
    if (g_mode == ZOMBIE) {
        g_mode_over = false;
        remove_task(ZOMBIE_TASK);
        set_task(1.0, "start_infection", ZOMBIE_TASK);
    }
}

public on_round_end() {
    if (g_round_ended) return;
    g_round_ended = true;
    stop_bomb_clock();
    apply_game_role_boundary(true);
    new JSON:event = new_event("round_end");
    if (g_winner[0]) {
        json_object_set_string(event, "winner", g_winner);
    } else {
        json_object_set_null(event, "winner");
    }
    send_json("CS16_EVENT", event);
    g_winner[0] = 0;
    remove_task(ZOMBIE_TASK);
    if (g_zombies_active) {
        g_zombies_active = false;
        arrayset(g_infected, false, sizeof g_infected);
        for (new id = 1; id <= g_slots; id++) {
            if (is_user_connected(id) && g_original_team[id] != CS_TEAM_UNASSIGNED) {
                cs_set_user_team(id, g_original_team[id]);
                g_original_team[id] = CS_TEAM_UNASSIGNED;
            }
        }
    }
}

public on_kill() {
    new killer = read_data(1), victim = read_data(2);
    new killer_name[32], victim_name[32], weapon[32];
    new bool:killer_connected = killer >= 1 && killer <= g_slots && is_user_connected(killer);
    new bool:enemy_kill = killer_connected && killer != victim && cs_get_user_team(killer) != cs_get_user_team(victim);
    if (killer_connected) {
        get_user_name(killer, killer_name, charsmax(killer_name));
    }
    get_user_name(victim, victim_name, charsmax(victim_name));
    read_data(4, weapon, charsmax(weapon));
    new JSON:event = new_event("kill");
    json_object_set_string(event, "killer", killer_name);
    json_object_set_string(event, "victim", victim_name);
    json_object_set_number(event, "killerId", killer_connected ? get_user_userid(killer) : 0);
    json_object_set_number(event, "victimId", get_user_userid(victim));
    json_object_set_bool(event, "killerBot", killer_connected && g_bot[killer]);
    json_object_set_bool(event, "victimBot", g_bot[victim]);
    json_object_set_bool(event, "enemyKill", enemy_kill);
    json_object_set_string(event, "weapon", weapon);
    json_object_set_bool(event, "headshot", read_data(3) != 0);
    send_json("CS16_EVENT", event);

    if (g_mode == DEATHMATCH || g_mode == GUNGAME) {
        remove_task(RESPAWN_TASK + victim);
        set_task(1.5, "respawn", RESPAWN_TASK + victim);
    }
    if (g_mode == GUNGAME && enemy_kill && !g_mode_over && equal(weapon, WEAPONS[g_levels[killer]][7])) {
        if (++g_levels[killer] == sizeof WEAPONS) {
            g_mode_over = true;
            player_event("mode_win", killer);
            arrayset(g_levels, 0, sizeof g_levels);
            set_task(3.0, "reset_gungame");
            server_cmd("sv_restart 3");
        } else {
            give_loadout(killer);
            player_event("weapon_level", killer);
        }
    }
}

public reset_gungame() {
    g_mode_over = false;
}

public respawn(task) {
    new id = task - RESPAWN_TASK;
    if (is_user_connected(id) && !is_user_alive(id)) {
        new CsTeams:team = cs_get_user_team(id);
        if (team == CS_TEAM_T || team == CS_TEAM_CT) {
            ExecuteHamB(Ham_CS_RoundRespawn, id);
            if (is_user_alive(id)) {
                player_event("respawn", id);
            }
        }
    }
}

public on_spawn(id) {
    if (is_user_alive(id) && g_mode != CLASSIC) {
        give_loadout(id);
    }
}

stock give_loadout(id) {
    strip_user_weapons(id);
    give_item(id, "weapon_knife");
    cs_set_user_plant(id, 0, 0);
    if (g_mode == GUNGAME) {
        new level = g_levels[id];
        if (level < sizeof WEAPONS - 1) {
            give_item(id, WEAPONS[level]);
            cs_set_user_bpammo(id, AMMO[level], 90);
        }
    } else if (g_mode != ZOMBIE || !g_infected[id]) {
        give_item(id, "weapon_m4a1");
        cs_set_user_bpammo(id, CSW_M4A1, 90);
        give_item(id, "weapon_deagle");
        cs_set_user_bpammo(id, CSW_DEAGLE, 35);
    } else {
        set_user_health(id, 200);
    }
}

public block_buy(id) {
    return g_mode == CLASSIC ? PLUGIN_CONTINUE : PLUGIN_HANDLED;
}

public on_add_item(id, item) {
    if (g_mode == CLASSIC) {
        return HAM_IGNORED;
    }
    new weapon = cs_get_weapon_id(item);
    if (weapon == CSW_KNIFE) {
        return HAM_IGNORED;
    }
    new bool:allowed;
    if (g_mode == GUNGAME) {
        allowed = g_levels[id] < sizeof WEAPONS && weapon == AMMO[g_levels[id]];
    } else {
        allowed = !g_infected[id] && (weapon == CSW_M4A1 || weapon == CSW_DEAGLE);
    }
    if (!allowed) {
        SetHamReturnInteger(0);
        return HAM_SUPERCEDE;
    }
    return HAM_IGNORED;
}

public start_infection() {
    new players[32], count, id;
    for (id = 1; id <= g_slots; id++) {
        if (is_user_alive(id)) {
            players[count++] = id;
        }
    }
    if (count < 2) {
        return;
    }
    g_zombies_active = true;
    new patient = players[random_num(0, count - 1)];
    for (new index = 0; index < count; index++) {
        id = players[index];
        g_original_team[id] = cs_get_user_team(id);
        g_infected[id] = id == patient;
        cs_set_user_team(id, g_infected[id] ? CS_TEAM_T : CS_TEAM_CT);
        give_loadout(id);
        client_print(id, print_center, g_infected[id] ? "Zombie: infect humans with your knife" : "Human: survive the infection");
    }
    player_event("infection", patient);
}

public on_damage(victim, inflictor, attacker, Float:damage, damage_bits) {
    if (g_mode != ZOMBIE) {
        return HAM_IGNORED;
    }
    // Original teams return before sv_restart has spawned the next round.
    if (g_mode_over) {
        SetHamReturnInteger(0);
        return HAM_SUPERCEDE;
    }
    if (!g_zombies_active || attacker < 1 || attacker > g_slots || !g_infected[attacker] || g_infected[victim]
        || get_user_weapon(attacker) != CSW_KNIFE) {
        return HAM_IGNORED;
    }
    g_infected[victim] = true;
    cs_set_user_team(victim, CS_TEAM_T);
    give_loadout(victim);
    player_event("infection", victim);
    client_print(victim, print_center, "Infected: use your knife to infect humans");
    for (new id = 1; id <= g_slots; id++) {
        if (is_user_alive(id) && !g_infected[id]) {
            return HAM_SUPERCEDE;
        }
    }
    g_mode_over = true;
    copy(g_winner, charsmax(g_winner), "T");
    on_round_end();
    server_cmd("sv_restart 3");
    return HAM_SUPERCEDE;
}
