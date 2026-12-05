#include <amxmodx>
#include <amxmisc>

const GAME_ADMIN = ADMIN_KICK | ADMIN_SLAY | ADMIN_MAP | ADMIN_VOTE | ADMIN_MENU;
new g_key[40];
new g_userid[33], g_nonce[33];
new Float:g_lease[33];

public plugin_init() {
    register_plugin("Panel game accounts", "1.0", "CS16");
    register_srvcmd("cs16_player_auth", "account_permissions");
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
    set_task(1.0, "expire_permissions", .flags = "b");
}

public client_putinserver(id) {
    if (!g_key[0] || is_user_bot(id) || is_user_hltv(id))
        return;

    new ticket[64];
    get_user_info(id, "_cs16", ticket, charsmax(ticket));
    if (!ticket[0])
        return;
    set_user_info(id, "_cs16", "");
    if (strlen(ticket) != 43)
        return;

    new digest[65];
    hash_string(ticket, Hash_Sha256, digest, charsmax(digest));
    g_userid[id] = get_user_userid(id);
    g_nonce[id] = random_num(1, 2147483647);
    server_print("CS16_AUTH_%s claim %d %d %s", g_key, g_userid[id], g_nonce[id], digest);
}

// The pinned Xash build only exposes the older disconnect forward.
public client_disconnect(id) {
    if (g_nonce[id])
        server_print("CS16_AUTH_%s drop %d %d", g_key, g_userid[id], g_nonce[id]);
    g_userid[id] = g_nonce[id] = 0;
    g_lease[id] = 0.0;
}

stock set_game_admin(id, bool:allowed) {
    new bool:had_access = bool:((get_user_flags(id) & ADMIN_MENU) != 0);
    if (had_access == allowed)
        return;
    if (allowed) {
        remove_user_flags(id, ADMIN_USER);
        set_user_flags(id, GAME_ADMIN);
        client_print(id, print_chat, "[CS16] Game admin access enabled. Say /admin to open the menu.");
    } else {
        remove_user_flags(id, GAME_ADMIN);
        set_user_flags(id, ADMIN_USER);
        // Stock AMXX menu callbacks can retain a pending selection after the
        // menu was opened. Clear that selection when revoking its access.
        show_menu(id, 0, "^n", 1);
        client_print(id, print_chat, "[CS16] Game admin access disabled.");
    }
}

public account_permissions() {
    new arg[16];
    read_argv(1, arg, charsmax(arg));
    new userid = str_to_num(arg);
    read_argv(2, arg, charsmax(arg));
    new nonce = str_to_num(arg);
    if (userid <= 0 || nonce <= 0)
        return PLUGIN_HANDLED;
    read_argv(3, arg, charsmax(arg));
    new bool:allowed = equal(arg, "1") != 0;
    for (new id = 1; id <= MaxClients; id++) {
        if (g_nonce[id] != nonce || g_userid[id] != userid ||
            !is_user_connected(id) || get_user_userid(id) != userid)
            continue;
        g_lease[id] = allowed ? get_gametime() + 4.0 : 0.0;
        set_game_admin(id, allowed);
        break;
    }
    return PLUGIN_HANDLED;
}

public expire_permissions() {
    new Float:now = get_gametime();
    for (new id = 1; id <= MaxClients; id++) {
        if (g_lease[id] > 0.0 && g_lease[id] <= now && is_user_connected(id)) {
            g_lease[id] = 0.0;
            set_game_admin(id, false);
        }
    }
}

public admin_menu(id) {
    if (!(get_user_flags(id) & ADMIN_MENU)) {
        client_print(id, print_chat, "[CS16] Game admin access is required.");
        return PLUGIN_HANDLED;
    }
    amxclient_cmd(id, "amxmodmenu");
    return PLUGIN_HANDLED;
}

public restart_round(id, level, cid) {
    if (cmd_access(id, level, cid, 1))
        server_cmd("sv_restart 1");
    return PLUGIN_HANDLED;
}
