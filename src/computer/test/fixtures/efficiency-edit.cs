using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

class EditFixture : Form {
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder name, int length, out int needed);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr CreateWindowEx(int ex, string cls, string text, int style, int left, int top,
        int width, int height, IntPtr parent, IntPtr id, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetFocus();
    [DllImport("user32.dll")] static extern IntPtr GetActiveWindow();
    [DllImport("user32.dll")] static extern IntPtr SetActiveWindow(IntPtr handle);
    [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr handle);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr handle, int mode);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr handle, int message, IntPtr param, IntPtr data);
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool SetWindowText(IntPtr handle, string text);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr handle, StringBuilder text, int count);
    readonly IntPtr[] fields = new IntPtr[Environment.GetEnvironmentVariable("BUDINGX_EDIT_SCENARIO") == "engine" ? 5 : 1];
    int activations, changes, focus, ticks;
    bool rewrite;
    protected override bool ShowWithoutActivation { get { return true; } }

    protected override void WndProc(ref Message message) {
        if (message.Msg == 6 && (message.WParam.ToInt64() & 65535) != 0) activations++;
        if (message.Msg == 273) {
            long code = message.WParam.ToInt64() >> 16;
            if (code == 256) focus++;
            if (code == 768) {
                changes++;
                if (rewrite) {
                    rewrite = false;
                    SetWindowText(fields[0], "normalized");
                }
            }
        }
        base.WndProc(ref message);
    }

    void Run() {
        Text = "Isolated edit";
        ClientSize = new Size(400, 300);
        var styles = new int[] { 0, 0x20, 0x800, 4, 0x08000000 };
        for (int index = 0; index < fields.Length; index++) {
            fields[index] = CreateWindowEx(0, "Edit", "before", 0x50000080 | styles[index], 10, 10 + index * 48,
                300, 40, Handle, new IntPtr(100 + index), IntPtr.Zero, IntPtr.Zero);
            if (fields[index] == IntPtr.Zero) throw new Exception("edit creation failed");
        }
        var plain = new TextBox { Left = 10, Top = 250, Width = 300 };
        Controls.Add(plain);
        long started = System.Diagnostics.Process.GetCurrentProcess().StartTime.ToUniversalTime().Ticks;
        var guard = new Form { Text = "Isolated input" };
        var typing = new TextBox();
        guard.Controls.Add(typing);
        var timer = new System.Windows.Forms.Timer { Interval = 40 };
        timer.Tick += delegate { typing.AppendText("x"); ticks++; };
        guard.Shown += delegate {
            Show();
            ShowWindow(guard.Handle, 4);
            SetActiveWindow(guard.Handle);
            SetFocus(typing.Handle);
            timer.Start();
            var reader = new Thread(() => {
                string command;
                while ((command = Console.ReadLine()) != null) {
                    guard.Invoke(new Action(() => {
                        if (command == "change") SetWindowText(fields[0], "Before");
                        if (command == "rewrite") rewrite = true;
                        if (command == "move") Left += 15;
                        if (command == "protect" || command == "unprotect")
                            SendMessage(fields[0], 0x00cc, new IntPtr(command == "protect" ? 42 : 0), IntPtr.Zero);
                        if (command == "readonly" || command == "writable")
                            SendMessage(fields[0], 0x00cf, new IntPtr(command == "readonly" ? 1 : 0), IntPtr.Zero);
                        if (command == "focus") {
                            SetActiveWindow(Handle);
                            SetFocus(fields[0]);
                        }
                        var value = new StringBuilder(128);
                        GetWindowText(fields[0], value, value.Capacity);
                        var foreground = GetForegroundWindow();
                        Point point;
                        string cursor = GetCursorPos(out point) ? point.X + "," + point.Y : "unavailable";
                        Console.WriteLine(String.Join("|", Handle, guard.Handle, String.Join(",", fields),
                            foreground == guard.Handle ? "guard" : foreground == Handle ? "target" : foreground == IntPtr.Zero ? "none" : "other",
                            GetActiveWindow() == guard.Handle, GetFocus() == typing.Handle, activations, focus,
                            GetClipboardSequenceNumber(), cursor, changes, ticks, value.ToString(), plain.Handle, plain.Text,
                            started, Left, Top, Width, Height, fields.Length));
                    }));
                }
                guard.BeginInvoke(new Action(guard.Close));
            });
            reader.IsBackground = true;
            reader.Start();
        };
        Application.Run(guard);
    }

    [STAThread]
    static void Main() {
        string expected = Environment.GetEnvironmentVariable("BUDINGX_EDIT_DESKTOP");
        var name = new StringBuilder(128);
        int needed;
        if (expected == null || !expected.StartsWith("Wincu-") ||
            !GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, name, 256, out needed) ||
            name.ToString() != expected) throw new Exception("not on the isolated desktop");
        Console.OutputEncoding = new UTF8Encoding(false);
        new EditFixture().Run();
    }
}
