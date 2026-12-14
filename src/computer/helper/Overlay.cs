using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace Budingx
{
    public sealed class ComputerOverlay : IDisposable
    {
        private static readonly Color DefaultAccent = Color.FromArgb(175, 135, 255);
        private static readonly Color SelectionAccent = Color.FromArgb(86, 182, 194);
        private static readonly Color Shade = Color.FromArgb(13, 15, 28);

        private readonly List<Edge[]> frames = new List<Edge[]>();
        private readonly List<MonitorLayout> monitors = new List<MonitorLayout>();
        private readonly System.Windows.Forms.Timer breatheTimer = new System.Windows.Forms.Timer { Interval = 80 };
        private readonly StatusCard status = new StatusCard();
        private readonly Surface stop = new Surface(false);
        private readonly Button button = new Button();
        private readonly System.Windows.Forms.Timer monitorTimer = new System.Windows.Forms.Timer { Interval = 150 };
        private OverlayFrame frame;
        private IntPtr target;
        private Rectangle screen, workArea;
        private int dpi;
        private double breathe;
        private ActivityHooks activity;
        private bool watchTakeover;
        private bool takeoverSent;
        private int takeoverGeneration;
        private bool stopQueued;

        private ComputerOverlay()
        {
            button.Text = "Esc \u505c\u6b62";
            button.AccessibleName = "\u505c\u6b62 Computer Use (Esc)";
            button.Cursor = Cursors.Hand;
            button.Dock = DockStyle.Fill;
            button.TabStop = false;
            button.UseVisualStyleBackColor = false;
            button.FlatStyle = FlatStyle.Flat;
            button.FlatAppearance.BorderSize = 0;
            button.Click += delegate { QueueStop(); };
            stop.Controls.Add(button);
            monitorTimer.Tick += delegate { Layout(false); };
            breatheTimer.Tick += delegate { Breathe(); };
        }

        public static void Run()
        {
            var perMonitorV2 = new IntPtr(-4);
            SetProcessDpiAwarenessContext(perMonitorV2);
            if (SetThreadDpiAwarenessContext(perMonitorV2) == IntPtr.Zero)
                throw new InvalidOperationException("Per-monitor DPI awareness is unavailable");
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            using (var dispatcher = new Control())
            using (var overlay = new ComputerOverlay())
            {
                // Create the invisible dispatcher on the UI thread before starting the pipe reader.
                var handle = dispatcher.Handle;
                var reader = new Thread(() => ReadUpdates(dispatcher, overlay)) { IsBackground = true };
                reader.Start();
                Application.Run();
            }
        }

        private static void ReadUpdates(Control dispatcher, ComputerOverlay overlay)
        {
            var json = new JavaScriptSerializer { MaxJsonLength = 2048 };
            try
            {
                string line;
                while ((line = Console.ReadLine()) != null)
                {
                    var update = json.Deserialize<OverlayFrame>(line);
                    dispatcher.BeginInvoke(new Action(() =>
                    {
                        if (!update.prepare) overlay.Apply(update);
                        Console.WriteLine("{\"id\":" + update.id + "}");
                    }));
                }
            }
            catch (InvalidOperationException) { }
            catch (ArgumentException) { }
            catch (System.IO.IOException) { }
            finally
            {
                try { dispatcher.BeginInvoke(new Action(Application.ExitThread)); }
                catch (InvalidOperationException) { }
            }
        }

        private void Apply(OverlayFrame update)
        {
            long hwnd;
            target = Int64.TryParse(update.hwnd, out hwnd) ? new IntPtr(hwnd) : IntPtr.Zero;
            frame = update;
            Layout(true);
            if (activity == null) activity = new ActivityHooks(ReportActivity, StopOnEscape);
            var nextWatch = update.watchInput && update.state != "paused";
            if (watchTakeover != nextWatch)
            {
                watchTakeover = nextWatch;
                takeoverSent = false;
                takeoverGeneration++;
                activity.WatchMouse(nextWatch);
            }
            monitorTimer.Start();
            breatheTimer.Start();
        }

        private bool StopOnEscape()
        {
            if (target != IntPtr.Zero && target != GetForegroundWindow()) return false;
            QueueStop();
            return true;
        }

        private void QueueStop()
        {
            if (stopQueued) return;
            stopQueued = true;
            status.BeginInvoke(new Action(() =>
            {
                button.Enabled = false;
                Console.WriteLine("{\"event\":\"stop\"}");
                Application.ExitThread();
            }));
        }

        private void ReportActivity()
        {
            if (!watchTakeover || takeoverSent || stopQueued) return;
            takeoverSent = true;
            var generation = takeoverGeneration;
            status.BeginInvoke(new Action(() =>
            {
                if (generation == takeoverGeneration && !stopQueued) Console.WriteLine("{\"event\":\"takeover\"}");
            }));
        }

        private int Pixels(int dip) { return (dip * dpi + 48) / 96; }

        private static Color ParseAccent(string hex)
        {
            int rgb;
            if (hex == null || hex.Length != 7 || hex[0] != '#' ||
                !Int32.TryParse(hex.Substring(1), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out rgb))
                return DefaultAccent;
            return Color.FromArgb(unchecked((int)0xff000000) | rgb);
        }

        private static Color Mix(Color from, Color to, double fraction)
        {
            return Color.FromArgb(
                (int)Math.Round(from.R + (to.R - from.R) * fraction),
                (int)Math.Round(from.G + (to.G - from.G) * fraction),
                (int)Math.Round(from.B + (to.B - from.B) * fraction));
        }

        private sealed class MonitorLayout
        {
            public Rectangle Screen, Work;
            public int Dpi;
        }

        private static MonitorLayout MonitorFromHandle(IntPtr monitor)
        {
            if (monitor == IntPtr.Zero) return null;
            var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
            uint x, y;
            if (!GetMonitorInfo(monitor, ref info) || GetDpiForMonitor(monitor, 0, out x, out y) != 0) return null;
            return new MonitorLayout { Screen = info.Monitor.Rectangle, Work = info.Work.Rectangle, Dpi = (int)x };
        }

        private List<MonitorLayout> CollectMonitors()
        {
            var list = new List<MonitorLayout>();
            EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr monitor, IntPtr dc, ref Rect rect, IntPtr data)
            {
                var layout = MonitorFromHandle(monitor);
                if (layout != null && layout.Screen.Width > 0 && layout.Screen.Height > 0) list.Add(layout);
                return true;
            }, IntPtr.Zero);
            if (list.Count == 0)
            {
                var primary = MonitorFromHandle(MonitorFromPoint(new Point(0, 0), 2));
                if (primary != null) list.Add(primary);
            }
            return list;
        }

        private static int Scale(int dip, int monitorDpi) { return (dip * monitorDpi + 48) / 96; }

        private void Layout(bool update)
        {
            var area = frame.bounds;
            var requested = new Rect { Left = area.left, Top = area.top,
                Right = area.left + area.width, Bottom = area.top + area.height };
            var monitor = target == IntPtr.Zero ? IntPtr.Zero : MonitorFromWindow(target, 0);
            if (monitor == IntPtr.Zero) monitor = MonitorFromRect(ref requested, 2);
            var all = CollectMonitors();
            if (all.Count == 0) throw new InvalidOperationException("Overlay display is unavailable");
            var active = MonitorFromHandle(monitor);
            var matched = active == null ? all[0] : (all.Find(item => item.Screen == active.Screen) ?? all[0]);
            monitors.Clear();
            monitors.AddRange(all);
            screen = matched.Screen;
            workArea = matched.Work;
            dpi = matched.Dpi;

            bool paused = frame.state == "paused";
            var accent = ParseAccent(frame.accent);
            var edgeAccent = paused ? Mix(accent, Color.SlateGray, 0.72) : accent;
            var upperLeft = Mix(edgeAccent, Color.White, paused ? 0.13 : 0.40);
            var lowerRight = Mix(edgeAccent, Shade, paused ? 0.18 : 0.28);
            var lowerLeft = Mix(edgeAccent, SelectionAccent, paused ? 0.18 : 0.69);
            while (frames.Count < all.Count)
                frames.Add(new Edge[] { new Edge(false), new Edge(true), new Edge(false), new Edge(true) });
            for (var index = 0; index < frames.Count; index++)
            {
                var group = frames[index];
                if (index >= all.Count)
                {
                    foreach (var edge in group) edge.Hide();
                    continue;
                }
                var item = all[index];
                var thickness = Scale(paused ? 2 : 6, item.Dpi);
                var bounds = item.Screen;
                group[0].Place(new Rectangle(bounds.Left, bounds.Top, bounds.Width, thickness), upperLeft, edgeAccent);
                group[1].Place(new Rectangle(bounds.Right - thickness, bounds.Top, thickness, bounds.Height), edgeAccent, lowerRight);
                group[2].Place(new Rectangle(bounds.Left, bounds.Bottom - thickness, bounds.Width, thickness), lowerLeft, lowerRight);
                group[3].Place(new Rectangle(bounds.Left, bounds.Top, thickness, bounds.Height), upperLeft, lowerLeft);
            }

            var margin = Scale(14, dpi);
            var width = Math.Max(1, Math.Min(Scale(320, dpi), workArea.Width - margin * 2));
            var card = new Rectangle(workArea.Left + (workArea.Width - width) / 2, workArea.Top + margin, width, Scale(40, dpi));
            var stopWidth = Math.Min(Scale(72, dpi), Math.Max(1, card.Width / 3));
            var stopBounds = new Rectangle(card.Right - stopWidth - Scale(7, dpi), card.Top + Scale(7, dpi), stopWidth, Scale(26, dpi));
            status.Place(card, dpi, paused, accent, stopBounds.Left - card.Left);
            stop.BackColor = Mix(Shade, accent, paused ? 0.30 : 0.50);
            button.BackColor = stop.BackColor;
            button.ForeColor = Color.White;
            button.FlatAppearance.MouseOverBackColor = Mix(Shade, accent, 0.62);
            button.FlatAppearance.MouseDownBackColor = Mix(Shade, accent, 0.70);
            stop.RoundAndPlace(stopBounds, Scale(9, dpi));
        }

        private void Breathe()
        {
            if (frame == null) return;
            breathe += 0.14;
            var paused = frame.state == "paused";
            var opacity = paused ? 0.92 : 0.82 + 0.14 * (0.5 + 0.5 * Math.Sin(breathe));
            foreach (var group in frames)
                foreach (var edge in group)
                    if (edge.Visible && !edge.IsDisposed) edge.Opacity = opacity;
        }

        public void Dispose()
        {
            monitorTimer.Dispose();
            breatheTimer.Dispose();
            if (activity != null) activity.Dispose();
            stop.Dispose();
            status.Dispose();
            foreach (var group in frames) foreach (var edge in group) edge.Dispose();
        }

        private sealed class ActivityHooks : IDisposable
        {
            private readonly Action signal;
            private readonly Func<bool> stopOnEscape;
            private readonly HookProcedure keyboardCallback, mouseCallback;
            private readonly IntPtr module, keyboard;
            private IntPtr mouse;

            public ActivityHooks(Action signal, Func<bool> stopOnEscape)
            {
                this.signal = signal;
                this.stopOnEscape = stopOnEscape;
                keyboardCallback = KeyboardActivity;
                mouseCallback = MouseActivity;
                module = GetModuleHandle(null);
                keyboard = SetWindowsHookEx(13, keyboardCallback, module, 0); // WH_KEYBOARD_LL
                if (keyboard == IntPtr.Zero)
                    throw new InvalidOperationException("Physical keyboard detection is unavailable");
            }

            public void WatchMouse(bool active)
            {
                if (active)
                {
                    mouse = SetWindowsHookEx(14, mouseCallback, module, 0); // WH_MOUSE_LL
                    if (mouse == IntPtr.Zero)
                        throw new InvalidOperationException("Physical mouse detection is unavailable");
                }
                else if (mouse != IntPtr.Zero)
                {
                    UnhookWindowsHookEx(mouse);
                    mouse = IntPtr.Zero;
                }
            }

            private IntPtr KeyboardActivity(int code, IntPtr message, IntPtr data)
            {
                // Only a physical WM_KEYDOWN for VK_ESCAPE can be consumed.
                bool physical = code == 0 && (Marshal.ReadInt32(data, 8) & 0x10) == 0; // LLKHF_INJECTED
                if (physical && message == new IntPtr(0x0100) && Marshal.ReadInt32(data) == 0x1b && stopOnEscape())
                    return new IntPtr(1);
                var next = CallNextHookEx(IntPtr.Zero, code, message, data);
                if (physical) signal();
                return next;
            }

            private IntPtr MouseActivity(int code, IntPtr message, IntPtr data)
            {
                var next = CallNextHookEx(IntPtr.Zero, code, message, data);
                // MSLLHOOKSTRUCT.flags at offset 12, LLMHF_INJECTED at bit 0.
                if (code == 0 && (Marshal.ReadInt32(data, 12) & 0x01) == 0) signal();
                return next;
            }

            public void Dispose()
            {
                UnhookWindowsHookEx(keyboard);
                WatchMouse(false);
            }

            private delegate IntPtr HookProcedure(int code, IntPtr message, IntPtr data);

            [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string name);
            [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SetWindowsHookEx(int kind, HookProcedure callback, IntPtr module, uint threadId);
            [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
            [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
        }

        private class Surface : Form
        {
            private readonly bool passThrough;
            private Size roundedSize;
            private int roundedRadius;

            public Surface(bool passThrough)
            {
                this.passThrough = passThrough;
                FormBorderStyle = FormBorderStyle.None;
                StartPosition = FormStartPosition.Manual;
                AutoScaleMode = AutoScaleMode.None;
                ShowInTaskbar = false;
                DoubleBuffered = true;
                if (passThrough) Opacity = 0.96;
            }

            protected override bool ShowWithoutActivation { get { return true; } }

            protected override CreateParams CreateParams
            {
                get
                {
                    var parameters = base.CreateParams;
                    parameters.ExStyle |= 0x08000000 | 0x00000080; // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
                    if (passThrough) parameters.ExStyle |= 0x00080000 | 0x00000020; // WS_EX_LAYERED | WS_EX_TRANSPARENT
                    return parameters;
                }
            }

            protected override void OnHandleCreated(EventArgs args)
            {
                base.OnHandleCreated(args);
                SetProp(Handle, "Budingx.SP013.Overlay", new IntPtr(1));
                SetWindowDisplayAffinity(Handle, 0x11); // WDA_EXCLUDEFROMCAPTURE on Windows 10 2004+
            }

            protected override void WndProc(ref Message message)
            {
                if (message.Msg == 0x0021) // WM_MOUSEACTIVATE
                {
                    message.Result = new IntPtr(3); // MA_NOACTIVATE, with the click delivered
                    return;
                }
                base.WndProc(ref message);
            }

            public void RoundAndPlace(Rectangle bounds, int radius)
            {
                if (bounds.Size != roundedSize || radius != roundedRadius)
                {
                    roundedSize = bounds.Size;
                    roundedRadius = radius;
                    if (bounds.Width > radius * 2)
                    {
                        using (var path = new GraphicsPath())
                        {
                            var diameter = radius * 2;
                            path.AddArc(0, 0, diameter, diameter, 180, 90);
                            path.AddArc(bounds.Width - diameter, 0, diameter, diameter, 270, 90);
                            path.AddArc(bounds.Width - diameter, bounds.Height - diameter, diameter, diameter, 0, 90);
                            path.AddArc(0, bounds.Height - diameter, diameter, diameter, 90, 90);
                            path.CloseFigure();
                            Region = new Region(path);
                        }
                    }
                    else Region = null;
                }
                Place(bounds);
            }

            protected void Place(Rectangle bounds)
            {
                if (!Visible) Bounds = bounds;
                if (!SetWindowPos(Handle, new IntPtr(-1), bounds.X, bounds.Y, bounds.Width, bounds.Height, 0x0010))
                    throw new InvalidOperationException("Overlay window could not be positioned");
                if (!Visible) Show();
                Invalidate();
                Update();
            }
        }

        private sealed class Edge : Surface
        {
            private readonly bool vertical;
            private Color from, to;

            public Edge(bool vertical) : base(true) { this.vertical = vertical; }

            public void Place(Rectangle bounds, Color start, Color end)
            {
                from = start;
                to = end;
                Place(bounds);
            }

            protected override void OnPaint(PaintEventArgs args)
            {
                using (var brush = new LinearGradientBrush(ClientRectangle, from, to,
                    vertical ? LinearGradientMode.Vertical : LinearGradientMode.Horizontal))
                    args.Graphics.FillRectangle(brush, ClientRectangle);
            }
        }

        private sealed class StatusCard : Surface
        {
            private int dpi, labelEnd;
            private Color accentColor, dotColor;

            public StatusCard() : base(true) { }

            public void Place(Rectangle bounds, int screenDpi, bool paused, Color accent, int textEnd)
            {
                dpi = screenDpi;
                accentColor = accent;
                dotColor = paused ? Mix(accent, Color.LightSlateGray, 0.74) : Mix(accent, Color.White, 0.20);
                Text = paused ? "budingx \u5df2\u6682\u505c" : "budingx \u6b63\u5728\u64cd\u4f5c\u4f60\u7684\u7535\u8111";
                AccessibleName = Text;
                labelEnd = textEnd;
                RoundAndPlace(bounds, Pixels(20));
            }

            private int Pixels(int dip) { return (dip * dpi + 48) / 96; }

            protected override void OnPaint(PaintEventArgs args)
            {
                args.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                var bounds = new Rectangle(0, 0, Math.Max(1, ClientSize.Width - 1), Math.Max(1, ClientSize.Height - 1));
                var radius = Pixels(20);
                var diameter = radius * 2;
                using (var path = new GraphicsPath())
                using (var brush = new LinearGradientBrush(bounds, Mix(Shade, accentColor, 0.64),
                    Mix(Shade, accentColor, 0.30), LinearGradientMode.Horizontal))
                {
                    path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
                    path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
                    path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
                    path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
                    path.CloseFigure();
                    args.Graphics.FillPath(brush, path);
                    using (var border = new Pen(Color.FromArgb(160, Mix(accentColor, Color.White, 0.40)), Math.Max(1, Pixels(1))))
                        args.Graphics.DrawPath(border, path);
                }
                var dot = Pixels(7);
                var centerY = (ClientSize.Height - dot) / 2;
                using (var halo = new SolidBrush(Color.FromArgb(72, accentColor)))
                    args.Graphics.FillEllipse(halo, Pixels(13) - Pixels(3), centerY - Pixels(3), dot + Pixels(6), dot + Pixels(6));
                using (var indicator = new SolidBrush(dotColor))
                    args.Graphics.FillEllipse(indicator, Pixels(13), centerY, dot, dot);
                var flags = TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis |
                    TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding;
                using (var title = new Font("Segoe UI", Pixels(14), FontStyle.Regular, GraphicsUnit.Pixel))
                    TextRenderer.DrawText(args.Graphics, Text, title,
                        new Rectangle(Pixels(31), 0, Math.Max(1, labelEnd - Pixels(37)), ClientSize.Height),
                        Color.FromArgb(240, 246, 250), flags);
            }
        }

        public sealed class OverlayFrame
        {
            public bool prepare { get; set; }
            public int id { get; set; }
            public FrameBounds bounds { get; set; }
            public string state { get; set; }
            public string hwnd { get; set; }
            public string accent { get; set; }
            public bool watchInput { get; set; }
        }

        public sealed class FrameBounds
        {
            public int left { get; set; }
            public int top { get; set; }
            public int width { get; set; }
            public int height { get; set; }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Rect
        {
            public int Left, Top, Right, Bottom;
            public Rectangle Rectangle { get { return Rectangle.FromLTRB(Left, Top, Right, Bottom); } }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MonitorInfo
        {
            public int Size;
            public Rect Monitor, Work;
            public uint Flags;
        }

        [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromRect(ref Rect rectangle, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(Point point, uint flags);
        private delegate bool MonitorEnumProc(IntPtr monitor, IntPtr dc, ref Rect rect, IntPtr data);
        [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorEnumProc callback, IntPtr data);
        [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
        [DllImport("shcore.dll")] private static extern int GetDpiForMonitor(IntPtr monitor, int kind, out uint x, out uint y);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr order, int x, int y,
            int width, int height, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool SetProp(IntPtr window, string name, IntPtr value);
        [DllImport("user32.dll")] private static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);
    }
}
