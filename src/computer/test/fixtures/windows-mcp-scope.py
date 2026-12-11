"""Pure protocol/Win32 fixtures: never import or inspect the user's desktop."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
from datetime import datetime
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location("bridge", sys.argv[1])
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


def rejected(callback, detail):
    try:
        callback()
    except RuntimeError as error:
        assert detail in str(error), str(error)
    else:
        raise AssertionError("unsafe call was accepted: " + detail)


with tempfile.TemporaryDirectory(prefix="budingx-mcp-scope-") as directory:
    config_path = Path(directory) / "computer.json"
    path = r"C:\fixture.exe"

    def grant(enabled=True):
        config_path.write_text(json.dumps({"enabled": True, "applicationPermissions": [
            {"path": path, "enabled": enabled}
        ]}), encoding="utf-8")

    grant()
    window = {"hwnd": "123", "pid": 321, "path": path, "processStartedAt": "2026-12-11T01:00:00Z",
              "configPath": str(config_path), "bounds": {"left": 100, "top": 80, "width": 400, "height": 240}}
    state = {"pid": 321, "foreground": 123, "hit": 123, "cover": False, "same_app": False, "after_capture": False}
    gui = SimpleNamespace(
        IsWindow=lambda hwnd: hwnd == 123,
        IsIconic=lambda hwnd: False,
        GetForegroundWindow=lambda: state["foreground"],
        GetWindowRect=lambda hwnd: (100, 80, 500, 320),
        WindowFromPoint=lambda point: state["hit"],
        GetAncestor=lambda hwnd, flag: hwnd,
        IsWindowVisible=lambda hwnd: True,
        GetProp=lambda hwnd, name: False,
    )

    def enum_windows(callback, context):
        # Z order, top first: 456 foreign window, 789 another window of the same app,
        # 123 the authorized target. Only windows above the target may obscure it.
        windows = [123]
        if state["same_app"]:
            windows.insert(0, 789)
        if state["cover"]:
            windows.insert(0, 456)
        for hwnd in windows:
            callback(hwnd, context)

    gui.EnumWindows = enum_windows

    def window_pid(hwnd):
        if hwnd == 123:
            return state["pid"]
        return 888 if hwnd == 789 else 777

    processes = SimpleNamespace(GetWindowThreadProcessId=lambda hwnd: (1, window_pid(hwnd)))

    def process(pid):
        exe = path if pid in (321, 888) else r"C:\\other.exe"
        return SimpleNamespace(exe=lambda: exe,
            create_time=lambda: datetime.fromisoformat("2026-12-11T01:00:00+00:00").timestamp())
    scope = bridge.WindowScope(gui, processes, process)
    token = bridge.TARGET.set(window)
    assert scope.verify(point=(130, 110), capture=True) == window
    state["pid"] = 999
    rejected(lambda: scope.verify(), "PID changed")
    state["pid"] = 321
    state["foreground"] = 456
    rejected(lambda: scope.verify(), "foreground")
    state["foreground"] = 123
    grant(False)
    rejected(lambda: scope.verify(), "revoked")
    grant()
    rejected(lambda: scope.verify(point=(50, 50)), "outside")
    state["hit"] = 456
    rejected(lambda: scope.verify(point=(130, 110)), "covered")
    state["hit"] = 123
    state["cover"] = True
    rejected(lambda: scope.verify(capture=True), "obscured")
    state["cover"] = False
    # 0.13.4：同应用弹层（如微信搜索下拉）可点击、可前台；外来窗口仍拒绝。
    state["hit"] = 789
    assert scope.verify(point=(130, 110)) == window
    state["foreground"] = 789
    assert scope.verify(point=(130, 110)) == window
    state["foreground"] = 123
    state["hit"] = 123
    # A second top-level window of the same authorized executable must not block capture.
    state["same_app"] = True
    assert scope.verify(capture=True) == window
    state["same_app"] = False

    calls = []

    class Desktop:
        def get_controls_handles(self):
            raise AssertionError("full desktop window enumeration leaked")

        def get_state(self, **kwargs):
            calls.append((self.get_controls_handles(), kwargs))
            if state["after_capture"]:
                state["foreground"] = 456
            return SimpleNamespace(windows=[SimpleNamespace(handle=123)], active_window=SimpleNamespace(handle=123),
                                   active_desktop={"name": "fixture"}, all_desktops=[{"name": "private"}])

    controller = SimpleNamespace(checkpoint_current=lambda: calls.append("checkpoint"))
    uia = SimpleNamespace(**{name: (lambda x, y, *args, **kwargs: calls.append((x, y)))
                            for name in ("SetCursorPos", "Click", "RightClick", "MiddleClick")})
    bridge.install_scope(Desktop, controller, scope, uia)
    desktop = Desktop()
    result = desktop.get_state(region=None, display_indices=[0])
    assert calls[-1] == ([123], {"region": [100, 80, 500, 320], "display_indices": None})
    assert result.all_desktops == [{"name": "fixture"}]
    uia.Click(130, 110)
    rejected(lambda: uia.Click(0, 0), "outside")
    state["after_capture"] = True
    rejected(lambda: desktop.get_state(), "foreground")
    state["foreground"] = 123
    grant(False)
    rejected(controller.checkpoint_current, "revoked")
    bridge.TARGET.reset(token)

    visual_state = {"parent_alive": True, "visible": True, "responds": True, "parent": 100}
    visual_gui = SimpleNamespace(IsWindow=lambda hwnd: hwnd == 10,
        IsWindowVisible=lambda hwnd: visual_state["visible"], GetProp=lambda hwnd, key: 1,
        EnumWindows=lambda callback, _: callback(10, None))
    visual_processes = SimpleNamespace(GetWindowThreadProcessId=lambda hwnd: (1, 200))

    def visual_process(pid):
        return SimpleNamespace(create_time=lambda: 1.0 if pid == 100 else 2.0,
            is_running=lambda: visual_state["parent_alive"], ppid=lambda: visual_state["parent"])

    visual = bridge.HostVisual(visual_gui, visual_processes, visual_process, 100, lambda hwnd: visual_state["responds"])
    visual.start()
    activation_health = []
    def enumerate_visual(callback, context):
        activation_health.append(visual.is_healthy())
        callback(10, context)
    visual_gui.EnumWindows = enumerate_visual
    assert visual.set_active(True), "the live acknowledged host indicator must authorize the upstream lease"
    assert activation_health == [True], "the health watcher must not see an active lease before its visual acknowledgement is ready"
    assert visual.is_healthy()
    visual_state["responds"] = False
    assert not visual.is_healthy(), "hung host UI must revoke upstream visual health"
    visual_state["responds"] = True
    visual_state["visible"] = False
    assert not visual.is_healthy(), "hidden host UI must revoke upstream visual health"
    visual_state["visible"] = True
    visual_state["parent_alive"] = False
    assert not visual.is_healthy(), "host exit must revoke upstream visual health"
    visual_state["parent_alive"] = True
    visual_state["parent"] = 999
    assert not visual.set_active(True), "an unrelated marked overlay must not authorize control"

    # 0.13.4：短文本必须走 IME 安全的剪贴板粘贴路径（中文 SendKeys 会串字）。
    class TextDesktop(Desktop):
        _LONG_TEXT_PASTE_THRESHOLD = 20
    bridge.install_scope(TextDesktop, controller, scope, uia)
    assert TextDesktop._LONG_TEXT_PASTE_THRESHOLD == 0, "short text must paste through the clipboard"

print("scope fixture: authorization/capture/input checks passed; no desktop APIs imported")
