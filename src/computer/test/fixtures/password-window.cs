using System;
using System.Drawing;
using System.Windows.Forms;

internal sealed class PasswordWindow : Form
{
    private PasswordWindow()
    {
        Text = "SP013 synthetic private fields";
        ClientSize = new Size(480, 280);
        BackColor = Color.CornflowerBlue;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(SystemInformation.VirtualScreen.Left - 2000, SystemInformation.VirtualScreen.Top);
        Controls.Add(new TextBox {
            Name = "TestNote", Text = "synthetic public value", AccessibleName = "Test note",
            Location = new Point(16, 24), Width = 240
        });
        Controls.Add(new TextBox {
            Name = "TestSecret", Text = "synthetic password marker", AccessibleName = "synthetic password marker",
            Location = new Point(16, 64), Width = 240, UseSystemPasswordChar = true
        });
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        foreach (var display in Screen.AllScreens)
            if (Bounds.IntersectsWith(display.Bounds)) throw new InvalidOperationException("The test window must remain offscreen");
        Console.WriteLine(Handle.ToInt64());
    }

    [STAThread]
    private static void Main()
    {
        Application.Run(new PasswordWindow());
    }
}
