#include <amxmodx>
#include <cstrike>
#include <hamsandwich>

public plugin_init() {
    register_plugin("Damage HUD", "1.0", "Goldroom");
    RegisterHam(Ham_TakeDamage, "player", "show_damage", 1, true);
}

public show_damage(victim, inflictor, attacker, Float:damage) {
    if (attacker < 1 || attacker > MaxClients || attacker == victim ||
        !is_user_connected(attacker) || is_user_bot(attacker) ||
        cs_get_user_team(attacker) == cs_get_user_team(victim) || damage <= 0.0) {
        return;
    }
    set_hudmessage(90, 200, 255, -1.0, 0.56, 0, 0.0, 0.55, 0.0, 0.15, 3);
    show_hudmessage(attacker, "%d", max(1, floatround(damage)));
}
