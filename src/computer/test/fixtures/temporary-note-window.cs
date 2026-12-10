using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

internal sealed class TemporaryNoteWindow : Form
{
    private readonly string root;
    private readonly bool primary;
    private readonly bool requestForeground;
    private readonly bool startMinimized;
    private readonly TextBox note;
    private readonly Label status;
    private readonly Timer focusTimer;
    private bool clickedEditor;

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [StructLayout(LayoutKind.Sequential)]
    private struct LastInputInfo
    {
        public uint Size;
        public uint Time;
    }

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LastInputInfo info);

    private TemporaryNoteWindow(string root, string slot, string startMode)
    {
        this.root = root;
        primary = slot == "A";
        bool offscreen = startMode == "offscreen";
        requestForeground = primary && startMode == "foreground";
        bool coverEditorCenter = startMode == "minimized-covered";
        startMinimized = primary && (startMode == "minimized" || coverEditorCenter);
        Text = "SP013 Temporary Note " + slot;
        ClientSize = new Size(420, 170);
        var area = Screen.PrimaryScreen.WorkingArea;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(area.Left + (area.Width - Width) / 2,
            primary ? area.Top + 30 : area.Bottom - Height - 30);
        if (offscreen || !primary) Location = new Point(SystemInformation.VirtualScreen.Left - 2000, area.Top);
        ShowInTaskbar = primary && !offscreen;
        TopMost = primary && !offscreen;
        MaximizeBox = false;
        MinimizeBox = startMinimized;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        if (startMinimized) WindowState = FormWindowState.Minimized;

        note = new TextBox {
            AccessibleName = "Note text", Location = new Point(16, 30), Width = 388
        };
        note.MouseDown += (sender, e) => {
            if (e.Button == MouseButtons.Left && !Armed) clickedEditor = true;
        };
        note.TextChanged += (sender, e) => { if (Armed) Write("typed.txt", note.Text); };
        note.KeyUp += (sender, e) => {
            if (Armed) File.AppendAllText(Path.Combine(root, "key.txt"),
                e.KeyCode.ToString() + Environment.NewLine, new UTF8Encoding(false));
        };
        var record = new Label {
            AccessibleName = "Record note", Text = "Record note",
            AccessibleRole = AccessibleRole.StaticText, TextAlign = ContentAlignment.MiddleCenter,
            BorderStyle = BorderStyle.FixedSingle, Location = new Point(16, 112), Size = new Size(112, 32)
        };
        status = new Label {
            Text = "Waiting for note", AutoSize = true, Location = new Point(150, 120)
        };
        record.MouseClick += (sender, e) => {
            if (e.Button != MouseButtons.Left) return;
            if (!Armed) {
                note.Focus();
                return;
            }
            File.AppendAllText(Path.Combine(root, "records.txt"), note.Text + Environment.NewLine, new UTF8Encoding(false));
            status.Text = "Note recorded; test still running";
            if (GetForegroundWindow() == Handle) note.Focus();
        };
        Controls.AddRange(new Control[] { note, record, status });
        if (coverEditorCenter)
        {
            var cover = new Panel {
                AccessibleName = "Non-editable cover",
                Bounds = new Rectangle(note.Left + note.Width / 2 - 16, note.Top - 2, 32, note.Height + 4),
                BackColor = Color.CornflowerBlue
            };
            Controls.Add(cover);
            cover.BringToFront();
        }
        ActiveControl = note;
        if (primary)
        {
            focusTimer = new Timer { Interval = 100 };
            focusTimer.Tick += (sender, e) => CheckForeground();
        }
    }

    protected override bool ShowWithoutActivation { get { return !requestForeground; } }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        if (requestForeground)
        {
            Activate();
            if (GetForegroundWindow() == Handle) note.Focus();
        }
        if (focusTimer != null) focusTimer.Start();
        Write("ready.txt", Handle.ToInt64().ToString());
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        if (focusTimer != null) focusTimer.Dispose();
        base.OnFormClosed(e);
    }

    private void CheckForeground()
    {
        var focus = Path.Combine(root, "focused.txt");
        bool wasForeground = File.Exists(focus);
        var last = new LastInputInfo { Size = (uint)Marshal.SizeOf(typeof(LastInputInfo)) };
        bool quiet = GetLastInputInfo(ref last) && unchecked((uint)Environment.TickCount - last.Time) >= 2000;
        bool isForeground = (clickedEditor || requestForeground || startMinimized) &&
            GetForegroundWindow() == Handle && note.Focused && quiet;
        if (isForeground && !wasForeground) Write("focused.txt", Handle.ToInt64().ToString());
        if (!isForeground && wasForeground) File.Delete(focus);
    }

    private void Write(string file, string value)
    {
        File.WriteAllText(Path.Combine(root, file), value, new UTF8Encoding(false));
    }

    private bool Armed { get { return File.Exists(Path.Combine(root, "armed.txt")); } }

    [STAThread]
    private static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.Run(new TemporaryNoteWindow(args[0], args[1], args.Length == 3 ? args[2] : ""));
    }
}
