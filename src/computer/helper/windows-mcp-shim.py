"""budingx authorization boundary around unmodified Windows-MCP 0.9.1.

All capture, tree traversal, keyboard/mouse input, clipboard handling and control
ownership are provided by the MIT-licensed CursorTouch/Windows-MCP package.
This independently written bridge only narrows the HWND/region and checks grants.
Upstream: https://github.com/CursorTouch/Windows-MCP/tree/v0.9.1
Copyright (c) 2025 JEOMON GEORGE. Upstream MIT notice ships alongside this bridge.
"""

from contextvars import ContextVar
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
import json
import os
import ntpath
import re
import time
import threading

TARGET = ContextVar("budingx_authorized_window", default=None)
TOOLS = ("Snapshot", "Screenshot", "Click", "Type", "Shortcut", "Scroll", "Move", "WaitFor", "BudingxActivate")
CREDENTIAL_TITLE = re.compile(
    r"password|credential|sign[ -]?in|log[ -]?in|windows security|密码|凭据|登录|支付|付款",
    re.I,
)


class HostVisual:
    """Acknowledge the product's existing indicator instead of drawing a second UI."""

    def __init__(self, gui, processes, process_class, parent_pid, probe):
        self.gui, self.processes, self.process_class = gui, processes, process_class
        self.parent_pid, self.probe = parent_pid, probe
        self.parent_started = process_class(parent_pid).create_time()
        self.started = False
        self.active = False
        self.windows = ()
        self.generation = -1
        self.lock = threading.Lock()

    def parent_alive(self):
        try:
            process = self.process_class(self.parent_pid)
            return process.is_running() and process.create_time() == self.parent_started
        except Exception:
            return False

    def valid_window(self, hwnd):
        try:
            if (not self.parent_alive() or not self.gui.IsWindow(hwnd) or not self.gui.IsWindowVisible(hwnd)
                    or not self.gui.GetProp(hwnd, "Budingx.SP013.Overlay")):
                return False
            process = self.process_class(self.processes.GetWindowThreadProcessId(hwnd)[1])
            return (process.is_running() and process.ppid() == self.parent_pid
                    and process.create_time() >= self.parent_started and self.probe(hwnd))
        except Exception:
            return False

    def start(self):
        if not self.parent_alive():
            deny("host exited before visual startup")
        self.started = True

    def stop(self):
        # The Node host owns and hides its windows; this process never creates UI.
        self.active = False
        self.started = False
        self.windows = ()

    def set_active(self, active, *, generation=None):
        with self.lock:
            if generation is not None:
                if generation < self.generation:
                    return False
                self.generation = generation
        if not active:
            with self.lock:
                self.active = False
                self.windows = ()
            return self.parent_alive()
        found = []
        self.gui.EnumWindows(lambda hwnd, _: found.append(hwnd) if self.valid_window(hwnd) else None, None)
        # Publish the validated visual and active bit together. The upstream
        # watchdog runs concurrently and must not observe active + empty HWNDs
        # while the first acknowledgement is still being collected.
        with self.lock:
            if generation is not None and generation != self.generation:
                return False
            self.windows = tuple(found)
            self.active = True
        return self.is_healthy()

    def is_healthy(self):
        with self.lock:
            started, active, windows = self.started, self.active, self.windows
        if not started or not self.parent_alive():
            return False
        # An idle lease requires a live owner, but no active visual yet.
        return not active or bool(windows) and all(self.valid_window(hwnd) for hwnd in windows)

    def set_pending(self, pending, *, generation=None):
        return self.is_healthy()

    def set_consent(self, consent):
        return not consent and self.is_healthy()

    def ripple(self, x, y):
        if self.active and not self.is_healthy():
            deny("host indicator unavailable")

    @contextmanager
    def suspend_for_capture(self):
        # The product's windows already use WDA_EXCLUDEFROMCAPTURE. They stay
        # visible and responsive; no controller safety acknowledgement is faked.
        if not self.is_healthy():
            deny("host indicator unavailable before capture")
        yield
        if not self.is_healthy():
            deny("host indicator unavailable after capture")


