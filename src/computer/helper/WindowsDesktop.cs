using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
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
            if (bounds.Width < 1 || bounds.Height < 1 || (long)bounds.Width * bounds.Height > 16777216)
                throw new InvalidOperationException("BUDINGX_COMPUTER_008");

            using (var source = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppRgb))
            using (var graphics = Graphics.FromImage(source))
            {
                var dc = graphics.GetHdc();
                try
                {
                    // Print only the fixture surface. Never fall back to desktop pixels.
                    if (!PrintWindow(window, dc, 2))
                        throw new InvalidOperationException("BUDINGX_COMPUTER_008");
                }
                finally { graphics.ReleaseHdc(dc); }

                Fixture(hwnd, pid);
                Rect after;
                if (!GetWindowRect(window, out after) || !rect.Equals(after))
                    throw new InvalidOperationException("BUDINGX_COMPUTER_006");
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
    }
}
