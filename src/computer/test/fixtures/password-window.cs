using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed class PasswordWindow : Form
{
    private readonly bool startMinimized;

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hwnd);

    private PasswordWindow(bool startMinimized, bool deep)
    {
        this.startMinimized = startMinimized;
        Text = "SP013 synthetic private fields";
        ClientSize = new Size(480, 280);
        BackColor = Color.CornflowerBlue;
        ShowInTaskbar = startMinimized;
        StartPosition = FormStartPosition.Manual;
        if (startMinimized)
        {
            var area = Screen.PrimaryScreen.WorkingArea;
            Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2);
            WindowState = FormWindowState.Minimized;
        }
        else Location = new Point(SystemInformation.VirtualScreen.Left - 2000, SystemInformation.VirtualScreen.Top);
        Controls.Add(new TextBox {
            Name = "TestNote", Text = "synthetic public value", AccessibleName = "Test note",
            Location = new Point(16, 24), Width = 240
        });
        Control parent = this;
        if (deep)
        {
            for (int i = 0; i < 40; i++)
            {
                var panel = new Panel { Dock = DockStyle.Fill };
                parent.Controls.Add(panel);
                parent = panel;
            }
        }
        parent.Controls.Add(new TextBox {
            Name = "TestSecret", Text = "synthetic password marker", AccessibleName = "synthetic password marker",
            Location = new Point(16, 64), Width = 240, UseSystemPasswordChar = true
        });
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        if (startMinimized)
        {
            if (!IsIconic(Handle)) throw new InvalidOperationException("The test window must start minimized");
        }
        else
        {
            foreach (var display in Screen.AllScreens)
                if (Bounds.IntersectsWith(display.Bounds)) throw new InvalidOperationException("The test window must remain offscreen");
        }
        Console.WriteLine(Handle.ToInt64());
    }

    [STAThread]
    private static void Main(string[] args)
    {
        Application.Run(new PasswordWindow(Array.IndexOf(args, "--minimized") >= 0, Array.IndexOf(args, "--deep") >= 0));
    }
}
