#include <amxmodx>
#include <amxmisc>

const GAME_ADMIN = ADMIN_KICK | ADMIN_SLAY | ADMIN_MAP | ADMIN_VOTE | ADMIN_MENU;
const Float:ROLE_LEASE = 3.0;
new const RESERVED_FILE[] = "addons/amxmodx/data/.cs16-reserved-names";
new g_key[40];
new g_userid[33], g_nonce[33], g_sequence;
new g_revision[33][33];
new Float:g_lease[33];
new g_wanted_revision[33][33], bool:g_wanted_admin[33];
new Float:g_wanted_lease[33];
new Trie:g_reserved;

public plugin_natives() {
    register_native("cs16_apply_game_roles", "apply_pending_roles");
}

public plugin_init() {
    register_plugin("Live game permissions", "2.0", "CS16");
    register_srvcmd("cs16_player_auth", "connection_permissions");
    register_clcmd("say /admin", "admin_menu");
    register_clcmd("say_team /admin", "admin_menu");
    register_clcmd("amx_restart", "restart_round", ADMIN_MAP, "- restart the round");

    new file = fopen("addons/amxmodx/data/.cs16-auth.secret", "rt");
    if (file) {
        fgets(file, g_key, charsmax(g_key));
        fclose(file);
        trim(g_key);
    }
    if (strlen(g_key) != 32)
        g_key[0] = 0;

    g_reserved = TrieCreate();
    file = fopen(RESERVED_FILE, "rt");
    if (file) {
        new name[40];
        while (fgets(file, name, charsmax(name))) {
            trim(name);
            if (name[0])
                TrieSetCell(g_reserved, name, 0);
        }
        fclose(file);
    }
    // Map changes reload AMXX inside the same engine. Keep a distinct slot
    // generation for that map even if a userid is recycled.
    new generation = register_cvar("cs16_auth_generation", "0", FCVAR_PROTECTED | FCVAR_SPONLY);
    g_sequence = get_pcvar_num(generation) + 1;
    set_pcvar_num(generation, g_sequence + 1000000);
    if (g_key[0])
        server_print("CS16_AUTH_%s reset", g_key);
    set_task(0.5, "expire_permissions", .flags = "b");
}

public plugin_end() {
    TrieDestroy(g_reserved);
}

public client_putinserver(id) {
    remove_user_flags(id);
    set_user_flags(id, ADMIN_USER);
    g_revision[id][0] = 0;
    g_lease[id] = 0.0;
    g_wanted_revision[id][0] = 0;
    g_wanted_lease[id] = 0.0;
    if (!g_key[0] || is_user_bot(id) || is_user_hltv(id))
        return;

    g_userid[id] = get_user_userid(id);
    g_nonce[id] = g_sequence++;
    update_name(id);

    new ticket[64], digest[65] = "-";
    get_user_info(id, "_cs16", ticket, charsmax(ticket));
    if (ticket[0])
        set_user_info(id, "_cs16", "");
    if (strlen(ticket) == 43)
        hash_string(ticket, Hash_Sha256, digest, charsmax(digest));
    server_print("CS16_AUTH_%s join %d %d %s", g_key, g_userid[id], g_nonce[id], digest);
}

// The pinned Xash build only exposes the older disconnect forward.
public client_disconnect(id) {
    if (g_nonce[id])
        server_print("CS16_AUTH_%s drop %d %d", g_key, g_userid[id], g_nonce[id]);
    g_userid[id] = g_nonce[id] = 0;
    g_revision[id][0] = 0;
    g_lease[id] = 0.0;
    g_wanted_revision[id][0] = 0;
    g_wanted_lease[id] = 0.0;
}

public client_infochanged(id) {
    if (g_nonce[id] && is_user_connected(id))
        update_name(id);
}

stock name_taken(id, const name[]) {
    new key[32], reserved_for;
    copy(key, charsmax(key), name);
    strtolower(key);
    if (TrieGetCell(g_reserved, key, reserved_for) && reserved_for != g_nonce[id])
        return true;
    new other[32];
    for (new slot = 1; slot <= MaxClients; slot++) {
        if (slot != id && is_user_connected(slot)) {
            get_user_name(slot, other, charsmax(other));
            if (equali(name, other))
                return true;
        }
    }
    return false;
}

stock reserve_name(id, const name[]) {
    new key[32];
    copy(key, charsmax(key), name);
    strtolower(key);
    if (!TrieSetCell(g_reserved, key, g_nonce[id], false))
        return;
    new file = fopen(RESERVED_FILE, "at");
    if (file) {
        fprintf(file, "%s^n", key);
        fclose(file);
    }
}

stock copy_name(output[], length, const input[]) {
    new end = min(strlen(input), length);
    while (end > 0 && (input[end] & 0xC0) == 0x80)
        end--;
    copy(output, end, input);
}

