using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

internal sealed class VisionCodeWindow : Form
{
    private readonly string directory;
    private readonly string code;

    private VisionCodeWindow(string directory, string code)
    {
        this.directory = directory;
        this.code = code;
        Text = "SP013 Vision Fixture";
        BackColor = Color.White;
        ClientSize = new Size(420, 155);
        StartPosition = FormStartPosition.Manual;
        Location = new Point(SystemInformation.VirtualScreen.Left - 2000, SystemInformation.VirtualScreen.Top);
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.FixedDialog;
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override void OnShown(EventArgs args)
    {
        base.OnShown(args);
        foreach (Screen screen in Screen.AllScreens)
            if (Bounds.IntersectsWith(screen.Bounds)) throw new InvalidOperationException("Fixture is visible");
        File.WriteAllText(Path.Combine(directory, "ready.txt"), Handle.ToInt64().ToString());
    }

    protected override void OnPaint(PaintEventArgs args)
    {
        base.OnPaint(args);
        using (var font = new Font("Segoe UI", 62, FontStyle.Bold, GraphicsUnit.Pixel))
            args.Graphics.DrawString(code, font, Brushes.Black, new PointF(55, 32));
    }

    [STAThread]
    private static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.Run(new VisionCodeWindow(args[0], args[1]));
    }
}
