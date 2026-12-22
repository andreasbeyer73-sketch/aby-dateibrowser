// AB-Dateibrowser – Programmfenster (Windows)
// Entwickler: Andreas Beyer
//
// Startet den Hintergrunddienst (ab-node.exe server.js) unsichtbar und zeigt die Oberfläche
// in einem eigenen Fenster (Microsoft Edge WebView2), ohne Browser.
// Aufruf:  AB-Dateibrowser.exe ["C:\Ordner"]
//
// Bauen: siehe BAUEN.bat (Windows, .NET Framework 4.x) – braucht Microsoft.Web.WebView2.Core.dll,
// Microsoft.Web.WebView2.WinForms.dll und WebView2Loader.dll (x64) im selben Ordner.

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("AB-Dateibrowser")]
[assembly: System.Reflection.AssemblyProduct("AB-Dateibrowser")]
[assembly: System.Reflection.AssemblyCompany("Andreas Beyer")]
[assembly: System.Reflection.AssemblyCopyright("© Andreas Beyer")]
[assembly: System.Reflection.AssemblyDescription("Dateien ansehen, umbenennen, einfärben und ordnen")]
[assembly: System.Reflection.AssemblyVersion("0.6.0.0")]
[assembly: System.Reflection.AssemblyFileVersion("0.6.0.0")]

namespace AbDateibrowser
{
    static class Programm
    {
        public static string AppOrdner = AppDomain.CurrentDomain.BaseDirectory;
        public static string Profil = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AB-Dateibrowser");
        public static string DatenOrdner = Path.Combine(Profil, "daten");
        public const string Titel = "AB-Dateibrowser";

        [STAThread]
        static void Main(string[] args)
        {
            if (args.Length > 0 && args[0] == "--beenden") { Beenden(); return; }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Directory.CreateDirectory(DatenOrdner);

            string start = args.Length > 0 ? args[0].Trim().Trim('"') : null;
            if (start != null && start.Length == 2 && start[1] == ':') start += "\\";   // "D:" -> "D:\"

            int port;
            // Nur ein Fenster startet den Dienst gleichzeitig
            using (var sperre = new Mutex(false, "AB-Dateibrowser-Dienst"))
            {
                try { sperre.WaitOne(20000); } catch (AbandonedMutexException) { }
                try { port = DienstSicherstellen(); }
                finally { try { sperre.ReleaseMutex(); } catch { } }
            }
            if (port <= 0) return;

            string url = "http://127.0.0.1:" + port + "/";
            if (!string.IsNullOrEmpty(start)) url += "?pfad=" + Uri.EscapeDataString(start);
            Application.Run(new Hauptfenster(url, port));
        }

