import os
from pathlib import Path
import selectors
import struct
import tempfile
from types import SimpleNamespace
import unittest

from supervisor import Desired, Room, atomic_json, command, stage_maps, stage_plugins, wake_requested


class ContractTest(unittest.TestCase):
    def test_fifo_rejects_compound_commands_and_paths(self):
        for line in [
            b"status; quit", b"status\rquit", b"changelevel ../de_dust2",
            b'sv_password "hello"; quit', b"exec server.cfg",
            b"kick player", b"mp_friendlyfire 2", b"sv_gravity 2147483648",
        ]:
            with self.subTest(line=line), self.assertRaises(ValueError):
                command(line)
        self.assertEqual(command(b"kick #218"), "kick #218")
        self.assertEqual(command(b"bot_add ct"), "yb add_ct")
        self.assertEqual(command(b'sv_password ""'), 'sv_password ""')

    def test_private_password_requires_safe_token(self):
        raw = dict(running=True, map="de_dust2", mode="classic", port=28000)
        with self.assertRaises(ValueError):
            Desired.parse({**raw, "settings": {"private": True}})
        with self.assertRaises(ValueError):
            Desired.parse({**raw, "password": 'bad";quit'})
        desired = Desired.parse({**raw, "password": "good-token", "settings": {"private": True}})
        self.assertTrue(desired.settings["private"])
        self.assertEqual(desired.round_intent()["password"], "good-token")

    def test_room_capacity_and_bot_intent_are_independent(self):
        raw = dict(running=True, map="de_dust2", mode="classic", port=28000)
        self.assertEqual(Desired.parse(raw).max_players, 16)
        self.assertFalse(Desired.parse(raw).auto_bots)
        self.assertEqual(Desired.parse({**raw, "maxPlayers": 2}).max_players, 4)
        self.assertEqual(Desired.parse({**raw, "maxPlayers": 3}).max_players, 4)
        desired = Desired.parse({**raw, "maxPlayers": 10, "autoBots": True})
        self.assertEqual(desired.max_players, 10)
        self.assertTrue(desired.auto_bots)
        self.assertEqual(desired.bot_difficulty, "easy")
        self.assertEqual(desired.round_intent(), dict(maxPlayers=10, autoBots=True, difficulty=1, password="",
                                                     startMoney=800, freezeTime=6, gravity=800, friendlyFire=False,
                                                     voiceEnabled=False))
        self.assertEqual(
            Desired.parse({**raw, "botDifficulty": "expert"}).bot_difficulty, "expert"
        )
        for invalid in ({"maxPlayers": 33}, {"maxPlayers": True}, {"autoBots": 1},
                        {"botDifficulty": 1}, {"botDifficulty": "impossible"}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                Desired.parse({**raw, **invalid})

    def test_bot_kick_targets_a_user_id(self):
        self.assertEqual(command(b"bot_kick #218"), "cs16_bot_kick #218")
        for line in (b"bot_kick #0", b"bot_kick #218;quit", b"bot_kick name"):
            with self.subTest(line=line), self.assertRaises(ValueError):
                command(line)

    def test_only_a_new_play_request_wakes_an_idle_room(self):
        raw = dict(running=True, map="de_dust2", mode="classic", port=28000, wakeAt=5)
        self.assertFalse(wake_requested(Desired.parse({**raw, "mode": "zombie"}), {"wakeAt": 5}))
        self.assertTrue(wake_requested(Desired.parse({**raw, "wakeAt": 6}), {"wakeAt": 5}))
        self.assertFalse(wake_requested(Desired.parse({**raw, "running": False}), {"wakeAt": 4}))

    def test_staged_maps_skip_symlinks_and_truncated_bsp(self):
        with tempfile.TemporaryDirectory() as root:
            source, target = Path(root) / "maps", Path(root) / "staged"
            source.mkdir()
            target.mkdir()
            header = struct.pack("<31i", 30, 124, 4, *([0] * 28))
            (source / "cs_valid.bsp").write_bytes(header + b"{}\0\0")
            (source / "cs_short.bsp").write_bytes(header)
            os.symlink(source / "cs_valid.bsp", source / "cs_link.bsp")
            stage_maps(source, target)
            self.assertEqual([p.name for p in target.iterdir()], ["cs_valid.bsp"])

    def test_amxx_startup_snapshots_include_enabled_plugins_only(self):
        raw = dict(running=True, map="de_dust2", mode="classic", port=28000, mods={"roundHud": True})
        with tempfile.TemporaryDirectory() as root:
            path = Path(root)
            source, instance = path / "mod-packages", path / "instance"
            source.mkdir()
            instance.mkdir()
            legacy = stage_plugins(source, instance, Desired.parse(raw))
            self.assertIn("cs16_round_hud.amxx", legacy)
            self.assertNotIn("cs16_damage_hud.amxx", legacy)
            self.assertIn("cs16_auth.amxx", legacy)

            upload = "0123456789abcdef0123456789abcdef"
            name = f"u{upload}_custom.amxx"
            (source / name).write_bytes(b"fixture")
            current = {**raw, "modState": {"version": 1, "entries": {
                "roundHud": False, "damageHud": True, f"upload-{upload}": True,
            }}}
            new_instance = path / "next-instance"
            new_instance.mkdir()
            staged = stage_plugins(source, new_instance, Desired.parse(current))
            self.assertIn("cs16_damage_hud.amxx", staged)
            self.assertNotIn("cs16_round_hud.amxx", staged)
            self.assertEqual((new_instance / "plugins" / name).read_bytes(), b"fixture")
            self.assertTrue((source / name).exists())
            self.assertEqual((new_instance / "plugins.ini").read_text().splitlines(), list(staged))

    def test_map_mode_and_plugins_wait_until_the_next_round_or_warmup(self):
        raw = dict(running=True, map="de_dust2", mode="classic", port=28000)
        cases = (
            ({"map": "de_inferno"}, ["changelevel de_inferno"]),
            ({"mode": "zombie"}, ["quit"]),
            ({"mods": {"roundHud": True}}, ["quit"]),
        )
        for changes, expected in cases:
            for warmup in (False, True):
                with (self.subTest(changes=changes, warmup=warmup),
                      tempfile.TemporaryDirectory() as root, selectors.DefaultSelector() as selector):
                    path = Path(root)
                    config = SimpleNamespace(idle=0, start_timeout=45, auth_socket=str(path / "missing.sock"))
                    room = Room(path, "test", selector, config)
                    sent = []
                    room.send = sent.append
                    room.work = path
                    room.last_state = 1
                    room.process = SimpleNamespace(poll=lambda: None)
                    room.launched = Desired.parse(raw)
                    room.state = dict(online=True, map="de_dust2", mode="classic", waitingForOpponents=False)
                    room.match_id = "test-match"
                    room.auth_key = "test-key"
                    atomic_json(path / "desired.json", {**raw, **changes})
                    try:
                        room.reconcile(2, {28000})
                        self.assertEqual(sent, [])
                        if warmup:
                            room.state["waitingForOpponents"] = True
                            room.reconcile(3, {28000})
                        else:
                            room.engine_line("CS16_AUTH_wrong-key boundary 1")
                            room.reconcile(3, {28000})
                            self.assertEqual(sent, [])
                            room.engine_line("CS16_AUTH_test-key boundary 1")
                            room.reconcile(4, {28000})
                        self.assertEqual(sent, expected)
                    finally:
                        room.process = None
                        room.close()

    def test_round_requests_only_affect_the_same_room_instance_at_the_boundary(self):
        raw = dict(running=True, map="de_dust2", mode="classic", port=28000)
        with tempfile.TemporaryDirectory() as root, selectors.DefaultSelector() as selector:
            path = Path(root)
            room = Room(path, "test", selector, SimpleNamespace(idle=0, start_timeout=45))
            sent = []
            room.send = sent.append
            room.last_state = 1
            room.process = SimpleNamespace(poll=lambda: None)
            room.instance_id = "test-instance"
            room.launched = Desired.parse(raw)
            room.state = dict(online=True, map="de_dust2", mode="classic", maxPlayers=16,
                              bots={"status": "ready", "auto": False}, players=[
                                  {"id": 8, "bot": False}, {"id": 9, "bot": True}, {"id": 4, "bot": False}
                              ])
            room.match_id = "test-match"
            atomic_json(path / "desired.json", raw)
            try:
                room.handle_command(b"next_round old-instance de_dust2 kick #4")
                room.handle_command(b"next_round test-instance cs_office kick #4")
                room.handle_command(b"next_round test-instance de_dust2 kick #8")
                room.handle_command(b"next_round test-instance de_dust2 bot_kick #9")
                room.handle_command(b"next_round test-instance de_dust2 bot_add ct")
                self.assertEqual(sent, [])
                room.state["players"].pop(0)
                room.apply_intent(room.launched, 2, False)
                self.assertEqual(sent, [])
                room.apply_intent(room.launched, 3, True)
                self.assertEqual(sent, ["cs16_bot_kick #9", "yb add_ct"])
                room.apply_intent(room.launched, 4, True)
                self.assertEqual(len(sent), 2)
            finally:
                room.process = None
                room.close()


if __name__ == "__main__":
    unittest.main()
