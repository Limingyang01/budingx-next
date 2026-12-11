"""Native-shaped boundary fixtures, with no desktop imports or real input."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest

spec = importlib.util.spec_from_file_location("bridge", sys.argv.pop(1))
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class Boundaries(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        config = Path(self.directory.name) / "computer.json"
        config.write_text(json.dumps({"enabled": True, "applicationPermissions": [
            {"path": r"C:\fixture.exe", "enabled": True}]}), encoding="utf-8")
        self.target = {"hwnd": "123", "pid": 321, "path": r"C:\fixture.exe",
            "processStartedAt": "2026-12-11T01:00:00Z", "configPath": str(config),
            "bounds": {"left": 100, "top": 80, "width": 400, "height": 240}}
        self.state = {"cover": False, "hit": 123, "cursor": (0, 0), "drift": 0.0, "buttons": False,
                      "password": False, "foreground": 123, "iconic": False}
        self.points, self.presses = [], []
        self.keys = []
        self.gui = SimpleNamespace(IsWindow=lambda hwnd: True, IsIconic=lambda hwnd: self.state["iconic"],
            GetForegroundWindow=lambda: self.state["foreground"], GetWindowRect=lambda hwnd: (100, 80, 500, 320),
            WindowFromPoint=lambda point: self.state["hit"], GetAncestor=lambda hwnd, flag: hwnd,
            IsWindowVisible=lambda hwnd: True, GetProp=lambda hwnd, name: 1,
            EnumWindows=lambda visit, ctx: [visit(hwnd, ctx) for hwnd in ([456, 123] if self.state["cover"] else [123])])
        self.processes = SimpleNamespace(GetWindowThreadProcessId=lambda hwnd: (1, 321 if hwnd == 123 else 999))
        created = bridge.datetime.fromisoformat("2026-12-11T01:00:00+00:00").timestamp()
        self.created = created
        process = lambda pid: SimpleNamespace(
            exe=lambda: r"C:\fixture.exe" if pid == 321 else r"C:\foreign.exe",
            create_time=lambda: created + self.state["drift"])
        self.scope = bridge.WindowScope(self.gui, self.processes, process,
            protected=lambda point: self.state["password"], buttons_up=lambda: not self.state["buttons"])
        self.token = bridge.TARGET.set(self.target)
        self.addCleanup(bridge.TARGET.reset, self.token)

        def cursor(x, y):
            self.state["cursor"] = (x, y)
            self.points.append((x, y))

        self.uia = SimpleNamespace(SetCursorPos=cursor, GetCursorPos=lambda: self.state["cursor"],
            Click=lambda *args, **kwargs: self.state.update(password=self.state.get("passwordAfterClick", False)), RightClick=lambda *args, **kwargs: None,
            MiddleClick=lambda *args, **kwargs: None,
            PressMouse=lambda x, y, **kwargs: self.presses.append((x, y)), WheelUp=lambda *args: None,
            SendKeys=lambda text, **kwargs: self.keys.append(text))
        uia = self.uia

        class Desktop:
            def get_controls_handles(self):
                return [123]

            def get_state(self, **kwargs):
                return None

            def move(self, loc):
                cx, cy = uia.GetCursorPos()
                x, y = loc
                for step in range(1, 6):
                    uia.SetCursorPos(cx + (x - cx) * step // 5, cy + (y - cy) * step // 5)

            def scroll(self, loc):
                self.move(loc)
                uia.WheelUp(1)

        self.controller = SimpleNamespace(checkpoint_current=lambda: None)
        bridge.install_scope(Desktop, self.controller, self.scope, self.uia)
        self.desktop = Desktop()

    def test_native_dotnet_ticks_are_accepted_and_millisecond_drift_is_rejected(self):
        target = {**self.target, "processStartedAt": str(int(self.created) * 10000000 + 621355968000000000)}
        self.assertEqual(self.scope.verify(target), target)
        self.state["drift"] = 0.001
        with self.assertRaisesRegex(RuntimeError, "process identity"):
            self.scope.verify(target)

    def test_foreign_window_cannot_bypass_capture_by_forging_overlay_property(self):
        self.state["cover"] = True
        with self.assertRaisesRegex(RuntimeError, "obscured"):
            self.scope.verify(capture=True)

    def test_drag_press_revalidates_actual_point_before_mouse_down(self):
        self.state["hit"] = 456
        with self.assertRaisesRegex(RuntimeError, "covered"):
            self.uia.PressMouse(130, 110)
        self.assertEqual(self.presses, [])

    def test_move_and_scroll_from_outside_cursor_do_not_hover_unapproved_windows(self):
        self.desktop.move((130, 110))
        self.state["cursor"] = (0, 0)
        self.desktop.scroll((140, 120))
        self.assertTrue(all(x >= 100 and y >= 80 for x, y in self.points), self.points)
        self.assertEqual(self.state["cursor"], (140, 120))

    def test_old_snapshot_labels_cannot_cross_window_or_geometry_boundaries_after_screenshot(self):
        box = SimpleNamespace(left=100, top=80, right=500, bottom=320)
        desktop = SimpleNamespace(desktop_state=SimpleNamespace(active_window=SimpleNamespace(handle=123), screenshot_region=box))
        bridge.verify_label_scope(desktop, self.target, self.scope)
        modal = {**self.target, "hwnd": "124"}
        self.state["hit"] = 124
        self.assertEqual(self.gui.WindowFromPoint((130, 110)), 124)
        with self.assertRaisesRegex(RuntimeError, "Snapshot"):
            bridge.verify_label_scope(desktop, modal, self.scope)
        moved = {**self.target, "bounds": {**self.target["bounds"], "left": 120}}
        with self.assertRaisesRegex(RuntimeError, "Snapshot"):
            bridge.verify_label_scope(desktop, moved, self.scope)
        desktop.desktop_state.active_window.handle = 124
        bridge.verify_label_scope(desktop, modal, self.scope)

    def test_password_focus_is_blocked_by_the_shared_input_checkpoint_and_point_gate(self):
        self.state["password"] = True
        with self.assertRaisesRegex(RuntimeError, "password control"):
            self.controller.checkpoint_current()
        with self.assertRaisesRegex(RuntimeError, "password control"):
            self.uia.Click(130, 110)

    def test_restore_calls_the_upstream_exact_handle_helper_before_foreground_is_required(self):
        self.state["foreground"] = 999
        self.state["iconic"] = True
        calls = []

        def restore(hwnd):
            calls.append(hwnd)
            self.state["foreground"] = hwnd
            self.state["iconic"] = False

        result = bridge.activate_target(SimpleNamespace(bring_window_to_top=restore), self.target, self.scope)
        self.assertEqual(calls, [123])
        self.assertEqual(result, {"activated": True, "hwnd": "123"})

    def test_click_switching_to_password_focus_is_rejected_at_actual_sendkeys(self):
        self.state["passwordAfterClick"] = True
        self.uia.Click(130, 110)
        with self.assertRaisesRegex(RuntimeError, "password control"):
            self.uia.SendKeys("a")
        self.assertEqual(self.keys, [])


if __name__ == "__main__":
    unittest.main()