def deny(detail):
    raise RuntimeError("BUDINGX_COMPUTER_SCOPE: " + detail)


def intersects(left, right):
    return left[0] < right[2] and left[2] > right[0] and left[1] < right[3] and left[3] > right[1]


def verify_label_scope(desktop, target, scope):
    # Screenshot deliberately preserves upstream's last Snapshot label cache.
    # Those labels remain evidence only for the same HWND and captured geometry.
    state = getattr(desktop, "desktop_state", None)
    window = getattr(state, "active_window", None)
    region = getattr(state, "screenshot_region", None)
    if (window is None or window.handle != int(target["hwnd"]) or region is None
            or (region.left, region.top, region.right, region.bottom) != scope.rect(target)):
        deny("label belongs to another window or geometry; call Snapshot again")


def activate_target(desktop, target, scope):
    scope.verify(target, identity_only=True)
    hwnd = int(target["hwnd"])
    desktop.bring_window_to_top(hwnd)
    deadline = time.monotonic() + 0.75
    while True:
        scope.verify(target, identity_only=True)
        if not scope.gui.IsIconic(hwnd) and scope.gui.GetForegroundWindow() == hwnd:
            return {"activated": True, "hwnd": target["hwnd"]}
        if time.monotonic() >= deadline:
            raise RuntimeError("BUDINGX_COMPUTER_006: Windows did not grant foreground")
        time.sleep(0.05)


