using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace Budingx
{
    public sealed class ComputerOverlay : IDisposable
    {
        private static readonly Color[] Active = {
            Color.FromArgb(111, 176, 252), Color.FromArgb(158, 119, 250),
            Color.FromArgb(241, 138, 178), Color.FromArgb(102, 209, 194)
        };
        private static readonly Color[] Paused = {
            Color.FromArgb(128, 152, 177), Color.FromArgb(149, 141, 172),
            Color.FromArgb(169, 147, 162), Color.FromArgb(120, 156, 158)
        };

        private readonly Edge[] edges = { new Edge(false), new Edge(true), new Edge(false), new Edge(true) };
        private readonly StatusCard status = new StatusCard();
        private readonly Surface stop = new Surface(false);
        private readonly Button button = new Button();
        private readonly System.Windows.Forms.Timer monitorTimer = new System.Windows.Forms.Timer { Interval = 150 };
        private OverlayFrame frame;
        private IntPtr target;
        private Rectangle screen, workArea;
        private int dpi;
        private ActivityHooks activity;
        private bool takeoverSent;

        private ComputerOverlay()
        {
            stop.BackColor = Color.FromArgb(70, 48, 62);
            button.Text = "\u505c\u6b62";
            button.AccessibleName = "\u505c\u6b62 Computer Use";
            button.Cursor = Cursors.Hand;
            button.Dock = DockStyle.Fill;
            button.TabStop = false;
            button.UseVisualStyleBackColor = false;
            button.ForeColor = Color.FromArgb(255, 213, 224);
            button.BackColor = stop.BackColor;
            button.FlatStyle = FlatStyle.Flat;
            button.FlatAppearance.BorderSize = 0;
            button.FlatAppearance.MouseOverBackColor = Color.FromArgb(99, 59, 79);
            button.FlatAppearance.MouseDownBackColor = Color.FromArgb(117, 70, 91);
            button.Click += delegate
            {
                button.Enabled = false;
                Console.WriteLine("{\"event\":\"stop\"}");
                Application.ExitThread();
            };
            stop.Controls.Add(button);
            monitorTimer.Tick += delegate { Layout(false); };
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
                        overlay.Apply(update);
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
            if (update.watchInput && update.state != "paused")
            {
                if (activity == null) activity = new ActivityHooks(ReportActivity);
            }
            else StopWatchingActivity();
            monitorTimer.Start();
        }

        private void ReportActivity()
        {
            if (activity == null || takeoverSent) return;
            takeoverSent = true;
            var source = activity;
            status.BeginInvoke(new Action(() =>
            {
                if (source == activity) Console.WriteLine("{\"event\":\"takeover\"}");
            }));
        }

        private void StopWatchingActivity()
        {
            var previous = activity;
            activity = null;
            takeoverSent = false;
            if (previous != null) previous.Dispose();
        }

        private int Pixels(int dip) { return (dip * dpi + 48) / 96; }

        private void Layout(bool update)
        {
            var area = frame.bounds;
            var requested = new Rect { Left = area.left, Top = area.top,
                Right = area.left + area.width, Bottom = area.top + area.height };
            var monitor = target == IntPtr.Zero ? IntPtr.Zero : MonitorFromWindow(target, 0);
            if (monitor == IntPtr.Zero) monitor = MonitorFromRect(ref requested, 2);
            var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
            uint x, y;
            if (!GetMonitorInfo(monitor, ref info) || GetDpiForMonitor(monitor, 0, out x, out y) != 0)
                throw new InvalidOperationException("Overlay display is unavailable");
            var nextScreen = info.Monitor.Rectangle;
            var nextWorkArea = info.Work.Rectangle;
            if (!update && nextScreen == screen && nextWorkArea == workArea && dpi == (int)x) return;
            screen = nextScreen;
            workArea = nextWorkArea;
            dpi = (int)x;

            bool paused = frame.state == "paused";
            var palette = paused ? Paused : Active;
            var thickness = Pixels(paused ? 2 : 3);
            edges[0].Place(new Rectangle(screen.Left, screen.Top, screen.Width, thickness), palette[0], palette[1]);
            edges[1].Place(new Rectangle(screen.Right - thickness, screen.Top, thickness, screen.Height), palette[1], palette[2]);
            edges[2].Place(new Rectangle(screen.Left, screen.Bottom - thickness, screen.Width, thickness), palette[3], palette[2]);
            edges[3].Place(new Rectangle(screen.Left, screen.Top, thickness, screen.Height), palette[0], palette[3]);

            var margin = Pixels(12);
            var width = Math.Max(1, Math.Min(Pixels(264), workArea.Width - margin * 2));
            var card = new Rectangle(workArea.Left + (workArea.Width - width) / 2,
                workArea.Top + margin, width, Pixels(46));
            var label = (frame.state == "paused") ? "\u5df2\u6682\u505c" :
                (frame.state == "acting") ? "\u6b63\u5728\u64cd\u4f5c" : "\u6b63\u5728\u89c2\u5bdf";
            var stopWidth = Math.Min(Pixels(60), Math.Max(1, card.Width / 3));
            var stopBounds = new Rectangle(card.Right - stopWidth - Pixels(8), card.Top + Pixels(8), stopWidth, Pixels(30));
            status.Place(card, dpi, frame.app, label, stopBounds.Left - card.Left);
            stop.RoundAndPlace(stopBounds, Pixels(8));
        }

        public void Dispose()
        {
            monitorTimer.Dispose();
            StopWatchingActivity();
            stop.Dispose();
            status.Dispose();
            foreach (var edge in edges) edge.Dispose();
        }

        private sealed class ActivityHooks : IDisposable
        {
            private readonly Action signal;
            private readonly HookProcedure keyboardCallback, mouseCallback;
            private readonly IntPtr keyboard, mouse;

            public ActivityHooks(Action signal)
            {
                this.signal = signal;
                keyboardCallback = KeyboardActivity;
                mouseCallback = MouseActivity;
                var module = GetModuleHandle(null);
                keyboard = SetWindowsHookEx(13, keyboardCallback, module, 0); // WH_KEYBOARD_LL
                mouse = SetWindowsHookEx(14, mouseCallback, module, 0); // WH_MOUSE_LL
                if (keyboard == IntPtr.Zero || mouse == IntPtr.Zero)
                {
                    Dispose();
                    throw new InvalidOperationException("Physical-input detection is unavailable");
                }
            }

            private IntPtr KeyboardActivity(int code, IntPtr message, IntPtr data)
            {
                var next = CallNextHookEx(IntPtr.Zero, code, message, data);
                // KBDLLHOOKSTRUCT.flags at offset 8, LLKHF_INJECTED at bit 4.
                if (code == 0 && (Marshal.ReadInt32(data, 8) & 0x10) == 0) signal();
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
                if (keyboard != IntPtr.Zero) UnhookWindowsHookEx(keyboard);
                if (mouse != IntPtr.Zero) UnhookWindowsHookEx(mouse);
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
            private string app, state;
            private int dpi, labelEnd;

            public StatusCard() : base(true) { BackColor = Color.FromArgb(30, 35, 51); }

            public void Place(Rectangle bounds, int screenDpi, string appName, string label, int textEnd)
            {
                dpi = screenDpi;
                app = appName;
                state = label;
                labelEnd = textEnd;
                RoundAndPlace(bounds, Pixels(12));
            }

            private int Pixels(int dip) { return (dip * dpi + 48) / 96; }

            protected override void OnPaint(PaintEventArgs args)
            {
                var left = Pixels(14);
                var width = Math.Max(1, labelEnd - left - Pixels(6));
                var flags = TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis |
                    TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding;
                using (var title = new Font("Segoe UI", Pixels(13), FontStyle.Bold, GraphicsUnit.Pixel))
                using (var caption = new Font("Segoe UI", Pixels(11), FontStyle.Regular, GraphicsUnit.Pixel))
                {
                    TextRenderer.DrawText(args.Graphics, app, title, new Rectangle(left, Pixels(6), width, Pixels(18)),
                        Color.FromArgb(242, 245, 253), flags);
                    TextRenderer.DrawText(args.Graphics, state, caption, new Rectangle(left, Pixels(24), width, Pixels(15)),
                        Color.FromArgb(176, 191, 218), flags);
                }
            }
        }

        public sealed class OverlayFrame
        {
            public int id { get; set; }
            public FrameBounds bounds { get; set; }
            public string state { get; set; }
            public string app { get; set; }
            public string hwnd { get; set; }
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
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromRect(ref Rect rectangle, uint flags);
        [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
        [DllImport("shcore.dll")] private static extern int GetDpiForMonitor(IntPtr monitor, int kind, out uint x, out uint y);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr order, int x, int y,
            int width, int height, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool SetProp(IntPtr window, string name, IntPtr value);
        [DllImport("user32.dll")] private static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);
    }
}