        // Läuft der Dienst schon (port.txt)? Sonst starten und warten, bis er antwortet.
        static int DienstSicherstellen()
        {
            string portDatei = Path.Combine(DatenOrdner, "port.txt");
            int p = LesePort(portDatei);
            if (p > 0 && Antwortet(p)) return p;

            string node = NodePfad();
            string server = Path.Combine(AppOrdner, "server.js");
            if (!File.Exists(node) || !File.Exists(server))
            {
                MessageBox.Show("Programmdateien fehlen (node\\node.exe oder server.js).\nBitte den AB-Dateibrowser neu installieren.", Titel, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return -1;
            }
            try { File.Delete(portDatei); } catch { }
            var psi = new ProcessStartInfo(node, "\"" + server + "\" --kein-browser --auto-ende --port-suche")
            {
                WorkingDirectory = AppOrdner,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            psi.EnvironmentVariables["AB_PORT"] = "8091";
            psi.EnvironmentVariables["AB_DATEN"] = DatenOrdner;
            psi.EnvironmentVariables["AB_LOG"] = Path.Combine(DatenOrdner, "dienst.log");
            Process proz;
            try { proz = Process.Start(psi); }
            catch (Exception e)
            {
                MessageBox.Show("Der Hintergrunddienst konnte nicht gestartet werden:\n" + e.Message, Titel, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return -1;
            }
            var uhr = Stopwatch.StartNew();
            while (uhr.ElapsedMilliseconds < 20000)
            {
                Thread.Sleep(150);
                p = LesePort(portDatei);
                if (p > 0 && Antwortet(p)) return p;
                if (proz.HasExited) break;
            }
            MessageBox.Show("Der Hintergrunddienst antwortet nicht.\nDetails stehen in:\n" + Path.Combine(DatenOrdner, "dienst.log"), Titel, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return -1;
        }

        // Node.js liegt unverändert (mit der Signatur der OpenJS Foundation) in node\node.exe
        static string NodePfad()
        {
            string neu = Path.Combine(AppOrdner, "node", "node.exe");
            return File.Exists(neu) ? neu : Path.Combine(AppOrdner, "ab-node.exe");
        }

        // Für Setup und Deinstallation: nur die eigenen Prozesse dieses Installationsordners beenden
        static void Beenden()
        {
            string ordner = Path.GetFullPath(AppOrdner).TrimEnd('\\') + "\\";
            int ich = Process.GetCurrentProcess().Id;
            foreach (string name in new[] { "AB-Dateibrowser", "node", "ab-node" })
            {
                foreach (var pr in Process.GetProcessesByName(name))
                {
                    try
                    {
                        if (pr.Id == ich) continue;
                        string datei = pr.MainModule.FileName;
                        if (datei.StartsWith(ordner, StringComparison.OrdinalIgnoreCase)) { pr.Kill(); pr.WaitForExit(3000); }
                    }
                    catch { }
                    finally { pr.Dispose(); }
                }
            }
        }

        static int LesePort(string datei)
        {
            try { int p; return int.TryParse(File.ReadAllText(datei).Trim(), out p) ? p : 0; } catch { return 0; }
        }

        public static bool Antwortet(int port)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/ich");
                req.Timeout = 1500; req.Proxy = null;
                using (var res = (HttpWebResponse)req.GetResponse())
                using (var r = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                    return r.ReadToEnd().Contains("\"AB-Dateibrowser\"");
            }
            catch { return false; }
        }
    }

    class Hauptfenster : Form
    {
        readonly WebView2 web = new WebView2();
        readonly string startUrl, basis;
        readonly string lageDatei = Path.Combine(Programm.Profil, "fenster.txt");

        public Hauptfenster(string url, int port)
        {
            startUrl = url; basis = "http://127.0.0.1:" + port + "/";
            Text = Programm.Titel;
            try
            {
                string ico = Path.Combine(Programm.AppOrdner, "programm", "ab-dateibrowser.ico");
                Icon = File.Exists(ico) ? new Icon(ico) : Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch { }
            BackColor = Color.FromArgb(243, 244, 248);
            MinimumSize = new Size(760, 480);
            StartPosition = FormStartPosition.Manual;
            LageLaden();
            web.Dock = DockStyle.Fill;
            web.DefaultBackgroundColor = BackColor;
            Controls.Add(web);
            Load += async (s, e) => await Starten();
            FormClosing += (s, e) => LageSpeichern();
        }

        async Task Starten()
        {
            try
            {
                var umg = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Programm.Profil, "WebView2"));
                await web.EnsureCoreWebView2Async(umg);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                var a = MessageBox.Show("Für das Programmfenster fehlt die „Microsoft Edge WebView2 Runtime“ (bei Windows 10/11 normalerweise vorhanden).\n\n" +
                    "Ja: Download-Seite von Microsoft öffnen\nNein: AB-Dateibrowser stattdessen im Browser öffnen", Programm.Titel, MessageBoxButtons.YesNoCancel, MessageBoxIcon.Warning);
                if (a == DialogResult.Yes) Oeffne("https://developer.microsoft.com/microsoft-edge/webview2/");
                else if (a == DialogResult.No) Oeffne(startUrl);
                Close(); return;
            }
            catch (Exception ex)
            {
                MessageBox.Show("Das Programmfenster konnte nicht geöffnet werden:\n" + ex.Message, Programm.Titel, MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close(); return;
            }
            var cw = web.CoreWebView2;
            cw.Settings.IsStatusBarEnabled = false;
            cw.Settings.AreDevToolsEnabled = false;
            cw.Settings.AreBrowserAcceleratorKeysEnabled = false;   // F5, Strg+P usw. gehören der App
            cw.Settings.IsGeneralAutofillEnabled = false;
            cw.Settings.IsPasswordAutosaveEnabled = false;
            cw.DocumentTitleChanged += (s, e) => { var t = cw.DocumentTitle; Text = string.IsNullOrEmpty(t) || t.StartsWith("http") ? Programm.Titel : t; };
            // Fremde Adressen nicht im Programmfenster, sondern im Standardbrowser öffnen
            cw.NavigationStarting += (s, e) =>
            {
                if (!e.Uri.StartsWith(basis, StringComparison.OrdinalIgnoreCase) && !e.Uri.StartsWith("about:") && !e.Uri.StartsWith("data:"))
                { e.Cancel = true; Oeffne(e.Uri); }
            };
            cw.NewWindowRequested += (s, e) =>
            {
                e.Handled = true;
                if (e.Uri.StartsWith(basis, StringComparison.OrdinalIgnoreCase)) Process.Start(new ProcessStartInfo(Application.ExecutablePath) { UseShellExecute = false });
                else Oeffne(e.Uri);
            };
            cw.ProcessFailed += (s, e) =>
            {
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) return;
                try { cw.Reload(); } catch { }
            };
            cw.Navigate(startUrl);
        }

        static void Oeffne(string ziel)
        {
            try { Process.Start(new ProcessStartInfo(ziel) { UseShellExecute = true }); } catch { }
        }

        void LageLaden()
        {
            Rectangle r = Rectangle.Empty; bool max = true;
            try
            {
                var t = File.ReadAllText(lageDatei).Split(';');
                r = new Rectangle(int.Parse(t[0]), int.Parse(t[1]), int.Parse(t[2]), int.Parse(t[3])); max = t[4] == "1";
            }
            catch { }
            bool sichtbar = false;
            foreach (var bs in Screen.AllScreens) if (!r.IsEmpty && bs.WorkingArea.IntersectsWith(r)) sichtbar = true;
            if (!sichtbar)
            {
                var wa = Screen.PrimaryScreen.WorkingArea;
                int w = Math.Min(1500, wa.Width - 40), h = Math.Min(920, wa.Height - 40);
                r = new Rectangle(wa.Left + (wa.Width - w) / 2, wa.Top + (wa.Height - h) / 2, w, h);
            }
            Bounds = r;
            if (max) WindowState = FormWindowState.Maximized;
        }

        void LageSpeichern()
        {
            try
            {
                var r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
                File.WriteAllText(lageDatei, r.X + ";" + r.Y + ";" + r.Width + ";" + r.Height + ";" + (WindowState == FormWindowState.Maximized ? "1" : "0"));
            }
            catch { }
        }
    }
}