class WindowScope:
    """Native identity checks; no UIA traversal and no input implementation."""

    def __init__(self, gui, processes, process_class, visual=None, buttons_up=None, protected=None):
        self.gui = gui
        self.processes = processes
        self.process_class = process_class
        self.visual = visual
        self.buttons_up = buttons_up or (lambda: True)
        self.protected = protected or (lambda point: False)

    def rect(self, target):
        bounds = target["bounds"]
        return (bounds["left"], bounds["top"], bounds["left"] + bounds["width"], bounds["top"] + bounds["height"])

    def verify(self, target=None, point=None, capture=False, identity_only=False):
        target = target or TARGET.get()
        if not isinstance(target, dict):
            deny("missing host window scope")
        hwnd, pid = int(target["hwnd"]), int(target["pid"])
        if self.visual is not None and not self.visual.parent_alive():
            deny("host exited")
        if not self.gui.IsWindow(hwnd):
            deny("target disappeared")
        title = self.gui.GetWindowText(hwnd) if hasattr(self.gui, "GetWindowText") else ""
        if CREDENTIAL_TITLE.search(title):
            deny("credential window")
        if not identity_only and self.gui.IsIconic(hwnd):
            deny("target minimized")
        if self.processes.GetWindowThreadProcessId(hwnd)[1] != pid:
            deny("window PID changed")
        process = self.process_class(pid)
        if os.path.normcase(process.exe()).casefold() != os.path.normcase(target["path"]).casefold():
            deny("executable identity changed")
        raw_started = target["processStartedAt"]
        # The native identity is an opaque .NET UTC Ticks string. Subtract the
        # integer epoch before converting to float, retaining 100ns precision.
        started = ((int(raw_started) - 621355968000000000) / 10000000 if raw_started.isdecimal()
                   else datetime.fromisoformat(raw_started.replace("Z", "+00:00")).timestamp())
        # psutil returns a double; allow only its conversion rounding envelope.
        if abs(process.create_time() - started) > 0.00002:
            deny("process identity changed")
        if not identity_only and self.gui.GetForegroundWindow() != hwnd and not self.same_app_window(self.gui.GetForegroundWindow(), target):
            deny("foreground window changed")
        rect = self.rect(target)
        if not identity_only and tuple(self.gui.GetWindowRect(hwnd)) != rect:
            deny("window geometry changed; observe again")
        config = json.loads(Path(target["configPath"]).read_text(encoding="utf-8-sig"))
        grants = [item for item in config.get("applicationPermissions", [])
                  if isinstance(item, dict) and str(item.get("path", "")).casefold() == target["path"].casefold()]
        denied = {str(item).casefold() for item in config.get("deniedApps", [])}
        if (config.get("schemaVersion", 1) != 1 or config.get("enabled") is not True or not grants
                or not all(item.get("enabled") is True for item in grants)
                or target["path"].casefold() in denied or ntpath.basename(target["path"]).casefold() in denied):
            deny("application authorization revoked")
        if point is not None:
            x, y = point
            if not (rect[0] <= x < rect[2] and rect[1] <= y < rect[3]):
                deny("point outside authorized window")
            hit = self.gui.WindowFromPoint((x, y))
            root = self.gui.GetAncestor(hit, 2) if hit else 0
            if (not hit or (root != hwnd and not self.same_app_window(hit, target)
                            and not (root and self.same_app_window(root, target)))):
                deny("point covered by another window")
        if not identity_only and self.protected(point):
            deny("password control")
        if capture:
            self.verify_uncovered(target)
        return target

    def same_app_window(self, other, target):
        """Another top-level window of the authorized executable may overlap its own
        main window (search popups, dropdowns, secondary app windows). App-level
        authorization covers it, so it is not an out-of-scope obstruction. Windows
        with credential-like titles stay excluded."""
        try:
            getter = getattr(self.gui, "GetWindowText", None)
            if getter is not None and CREDENTIAL_TITLE.search(getter(other)):
                return False
            pid = self.processes.GetWindowThreadProcessId(other)[1]
            return (os.path.normcase(self.process_class(pid).exe()).casefold()
                    == os.path.normcase(target["path"]).casefold())
        except Exception:
            return False

    def verify_uncovered(self, target):
        hwnd, rect = int(target["hwnd"]), self.rect(target)
        found = False

        def visit(other, _):
            nonlocal found
            if found:
                return
            if other == hwnd:
                found = True
                return
            if not self.gui.IsWindowVisible(other) or self.gui.IsIconic(other):
                return
            # Only our own UI and the product's explicitly marked border are trusted.
            if self.processes.GetWindowThreadProcessId(other)[1] == os.getpid():
                return
            if self.visual is not None and self.visual.valid_window(other):
                return
            if self.same_app_window(other, target):
                return
            if intersects(tuple(self.gui.GetWindowRect(other)), rect):
                deny("capture obscured by another window")

        self.gui.EnumWindows(visit, None)
        if not found:
            deny("target not in current desktop Z order")


