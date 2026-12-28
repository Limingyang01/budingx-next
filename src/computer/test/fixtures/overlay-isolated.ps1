param([Parameter(Mandatory = $true)][string] $Source)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Web.Extensions, System.Windows.Forms
Add-Type -Path $Source -ReferencedAssemblies System.Drawing,System.Web.Extensions,System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms -TypeDefinition @'
using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class IsolatedOverlayTest
{
    private const BindingFlags Members = BindingFlags.Instance | BindingFlags.NonPublic;
    private const string StopEvent = "{\"event\":\"stop\"}";

    public static void Run(Type overlay)
    {
        var desktop = CreateDesktop("BudingxOverlayTest-" + Guid.NewGuid().ToString("N"), IntPtr.Zero, IntPtr.Zero,
            0, 0x000f01ff, IntPtr.Zero);
        Require(desktop != IntPtr.Zero, "Could not create an isolated desktop");
        try
        {
            RunScenario(desktop, () => Check(overlay, "acting", false), "isolated active Escape passed");
            RunScenario(desktop, () => Check(overlay, "paused", false), "isolated paused Escape passed");
            RunScenario(desktop, () => Check(overlay, "paused", false, "1"), "isolated unrelated Escape passed");
            RunScenario(desktop, () => Check(overlay, "observing", true), "isolated click passed");
        }
        finally { CloseDesktop(desktop); }
    }

    private static void RunScenario(IntPtr desktop, Action scenario, string result)
    {
        Exception error = null;
        var ui = new Thread(() =>
        {
            try
            {
                Require(SetThreadDesktop(desktop), "Could not attach the fixture to its isolated desktop");
                Require(SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero, "Cannot set the fixture DPI context");
                scenario();
            }
            catch (Exception failure) { error = failure.GetBaseException(); }
        });
        ui.SetApartmentState(ApartmentState.STA);
        ui.Start();
        ui.Join();
        if (error != null) throw error;
        Console.WriteLine(result);
    }

    private static void Check(Type type, string state, bool click, string inactiveTarget = null)
    {
        using (var overlay = (IDisposable)Activator.CreateInstance(type, true))
        {
            var updateType = type.GetNestedType("OverlayFrame");
            var update = Activator.CreateInstance(updateType);
            var boundsType = type.GetNestedType("FrameBounds");
            var bounds = Activator.CreateInstance(boundsType);
            boundsType.GetProperty("width").SetValue(bounds, 400, null);
            boundsType.GetProperty("height").SetValue(bounds, 200, null);
            updateType.GetProperty("bounds").SetValue(update, bounds, null);
            updateType.GetProperty("state").SetValue(update, state, null);
            updateType.GetProperty("hwnd").SetValue(update, inactiveTarget, null);
            updateType.GetProperty("watchInput").SetValue(update, true, null);
            var themeAccent = Color.FromArgb(141, 112, 248);
            var accent = updateType.GetProperty("accent");
            if (accent != null) accent.SetValue(update, "#8d70f8", null);
            type.GetMethod("Apply", Members).Invoke(overlay, new object[] { update });

            var status = (Form)type.GetField("status", Members).GetValue(overlay);
            var stop = (Button)type.GetField("button", Members).GetValue(overlay);
            var expected = state == "paused" ? "budingx \u5df2\u6682\u505c" : "budingx \u6b63\u5728\u64cd\u4f5c\u4f60\u7684\u7535\u8111";
            Require(status.Text == expected, "Status must use the single visible task label");
            Require(stop.Text == "Esc \u505c\u6b62", "The clickable stop surface must show the Escape stop shortcut");
            using (var paint = new Bitmap(status.Width, status.Height))
            {
                status.DrawToBitmap(paint, status.ClientRectangle);
                var tint = paint.GetPixel(status.Width / 2, status.Height / 8);
                Require(tint.B > tint.R && tint.R > tint.G,
                    "The painted banner surface must be tinted by the violet theme");
            }
            Require(status.Height <= status.Width / 6, "Status surface is too tall for a single row");
            var area = Screen.FromRectangle(status.Bounds).WorkingArea;
            Require(Math.Abs(status.Left * 2 + status.Width - area.Left * 2 - area.Width) <= 2, "Status must be centered");
            Require((GetWindowLong(status.Handle, -20) & 0x08080020) == 0x08080020, "Status must be no-activate and click-through");
            var stopStyle = GetWindowLong(stop.FindForm().Handle, -20);
            Require((stopStyle & 0x08000000) != 0 && (stopStyle & 0x00000020) == 0, "Stop must accept clicks without activation");
            if (state != "paused") CheckActiveBorder(type, overlay, themeAccent);

            using (var output = new StringWriter())
            {
                var previous = Console.Out;
                Console.SetOut(output);
                try
                {
                    if (click) SendMessage(stop.Handle, 0x00f5, IntPtr.Zero, IntPtr.Zero); // BM_CLICK
                    else TestEscape(type, overlay, output, inactiveTarget == null);
                    Application.DoEvents();
                    Require(output.ToString().Trim() == (inactiveTarget == null ? StopEvent : ""),
                        "Expected Stop only for a relevant overlay or its button");
                }
                finally { Console.SetOut(previous); }
            }
        }
    }

    private static void CheckActiveBorder(Type type, object overlay, Color themeAccent)
    {
        var frames = (System.Collections.IList)type.GetField("frames", Members).GetValue(overlay);
        var monitors = (System.Collections.IList)type.GetField("monitors", Members).GetValue(overlay);
        Require(monitors.Count > 0 && frames.Count >= monitors.Count, "Missing monitor frame");
        for (int i = 0; i < monitors.Count; i++)
        {
            var dpi = (int)monitors[i].GetType().GetField("Dpi").GetValue(monitors[i]);
            CheckMonitorEdges((Array)frames[i], dpi, themeAccent);
        }
    }

    private static void CheckMonitorEdges(Array surfaces, int dpi, Color themeAccent)
    {
        Require(surfaces.Length == 4, "Each monitor must have four edges");
        var minimum = (4 * dpi + 48) / 96;
        for (int index = 0; index < surfaces.Length; index++)
        {
            var edge = (Form)surfaces.GetValue(index);
            bool vertical = (index & 1) != 0;
            Require((vertical ? edge.Width : edge.Height) >= minimum, "All active border edges must remain visibly thick");
            Require((GetWindowLong(edge.Handle, -20) & 0x08080020) == 0x08080020,
                "Each active border must pass through mouse input and never activate");
            using (var paint = new Bitmap(edge.Width, edge.Height))
            {
                edge.DrawToBitmap(paint, edge.ClientRectangle);
                int distance = vertical ? edge.Height : edge.Width;
                var start = vertical ? paint.GetPixel(edge.Width / 2, distance / 10) : paint.GetPixel(distance / 10, edge.Height / 2);
                var end = vertical ? paint.GetPixel(edge.Width / 2, distance * 9 / 10) : paint.GetPixel(distance * 9 / 10, edge.Height / 2);
                Require(Math.Abs(start.R - end.R) + Math.Abs(start.G - end.G) + Math.Abs(start.B - end.B) >= 20,
                    "Each active border must visibly vary its color along the screen edge");
                if (index == 0)
                    Require(Math.Abs(end.R - themeAccent.R) + Math.Abs(end.G - themeAccent.G) + Math.Abs(end.B - themeAccent.B) <= 24,
                        "Top border must resolve to the supplied Budingx brand accent");
            }
        }
    }

    private static void TestEscape(Type overlay, object instance, StringWriter output, bool relevant)
    {
        var activity = overlay.GetField("activity", Members).GetValue(instance);
        Require(activity != null, "Escape must remain available during pause");
        var key = activity.GetType().GetMethod("KeyboardActivity", Members);
        var data = Marshal.AllocHGlobal(32);
        try
        {
            Marshal.Copy(new byte[32], 0, data, 32);
            Marshal.WriteInt32(data, 0, 0x1b); // VK_ESCAPE
            Marshal.WriteInt32(data, 8, 0x10); // LLKHF_INJECTED
            var args = new object[] { 0, new IntPtr(0x0100), data }; // WM_KEYDOWN
            Require((IntPtr)key.Invoke(activity, args) == IntPtr.Zero, "An injected Esc must pass through");
            Application.DoEvents();
            Require(output.ToString().Length == 0, "An injected Esc must not stop the task");
            Marshal.WriteInt32(data, 8, 0);
            Require(((IntPtr)key.Invoke(activity, args) != IntPtr.Zero) == relevant,
                "Physical Escape down must be consumed only for a relevant overlay");
            args[1] = new IntPtr(0x0101); // WM_KEYUP
            Require((IntPtr)key.Invoke(activity, args) == IntPtr.Zero, "Escape up must pass through");
        }
        finally { Marshal.FreeHGlobal(data); }
    }

    private static void Require(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr CreateDesktop(
        string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr attributes);
    [DllImport("user32.dll")] private static extern bool SetThreadDesktop(IntPtr desktop);
    [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
}
'@
[IsolatedOverlayTest]::Run([Budingx.ComputerOverlay])
