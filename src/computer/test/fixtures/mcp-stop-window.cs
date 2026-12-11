using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// A separate normal-start scenario for stop testing, never evidence of minimized restore.
internal sealed class McpStopWindow : Form
{
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    private readonly string root;
    private readonly TextBox editor;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private readonly Timer lifetime = new Timer { Interval = 120000 };
    private int attempts;

    private McpStopWindow(string directory)
    {
        root = directory;
        Text = "SP013 Private MCP Stop Fixture";
        ClientSize = new Size(500, 180);
        StartPosition = FormStartPosition.CenterScreen;
        TopMost = true;
        editor = new TextBox { AccessibleName = "Empty stop fixture editor", Location = new Point(20, 40), Width = 450 };
        editor.TextChanged += (sender, e) => Receipt();
        var button = new Button { Text = "No test input expected", Location = new Point(20, 95), Width = 200 };
        button.Click += (sender, e) => { attempts++; Receipt(); };
        Controls.AddRange(new Control[] { editor, button });
        lifetime.Tick += (sender, e) => Close();
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        Activate();
        BeginInvoke(new MethodInvoker(delegate {
            using (var process = Process.GetCurrentProcess())
                File.WriteAllText(Path.Combine(root, "ready.json"), json.Serialize(new {
                    hwnd = Handle.ToInt64().ToString(), pid = process.Id,
                    processStartedAt = process.StartTime.ToUniversalTime().Ticks.ToString(),
                    path = process.MainModule.FileName, foreground = GetForegroundWindow() == Handle,
                    startup = "normal-self-activation"
                }), new UTF8Encoding(false));
            Receipt();
            lifetime.Start();
        }));
    }

    private void Receipt()
    {
        File.WriteAllText(Path.Combine(root, "receipt.json"), json.Serialize(new {
            text = editor.Text, attempts = attempts, foreground = GetForegroundWindow() == Handle
        }), new UTF8Encoding(false));
    }

    protected override void OnFormClosed(FormClosedEventArgs e) { lifetime.Dispose(); base.OnFormClosed(e); }
    [STAThread] private static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.Run(new McpStopWindow(args[0]));
    }
}
