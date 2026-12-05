// SPDX-License-Identifier: GPL-3.0-or-later
#include <emscripten.h>
#include <stdint.h>

#define STDINT_H <stdint.h>
#include "port.h"
#include "xash3d_types.h"
#include "con_nprint.h"
#include "netadr.h"
#include "menu_int.h"

// Xash keydest_t in engine/common/common.h.
enum { KEY_CONSOLE, KEY_GAME, KEY_MENU };

static ui_enginefuncs_t *engine;
static int in_match;
static int console_allowed;
static int console_open;

EM_JS(void, report_match_state, (int active), {
    Module["onGoldroomMatchState"](Boolean(active));
});

EM_JS(void, bind_console, (uintptr_t grant, uintptr_t toggle, uintptr_t close), {
    Module["setGoldroomConsoleAllowed"] = getWasmTableEntry(grant);
    Module["toggleGoldroomConsole"] = getWasmTableEntry(toggle);
    Module["closeGoldroomConsole"] = getWasmTableEntry(close);
});

static int close_console(void)
{
    if (!console_open)
        return 0;
    console_open = 0;
    engine->pfnSetKeyDest(in_match ? KEY_GAME : KEY_MENU);
    return 1;
}

static void set_console_allowed(int allowed)
{
    console_allowed = allowed && in_match;
    if (!console_allowed)
        close_console();
}

static void toggle_console(void)
{
    if (!console_allowed || !in_match)
        return;
    if (close_console())
        return;
    engine->pfnKeyClearStates();
    engine->pfnSetKeyDest(KEY_CONSOLE);
    console_open = 1;
}

static void sync_match_state(void)
{
    int active = engine->pfnClientInGame();
    if (active == in_match)
        return;
    in_match = active;
    if (!active)
        set_console_allowed(0);
    report_match_state(active);
}

EM_JS(void, show_chat_input, (void), {
    Module["onGoldroomChat"]();
});

static void open_chat(void)
{
    show_chat_input();
}

static void init(void)
{
    // Replace the stock command with the same guard used by the browser shortcut.
    engine->pfnDelCommand("toggleconsole");
    engine->pfnAddCommand("toggleconsole", toggle_console);
    engine->pfnAddCommand("goldroom_chat", open_chat);
    bind_console((uintptr_t)set_console_allowed, (uintptr_t)toggle_console, (uintptr_t)close_console);
}

static void set_menu_active(int active)
{
    // At sign-on, connection rejection asks to return to the menu before
    // CL_Active has ever become true.
    if (active && !in_match && !engine->pfnClientInGame())
        report_match_state(0);
    sync_match_state();
    if (active && in_match)
        return;
    console_open = 0;
    // Xash automatically gives a disconnected client the full-screen console
    // unless the menu owns input. Its render and input callbacks are empty here.
    engine->pfnSetKeyDest(active ? KEY_MENU : KEY_GAME);
}

static void redraw(float time) { (void)time; sync_match_state(); }
static void ignore(void) {}
static void ignore_int(int value) { (void)value; }
static void ignore_pair(int x, int y) { (void)x; (void)y; }
static void ignore_server(netadr_t address, const char *info) { (void)address; (void)info; }
static void cursor_pos(int *x, int *y) { *x = *y = 0; }
static int yes(void) { return 1; }
static int no(void) { return 0; }

EMSCRIPTEN_KEEPALIVE int GetMenuAPI(UI_FUNCTIONS *ui, ui_enginefuncs_t *functions, ui_globalvars_t *globals)
{
    (void)globals;
    engine = functions;
    *ui = (UI_FUNCTIONS) {
        .pfnVidInit = yes,
        .pfnInit = init,
        .pfnShutdown = ignore,
        .pfnRedraw = redraw,
        .pfnKeyEvent = ignore_pair,
        .pfnMouseMove = ignore_pair,
        .pfnSetActiveMenu = set_menu_active,
        .pfnAddServerToList = ignore_server,
        .pfnGetCursorPos = cursor_pos,
        .pfnSetCursorPos = ignore_pair,
        .pfnShowCursor = ignore_int,
        .pfnCharEvent = ignore_int,
        .pfnMouseInRect = yes,
        .pfnIsVisible = no,
        .pfnCreditsActive = no,
        .pfnFinalCredits = ignore,
    };
    return 1;
}
