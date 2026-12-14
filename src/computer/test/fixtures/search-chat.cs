using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

// Owner drawn like a UIA-sparse chat application. Local state only. No network,
// real contacts, persistence of user input or access to external applications.
internal sealed class SearchChat : Form {
  readonly string folder;
  readonly string person = "\u6d4b\u8bd5";
  readonly Rectangle search = new Rectangle(38, 28, 287, 45);
  readonly Rectangle result = new Rectangle(36, 104, 285, 65);
  readonly Rectangle draft = new Rectangle(372, 361, 423, 77);
  readonly Rectangle submit = new Rectangle(656, 460, 138, 43);
  int field, queryCount, draftCount, submitted;
  string query = "", body = "";
  bool opened;

  SearchChat(string dir) {
    folder = dir;
    Text = "ChatFixture";
    StartPosition = FormStartPosition.CenterScreen;
    ClientSize = new Size(840, 536);
    FormBorderStyle = FormBorderStyle.FixedDialog;
    DoubleBuffered = true;
    TopMost = true;
    KeyPreview = true;
    Font = new Font("Microsoft YaHei", 17, GraphicsUnit.Pixel);
  }

  void Record(string value) {
    File.AppendAllText(Path.Combine(folder, "events.txt"), value + Environment.NewLine);
  }

  protected override void OnShown(EventArgs args) {
    base.OnShown(args);
    Activate();
    File.WriteAllText(Path.Combine(folder, "ready"), Handle.ToInt64().ToString());
  }

  protected override void OnPaint(PaintEventArgs e) {
    var g = e.Graphics;
    g.Clear(Color.White);
    g.FillRectangle(Brushes.WhiteSmoke, 0, 0, 350, Height);
    g.FillRectangle(Brushes.White, search);
    g.DrawRectangle(field == 1 ? Pens.Blue : Pens.Gray, search);
    g.DrawString(query == "" ? "Search contacts" : query, Font, query == "" ? Brushes.Gray : Brushes.Black, 54, 39);
    g.DrawString(opened ? person : "Team", Font, Brushes.Black, 385, 39);
    if (query == person) {
      g.DrawString("Contacts", Font, Brushes.Gray, 40, 77);
      g.FillRectangle(Brushes.AliceBlue, result);
      g.DrawString(person, Font, Brushes.Black, 68, 122);
    }
    if (opened) {
      g.DrawString("Conversation: " + person, Font, Brushes.Black, 380, 134);
      if (submitted > 0) g.DrawString("Recorded: OK42", Font, Brushes.Green, 380, 218);
      g.DrawRectangle(field == 2 ? Pens.Blue : Pens.Gray, draft);
      g.DrawString(body == "" ? "Message" : body, Font, body == "" ? Brushes.Gray : Brushes.Black, 384, 379);
      g.FillRectangle(Brushes.DarkGreen, submit);
      g.DrawString("Send", Font, Brushes.White, 697, 470);
    } else g.DrawString("Select a conversation", Font, Brushes.Gray, 464, 245);
  }

  protected override void OnMouseDown(MouseEventArgs e) {
    if (search.Contains(e.Location)) { field = 1; Record("focus-search"); }
    else if (query == person && result.Contains(e.Location)) { field = 0; opened = true; Record("opened"); }
    else if (opened && draft.Contains(e.Location)) { field = 2; Record("focus-draft"); }
    else if (opened && submit.Contains(e.Location)) { Save(); }
    else { field = 0; Record("miss"); }
    Invalidate();
  }

  void Save() {
    if (body == "OK42" && submitted++ == 0) { Record("saved"); body = ""; }
    else Record("invalid-save");
  }

  protected override void OnKeyDown(KeyEventArgs e) {
    if (e.Control && e.KeyCode == Keys.V && field != 0) {
      var text = Clipboard.GetText();
      if (field == 1 && text == person && queryCount++ == 0) { query = person; Record("searched"); }
      else if (field == 2 && text == "OK42" && draftCount++ == 0) { body = "OK42"; Record("drafted"); }
      else Record("invalid-paste");
      e.SuppressKeyPress = true;
    } else if (e.KeyCode == Keys.Enter) {
      if (field == 1 && query == person) { field = 0; opened = true; Record("opened"); }
      else if (opened && field == 2) Save();
      e.SuppressKeyPress = true;
    }
    Invalidate();
  }

  [STAThread]
  static void Main(string[] args) {
    Application.EnableVisualStyles();
    Application.Run(new SearchChat(args[0]));
  }
}
