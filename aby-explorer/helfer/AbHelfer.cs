// AB-Dateibrowser – Windows-Hilfsprogramm (Kommandozeile, ohne Fenster)
// Nutzt die erprobte Zeichen- und desktop.ini-Logik aus OrdnerFarbe.cs.
//   ab-helfer.exe farbe <#hex> <keins|glyph|emoji|text> <symbol-codes> <fett 0/1> <auto|weiss|dunkel|ton> <tooltip> -- <ordner> ...
//   ab-helfer.exe zuruecksetzen <ordner> ...
//   ab-helfer.exe papierkorb <pfad> ...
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

        [STAThread]
        static int Main(string[] args)
        {
            try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }
            if (args.Length == 0) { Console.Error.WriteLine("Aufruf: farbe | zuruecksetzen | papierkorb | erstellt"); return 2; }
            string befehl = args[0].ToLowerInvariant();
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
                for (int i = 1; i < args.Length; i++)
                {
                    string p = args[i];
                    try
                    {
                        if (!File.Exists(p) && !Directory.Exists(p)) throw new FileNotFoundException("Nicht mehr vorhanden");
                        var op = new SHFILEOPSTRUCT();
                        op.wFunc = 0x0003;                       // FO_DELETE
                        op.pFrom = Path.GetFullPath(p) + "\0\0";
                        op.fFlags = 0x0040 | 0x0010 | 0x0004 | 0x0400; // ALLOWUNDO | NOCONFIRMATION | SILENT | NOERRORUI
                        int r = SHFileOperation(ref op);
                        if (r != 0 || op.fAnyOperationsAborted) throw new IOException("Konnte nicht in den Papierkorb (Code " + r + "). Ist die Datei geöffnet?");
                        if (File.Exists(p) || Directory.Exists(p)) throw new IOException("Konnte nicht in den Papierkorb (Laufwerk ohne Papierkorb?)");
                        Zeile("OK", p, null);
                    }
                    catch (Exception e) { fehler++; Zeile("FEHLER", p, Meldung(e)); }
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
