using System;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class ModelFormWindow : Form
{
    private readonly string root;
    private readonly Uri receiver;
    private readonly string capability;
    private readonly TextBox recordName;
    private readonly TextBox itemCount;
    private readonly TextBox deliveryNote;
    private readonly Button save;
    private readonly Label status;
    private readonly Timer poll = new Timer { Interval = 100 };
    private bool clicked;
    private bool revision;
    private string lastFocus;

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

    private ModelFormWindow(string directory, Uri receiver, string capability)
    {
        root = directory;
        this.receiver = receiver;
        this.capability = capability;
        Text = "SP013 Synthetic Form";
        ClientSize = new Size(440, 230);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        TopMost = true;

        recordName = AddField("Record name", 16);
        itemCount = AddField("Item count", 57);
        deliveryNote = AddField("Delivery note", 98);
        recordName.MouseDown += (sender, e) => { if (e.Button == MouseButtons.Left) clicked = true; };
        save = new Button {
            Name = "commit", AccessibleName = "Submit entry", Text = "Submit entry",
            Location = new Point(16, 148), Size = new Size(130, 30)
        };
        status = new Label {
            Name = "status", Text = "Waiting for the operator", Location = new Point(16, 190), AutoSize = true
        };
        save.Click += (sender, e) => Submit();
        Controls.AddRange(new Control[] { save, status });
        poll.Tick += (sender, e) => CheckReadiness();
    }

    private TextBox AddField(string caption, int y)
    {
        var label = new Label { Text = caption, Location = new Point(16, y + 4), AutoSize = true };
        var field = new TextBox {
            Name = caption.Replace(" ", ""), AccessibleName = caption, Location = new Point(158, y), Width = 254,
            MaxLength = 48, ShortcutsEnabled = false
        };
        Controls.AddRange(new Control[] { label, field });
        return field;
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        Write("ready.txt", Handle.ToInt64().ToString());
        poll.Start();
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        poll.Dispose();
        base.OnFormClosed(e);
    }

    private void CheckReadiness()
    {
        string field = recordName.Focused ? "Record name" :
            itemCount.Focused ? "Item count" : deliveryNote.Focused ? "Delivery note" : "";
        if (field != lastFocus)
        {
            lastFocus = field;
            Write("active-field.txt", field);
        }
        if (!revision && File.Exists(Path.Combine(root, "revision.txt")))
        {
            revision = true;
            recordName.Text = "Moss Ledger";
            itemCount.Text = "27";
            deliveryNote.Text = "Morning slot";
            save.Text = save.AccessibleName = "Save revision";
            status.Text = "Loaded synthetic record for revision";
            Write("revision-ready.txt", Handle.ToInt64().ToString());
        }
        var last = new LastInputInfo { Size = (uint)Marshal.SizeOf(typeof(LastInputInfo)) };
        if (clicked && GetForegroundWindow() == Handle && recordName.Focused &&
            GetLastInputInfo(ref last) && unchecked((uint)Environment.TickCount - last.Time) >= 2000 &&
            !File.Exists(Path.Combine(root, "focused.txt")))
        {
            status.Text = "Ready for the synthetic entry";
            Write("focused.txt", Handle.ToInt64().ToString());
        }
    }

    private void Submit()
    {
        if (!File.Exists(Path.Combine(root, "focused.txt")) || GetForegroundWindow() != Handle) return;
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(new Uri(receiver, revision ? "revision" : "entry"));
            request.Proxy = null;
            request.AllowAutoRedirect = false;
            request.Timeout = request.ReadWriteTimeout = 3000;
            request.Method = "POST";
            request.Headers.Add("X-Fixture-Capability", capability);
            request.ContentType = "application/json";
            byte[] body = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(new[] {
                recordName.Text, itemCount.Text, deliveryNote.Text
            }));
            request.ContentLength = body.Length;
            using (var stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
            using (var response = (HttpWebResponse)request.GetResponse())
                status.Text = response.StatusCode == HttpStatusCode.NoContent ? "Record saved" : "Save failed";
        }
        catch (WebException) { status.Text = "Record rejected"; }
    }

    private void Write(string file, string value)
    {
        File.WriteAllText(Path.Combine(root, file), value, new UTF8Encoding(false));
    }

    [STAThread]
    private static void Main(string[] args)
    {
        var receiver = new Uri(args[1]);
        if (receiver.Scheme != "http" || receiver.Host != "127.0.0.1") return;
        Application.EnableVisualStyles();
        Application.Run(new ModelFormWindow(args[0], receiver, args[2]));
    }
}