stock update_name(id) {
    new info[128], requested[32], chosen[32];
    get_user_info(id, "name", info, charsmax(info));
    trim(info);
    copy_name(requested, charsmax(requested), info);
    if (!requested[0])
        copy(requested, charsmax(requested), "Player");

    // Xash may append " (1)" before the DLL sees a duplicate. Apply the same
    // room naming rule while the original player is online and after leaving.
    new end = strlen(info) - 1;
    if (end > 3 && info[end] == ')') {
        new digit = end - 1;
        while (digit > 1 && '0' <= info[digit] <= '9')
            digit--;
        if (digit < end - 1 && digit > 1 && info[digit] == '(' && info[digit - 1] == ' ') {
            new base[32];
            info[digit - 1] = 0;
            copy_name(base, charsmax(base), info);
            info[digit - 1] = ' ';
            if (name_taken(id, base))
                copy(requested, charsmax(requested), base);
        }
    }
    copy(chosen, charsmax(chosen), requested);
    for (new number = 2; name_taken(id, chosen); number++) {
        new suffix[14];
        formatex(suffix, charsmax(suffix), "(%d)", number);
        // Keep a complete UTF-8 character before the suffix at the engine limit.
        copy_name(chosen, charsmax(chosen) - strlen(suffix), requested);
        add(chosen, charsmax(chosen), suffix);
    }
    if (!equal(info, chosen))
        set_user_info(id, "name", chosen);
    if (g_lease[id] > 0.0)
        reserve_name(id, chosen);
}

stock bool:set_game_admin(id, bool:allowed) {
    new flags = get_user_flags(id) & GAME_ADMIN;
    if (allowed) {
        if (flags == GAME_ADMIN)
            return false;
        remove_user_flags(id, ADMIN_USER);
        set_user_flags(id, GAME_ADMIN);
        update_name(id);
        client_print(id, print_chat, "[CS16] Game admin access enabled. Say /admin to open the menu.");
    } else {
        if (!flags)
            return false;
        remove_user_flags(id, GAME_ADMIN);
        set_user_flags(id, ADMIN_USER);
        // Clear pending selections in both AMXX menu systems.
        menu_cancel(id);
        show_menu(id, 0, "^n", 1);
        client_print(id, print_chat, "[CS16] Game admin access disabled.");
    }
    return true;
}

stock report_permissions(id, bool:allowed) {
    server_print("CS16_AUTH_%s applied %d %d %s %d", g_key, g_userid[id], g_nonce[id], g_revision[id], allowed);
}

public connection_permissions() {
    new arg[40], revision[33], lease_revision[33];
    read_argv(1, arg, charsmax(arg));
    if (!g_key[0] || !equal(arg, g_key))
        return PLUGIN_HANDLED;
    read_argv(2, arg, charsmax(arg));
    new userid = str_to_num(arg);
    read_argv(3, arg, charsmax(arg));
    new nonce = str_to_num(arg);
    read_argv(4, revision, charsmax(revision));
    if (userid <= 0 || nonce <= 0 || strlen(revision) != 32)
        return PLUGIN_HANDLED;
    read_argv(5, arg, charsmax(arg));
    new bool:allowed = equal(arg, "1") != 0;
    read_argv(6, lease_revision, charsmax(lease_revision));
    new Float:now = get_gametime();
    for (new id = 1; id <= MaxClients; id++) {
        if (g_nonce[id] != nonce || g_userid[id] != userid || !is_user_connected(id) ||
            get_user_userid(id) != userid || is_user_bot(id) || is_user_hltv(id))
            continue;
        copy(g_wanted_revision[id], charsmax(g_wanted_revision[]), revision);
        g_wanted_admin[id] = allowed;
        g_wanted_lease[id] = now + ROLE_LEASE;
        if (g_lease[id] > now && equal(g_revision[id], lease_revision))
            g_lease[id] = now + ROLE_LEASE;
        break;
    }
    return PLUGIN_HANDLED;
}

public apply_pending_roles() {
    if (!g_key[0]) return;
    new Float:now = get_gametime();
    for (new id = 1; id <= MaxClients; id++) {
        if (!g_nonce[id] || !g_wanted_revision[id][0] || !is_user_connected(id)
            || get_user_userid(id) != g_userid[id] || (g_wanted_admin[id] && g_wanted_lease[id] <= now))
            continue;
        new bool:allowed = g_wanted_admin[id];
        g_lease[id] = allowed ? now + ROLE_LEASE : 0.0;
        new bool:changed = set_game_admin(id, allowed);
        if (changed || !equal(g_revision[id], g_wanted_revision[id])) {
            copy(g_revision[id], charsmax(g_revision[]), g_wanted_revision[id]);
            report_permissions(id, allowed);
        }
    }
    server_print("CS16_AUTH_%s boundary %d", g_key, get_param(1));
}

public expire_permissions() {
    new Float:now = get_gametime();
    for (new id = 1; id <= MaxClients; id++) {
        if (g_lease[id] > 0.0 && g_lease[id] <= now && is_user_connected(id)) {
            g_lease[id] = 0.0;
            set_game_admin(id, false);
            report_permissions(id, false);
        }
    }
}

public admin_menu(id) {
    if (g_lease[id] <= get_gametime() || !(get_user_flags(id) & ADMIN_MENU)) {
        client_print(id, print_chat, "[CS16] Game admin access is required.");
        return PLUGIN_HANDLED;
    }
    amxclient_cmd(id, "amxmodmenu");
    return PLUGIN_HANDLED;
}

public restart_round(id, level, cid) {
    if (g_lease[id] > get_gametime() && cmd_access(id, level, cid, 1))
        server_cmd("sv_restart 1");
    return PLUGIN_HANDLED;
}
