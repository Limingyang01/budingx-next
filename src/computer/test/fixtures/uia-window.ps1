param([Parameter(Mandatory = $true)][string] $Root)
$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public sealed class BudingxFixture : Form
{
    private readonly string root;
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool SetProp(IntPtr window, string name, IntPtr value);

    public BudingxFixture(string root)
    {
        this.root = root;
        Text = "SP013 T2 synthetic fixture";
        ClientSize = new Size(480, 280);
        BackColor = Color.CornflowerBlue;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(SystemInformation.VirtualScreen.Left - 2000, SystemInformation.VirtualScreen.Top);
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        if (!SetProp(Handle, "Budingx.SP013.T2.Fixture", new IntPtr(1)))
            throw new InvalidOperationException("Could not mark fixture");
        foreach (Screen screen in Screen.AllScreens)
            if (Bounds.IntersectsWith(screen.Bounds))
                throw new InvalidOperationException("Fixture is visible on a display");
        Console.WriteLine(Handle.ToInt64());
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == 0x003D && File.Exists(Path.Combine(root, "arm")))
        {
            File.Delete(Path.Combine(root, "arm"));
            File.WriteAllText(Path.Combine(root, "entered"), message.LParam.ToInt64().ToString());
            var until = DateTime.UtcNow.AddSeconds(20);
            while (!File.Exists(Path.Combine(root, "release")) && DateTime.UtcNow < until)
                Thread.Sleep(10);
            File.WriteAllText(Path.Combine(root, "returned"), "1");
        }
        base.WndProc(ref message);
    }
}
'@
[System.Windows.Forms.Application]::Run((New-Object BudingxFixture($Root)))