def install_scope(desktop_class, controller, scope, uia):
    """Wrap upstream public methods; retain upstream Tree and DesktopState objects."""
    # 0.13.4：上游 <20 字符的文本走逐键 SendKeys，中文经活动输入法会被串字/吞字
    # （实测「你好，我是budingx」变「你好，，是budingx」）。强制所有纯文本走上游
    # 自带的剪贴板粘贴路径（保存并恢复剪贴板），与 wincu 的输入方式一致。
    if hasattr(desktop_class, "_LONG_TEXT_PASTE_THRESHOLD"):
        desktop_class._LONG_TEXT_PASTE_THRESHOLD = 0
    original_state = desktop_class.get_state
    original_controls = desktop_class.get_controls_handles
    original_checkpoint = controller.checkpoint_current
    original_foreground = getattr(desktop_class, "get_foreground_window", None)
    original_move = getattr(desktop_class, "move", None)
    original_cursor = uia.SetCursorPos

    def handles(self, *args, **kwargs):
        target = TARGET.get()
        return [int(scope.verify(target)["hwnd"])] if target else original_controls(self, *args, **kwargs)

    def state(self, *args, **kwargs):
        target = scope.verify(capture=True)
        # get_controls_handles supplies only this HWND to upstream get_windows and
        # Tree.get_state(active_window_handle, other_handles). No desktop UIA walk.
        kwargs["region"] = list(scope.rect(target))
        kwargs["display_indices"] = None
        result = original_state(self, *args, **kwargs)
        scope.verify(capture=True)
        # A Snapshot result must not reveal other desktops or stale global metadata.
        result.windows = [window for window in result.windows if window.handle == int(target["hwnd"])]
        if result.active_window is not None and result.active_window.handle != int(target["hwnd"]):
            deny("capture foreground changed")
        result.all_desktops = [result.active_desktop]
        return result

    def foreground(self):
        target = TARGET.get()
        if target is None and original_foreground is not None:
            return original_foreground(self)
        target = scope.verify(target)
        return self.get_window_from_element_handle(int(target["hwnd"]))

    def checkpoint():
        original_checkpoint()
        if TARGET.get() is not None:
            scope.verify()

    desktop_class.get_controls_handles = handles
    desktop_class.get_state = state
    desktop_class.get_foreground_window = foreground
    controller.checkpoint_current = checkpoint

    if original_move is not None:
        def move(self, loc):
            # A cursor outside the app must not be interpolated across unrelated
            # applications. Use upstream's native teleport into the verified app
            # with no held buttons, then retain its existing move/scroll logic.
            scope.verify(point=loc)
            if not scope.buttons_up():
                deny("cannot reposition cursor while a mouse button is held")
            original_cursor(*loc)
            return original_move(self, loc)

        desktop_class.move = move

    # Point validation stays next to the actual upstream mouse call, including
    # label-resolved coordinates. The host never parses upstream tree text.
    for method in ("SetCursorPos", "Click", "RightClick", "MiddleClick", "PressMouse", "RightPressMouse", "MiddlePressMouse"):
        original = getattr(uia, method, None)
        if original is None:
            continue

        def checked(x, y, *args, _original=original, **kwargs):
            scope.verify(point=(x, y))
            return _original(x, y, *args, **kwargs)

        setattr(uia, method, checked)

    for method in ("WheelUp", "WheelDown", "WheelLeft", "WheelRight"):
        original = getattr(uia, method, None)
        if original is None:
            continue

        def wheel(*args, _original=original, **kwargs):
            scope.verify(point=uia.GetCursorPos())
            return _original(*args, **kwargs)

        setattr(uia, method, wheel)

    original_send = getattr(uia, "SendKeys", None)
    if original_send is not None:
        def send_keys(*args, **kwargs):
            # Type clicks first; that click can change the focused control to a
            # password field without changing HWND. Recheck at actual dispatch.
            scope.verify()
            return original_send(*args, **kwargs)

        uia.SendKeys = send_keys


