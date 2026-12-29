using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

namespace Budingx
{
    public static class WindowsDesktop
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct Rect { public int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        private struct Point { public int X, Y; }

        [StructLayout(LayoutKind.Sequential)]
        private struct WindowPlacement
        {
            public int Size, Flags, Show;
            public Point Minimum, Maximum;
            public Rect Normal;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct GuiThreadInfo
        {
            public int Size, Flags;
            public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
            public Rect CaretBounds;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct LastInput { public int Size; public uint Tick; }

        private delegate bool EnumWindow(IntPtr window, IntPtr data);
        private delegate void WinEvent(IntPtr hook, uint kind, IntPtr window, int objectId, int childId, uint thread, uint time);

        [DllImport("user32.dll")]
        private static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEvent callback,
            uint process, uint thread, uint flags);
        [DllImport("user32.dll")]
        private static extern bool UnhookWinEvent(IntPtr hook);
        [DllImport("user32.dll")]
        private static extern bool GetCursorPos(out Point point);
        [DllImport("kernel32.dll")]
        private static extern bool AttachConsole(uint process);
        [DllImport("kernel32.dll")]
        private static extern bool FreeConsole();
        [DllImport("kernel32.dll")]
        private static extern IntPtr GetConsoleWindow();
        [DllImport("user32.dll")]
        private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")]
        private static extern IntPtr MonitorFromPoint(Point point, uint flags);
        [DllImport("shcore.dll")]
        private static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr window, out Rect rect);
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr GetProp(IntPtr window, string name);
        [DllImport("user32.dll")]
        private static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindow callback, IntPtr data);
        [DllImport("user32.dll")]
        private static extern bool EnumChildWindows(IntPtr window, EnumWindow callback, IntPtr data);
        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")]
        private static extern bool GetWindowPlacement(IntPtr window, ref WindowPlacement placement);
        [DllImport("user32.dll")]
        private static extern bool ShowWindowAsync(IntPtr window, int command);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr window, StringBuilder name, int size);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
        private static extern int GetWindowLong(IntPtr window, int index);
        [DllImport("user32.dll")]
        private static extern IntPtr GetAncestor(IntPtr window, uint flags);
        [DllImport("user32.dll")]
        private static extern IntPtr GetWindow(IntPtr window, uint command);
        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")]
        private static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
        [DllImport("user32.dll")]
        private static extern IntPtr WindowFromPoint(Point point);
        [DllImport("user32.dll")]
        private static extern uint GetWindowDisplayAffinity(IntPtr window, out uint affinity);
        [DllImport("user32.dll")]
        private static extern bool GetLastInputInfo(ref LastInput info);
        [DllImport("user32.dll")]
        private static extern int GetSystemMetrics(int metric);
        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")]
        private static extern uint SendInput(uint count, Input[] inputs, int size);
        [DllImport("user32.dll")]
        private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll")]
        private static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern bool GetUserObjectInformation(IntPtr obj, int index, StringBuilder value, int size, out int needed);
        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
        [DllImport("kernel32.dll")]
        private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);
        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr handle);
        [DllImport("advapi32.dll")]
        private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll")]
        private static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int written);

        private const string Denied = "BUDINGX_COMPUTER_004";
        private const string Stale = "BUDINGX_COMPUTER_005";
        private const string FocusChanged = "BUDINGX_COMPUTER_006";
        private const string CaptureFailed = "BUDINGX_COMPUTER_008";
        private const string Limit = "BUDINGX_COMPUTER_012";
        private const string ProtectionDepth = "BUDINGX_COMPUTER_024";
        private const string ProtectionNodes = "BUDINGX_COMPUTER_025";
        private static readonly HashSet<string> ExcludedApps = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "cmd.exe", "powershell.exe", "powershell_ise.exe", "pwsh.exe", "conhost.exe", "openconsole.exe",
            "windowsterminal.exe", "windowsterminalpreview.exe", "wt.exe", "wezterm-gui.exe", "alacritty.exe",
            "mintty.exe", "bash.exe", "wsl.exe", "wslhost.exe", "putty.exe", "kitty.exe", "tabby.exe", "hyper.exe",
            "node.exe", "budingx.exe", "codex.exe", "code.exe", "code - insiders.exe", "cursor.exe", "windsurf.exe",
            "consent.exe", "credentialuibroker.exe", "logonui.exe", "winlogon.exe", "taskmgr.exe", "mmc.exe",
            "applicationframehost.exe", "startmenuexperiencehost.exe", "shellexperiencehost.exe", "searchhost.exe",
            "securityhealthsystray.exe", "securityhealthservice.exe", "microsoftsecurityapp.exe", "microsoft.windows.sechealthui.exe"
        };
        private static readonly HashSet<string> ExcludedClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "Credential Dialog Xaml Host", "CredentialUIBroker",
            "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "MultitaskingViewFrame",
            "BudingxComputerStatus", "BudingxComputerBorder"
        };

        private static InvalidOperationException Error(string code) { return new InvalidOperationException(code); }

        private static void DefaultDesktop()
        {
            var desktop = OpenInputDesktop(0, false, 1);
            if (desktop == IntPtr.Zero) throw Error(Denied);
            try
            {
                int needed;
                var name = new StringBuilder(256);
                if (!GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed) ||
                    !String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase)) throw Error(Denied);
            }
            finally { CloseDesktop(desktop); }
        }

        public static void Initialize()
        {
            if (!Environment.UserInteractive || SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
                throw new InvalidOperationException("BUDINGX_COMPUTER_001");
        }

        public static object[] Displays()
        {
            Initialize();
            var displays = new List<object>();
            foreach (Screen display in Screen.AllScreens)
            {
                var monitor = MonitorFromPoint(new Point { X = display.Bounds.Left, Y = display.Bounds.Top }, 2);
                uint x, y;
                if (GetDpiForMonitor(monitor, 0, out x, out y) != 0)
                    throw new InvalidOperationException("BUDINGX_COMPUTER_001");
                displays.Add(new {
                    id = display.DeviceName, bounds = Bounds(display.Bounds),
                    workArea = Bounds(display.WorkingArea), primary = display.Primary, dpi = x, scale = x / 96.0
                });
            }
            return displays.ToArray();
        }

        private static object Bounds(Rectangle rect)
        {
            return new { left = rect.Left, top = rect.Top, width = rect.Width, height = rect.Height };
        }

        private static bool OnDisplay(Rectangle bounds)
        {
            foreach (Screen display in Screen.AllScreens)
                if (bounds.IntersectsWith(display.Bounds)) return true;
            return false;
        }

        private static string DesktopLayout()
        {
            var layout = new List<string>();
            foreach (Screen display in Screen.AllScreens)
            {
                var bounds = display.Bounds;
                var monitor = MonitorFromPoint(new Point { X = bounds.Left, Y = bounds.Top }, 0);
                uint dpi, verticalDpi;
                if (monitor == IntPtr.Zero || GetDpiForMonitor(monitor, 0, out dpi, out verticalDpi) != 0)
                    throw Error(FocusChanged);
                layout.Add(String.Format(CultureInfo.InvariantCulture, "{0}:{1},{2},{3},{4},{5},{6}",
                    display.DeviceName, bounds.Left, bounds.Top, bounds.Width, bounds.Height, dpi, verticalDpi));
            }
            layout.Sort(StringComparer.Ordinal);
            return String.Join(";", layout);
        }

        private static string ClassName(IntPtr window)
        {
            var name = new StringBuilder(256);
            GetClassName(window, name, name.Capacity);
            return name.ToString();
        }

        private static string OrdinaryProcessPath(uint pid)
        {
            var process = OpenProcess(0x1000, false, pid);
            if (process == IntPtr.Zero) return null;
            try
            {
                IntPtr token;
                if (!OpenProcessToken(process, 8, out token)) return null;
                try
                {
                    int elevation, ignored;
                    if (!GetTokenInformation(token, 20, out elevation, sizeof(int), out ignored) || elevation != 0)
                        return null;
                }
                finally { CloseHandle(token); }
                var name = new StringBuilder(32768);
                int size = name.Capacity;
                return QueryFullProcessImageName(process, 0, name, ref size) ? name.ToString() : null;
            }
            finally { CloseHandle(process); }
        }

        private sealed class Window
        {
            public IntPtr Handle;
            public uint Pid, Thread;
            public string Path, App, Started, Title;
            public Rectangle Bounds;
            public bool Minimized;
            public object Serialize(string layout)
            {
                const uint GW_OWNER = 4;
                var owner = GetWindow(Handle, GW_OWNER);
                uint ownerPid;
                var sameProcess = owner != IntPtr.Zero && GetWindowThreadProcessId(owner, out ownerPid) != 0 && ownerPid == Pid;
                return new { hwnd = Handle.ToInt64().ToString(CultureInfo.InvariantCulture), pid = Pid,
                    ownerHwnd = sameProcess ? owner.ToInt64().ToString(CultureInfo.InvariantCulture) : null,
                    app = App, path = Path, processStartedAt = Started, title = Title,
                    bounds = WindowsDesktop.Bounds(Bounds), foreground = !Minimized && Handle == GetForegroundWindow(),
                    minimized = Minimized, desktopLayout = layout };
            }
        }

        private static bool ReadBounds(IntPtr window, bool minimized, out Rect bounds)
        {
            if (!minimized) return GetWindowRect(window, out bounds);
            var placement = new WindowPlacement { Size = Marshal.SizeOf(typeof(WindowPlacement)) };
            var valid = GetWindowPlacement(window, ref placement);
            bounds = placement.Normal;
            if (!valid) return false;
            // For normal top-level windows, placement uses desktop work-area coordinates.
            if ((GetWindowLong(window, -20) & 0x80) == 0)
            {
                var screen = Screen.FromHandle(window);
                int x = screen.WorkingArea.Left - screen.Bounds.Left, y = screen.WorkingArea.Top - screen.Bounds.Top;
                bounds.Left += x;
                bounds.Right += x;
                bounds.Top += y;
                bounds.Bottom += y;
            }
            return true;
        }

        private static Window ReadWindow(IntPtr window)
        {
            if (window == IntPtr.Zero || GetAncestor(window, 2) != window || !IsWindowVisible(window) ||
                ExcludedClasses.Contains(ClassName(window)) ||
                GetProp(window, "Budingx.SP013.Overlay") != IntPtr.Zero) return null;
            int cloaked;
            if (DwmGetWindowAttribute(window, 14, out cloaked, sizeof(int)) != 0 || cloaked != 0) return null;
            uint affinity;
            if (GetWindowDisplayAffinity(window, out affinity) != 0 && affinity != 0) return null;
            uint pid;
            var thread = GetWindowThreadProcessId(window, out pid);
            if (thread == 0 || pid == 0) return null;
            var path = OrdinaryProcessPath(pid);
            if (String.IsNullOrEmpty(path)) return null;
            var app = Path.GetFileName(path);
            if (ExcludedApps.Contains(app)) return null;
            try
            {
                using (var process = Process.GetProcessById((int)pid))
                {
                    var start = process.StartTime.ToUniversalTime().Ticks.ToString(CultureInfo.InvariantCulture);
                    var title = new StringBuilder(201);
                    GetWindowText(window, title, title.Capacity);
                    Rect bounds;
                    uint actualPid;
                    bool minimized = IsIconic(window);
                    if (!ReadBounds(window, minimized, out bounds) || bounds.Right <= bounds.Left || bounds.Bottom <= bounds.Top ||
                        GetWindowThreadProcessId(window, out actualPid) != thread || actualPid != pid || IsIconic(window) != minimized)
                        return null;
                    return new Window { Handle = window, Pid = pid, Thread = thread, Path = path, App = app,
                        Title = title.ToString(), Started = start, Minimized = minimized,
                        Bounds = Rectangle.FromLTRB(bounds.Left, bounds.Top, bounds.Right, bounds.Bottom) };
                }
            }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
            catch (System.ComponentModel.Win32Exception) { return null; }
        }

        public static object[] Windows()
        {
            Initialize();
            DefaultDesktop();
            var layout = DesktopLayout();
            var result = new List<object>();
            EnumWindows(delegate (IntPtr hwnd, IntPtr data) {
                var window = ReadWindow(hwnd);
                if (window != null && window.Title.Length != 0) result.Add(window.Serialize(layout));
                return result.Count < 150;
            }, IntPtr.Zero);
            return result.ToArray();
        }

        public static object InspectWindow(string targetJson)
        {
            Initialize();
            var window = Target(Parse(targetJson), false, false, true);
            if (window.Title.Length == 0) throw Error(Denied);
            return window.Serialize(DesktopLayout());
        }

        private static Dictionary<string, object> Parse(string json)
        {
            return new JavaScriptSerializer { MaxJsonLength = 25000, RecursionLimit = 12 }
                .Deserialize<Dictionary<string, object>>(json);
        }

        private static object Field(Dictionary<string, object> obj, string key)
        {
            object value;
            return obj != null && obj.TryGetValue(key, out value) ? value : null;
        }

        private static string StringField(Dictionary<string, object> obj, string key)
        {
            return Field(obj, key) as string;
        }

        private static int IntField(Dictionary<string, object> obj, string key, int fallback)
        {
            var value = Field(obj, key);
            if (value == null) return fallback;
            if (!(value is int)) throw Error(Limit);
            return (int)value;
        }

        private static Rectangle TargetBounds(Dictionary<string, object> target)
        {
            var bounds = Field(target, "bounds") as Dictionary<string, object>;
            return new Rectangle(IntField(bounds, "left", 0), IntField(bounds, "top", 0),
                IntField(bounds, "width", 0), IntField(bounds, "height", 0));
        }

        private static Window Target(Dictionary<string, object> target, bool foreground, bool sameBounds, bool allowMinimized = false)
        {
            DefaultDesktop();
            long hwnd;
            if (!long.TryParse(StringField(target, "hwnd"), NumberStyles.None, CultureInfo.InvariantCulture, out hwnd) || hwnd <= 0)
                throw Error(Denied);
            var window = ReadWindow(new IntPtr(hwnd));
            if (window == null || window.Pid != IntField(target, "pid", 0) ||
                window.Started != StringField(target, "processStartedAt") ||
                !String.Equals(window.Path, StringField(target, "path"), StringComparison.OrdinalIgnoreCase)) throw Error(Denied);
            if ((window.Minimized && !allowMinimized) || (foreground && GetForegroundWindow() != window.Handle) ||
                (sameBounds && (window.Minimized != Object.Equals(Field(target, "minimized"), true) ||
                    window.Bounds != TargetBounds(target) || DesktopLayout() != StringField(target, "desktopLayout"))))
                throw Error(FocusChanged);
            return window;
        }

        private static string Clip(string value)
        {
            if (String.IsNullOrEmpty(value)) return "";
            return value.Length <= 200 ? value : value.Substring(0, Char.IsHighSurrogate(value[199]) ? 199 : 200);
        }

        private static Rectangle ElementBounds(AutomationElement element)
        {
            var rect = element.Current.BoundingRectangle;
            if (rect.IsEmpty || Double.IsInfinity(rect.Width) || Double.IsInfinity(rect.Height) ||
                Double.IsInfinity(rect.X) || Double.IsInfinity(rect.Y) || Double.IsInfinity(rect.Right) ||
                Double.IsInfinity(rect.Bottom) || Double.IsNaN(rect.X + rect.Y + rect.Width + rect.Height) ||
                rect.Left < Int32.MinValue || rect.Top < Int32.MinValue || rect.Right > Int32.MaxValue ||
                rect.Bottom > Int32.MaxValue || rect.Width > Int32.MaxValue || rect.Height > Int32.MaxValue)
                return Rectangle.Empty;
            return Rectangle.FromLTRB((int)Math.Floor(rect.Left), (int)Math.Floor(rect.Top),
                (int)Math.Ceiling(rect.Right), (int)Math.Ceiling(rect.Bottom));
        }

        private static bool Password(AutomationElement element)
        {
            return Object.Equals(element.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty, true), true) ||
                NativePassword(new IntPtr(element.Current.NativeWindowHandle));
        }

        private static bool Walk(TreeWalker walker, AutomationElement element, int depth, bool requireComplete, ref int remaining,
            Func<AutomationElement, bool, bool> visit)
        {
            if (--remaining < 0) throw Error(requireComplete ? ProtectionNodes : Limit);
            bool password = Password(element);
            if (!visit(element, password)) return false;
            if (password) return true;
            var child = walker.GetFirstChild(element);
            if (depth == 0)
            {
                if (requireComplete && child != null) throw Error(ProtectionDepth);
                return true;
            }
            while (child != null)
            {
                if (!Walk(walker, child, depth - 1, requireComplete, ref remaining, visit)) return false;
                child = walker.GetNextSibling(child);
            }
            return true;
        }

        private sealed class Label
        {
            public AutomationElement Element;
            public Rectangle Bounds;
        }

        private static readonly AutomationPattern[] Patterns = {
            InvokePattern.Pattern, SelectionItemPattern.Pattern, TogglePattern.Pattern, ValuePattern.Pattern, ScrollPattern.Pattern
        };
        private static Dictionary<string, Label> labels = new Dictionary<string, Label>();
        private static int labelGeneration;
        private static Window labelWindow;
        private static string labelLayout;

        public static object Snapshot(string targetJson, int maxNodes, int generation)
        {
            Initialize();
            var target = Parse(targetJson);
            var window = Target(target, false, true);
            if (maxNodes < 1 || maxNodes > 2000) throw Error(Limit);
            var nodes = new List<object>();
            var nextLabels = new Dictionary<string, Label>();
            labels.Clear();
            int remaining = 10000;
            var root = AutomationElement.FromHandle(window.Handle);
            var onDisplay = OnDisplay(window.Bounds);
            try
            {
                Walk(TreeWalker.ControlViewWalker, root, 12, false, ref remaining, delegate (AutomationElement element, bool password) {
                    var bounds = ElementBounds(element);
                    if (!bounds.IntersectsWith(window.Bounds) || (onDisplay && element.Current.IsOffscreen)) return true;
                    var label = "e" + (nodes.Count + 1).ToString(CultureInfo.InvariantCulture);
                    var patterns = new List<string>();
                    string value = null;
                    foreach (var pattern in Patterns)
                    {
                        object instance;
                        if (password || !element.TryGetCurrentPattern(pattern, out instance)) continue;
                        patterns.Add(pattern.ProgrammaticName.Split('.')[0].Replace("PatternIdentifiers", ""));
                        if (pattern == ValuePattern.Pattern) value = Clip(((ValuePattern)instance).Current.Value);
                    }
                    var controlType = element.Current.ControlType;
                    var properties = new Dictionary<string, object> {
                        { "label", label }, { "name", password ? "" : Clip(element.Current.Name) },
                        { "controlType", controlType.ProgrammaticName.Split('.')[1] },
                        { "automationId", password ? "" : Clip(element.Current.AutomationId) },
                        { "bounds", Bounds(bounds) }, { "isEnabled", !password && element.Current.IsEnabled },
                        { "isPassword", password }, { "patterns", patterns.ToArray() }
                    };
                    if (!password && (controlType == ControlType.Edit || controlType == ControlType.Document) &&
                        GetForegroundWindow() == window.Handle && element.Current.HasKeyboardFocus)
                        properties.Add("focused", true);
                    if (value != null) properties.Add("value", value);
                    nodes.Add(properties);
                    nextLabels.Add(label, new Label { Element = element, Bounds = bounds });
                    return nodes.Count < maxNodes;
                });
            }
            catch (ElementNotAvailableException) { throw Error(Stale); }
            Target(target, false, true);
            labels = nextLabels;
            labelGeneration = generation;
            labelWindow = window;
            labelLayout = StringField(target, "desktopLayout");
            return new { window = window.Serialize(labelLayout), generation = generation, elements = nodes.ToArray() };
        }

        private static IntPtr Fixture(string hwnd, uint pid)
        {
            long value;
            uint actualPid;
            if (!long.TryParse(hwnd, NumberStyles.None, CultureInfo.InvariantCulture, out value) || value <= 0)
                throw new InvalidOperationException("BUDINGX_COMPUTER_004");
            var window = new IntPtr(value);
            if (GetWindowThreadProcessId(window, out actualPid) == 0 || actualPid != pid ||
                GetProp(window, "Budingx.SP013.T2.Fixture") == IntPtr.Zero)
                throw new InvalidOperationException("BUDINGX_COMPUTER_004");
            var title = new StringBuilder(201);
            GetWindowText(window, title, title.Capacity);
            Rect rect;
            if (title.ToString() != "SP013 T2 synthetic fixture" || !GetWindowRect(window, out rect)) throw Error(Denied);
            var bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
            foreach (Screen display in Screen.AllScreens)
                if (bounds.IntersectsWith(display.Bounds)) throw Error(Denied);
            return window;
        }

        public static bool ProbeUia(string hwnd, uint pid)
        {
            var element = AutomationElement.FromHandle(Fixture(hwnd, pid));
            return element.GetCurrentPropertyValue(AutomationElement.NameProperty) != null;
        }

        public static object Screenshot(string hwnd, uint pid, int maxEdge)
        {
            Initialize();
            var window = Fixture(hwnd, pid);
            Rect rect;
            if (!GetWindowRect(window, out rect) || maxEdge < 1 || maxEdge > 1568)
                throw new InvalidOperationException("BUDINGX_COMPUTER_008");
            var bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
            return Capture(window, bounds, maxEdge, delegate {
                Fixture(hwnd, pid);
                Rect after;
                if (!GetWindowRect(window, out after) || !rect.Equals(after)) throw Error(FocusChanged);
                return new List<Rectangle>();
            }, new List<Rectangle>());
        }

        private static bool NativePassword(IntPtr window)
        {
            string name = ClassName(window);
            return (name.Equals("Edit", StringComparison.OrdinalIgnoreCase) ||
                name.IndexOf(".EDIT.", StringComparison.OrdinalIgnoreCase) >= 0 ||
                name.StartsWith("RichEdit", StringComparison.OrdinalIgnoreCase)) && (GetWindowLong(window, -16) & 0x20) != 0;
        }

        private static List<Rectangle> PasswordAreas(Window window)
        {
            var areas = new List<Rectangle>();
            int remaining = 50000;
            try
            {
                Walk(TreeWalker.RawViewWalker, AutomationElement.FromHandle(window.Handle), 128, true, ref remaining,
                    delegate (AutomationElement element, bool password) {
                        if (!password) return true;
                        var bounds = Rectangle.Intersect(ElementBounds(element), window.Bounds);
                        if (bounds.Width != 0 && bounds.Height != 0) areas.Add(bounds);
                        else if (!element.Current.IsOffscreen) throw Error(CaptureFailed);
                        return true;
                    });
            }
            catch (ElementNotAvailableException) { throw Error(CaptureFailed); }
            bool unreadable = false;
            EnumChildWindows(window.Handle, delegate (IntPtr hwnd, IntPtr data) {
                if (IsWindowVisible(hwnd) && NativePassword(hwnd))
                {
                    Rect bounds;
                    if (!GetWindowRect(hwnd, out bounds)) { unreadable = true; return false; }
                    var area = Rectangle.Intersect(Rectangle.FromLTRB(bounds.Left, bounds.Top, bounds.Right, bounds.Bottom), window.Bounds);
                    if (area.Width != 0 && area.Height != 0) areas.Add(area);
                }
                return true;
            }, IntPtr.Zero);
            if (unreadable) throw Error(CaptureFailed);
            return areas;
        }

        public static object WindowScreenshot(string targetJson, int maxEdge)
        {
            Initialize();
            var target = Parse(targetJson);
            var window = Target(target, false, true);
            var masks = PasswordAreas(window);
            return Capture(window.Handle, window.Bounds, maxEdge, delegate {
                var current = Target(target, false, true);
                var after = PasswordAreas(current);
                Target(target, false, true);
                return after;
            }, masks);
        }

        public static bool HasProtectedContent(string targetJson)
        {
            Initialize();
            var target = Parse(targetJson);
            var window = Target(target, false, true);
            bool protectedContent = PasswordAreas(window).Count != 0;
            Target(target, false, true);
            return protectedContent;
        }

        private static object Capture(IntPtr window, Rectangle bounds, int maxEdge, Func<List<Rectangle>> validate,
            List<Rectangle> masks)
        {
            if (maxEdge < 1 || maxEdge > 1568) throw Error(CaptureFailed);
            if (bounds.Width < 1 || bounds.Height < 1 || (long)bounds.Width * bounds.Height > 16777216)
                throw Error(CaptureFailed);

            using (var source = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppRgb))
            using (var graphics = Graphics.FromImage(source))
            {
                var dc = graphics.GetHdc();
                try
                {
                    // Print only the target surface. Other windows can never enter this frame.
                    if (!PrintWindow(window, dc, 2))
                        throw Error(CaptureFailed);
                }
                finally { graphics.ReleaseHdc(dc); }

                var after = validate();
                if (!new HashSet<Rectangle>(masks).SetEquals(after)) throw Error(CaptureFailed);
                foreach (var mask in masks)
                {
                    var area = Rectangle.Intersect(Rectangle.Inflate(mask, 2, 2), bounds);
                    graphics.FillRectangle(Brushes.Black, area.Left - bounds.Left, area.Top - bounds.Top, area.Width, area.Height);
                }
                int edge = Math.Min(maxEdge, Math.Max(bounds.Width, bounds.Height));
                while (edge > 0)
                {
                    double scale = (double)edge / Math.Max(bounds.Width, bounds.Height);
                    int width = Math.Max(1, (int)Math.Round(bounds.Width * scale));
                    int height = Math.Max(1, (int)Math.Round(bounds.Height * scale));
                    using (var resized = new Bitmap(source, width, height))
                    using (var output = new MemoryStream())
                    {
                        resized.Save(output, ImageFormat.Png);
                        if (output.Length <= 1179648)
                            return new { bounds = Bounds(bounds), width, height, mediaType = "image/png",
                                data = Convert.ToBase64String(output.ToArray()) };
                    }
                    edge /= 2;
                }
            }
            throw new InvalidOperationException("BUDINGX_COMPUTER_008");
        }

        private static IntPtr FocusedWindow(Window window)
        {
            var info = new GuiThreadInfo { Size = Marshal.SizeOf(typeof(GuiThreadInfo)) };
            uint pid;
            if (!GetGUIThreadInfo(window.Thread, ref info) || info.Active != window.Handle || info.Focus == IntPtr.Zero ||
                GetAncestor(info.Focus, 2) != window.Handle || GetWindowThreadProcessId(info.Focus, out pid) == 0 ||
                pid != window.Pid || info.Capture != IntPtr.Zero || info.MoveSize != IntPtr.Zero) throw Error(FocusChanged);
            return info.Focus;
        }

        private static uint InputTick()
        {
            var info = new LastInput { Size = Marshal.SizeOf(typeof(LastInput)) };
            if (!GetLastInputInfo(ref info)) throw Error(FocusChanged);
            return info.Tick;
        }

        private static IntPtr Hit(Window window, Point point)
        {
            if (!window.Bounds.Contains(point.X, point.Y) || MonitorFromPoint(point, 0) == IntPtr.Zero)
                throw Error(FocusChanged);
            var hit = WindowFromPoint(point);
            uint pid;
            if (hit == IntPtr.Zero || GetAncestor(hit, 2) != window.Handle ||
                GetWindowThreadProcessId(hit, out pid) == 0 || pid != window.Pid) throw Error(FocusChanged);
            return hit;
        }

        private static bool Within(AutomationElement element, AutomationElement ancestor, bool excludePassword)
        {
            for (int limit = 0; element != null && limit < 64; limit++)
            {
                if (excludePassword && Password(element)) throw Error(Denied);
                if (element == ancestor) return true;
                element = TreeWalker.RawViewWalker.GetParent(element);
            }
            return false;
        }

        private sealed class Endpoint
        {
            public Point Point;
            public IntPtr Hit;
            public AutomationElement Element;
            public object Serialize()
            {
                return new { x = Point.X, y = Point.Y, hwnd = Hit.ToInt64().ToString(CultureInfo.InvariantCulture) };
            }
        }

        private static Label ResolveLabel(Window window, AutomationElement root, Dictionary<string, object> position)
        {
            Label observed;
            var label = StringField(position, "label");
            if (label == null || labelGeneration != IntField(position, "generation", 0) || labelWindow == null ||
                labelWindow.Handle != window.Handle || labelWindow.Pid != window.Pid || labelWindow.Started != window.Started ||
                labelWindow.Bounds != window.Bounds || labelLayout != DesktopLayout() ||
                !labels.TryGetValue(label, out observed)) throw Error(Stale);
            var element = observed.Element;
            if (!Within(element, root, true) || !element.Current.IsEnabled || element.Current.IsOffscreen ||
                ElementBounds(element) != observed.Bounds) throw Error(Stale);
            return observed;
        }

        private static Endpoint Resolve(Window window, AutomationElement root, object raw)
        {
            var position = raw as Dictionary<string, object>;
            if (position == null) throw Error(Stale);
            string label = StringField(position, "label");
            AutomationElement element = null;
            Point point;
            if (label != null)
            {
                var observed = ResolveLabel(window, root, position);
                element = observed.Element;
                var visible = Rectangle.Intersect(observed.Bounds, window.Bounds);
                if (visible.Width < 1 || visible.Height < 1) throw Error(Stale);
                point = new Point { X = visible.Left + visible.Width / 2, Y = visible.Top + visible.Height / 2 };
            }
            else
            {
                if (!(Field(position, "x") is int) || !(Field(position, "y") is int)) throw Error(Stale);
                point = new Point { X = IntField(position, "x", 0), Y = IntField(position, "y", 0) };
            }
            var hit = Hit(window, point);
            if (NativePassword(hit)) throw Error(Denied);
            var actual = AutomationElement.FromPoint(new System.Windows.Point(point.X, point.Y));
            if (!Within(actual, root, true) || (element != null && !Within(actual, element, true))) throw Error(FocusChanged);
            return new Endpoint { Point = point, Hit = hit, Element = element };
        }

        private static object Pattern(AutomationElement element, AutomationPattern pattern)
        {
            object instance;
            return element != null && element.TryGetCurrentPattern(pattern, out instance) ? instance : null;
        }

        private static void VerifyEditorFocus(Window window, string editorId)
        {
            if (String.IsNullOrEmpty(editorId)) throw Error(FocusChanged);
            var focused = AutomationElement.FocusedElement;
            if (!Within(focused, AutomationElement.FromHandle(window.Handle), true) ||
                String.Join(",", focused.GetRuntimeId()) != editorId) throw Error(FocusChanged);
        }

        private static void VerifyEffect(Dictionary<string, object> target, Window window, IntPtr focus, uint tick,
            Endpoint first, Endpoint second)
        {
            Target(target, true, true);
            if (FocusedWindow(window) != focus || InputTick() != tick ||
                (first != null && Hit(window, first.Point) != first.Hit) ||
                (second != null && Hit(window, second.Point) != second.Hit)) throw Error(FocusChanged);
            foreach (int key in new[] { 1, 2, 4, 5, 6, 0x10, 0x11, 0x12, 0x5B, 0x5C })
                if (Pressed(key)) throw Error(FocusChanged);
        }

        private static bool ClickPattern(Window window, Dictionary<string, object> target, IntPtr focus, uint tick, Endpoint at)
        {
            var invoke = Pattern(at.Element, InvokePattern.Pattern) as InvokePattern;
            var select = invoke == null ? Pattern(at.Element, SelectionItemPattern.Pattern) as SelectionItemPattern : null;
            var toggle = invoke == null && select == null ? Pattern(at.Element, TogglePattern.Pattern) as TogglePattern : null;
            if (invoke == null && select == null && toggle == null) return false;
            VerifyEffect(target, window, focus, tick, at, null);
            if (invoke != null) invoke.Invoke();
            else if (select != null) select.Select();
            else toggle.Toggle();
            return true;
        }

        private static bool ScrollElement(Window window, Dictionary<string, object> target, IntPtr focus, uint tick,
            Endpoint at, bool horizontal, int steps)
        {
            var scroll = Pattern(at.Element, ScrollPattern.Pattern) as ScrollPattern;
            if (scroll == null || Math.Abs(steps) > 2) return false;
            var state = scroll.Current;
            bool scrollable = horizontal ? state.HorizontallyScrollable : state.VerticallyScrollable;
            double percent = horizontal ? state.HorizontalScrollPercent : state.VerticalScrollPercent;
            if (!scrollable || (steps < 0 && percent <= 0) || (steps > 0 && percent >= 100)) throw Error(Stale);
            var amount = steps < 0 ? (steps == -1 ? ScrollAmount.SmallDecrement : ScrollAmount.LargeDecrement)
                : (steps == 1 ? ScrollAmount.SmallIncrement : ScrollAmount.LargeIncrement);
            VerifyEffect(target, window, focus, tick, at, null);
            scroll.Scroll(horizontal ? amount : ScrollAmount.NoAmount, horizontal ? ScrollAmount.NoAmount : amount);
            return true;
        }

        private static bool WaitForState(Func<bool> ready, int limitMs)
        {
            var timer = Stopwatch.StartNew();
            while (!ready())
            {
                if (timer.ElapsedMilliseconds >= limitMs) return false;
                Thread.Sleep(15);
            }
            return true;
        }

        private static bool RestoredBounds(IntPtr handle, out Rect bounds)
        {
            bounds = new Rect();
            return !IsIconic(handle) && GetWindowRect(handle, out bounds) &&
                OnDisplay(Rectangle.FromLTRB(bounds.Left, bounds.Top, bounds.Right, bounds.Bottom));
        }

        private static void WaitForForeground(IntPtr handle, uint inputTick)
        {
            var timer = Stopwatch.StartNew();
            long stableSince = -1;
            Rect previous = new Rect();
            while (timer.ElapsedMilliseconds < 1800)
            {
                if (InputTick() != inputTick) throw Error(FocusChanged);
                Rect bounds;
                if (GetForegroundWindow() == handle && RestoredBounds(handle, out bounds))
                {
                    var now = timer.ElapsedMilliseconds;
                    if (stableSince < 0 || !bounds.Equals(previous))
                    {
                        previous = bounds;
                        stableSince = now;
                    }
                    else if (now - stableSince >= 100) return;
                }
                else stableSince = -1;
                Thread.Sleep(20);
            }
            throw Error(FocusChanged);
        }

        private static void Activate(Dictionary<string, object> target)
        {
            var candidate = Target(target, false, true, true);
            if (!candidate.Minimized && !OnDisplay(candidate.Bounds)) throw Error(FocusChanged);
            uint inputTick = InputTick();
            var handle = candidate.Handle;
            if (candidate.Minimized)
            {
                // Ask Windows to restore the same window; do not simulate keys or override foreground restrictions.
                labels.Clear();
                Rect restored;
                if (!ShowWindowAsync(handle, 9) ||
                    !WaitForState(() => RestoredBounds(handle, out restored), 1200)) throw Error(FocusChanged);
                candidate = Target(target, false, false);
                if (!OnDisplay(candidate.Bounds) || DesktopLayout() != StringField(target, "desktopLayout")) throw Error(FocusChanged);
            }
            if (handle != GetForegroundWindow())
            {
                if (InputTick() != inputTick) throw Error(FocusChanged);
                SetForegroundWindow(handle);
            }
            WaitForForeground(handle, InputTick());
            var active = Target(target, true, !Object.Equals(Field(target, "minimized"), true));
            if (!OnDisplay(active.Bounds) || DesktopLayout() != StringField(target, "desktopLayout")) throw Error(FocusChanged);
        }

        private const string TimedOut = "BUDINGX_COMPUTER_007";
        private const uint ForegroundEvent = 3, MinimizeStart = 0x16, DesktopSwitch = 0x20;
        private const uint ObjectDestroy = 0x8001, ObjectHide = 0x8003;

        private sealed class QuickHandoff
        {
            private readonly IntPtr terminal, target;
            private bool confirmed, arrived, cancelled;
            private uint started, switched;
            private IntPtr pointerHit;
            private Point pointer;
            public readonly ManualResetEventSlim Changed = new ManualResetEventSlim();

            public QuickHandoff(IntPtr terminal, IntPtr target)
            {
                if (terminal == IntPtr.Zero || target == IntPtr.Zero || terminal == target) throw Error(FocusChanged);
                this.terminal = terminal;
                this.target = target;
            }

            public void Confirm(IntPtr current, uint now)
            {
                lock (Changed)
                {
                    if (cancelled || confirmed || current != terminal) throw Error(FocusChanged);
                    confirmed = true;
                    started = now;
                }
            }

            public void Observe(uint kind, IntPtr window, int objectId, int childId, uint time)
            {
                if (kind != ForegroundEvent && kind != DesktopSwitch &&
                    !(kind == MinimizeStart && window == target) &&
                    !((kind == ObjectDestroy || kind == ObjectHide) && window == target && objectId == 0 && childId == 0))
                    return;
                lock (Changed)
                {
                    if (kind != ForegroundEvent || window != target || objectId != 0 || childId != 0 ||
                        !confirmed || arrived || unchecked((int)(time - started)) <= 0) cancelled = true;
                    else { arrived = true; switched = time; }
                    Changed.Set();
                }
            }

            public void Check(IntPtr current, uint lastInput, uint now)
            {
                lock (Changed)
                {
                    if (!confirmed || !arrived || cancelled || current != target ||
                        unchecked((int)(lastInput - switched)) > 0 || unchecked((int)(now - switched)) < 0)
                        throw Error(FocusChanged);
                    if (unchecked(now - started) >= 5000) throw Error(TimedOut);
                }
            }

            public void PinPointer(IntPtr hit, int left, int top)
            {
                lock (Changed)
                {
                    if (!arrived || cancelled || hit == IntPtr.Zero || pointerHit != IntPtr.Zero) throw Error(FocusChanged);
                    pointerHit = hit;
                    pointer = new Point { X = left, Y = top };
                }
            }

            public int Take(string direction, IntPtr current, uint lastInput, uint now, IntPtr hit, int left, int top)
            {
                lock (Changed)
                {
                    Check(current, lastInput, now);
                    cancelled = true;
                    if (hit == IntPtr.Zero || hit != pointerHit || left != pointer.X || top != pointer.Y)
                        throw Error(FocusChanged);
                    if (direction != "up" && direction != "down") throw Error(Denied);
                    return direction == "up" ? 120 : -120;
                }
            }
        }

        private sealed class QuickWatch
        {
            private readonly Dictionary<string, object> target;
            private readonly QuickHandoff gate;
            private readonly ManualResetEventSlim ready = new ManualResetEventSlim();
            private readonly Window original;
            private Control pump;
            private long deadline;

            private static IntPtr TerminalWindow()
            {
                FreeConsole();
                if (!AttachConsole(UInt32.MaxValue)) throw Error(FocusChanged);
                try
                {
                    var console = GetConsoleWindow();
                    var root = GetAncestor(console, 3);
                    if (console == IntPtr.Zero || root == IntPtr.Zero || !IsWindowVisible(root) ||
                        root != GetForegroundWindow()) throw Error(FocusChanged);
                    return root;
                }
                finally { FreeConsole(); }
            }

            public QuickWatch(Dictionary<string, object> target)
            {
                this.target = target;
                original = Target(target, false, true);
                var terminal = TerminalWindow();
                gate = new QuickHandoff(terminal, original.Handle);
                var thread = new Thread(Watch) { IsBackground = true };
                thread.SetApartmentState(ApartmentState.STA);
                thread.Start();
                if (!ready.Wait(2000) || pump == null || GetForegroundWindow() != terminal) throw Error(FocusChanged);
            }

            private void Watch()
            {
                WinEvent callback = delegate (IntPtr hook, uint kind, IntPtr hwnd, int obj, int child, uint thread, uint time) {
                    gate.Observe(kind, hwnd, obj, child, time);
                };
                var handle = GCHandle.Alloc(callback);
                IntPtr system = IntPtr.Zero, lifetime = IntPtr.Zero;
                try
                {
                    Initialize();
                    using (var control = new Control { Visible = false })
                    {
                        if (control.Handle == IntPtr.Zero) return;
                        system = SetWinEventHook(ForegroundEvent, DesktopSwitch, IntPtr.Zero, callback, 0, 0, 0);
                        lifetime = SetWinEventHook(ObjectDestroy, ObjectHide, IntPtr.Zero, callback, original.Pid, 0, 0);
                        if (system == IntPtr.Zero || lifetime == IntPtr.Zero) return;
                        pump = control;
                        ready.Set();
                        Application.Run();
                    }
                }
                finally
                {
                    gate.Observe(DesktopSwitch, IntPtr.Zero, 0, 0, 0);
                    ready.Set();
                    if (lifetime != IntPtr.Zero) UnhookWinEvent(lifetime);
                    if (system != IntPtr.Zero) UnhookWinEvent(system);
                    handle.Free();
                }
            }

            private int Remaining()
            {
                var remaining = deadline - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                if (remaining <= 0 || remaining > 5000) throw Error(TimedOut);
                return (int)remaining;
            }

            public object Wait(long expires)
            {
                deadline = expires;
                gate.Confirm(GetForegroundWindow(), unchecked((uint)Environment.TickCount));
                if (!gate.Changed.Wait(Remaining())) throw Error(TimedOut);
                gate.Check(GetForegroundWindow(), InputTick(), unchecked((uint)Environment.TickCount));
                var window = Target(target, true, true);
                Point point;
                if (!GetCursorPos(out point)) throw Error(FocusChanged);
                gate.PinPointer(Hit(window, point), point.X, point.Y);
                return window.Serialize(DesktopLayout());
            }

            public object Commit(string direction)
            {
                Remaining();
                var window = Target(target, true, true);
                var focus = FocusedWindow(window);
                uint tick = InputTick();
                gate.Check(GetForegroundWindow(), tick, unchecked((uint)Environment.TickCount));
                Point point;
                if (!GetCursorPos(out point) || NativePassword(focus) || PasswordAreas(window).Count != 0) throw Error(Denied);
                var endpoint = Resolve(window, AutomationElement.FromHandle(window.Handle),
                    new Dictionary<string, object> { { "x", point.X }, { "y", point.Y } });
                pump.Invoke((Action)delegate {
                    try
                    {
                        VerifyEffect(target, window, focus, tick, endpoint, null);
                        Application.DoEvents();
                        Point current;
                        if (!GetCursorPos(out current) || current.X != point.X || current.Y != point.Y ||
                            FocusedWindow(window) != focus) throw Error(FocusChanged);
                        var hit = Hit(window, current);
                        if (hit != endpoint.Hit) throw Error(FocusChanged);
                        DefaultDesktop();
                        Remaining();
                        int delta = gate.Take(direction, GetForegroundWindow(), InputTick(),
                            unchecked((uint)Environment.TickCount), hit, current.X, current.Y);
                        if (Send(new List<Input> { Mouse(0x0800, delta) }) != 1) throw Error(FocusChanged);
                    }
                    finally { Application.ExitThread(); }
                });
                return new { dispatched = true };
            }
        }

        private static QuickWatch quickWatch;

        public static object PrepareAction(string targetJson, string actionJson)
        {
            Initialize();
            var target = Parse(targetJson);
            var action = Parse(actionJson);
            string kind = StringField(action, "kind");
            if (kind == "armQuickScroll")
            {
                if (quickWatch != null) throw Error(FocusChanged);
                quickWatch = new QuickWatch(target);
                return new { armed = true };
            }
            if (kind == "waitQuickScroll" || kind == "commitQuickScroll")
            {
                if (quickWatch == null) throw Error(FocusChanged);
                if (kind == "waitQuickScroll") return quickWatch.Wait(Convert.ToInt64(Field(action, "deadline")));
                return quickWatch.Commit(StringField(action, "direction"));
            }
            if (kind == "activate")
            {
                Activate(target);
                return new { dispatched = true };
            }
            var window = Target(target, true, true);
            var focus = FocusedWindow(window);
            uint tick = InputTick();
            var root = AutomationElement.FromHandle(window.Handle);
            Endpoint first = null, second = null;
            string button = null, text = null, keys = null, editorId = null;
            int count = 0, wheel = 0;
            bool horizontal = false, submit = false;
            try
            {
                switch (kind)
                {
                    case "click":
                        first = Resolve(window, root, Field(action, "at"));
                        button = StringField(action, "button") ?? "left";
                        count = IntField(action, "count", 1);
                        if ((button != "left" && button != "right") || count < 1 || count > 2) throw Error(Limit);
                        if (button == "left" && count == 1 && ClickPattern(window, target, focus, tick, first))
                            return new { dispatched = true };
                        break;
                    case "scroll":
                        first = Resolve(window, root, Field(action, "at"));
                        wheel = IntField(action, "amount", 1);
                        string direction = StringField(action, "direction");
                        horizontal = direction == "left" || direction == "right";
                        if (wheel < 1 || wheel > 10 || (!horizontal && direction != "up" && direction != "down")) throw Error(Limit);
                        if (direction == "up" || direction == "left") wheel = -wheel;
                        if (ScrollElement(window, target, focus, tick, first, horizontal, wheel)) return new { dispatched = true };
                        break;
                    case "drag":
                        first = Resolve(window, root, Field(action, "from"));
                        second = Resolve(window, root, Field(action, "to"));
                        foreach (var step in DragPoints(first.Point, second.Point))
                        {
                            if (NativePassword(Hit(window, step)) || !Within(AutomationElement.FromPoint(
                                new System.Windows.Point(step.X, step.Y)), root, true)) throw Error(Denied);
                        }
                        break;
                    case "type":
                    case "key":
                        var focused = AutomationElement.FocusedElement;
                        if (NativePassword(focus) || !Within(focused, root, true)) throw Error(Denied);
                        if (kind == "key")
                        {
                            keys = StringField(action, "keys");
                            KeyChord(keys);
                            break;
                        }
                        text = StringField(action, "text");
                        submit = Object.Equals(Field(action, "submit"), true);
                        if (text == null || text.Length > 2000 || (text.Length == 0 && !submit)) throw Error(Limit);
                        if (Field(action, "at") != null)
                        {
                            var editor = ResolveLabel(window, root, Field(action, "at") as Dictionary<string, object>);
                            if (editor.Element != focused) throw Error(FocusChanged);
                        }
                        editorId = String.Join(",", focused.GetRuntimeId());
                        var value = Pattern(focused, ValuePattern.Pattern) as ValuePattern;
                        if (!focused.Current.IsEnabled || (value != null && value.Current.IsReadOnly)) throw Error(Stale);
                        if (value != null)
                        {
                            VerifyEffect(target, window, focus, tick, null, null);
                            VerifyEditorFocus(window, editorId);
                            value.SetValue(text);
                            if (!submit) return new { dispatched = true };
                            text = "";
                        }
                        else
                        {
                            var control = focused.Current.ControlType;
                            if (control != ControlType.Edit && control != ControlType.Document) throw Error(Stale);
                        }
                        break;
                    default: throw Error(Stale);
                }
            }
            catch (ElementNotAvailableException) { throw Error(Stale); }
            VerifyEffect(target, window, focus, tick, first, second);
            return new { kind = kind, focus = focus.ToInt64().ToString(CultureInfo.InvariantCulture),
                tick = tick.ToString(CultureInfo.InvariantCulture), first = first == null ? null : first.Serialize(),
                second = second == null ? null : second.Serialize(), button = button, count = count, text = text,
                keys = keys, editorId = editorId, submit = submit, wheel = wheel, horizontal = horizontal };
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MouseInput { public int X, Y, Data; public uint Flags, Time; public UIntPtr Extra; }

        [StructLayout(LayoutKind.Sequential)]
        private struct KeyInput { public ushort Key, Scan; public uint Flags, Time; public UIntPtr Extra; }

        [StructLayout(LayoutKind.Explicit)]
        private struct InputBody
        {
            [FieldOffset(0)] public MouseInput Mouse;
            [FieldOffset(0)] public KeyInput Key;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Input { public uint Type; public InputBody Body; }

        private static readonly Dictionary<string, ushort> Keys = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase) {
            { "enter", 0x0D }, { "return", 0x0D }, { "tab", 0x09 }, { "space", 0x20 }, { "backspace", 0x08 },
            { "delete", 0x2E }, { "insert", 0x2D }, { "escape", 0x1B }, { "esc", 0x1B }, { "home", 0x24 },
            { "end", 0x23 }, { "left", 0x25 }, { "up", 0x26 }, { "right", 0x27 }, { "down", 0x28 },
            { "pageup", 0x21 }, { "pagedown", 0x22 }, { "ctrl", 0x11 }, { "control", 0x11 },
            { "shift", 0x10 }, { "alt", 0x12 }
        };

        private static ushort KeyCode(string name)
        {
            ushort known;
            if (Keys.TryGetValue(name, out known)) return known;
            if (name.Length == 1 && ((name[0] >= 'a' && name[0] <= 'z') || (name[0] >= '0' && name[0] <= '9')))
                return Char.ToUpperInvariant(name[0]);
            int number;
            if (name.Length >= 2 && name[0] == 'f' && Int32.TryParse(name.Substring(1), NumberStyles.None,
                CultureInfo.InvariantCulture, out number) && number >= 1 && number <= 12) return (ushort)(0x70 + number - 1);
            throw Error(Stale);
        }

        private static ushort[] KeyChord(string keys)
        {
            if (String.IsNullOrWhiteSpace(keys) || keys.Length > 40) throw Error(Limit);
            var parts = keys.Trim().ToLowerInvariant().Split('+');
            if (parts.Length > 4) throw Error(Limit);
            var result = new List<ushort>();
            for (int i = 0; i < parts.Length; i++)
            {
                ushort key = KeyCode(parts[i].Trim());
                bool modifier = key >= 0x10 && key <= 0x12;
                if (modifier != (i < parts.Length - 1) || result.Contains(key)) throw Error(Stale);
                result.Add(key);
            }
            var final = result[result.Count - 1];
            if ((result.Contains(0x12) && (final == 0x09 || final == 0x1B || final == 0x20 || final == 0x73)) ||
                (result.Contains(0x11) && (final == 0x1B || final == 0x2E))) throw Error(Denied);
            return result.ToArray();
        }

        private static Input Mouse(uint flags, int data = 0)
        {
            return new Input { Body = new InputBody { Mouse = new MouseInput { Flags = flags, Data = data } } };
        }

        private static Input Move(Point point)
        {
            int x = point.X - GetSystemMetrics(76), y = point.Y - GetSystemMetrics(77);
            int width = GetSystemMetrics(78), height = GetSystemMetrics(79);
            if (width < 1 || height < 1 || x < 0 || y < 0 || x >= width || y >= height) throw Error(FocusChanged);
            var input = Mouse(0xC001);
            input.Body.Mouse.X = (int)(((long)x * 65536 + width - 1) / width);
            input.Body.Mouse.Y = (int)(((long)y * 65536 + height - 1) / height);
            return input;
        }

        private static IEnumerable<Point> DragPoints(Point from, Point to)
        {
            double dx = to.X - from.X, dy = to.Y - from.Y;
            int steps = Math.Max(1, (int)Math.Ceiling(Math.Max(Math.Abs(dx), Math.Abs(dy)) / 24));
            for (int step = 1; step <= steps; step++)
                yield return new Point { X = from.X + (int)Math.Round(dx * step / steps),
                    Y = from.Y + (int)Math.Round(dy * step / steps) };
        }

        private static Input VirtualKey(ushort key, bool up)
        {
            uint extended = ((key >= 0x21 && key <= 0x28) || key == 0x2D || key == 0x2E) ? 1u : 0;
            return new Input { Type = 1, Body = new InputBody { Key = new KeyInput { Key = key,
                Flags = extended | (up ? 2u : 0) } } };
        }

        private static void TapText(List<Input> inputs, string text)
        {
            foreach (char character in text.Replace("\r\n", "\n").Replace('\r', '\n'))
            {
                if (character == '\n')
                {
                    inputs.Add(VirtualKey(0x0D, false));
                    inputs.Add(VirtualKey(0x0D, true));
                    continue;
                }
                if (Char.IsControl(character)) throw Error(Denied);
                var unicode = new Input { Type = 1, Body = new InputBody { Key = new KeyInput { Scan = character, Flags = 4 } } };
                inputs.Add(unicode);
                unicode.Body.Key.Flags |= 2;
                inputs.Add(unicode);
            }
        }

        private static Endpoint PreparedEndpoint(Dictionary<string, object> action, string key)
        {
            var raw = Field(action, key) as Dictionary<string, object>;
            if (raw == null) return null;
            long hwnd;
            if (!Int64.TryParse(StringField(raw, "hwnd"), NumberStyles.None, CultureInfo.InvariantCulture, out hwnd) ||
                !(Field(raw, "x") is int) || !(Field(raw, "y") is int)) throw Error(Stale);
            return new Endpoint { Hit = new IntPtr(hwnd),
                Point = new Point { X = IntField(raw, "x", 0), Y = IntField(raw, "y", 0) } };
        }

        private static bool Pressed(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }

        private static uint Send(List<Input> inputs)
        {
            return SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(Input)));
        }

        // The independent control process executes input batches. A batch owns every press and its
        // paired release. If User32 accepts a prefix only, release precisely that prefix's held inputs.
        private static readonly List<Input> heldReleases = new List<Input>();

        private static void ReleasePartial(List<Input> inputs, uint inserted)
        {
            var keys = new Dictionary<int, Input>();
            uint mouse = 0;
            for (int i = 0; i < inserted; i++)
            {
                var input = inputs[i];
                if (input.Type == 0)
                {
                    uint flags = input.Body.Mouse.Flags;
                    mouse |= flags & (2u | 8u);
                    mouse &= ~((flags & (4u | 16u)) >> 1);
                }
                else
                {
                    var key = input.Body.Key;
                    int identity = key.Key != 0 ? key.Key : 0x10000 + key.Scan;
                    if ((key.Flags & 2) != 0) keys.Remove(identity);
                    else
                    {
                        input.Body.Key.Flags |= 2;
                        keys[identity] = input;
                    }
                }
            }
            if (mouse != 0) heldReleases.Add(Mouse(mouse << 1));
            heldReleases.AddRange(keys.Values);
            ReleaseInput();
        }

        public static int ReleaseInput()
        {
            if (heldReleases.Count == 0) return 0;
            var released = (int)Send(heldReleases);
            heldReleases.RemoveRange(0, released);
            if (heldReleases.Count != 0) throw Error(FocusChanged);
            return released;
        }

        public static void PerformInput(string targetJson, string actionJson)
        {
            Initialize();
            var target = Parse(targetJson);
            var window = Target(target, true, true);
            var action = Parse(actionJson);
            var first = PreparedEndpoint(action, "first");
            var second = PreparedEndpoint(action, "second");
            long focus;
            uint tick;
            if (!Int64.TryParse(StringField(action, "focus"), NumberStyles.None, CultureInfo.InvariantCulture, out focus) ||
                !UInt32.TryParse(StringField(action, "tick"), NumberStyles.None, CultureInfo.InvariantCulture, out tick))
                throw Error(FocusChanged);
            var inputs = new List<Input>();
            var kind = StringField(action, "kind");
            if (first != null && kind != "type") inputs.Add(Move(first.Point));
            switch (kind)
            {
                case "click":
                    var count = IntField(action, "count", 0);
                    var button = StringField(action, "button");
                    if (first == null || count < 1 || count > 2 || (button != "left" && button != "right")) throw Error(Stale);
                    var mouse = button == "left" ? 2u : 8u;
                    for (int i = 0; i < count; i++)
                    {
                        inputs.Add(Mouse(mouse));
                        inputs.Add(Mouse(mouse << 1));
                    }
                    break;
                case "scroll":
                    var wheel = IntField(action, "wheel", 0);
                    bool horizontal = Object.Equals(Field(action, "horizontal"), true);
                    if (first == null || wheel == 0 || wheel < -10 || wheel > 10) throw Error(Stale);
                    inputs.Add(Mouse(horizontal ? 0x1000u : 0x0800u, wheel * (horizontal ? 120 : -120)));
                    break;
                case "drag":
                    if (first == null || second == null) throw Error(Stale);
                    inputs.Add(Mouse(2));
                    foreach (var point in DragPoints(first.Point, second.Point))
                    {
                        if (NativePassword(Hit(window, point))) throw Error(Denied);
                        var move = Move(point);
                        move.Body.Mouse.Flags |= 0x2000; // MOUSEEVENTF_MOVE_NOCOALESCE
                        inputs.Add(move);
                    }
                    inputs.Add(Mouse(4));
                    break;
                case "key":
                    var chord = KeyChord(StringField(action, "keys"));
                    foreach (ushort key in chord)
                    {
                        if (Pressed(key)) throw Error(FocusChanged);
                        inputs.Add(VirtualKey(key, false));
                    }
                    for (int i = chord.Length - 1; i >= 0; i--) inputs.Add(VirtualKey(chord[i], true));
                    break;
                case "type":
                    var text = StringField(action, "text");
                    if (text == null || text.Length > 2000 || NativePassword(new IntPtr(focus))) throw Error(Denied);
                    TapText(inputs, text);
                    if (Object.Equals(Field(action, "submit"), true))
                    {
                        inputs.Add(VirtualKey(0x0D, false));
                        inputs.Add(VirtualKey(0x0D, true));
                    }
                    break;
                default: throw Error(Stale);
            }
            VerifyEffect(target, window, new IntPtr(focus), tick, first, second);
            if (kind == "type") VerifyEditorFocus(window, StringField(action, "editorId"));
            if (heldReleases.Count != 0 || inputs.Count == 0) throw Error(FocusChanged);
            var inserted = Send(inputs);
            if (inserted != inputs.Count)
            {
                ReleasePartial(inputs, inserted);
                throw Error(FocusChanged);
            }
        }

        public static void Launch(string app)
        {
            Initialize();
            DefaultDesktop();
            string file;
            switch ((app ?? "").ToLowerInvariant())
            {
                case "notepad": case "notepad.exe": file = Path.Combine(Environment.SystemDirectory, "notepad.exe"); break;
                case "calculator": case "calc": case "calc.exe": file = Path.Combine(Environment.SystemDirectory, "calc.exe"); break;
                case "explorer": case "explorer.exe":
                    file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"); break;
                default: throw Error(Denied);
            }
            if (!File.Exists(file)) throw Error(Denied);
            using (Process.Start(new ProcessStartInfo(file) { UseShellExecute = false })) { }
        }
    }
}
