// AB-Dateibrowser – Windows-Hilfsprogramm (Kommandozeile, ohne Fenster)
// Nutzt die erprobte Zeichen- und desktop.ini-Logik aus OrdnerFarbe.cs.
//   ab-helfer.exe farbe <#hex> <keins|glyph|emoji|text> <symbol-codes> <fett 0/1> <auto|weiss|dunkel|ton> <tooltip> -- <ordner> ...
//   ab-helfer.exe zuruecksetzen <ordner> ...
//   ab-helfer.exe papierkorb <pfad> ...      (alle Pfade in EINEM regulären Windows-Löschvorgang)
//   ab-helfer.exe erstellt <ISO-Datum> -- <pfad> ...
//   ab-helfer.exe einfaerben <ordner> ...    (Fenster „Ordner einfärben“, für den Rechtsklick im Windows-Explorer)
// Statt vieler Pfade auf der Kommandozeile geht auch --liste=<datei> (UTF-8, ein Pfad je Zeile).
// Ausgabe je Pfad eine Zeile: OK<TAB>pfad  oder  FEHLER<TAB>pfad<TAB>meldung   (UTF-8)
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace OrdnerFarbe
{
    static class AbHelfer
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct SHFILEOPSTRUCT
        {
            public IntPtr hwnd; public uint wFunc; public string pFrom; public string pTo; public ushort fFlags;
            public bool fAnyOperationsAborted; public IntPtr hNameMappings; public string lpszProgressTitle;
        }
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperation(ref SHFILEOPSTRUCT op);

        static void Zeile(string a, string p, string m)
        {
            Console.WriteLine(a + "\t" + p + (m == null ? "" : "\t" + m.Replace("\r", " ").Replace("\n", " ")));
        }
        static string Meldung(Exception e)
        {
            if (e is UnauthorizedAccessException) return "Keine Schreibrechte in diesem Ordner";
            if (e is DirectoryNotFoundException) return "Ordner nicht gefunden";
            return e.Message;
        }

        static string[] ListenAufloesen(string[] args)
        {
            var l = new List<string>();
            foreach (var a in args)
            {
                if (a.StartsWith("--liste=", StringComparison.Ordinal))
                {
                    foreach (var z in File.ReadAllLines(a.Substring(8), new UTF8Encoding(false)))
                        if (z.Trim().Length > 0) l.Add(z.TrimEnd('\r'));
                }
                else l.Add(a);
            }
            return l.ToArray();
        }

        [STAThread]
        static int Main(string[] args)
        {
            try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }
            if (args.Length == 0) { Console.Error.WriteLine("Aufruf: farbe | zuruecksetzen | papierkorb | erstellt | einfaerben"); return 2; }
            args = ListenAufloesen(args);
            string befehl = args[0].ToLowerInvariant();
            if (befehl == "einfaerben")
            {
                // Das bewährte Fenster aus OrdnerFarbe.cs (Programm.Main) mit den Ordnern starten
                var rest = new string[args.Length - 1]; Array.Copy(args, 1, rest, 0, rest.Length);
                var m = typeof(Programm).GetMethod("Main", System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public);
                return (int)m.Invoke(null, new object[] { rest });
            }
            int fehler = 0;
            if (befehl == "farbe")
            {
                int trenn = Array.IndexOf(args, "--");
                if (trenn < 7) { Console.Error.WriteLine("Zu wenige Angaben."); return 2; }
                var s = new Stil();
                Color c; if (!VorlagenSpeicher.AusHex(args[1], out c)) { Console.Error.WriteLine("Ungültige Farbe."); return 2; }
                s.Farbe = c;
                switch (args[2].ToLowerInvariant())
                {
                    case "glyph": s.Typ = SymbolTyp.Glyph; break;
                    case "emoji": s.Typ = SymbolTyp.Emoji; break;
                    case "text": s.Typ = SymbolTyp.Text; break;
                    default: s.Typ = SymbolTyp.Keins; break;
                }
                s.Symbol = VorlagenSpeicher.AusCodes(args[3]);
                if (s.Symbol.Length == 0) s.Typ = SymbolTyp.Keins;
                s.Fett = args[4] == "1";
                switch (args[5].ToLowerInvariant())
                {
                    case "weiss": s.SymbolFarbe = SymbolFarbeModus.Weiss; break;
                    case "dunkel": s.SymbolFarbe = SymbolFarbeModus.Dunkel; break;
                    case "ton": s.SymbolFarbe = SymbolFarbeModus.Ton; break;
                    default: s.SymbolFarbe = SymbolFarbeModus.Auto; break;
                }
                s.Tooltip = args[6];
                for (int i = trenn + 1; i < args.Length; i++)
                {
                    try { OrdnerDienst.Anwenden(args[i], s); Zeile("OK", args[i], null); }
                    catch (Exception e) { fehler++; Zeile("FEHLER", args[i], Meldung(e)); }
                }
                OrdnerDienst.ExplorerAktualisieren();
            }
            else if (befehl == "zuruecksetzen")
            {
                for (int i = 1; i < args.Length; i++)
                {
                    try { OrdnerDienst.Zuruecksetzen(args[i]); Zeile("OK", args[i], null); }
                    catch (Exception e) { fehler++; Zeile("FEHLER", args[i], Meldung(e)); }
                }
                OrdnerDienst.ExplorerAktualisieren();
            }
            else if (befehl == "papierkorb")
            {
                // Ein einziger Aufruf von SHFileOperation für alle Pfade, so wie der Windows-Explorer selbst löscht.
                // Windows zeigt dabei bei Bedarf seinen Fortschritt und warnt, wenn etwas zu groß für den Papierkorb ist.
                var da = new List<string>();
                for (int i = 1; i < args.Length; i++)
                {
                    string p = args[i];
                    if (File.Exists(p) || Directory.Exists(p)) da.Add(Path.GetFullPath(p));
                    else { fehler++; Zeile("FEHLER", p, "Nicht mehr vorhanden"); }
                }
                if (da.Count > 0)
                {
                    var op = new SHFILEOPSTRUCT();
                    op.wFunc = 0x0003;                                    // FO_DELETE
                    op.pFrom = string.Join("\0", da) + "\0\0";
                    op.fFlags = 0x0040 | 0x0010 | 0x4000;                 // ALLOWUNDO | NOCONFIRMATION | WANTNUKEWARNING
                    op.lpszProgressTitle = "AB-Dateibrowser: In den Papierkorb";
                    int r = SHFileOperation(ref op);
                    foreach (var p in da)
                    {
                        if (!File.Exists(p) && !Directory.Exists(p)) Zeile("OK", p, null);
                        else
                        {
                            fehler++;
                            Zeile("FEHLER", p, op.fAnyOperationsAborted ? "Abgebrochen" :
                                r == 0x78 || r == 5 ? "Zugriff verweigert (Rechte oder Schutzsoftware)" :
                                r == 0x20 ? "Wird gerade von einem anderen Programm benutzt" :
                                "Konnte nicht in den Papierkorb (Code " + r + "). Ist die Datei geöffnet?");
                        }
                    }
                }
            }
            else if (befehl == "erstellt")
            {
                // erstellt <ISO-Datum> -- pfad...   (Erstellungsdatum setzen; Node kann das nicht)
                int trenn = Array.IndexOf(args, "--");
                if (trenn < 2) { Console.Error.WriteLine("Zu wenige Angaben."); return 2; }
                DateTime zeit = DateTime.Parse(args[1], System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.RoundtripKind).ToLocalTime();
                for (int i = trenn + 1; i < args.Length; i++)
                {
                    try
                    {
                        if (Directory.Exists(args[i])) Directory.SetCreationTime(args[i], zeit);
                        else if (File.Exists(args[i]))
                        {
                            var attr = File.GetAttributes(args[i]); bool ro = (attr & FileAttributes.ReadOnly) != 0;
                            if (ro) File.SetAttributes(args[i], attr & ~FileAttributes.ReadOnly);
                            try { File.SetCreationTime(args[i], zeit); } finally { if (ro) File.SetAttributes(args[i], attr); }
                        }
                        else throw new FileNotFoundException("Nicht mehr vorhanden");
                        Zeile("OK", args[i], null);
                    }
                    catch (Exception e) { fehler++; Zeile("FEHLER", args[i], Meldung(e)); }
                }
            }
            else { Console.Error.WriteLine("Unbekannter Befehl."); return 2; }
            return fehler == 0 ? 0 : 1;
        }
    }
}