def main():
    # Imports are inside main so protocol/authorization fixtures need no desktop.
    from importlib.metadata import version
    if version("windows-mcp") != "0.9.1":
        deny("unsupported Windows-MCP version")
    import sys
    import win32gui
    import win32process
    from psutil import Process
    from fastmcp.server.middleware import Middleware
    from fastmcp.exceptions import ToolError
    import windows_mcp.__main__ as upstream
    from windows_mcp.desktop.service import Desktop
    from windows_mcp.desktop.control import get_controller
    from windows_mcp.desktop import control_overlay
    from windows_mcp.tools import control_policy
    from windows_mcp.infrastructure.thread_affinity import run_uia_affine
    import windows_mcp.uia as uia
    import ctypes
    from ctypes import wintypes

    # WM_NULL must be acknowledged by the actual host-owned HWND. Its message
    # result may be zero; the API's separate return value reports delivery.
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    get_prop = user32.GetPropW
    get_prop.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
    get_prop.restype = wintypes.HANDLE
    get_ancestor = user32.GetAncestor
    get_ancestor.argtypes = [wintypes.HWND, wintypes.UINT]
    get_ancestor.restype = wintypes.HWND

    class NativeGui:
        # pywin32 does not expose every Win32 query on every supported wheel.
        # Keep these two read-only bindings pointer-sized on 64-bit Windows.
        def __getattr__(self, name):
            return getattr(win32gui, name)

        def GetProp(self, hwnd, name):
            return get_prop(hwnd, name)

        def GetAncestor(self, hwnd, flag):
            return get_ancestor(hwnd, flag)

    gui = NativeGui()
    send = user32.SendMessageTimeoutW
    send.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
                     wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)]
    send.restype = ctypes.c_ssize_t

    def visual_probe(hwnd):
        result = ctypes.c_size_t()
        return bool(send(hwnd, 0, 0, 0, 3, 100, ctypes.byref(result)))

    visual = HostVisual(gui, win32process, Process, int(os.environ["BUDINGX_WINDOWS_MCP_PARENT_PID"]), visual_probe)
    for method in ("start", "stop", "set_active", "set_pending", "set_consent", "ripple", "is_healthy", "suspend_for_capture"):
        setattr(control_overlay, method, getattr(visual, method))

    def buttons_up():
        return not any(user32.GetAsyncKeyState(key) & 0x8000 for key in (1, 2, 4, 5, 6))

    def protected(point):
        desktop = upstream._get_desktop()
        control = uia.ControlFromPoint(*point) if point is not None else uia.GetFocusedControl()
        return bool(desktop is not None and control is not None and desktop._is_password(control))

    scope = WindowScope(gui, win32process, Process, visual=visual, buttons_up=buttons_up, protected=protected)
    install_scope(Desktop, get_controller(), scope, uia)
    requires_control = control_policy.requires_control

    def control_requirement(policy, name, arguments=None):
        # Restoring one host-authorized HWND precedes visible input ownership.
        # All pointer/keyboard/capture tools retain upstream's configured gate.
        return False if name == "BudingxActivate" else requires_control(policy, name, arguments)

    control_policy.requires_control = control_requirement

    class ScopeMiddleware(Middleware):
        async def on_call_tool(self, context, call_next):
            name = context.message.name
            if name == "ControlStatus":
                return await call_next(context)
            if name not in TOOLS:
                raise ToolError("Tool is outside the budingx Computer scope")
            arguments = dict(context.message.arguments or {})
            trusted = arguments.pop("_budingx_target", None)
            token = TARGET.set(trusted)
            try:
                scope.verify(capture=name in ("Snapshot", "Screenshot", "WaitFor"), identity_only=name == "BudingxActivate")
                if arguments.get("label") is not None:
                    verify_label_scope(upstream._get_desktop(), trusted, scope)
                context.message.arguments = arguments
                result = await call_next(context)
                scope.verify(capture=name in ("Snapshot", "Screenshot", "WaitFor"),
                             identity_only=name not in ("Snapshot", "Screenshot", "WaitFor"))
                return result
            except Exception as error:
                # Upstream error strings can contain an entered value; keep the
                # original tool errors, but scope errors disclose only the reason.
                raise ToolError(str(error)) from error
            finally:
                TARGET.reset(token)

    server = upstream._build_mcp()

    @server.tool(name="BudingxActivate", description="Internal host-only restoration of its exact authorized HWND.")
    async def activate():
        return await run_uia_affine(activate_target, upstream._get_desktop(), TARGET.get(), scope)

    server.add_middleware(ScopeMiddleware())
    # No user-level Windows-MCP config is read; the product supplies its own file.
    config = Path(os.environ["BUDINGX_WINDOWS_MCP_CONFIG"])
    sys.argv = ["windows-mcp", "serve", "--transport", "stdio", "--config", str(config),
                "--tools", ",".join(TOOLS + ("ControlStatus",))]
    upstream.main()


if __name__ == "__main__":
    main()
