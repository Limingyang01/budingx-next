using System;
using System.Drawing;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Independent synthetic app: the poor editor is genuinely owner-drawn and has no Edit/Document accessibility role.
internal sealed class McpCliWindow : Form
{
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    private readonly string root, expected, mode;
    private readonly bool normalStart;
    private readonly bool manualWait;
    private readonly TextBox rich;
    private readonly PaintedEditor poor;
    private readonly Label status;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private readonly Timer lifetime = new Timer { Interval = 180000 };
    private Rectangle lastNormalBounds;
    private int attempts, submitted;

    private McpCliWindow(string root, string mode, string expected, bool normalStart, bool manualWait)
    {
        this.root = root; this.mode = mode; this.expected = expected;
        this.normalStart = normalStart;
        this.manualWait = manualWait;
        if (manualWait) lifetime.Interval = 1260000;
        else if (normalStart) lifetime.Interval = 600000;
        Text = "SP013 MCP Synthetic " + mode;
        ClientSize = new Size(680, 310);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        WindowState = normalStart ? FormWindowState.Normal : FormWindowState.Minimized;
        var instruction = new Label { Text = "Type the requested test text, then click Submit test once.",
            AutoSize = true, Location = new Point(25, 25) };
        var editorLabel = new Label { Text = "Test editor", AutoSize = true, Location = new Point(25, 63) };
        if (mode == "rich")
        {
            rich = new TextBox { AccessibleName = "Test editor", Location = new Point(25, 90),
                Size = new Size(620, 70), Multiline = true, Font = new Font("Segoe UI", 14) };
            rich.TextChanged += (s, e) => SaveState();
            Controls.Add(rich);
        }
        else
        {
            poor = new PaintedEditor { AccessibleName = "Painted test surface", AccessibleRole = AccessibleRole.Pane,
                Location = new Point(25, 90), Size = new Size(620, 70), TabStop = true };
            poor.Changed += (s, e) => SaveState();
            Controls.Add(poor);
        }
        var submit = new Button { Text = "Submit test", AccessibleName = "Submit test",
            Location = new Point(25, 190), Size = new Size(170, 45) };
        status = new Label { Text = "Waiting for exact test text", AutoSize = true, Location = new Point(215, 207) };
        submit.Click += (s, e) => {
            attempts++;
            if (GetForegroundWindow() == Handle && Value == expected)
            {
                submitted++;
                status.Text = "Recorded " + submitted + " time(s)";
            }
            else status.Text = "Rejected: text or focus differs";
            SaveState();
        };
        Controls.AddRange(new Control[] { instruction, editorLabel, submit, status });
        lifetime.Tick += (s, e) => Close();
    }
    private string Value { get { return rich != null ? rich.Text : poor.Value; } }
    protected override bool ShowWithoutActivation { get { return !normalStart || manualWait; } }
    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        if (!normalStart) WindowState = FormWindowState.Minimized;
        else if (!manualWait) Activate();
        File.WriteAllText(Path.Combine(root, "ready.json"), json.Serialize(new {
            hwnd = Handle.ToInt64().ToString(), pid = Process.GetCurrentProcess().Id,
            mode = mode, title = Text, minimized = WindowState == FormWindowState.Minimized,
            processStartedAt = Process.GetCurrentProcess().StartTime.ToUniversalTime().Ticks.ToString(),
            path = Process.GetCurrentProcess().MainModule.FileName
        }), new UTF8Encoding(false));
        SaveState(); lifetime.Start();
    }
    protected override void OnActivated(EventArgs e)
    {
        base.OnActivated(e);
        if (WindowState != FormWindowState.Minimized) TopMost = true;
        SaveState();
    }
    protected override void OnDeactivate(EventArgs e) { base.OnDeactivate(e); SaveState(); }
    protected override void OnResize(EventArgs e) { base.OnResize(e); SaveState(); }
    protected override void OnLocationChanged(EventArgs e) { base.OnLocationChanged(e); SaveState(); }
    private void SaveState()
    {
        if (rich == null && poor == null) return;
        if (IsHandleCreated && WindowState == FormWindowState.Normal) lastNormalBounds = Bounds;
        File.WriteAllText(Path.Combine(root, "receipt.json"), json.Serialize(new {
            mode = mode, text = Value, expected = expected, attempts = attempts, submitted = submitted,
            foreground = IsHandleCreated && GetForegroundWindow() == Handle, windowState = WindowState.ToString(),
            bounds = new { left = Bounds.Left, top = Bounds.Top, width = Bounds.Width, height = Bounds.Height },
            lastNormalBounds = new { left = lastNormalBounds.Left, top = lastNormalBounds.Top,
                width = lastNormalBounds.Width, height = lastNormalBounds.Height }
        }), new UTF8Encoding(false));
    }
    protected override void OnFormClosed(FormClosedEventArgs e) { lifetime.Dispose(); base.OnFormClosed(e); }
    [STAThread] private static void Main(string[] args)
    {
        if ((args.Length != 3 && args.Length != 4) || (args[1] != "rich" && args[1] != "poor")) return;
        Application.EnableVisualStyles();
        Application.Run(new McpCliWindow(args[0], args[1], args[2], args.Length == 4 &&
            (args[3] == "normal" || args[3] == "wait"), args.Length == 4 && args[3] == "wait"));
    }

    private sealed class PaintedEditor : Control
    {
        internal string Value = "";
        internal event EventHandler Changed;
        internal PaintedEditor()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.Selectable, true);
            BackColor = Color.White; Font = new Font("Segoe UI", 14);
        }
        protected override void OnMouseDown(MouseEventArgs e) { Focus(); base.OnMouseDown(e); Invalidate(); }
        protected override bool IsInputKey(Keys keyData) { return true; }
        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.Control && e.KeyCode == Keys.A) { selected = true; e.SuppressKeyPress = true; }
            else if (e.Control && e.KeyCode == Keys.V)
            {
                if (Clipboard.ContainsText()) Insert(Clipboard.GetText());
                e.SuppressKeyPress = true;
            }
            else if (e.KeyCode == Keys.Back)
            {
                Value = selected ? "" : Value.Length == 0 ? "" : Value.Substring(0, Value.Length - 1);
                selected = false; Notify(); e.SuppressKeyPress = true;
            }
            base.OnKeyDown(e);
        }
        private bool selected;
        protected override void OnKeyPress(KeyPressEventArgs e)
        {
            if (!Char.IsControl(e.KeyChar)) { Insert(e.KeyChar.ToString()); e.Handled = true; }
            base.OnKeyPress(e);
        }
        private void Insert(string text)
        {
            Value = ((selected ? "" : Value) + text).Replace("\r", "").Replace("\n", "");
            if (Value.Length > 2000) Value = Value.Substring(0, 2000);
            selected = false; Notify();
        }
        private void Notify() { Invalidate(); if (Changed != null) Changed(this, EventArgs.Empty); }
        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.Clear(Color.White);
            using (var pen = new Pen(Focused ? Color.MediumPurple : Color.Gray, 2))
                e.Graphics.DrawRectangle(pen, 1, 1, Width - 3, Height - 3);
            e.Graphics.DrawString(Value, Font, Brushes.Black, new RectangleF(8, 12, Width - 16, Height - 20));
        }
    }
}
