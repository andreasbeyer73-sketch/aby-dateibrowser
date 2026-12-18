// OrdnerFarbe – Ordner in Windows 10/11 einfärben und mit Symbol versehen
// Version 1.0 · für Andreas Beyer
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("Ordner einfärben")]
[assembly: System.Reflection.AssemblyDescription("Ordner einfärben und mit Symbolen versehen")]
[assembly: System.Reflection.AssemblyProduct("OrdnerFarbe")]
[assembly: System.Reflection.AssemblyCompany("Andreas Beyer")]
[assembly: System.Reflection.AssemblyCopyright("Andreas Beyer 2026")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]
[assembly: System.Reflection.AssemblyFileVersion("1.0.0.0")]

namespace OrdnerFarbe
{
    enum SymbolTyp { Keins, Glyph, Emoji, Text }
    enum SymbolFarbeModus { Auto, Weiss, Dunkel, Ton }

    class Stil
    {
        public Color Farbe = Color.FromArgb(0x1E, 0x88, 0xE5);
        public SymbolTyp Typ = SymbolTyp.Glyph;
        public string Symbol = "\uE8A5";
        public SymbolFarbeModus SymbolFarbe = SymbolFarbeModus.Auto;
        public bool Fett = true;
        public string Tooltip = "";
        public Stil Kopie() { return (Stil)MemberwiseClone(); }
    }

    class Vorlage { public string Name; public Stil Stil; }

    class SymbolEintrag
    {
        public string Text, Font, Label;
        public SymbolEintrag(string t, string f, string l) { Text = t; Font = f; Label = l; }
    }

    // ------------------------------------------------------------------ Windows-Schnittstellen
    static class Native
    {
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern void SHChangeNotify(int e, uint f, string a, IntPtr b);
        [DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, IntPtr a, IntPtr b);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
        [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, ref COPYDATASTRUCT l);
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] public static extern bool ChangeWindowMessageFilterEx(IntPtr h, uint msg, uint action, IntPtr p);
        [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] public static extern uint GetFontUnicodeRanges(IntPtr hdc, IntPtr lpgs);
        [StructLayout(LayoutKind.Sequential)]
        public struct COPYDATASTRUCT { public IntPtr dwData; public int cbData; public IntPtr lpData; }
        public const int WM_COPYDATA = 0x004A;
        public static readonly IntPtr KENNUNG = (IntPtr)0x4F46;
    }

    // ------------------------------------------------------------------ Zeichnen der Ordnersymbole
    static class Renderer
    {
        public static string IconFont = "Segoe MDL2 Assets", EmojiFont = "Segoe UI Emoji", TextFont = "Segoe UI";
        static readonly Dictionary<string, Bitmap> maskCache = new Dictionary<string, Bitmap>();
        public static readonly int[] IcoGroessen = { 256, 128, 64, 48, 40, 32, 24, 20, 16 };

        static Renderer()
        {
            try
            {
                var inst = new HashSet<string>(new InstalledFontCollection().Families.Select(f => f.Name), StringComparer.OrdinalIgnoreCase);
                foreach (var n in new[] { "Segoe Fluent Icons", "Segoe MDL2 Assets", "Segoe UI Symbol" })
                    if (inst.Contains(n)) { IconFont = n; break; }
                if (!inst.Contains(EmojiFont)) EmojiFont = "Segoe UI Symbol";
            }
            catch { }
        }

        public static Color Mix(Color a, Color b, double t)
        {
            return Color.FromArgb(255,
                (int)Math.Round(a.R + (b.R - a.R) * t),
                (int)Math.Round(a.G + (b.G - a.G) * t),
                (int)Math.Round(a.B + (b.B - a.B) * t));
        }

        public static double Hell(Color c) { return (0.299 * c.R + 0.587 * c.G + 0.114 * c.B) / 255.0; }

        public static Color SymFarbe(Stil s)
        {
            Color dunkel = Color.FromArgb(235, 33, 33, 33);
            switch (s.SymbolFarbe)
            {
                case SymbolFarbeModus.Weiss: return Color.White;
                case SymbolFarbeModus.Dunkel: return dunkel;
                case SymbolFarbeModus.Ton: return Mix(s.Farbe, Color.Black, 0.55);
                default: return Hell(s.Farbe) > 0.66 ? dunkel : Color.White;
            }
        }

        static GraphicsPath Rund(float x, float y, float w, float h, float r)
        {
            var p = new GraphicsPath(); float d = 2 * r;
            p.AddArc(x, y, d, d, 180, 90);
            p.AddArc(x + w - d, y, d, d, 270, 90);
            p.AddArc(x + w - d, y + h - d, d, d, 0, 90);
            p.AddArc(x, y + h - d, d, d, 90, 90);
            p.CloseFigure(); return p;
        }

        public static string FontFuer(SymbolTyp t)
        {
            switch (t) { case SymbolTyp.Glyph: return IconFont; case SymbolTyp.Emoji: return EmojiFont; default: return TextFont; }
        }

        public static Bitmap Ordner(Stil s, int size)
        {
            var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.CompositingQuality = CompositingQuality.HighQuality;
                float k = size / 256f;
                g.ScaleTransform(k, k);
                Color c = s.Farbe;
                using (var b = new SolidBrush(Mix(c, Color.Black, 0.28)))
                using (var p1 = Rund(16, 50, 224, 164, 14))
                using (var p2 = Rund(16, 34, 96, 40, 12)) { g.FillPath(b, p1); g.FillPath(b, p2); }
                using (var front = Rund(16, 76, 224, 138, 14))
                using (var lg = new LinearGradientBrush(new RectangleF(16, 75, 224, 140), Mix(c, Color.White, 0.18), c, 90f))
                    g.FillPath(lg, front);
                if (size >= 32)
                    using (var pen = new Pen(Color.FromArgb(150, Mix(c, Color.White, 0.55)), 3f))
                        g.DrawLine(pen, 30, 78.5f, 226, 78.5f);
                g.ResetTransform();

                if (s.Typ != SymbolTyp.Keins && !string.IsNullOrWhiteSpace(s.Symbol) && size >= 24)
                {
                    float bw = 100, bh = 96;
                    if (s.Typ == SymbolTyp.Text) { bw = 184; bh = 82; }
                    var mask = Maske(s.Symbol.Trim(), FontFuer(s.Typ), s.Typ == SymbolTyp.Text && s.Fett);
                    if (mask != null)
                    {
                        Color sf = SymFarbe(s);
                        float sc = Math.Min(bw * k / mask.Width, bh * k / mask.Height);
                        float w = mask.Width * sc, h = mask.Height * sc;
                        var dest = new RectangleF(128 * k - w / 2, 145 * k - h / 2, w, h);
                        if (size >= 48 && Hell(sf) > 0.6)
                        {
                            var sd = dest; sd.Offset(0, Math.Max(1f, size / 110f));
                            Zeichne(g, mask, sd, Color.FromArgb(70, 0, 0, 0));
                        }
                        Zeichne(g, mask, dest, sf);
                    }
                }
            }
            return bmp;
        }

        static void Zeichne(Graphics g, Bitmap mask, RectangleF d, Color col)
        {
            var cm = new ColorMatrix(new float[][] {
                new float[] { 0, 0, 0, 0, 0 },
                new float[] { 0, 0, 0, 0, 0 },
                new float[] { 0, 0, 0, 0, 0 },
                new float[] { 0, 0, 0, col.A / 255f, 0 },
                new float[] { col.R / 255f, col.G / 255f, col.B / 255f, 0, 1 } });
            using (var ia = new ImageAttributes())
            {
                ia.SetColorMatrix(cm);
                ia.SetWrapMode(WrapMode.TileFlipXY);
                g.DrawImage(mask, new[] { new PointF(d.Left, d.Top), new PointF(d.Right, d.Top), new PointF(d.Left, d.Bottom) },
                    new RectangleF(0, 0, mask.Width, mask.Height), GraphicsUnit.Pixel, ia);
            }
        }

        public static Bitmap Maske(string text, string font, bool fett)
        {
            string key = font + "|" + fett + "|" + text;
            Bitmap m;
            if (maskCache.TryGetValue(key, out m)) return m;
            try { m = ErzeugeMaske(text, font, fett); } catch { m = null; }
            maskCache[key] = m;
            return m;
        }

        // Text/Symbol mit der Windows-Schriftdarstellung groß zeichnen, daraus eine Alpha-Maske machen
        static Bitmap ErzeugeMaske(string text, string fontName, bool fett)
        {
            Bitmap m = null;
            try { m = ErzeugeMaske(text, fontName, fett, true); } catch { }
            if (m == null) m = ErzeugeMaske(text, fontName, fett, false);
            return m;
        }

        static Bitmap ErzeugeMaske(string text, string fontName, bool fett, bool gdi)
        {
            const int em = 240;
            using (var f = new Font(fontName, em, fett ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
            {
                var flags = TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
                Size sz = TextRenderer.MeasureText(text, f, Size.Empty, flags);
                int w = Math.Max(32, sz.Width + em), h = Math.Max(32, sz.Height + em);
                using (var big = new Bitmap(w, h, PixelFormat.Format32bppArgb))
                {
                    using (var g = Graphics.FromImage(big))
                    {
                        g.Clear(Color.Black);
                        if (gdi) TextRenderer.DrawText(g, text, f, new Point(em / 2, em / 2), Color.White, Color.Black, flags);
                        else
                        {
                            g.TextRenderingHint = TextRenderingHint.AntiAlias;
                            g.DrawString(text, f, Brushes.White, em / 2, em / 2, StringFormat.GenericTypographic);
                        }
                    }
                    var rect = new Rectangle(0, 0, w, h);
                    var data = big.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                    int stride = data.Stride;
                    byte[] px = new byte[stride * h];
                    Marshal.Copy(data.Scan0, px, 0, px.Length);
                    big.UnlockBits(data);
                    int minX = w, minY = h, maxX = -1, maxY = -1;
                    for (int y = 0; y < h; y++)
                        for (int x = 0; x < w; x++)
                        {
                            int i = y * stride + x * 4;
                            int a = Math.Max(px[i], Math.Max(px[i + 1], px[i + 2]));
                            if (a > 10) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
                        }
                    if (maxX < 0) return null;
                    int cw = maxX - minX + 1, ch = maxY - minY + 1;
                    int mw = cw + 4, mh = ch + 4;
                    var m = new Bitmap(mw, mh, PixelFormat.Format32bppArgb);
                    var md = m.LockBits(new Rectangle(0, 0, mw, mh), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                    byte[] o = new byte[md.Stride * mh];
                    for (int y = 0; y < ch; y++)
                        for (int x = 0; x < cw; x++)
                        {
                            int i = (y + minY) * stride + (x + minX) * 4;
                            int a = Math.Max(px[i], Math.Max(px[i + 1], px[i + 2]));
                            int j = (y + 2) * md.Stride + (x + 2) * 4;
                            o[j] = 255; o[j + 1] = 255; o[j + 2] = 255; o[j + 3] = (byte)a;
                        }
                    Marshal.Copy(o, 0, md.Scan0, o.Length);
                    m.UnlockBits(md);
                    return m;
                }
            }
        }

        public static void SpeichereIco(Stil s, string pfad)
        {
            var pngs = new List<byte[]>();
            foreach (int sz in IcoGroessen)
                using (var b = Ordner(s, sz))
                using (var ms = new MemoryStream()) { b.Save(ms, ImageFormat.Png); pngs.Add(ms.ToArray()); }
            using (var fs = new FileStream(pfad, FileMode.Create, FileAccess.Write))
            using (var bw = new BinaryWriter(fs))
            {
                bw.Write((ushort)0); bw.Write((ushort)1); bw.Write((ushort)pngs.Count);
                int off = 6 + 16 * pngs.Count;
                for (int i = 0; i < pngs.Count; i++)
                {
                    int sz = IcoGroessen[i];
                    bw.Write((byte)(sz >= 256 ? 0 : sz)); bw.Write((byte)(sz >= 256 ? 0 : sz));
                    bw.Write((byte)0); bw.Write((byte)0);
                    bw.Write((ushort)1); bw.Write((ushort)32);
                    bw.Write((uint)pngs[i].Length); bw.Write((uint)off);
                    off += pngs[i].Length;
                }
                foreach (var p in pngs) bw.Write(p);
            }
        }

        // Alle Zeichen, die eine Schrift im Bereich E700–F8FF enthält
        public static List<int> FontZeichen(string fontName)
        {
            var res = new List<int>();
            try
            {
                using (var f = new Font(fontName, 12))
                using (var bmp = new Bitmap(1, 1))
                using (var g = Graphics.FromImage(bmp))
                {
                    IntPtr hdc = g.GetHdc(); IntPtr hf = f.ToHfont(); IntPtr old = Native.SelectObject(hdc, hf);
                    try
                    {
                        uint sz = Native.GetFontUnicodeRanges(hdc, IntPtr.Zero);
                        if (sz > 0)
                        {
                            IntPtr buf = Marshal.AllocHGlobal((int)sz);
                            try
                            {
                                Native.GetFontUnicodeRanges(hdc, buf);
                                int n = Marshal.ReadInt32(buf, 12);
                                for (int i = 0; i < n; i++)
                                {
                                    int lo = (ushort)Marshal.ReadInt16(buf, 16 + i * 4);
                                    int cnt = (ushort)Marshal.ReadInt16(buf, 16 + i * 4 + 2);
                                    for (int c = lo; c < lo + cnt; c++) if (c >= 0xE700 && c <= 0xF8FF) res.Add(c);
                                }
                            }
                            finally { Marshal.FreeHGlobal(buf); }
                        }
                    }
                    finally { Native.SelectObject(hdc, old); Native.DeleteObject(hf); g.ReleaseHdc(hdc); }
                }
            }
            catch { }
            if (res.Count == 0) for (int c = 0xE700; c <= 0xF8FF; c++) res.Add(c);
            return res;
        }
    }

    // ------------------------------------------------------------------ Ordner anpassen (desktop.ini)
    static class OrdnerDienst
    {
        const string Prefix = ".ordnerfarbe_";

        static string Normal(string p)
        {
            p = p.Trim().Trim('"');
            if (p.Length > 3) p = p.TrimEnd('\\');
            return p;
        }

        public static void Anwenden(string ordner, Stil s)
        {
            ordner = Normal(ordner);
            if (!Directory.Exists(ordner)) throw new DirectoryNotFoundException("Ordner nicht gefunden.");
            AlteIconsLoeschen(ordner);
            string name = Prefix + DateTime.Now.ToString("yyyyMMddHHmmssfff") + ".ico";
            string ico = Path.Combine(ordner, name);
            Renderer.SpeichereIco(s, ico);
            File.SetAttributes(ico, FileAttributes.Hidden | FileAttributes.System);
            var setzen = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { { "IconResource", name + ",0" } };
            if (!string.IsNullOrWhiteSpace(s.Tooltip)) setzen["InfoTip"] = s.Tooltip.Trim().Replace("\r", " ").Replace("\n", " ");
            IniAktualisieren(ordner, setzen, new[] { "IconFile", "IconIndex" }, false);
            var di = new DirectoryInfo(ordner);
            di.Attributes |= FileAttributes.ReadOnly;
            Melden(ordner);
        }

        public static void Zuruecksetzen(string ordner)
        {
            ordner = Normal(ordner);
            if (!Directory.Exists(ordner)) throw new DirectoryNotFoundException("Ordner nicht gefunden.");
            AlteIconsLoeschen(ordner);
            bool weg = IniAktualisieren(ordner, new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase),
                new[] { "IconResource", "IconFile", "IconIndex", "InfoTip" }, true);
            if (weg) { var di = new DirectoryInfo(ordner); di.Attributes &= ~FileAttributes.ReadOnly; }
            Melden(ordner);
        }

        static void AlteIconsLoeschen(string o)
        {
            foreach (var f in Directory.GetFiles(o, Prefix + "*.ico"))
            {
                File.SetAttributes(f, FileAttributes.Normal);
                File.Delete(f);
            }
        }

        // Gibt true zurück, wenn desktop.ini dadurch leer war und gelöscht wurde
        static bool IniAktualisieren(string ordner, Dictionary<string, string> setzen, string[] entfernen, bool leerLoeschen)
        {
            string ini = Path.Combine(ordner, "desktop.ini");
            string[] zeilen = new string[0];
            if (File.Exists(ini))
            {
                File.SetAttributes(ini, FileAttributes.Normal);
                zeilen = IniLesen(ini);
            }
            var weg = new HashSet<string>(entfernen, StringComparer.OrdinalIgnoreCase);
            var erledigt = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var outp = new List<string>();
            bool inSek = false, sekDa = false;
            Action rest = () =>
            {
                foreach (var kv in setzen)
                    if (erledigt.Add(kv.Key)) outp.Add(kv.Key + "=" + kv.Value);
            };
            foreach (var z in zeilen)
            {
                string t = z.Trim();
                if (t.StartsWith("[") && t.EndsWith("]"))
                {
                    if (inSek) rest();
                    inSek = string.Equals(t.Substring(1, t.Length - 2).Trim(), ".ShellClassInfo", StringComparison.OrdinalIgnoreCase);
                    if (inSek) sekDa = true;
                    outp.Add(z); continue;
                }
                int eq = t.IndexOf('=');
                if (inSek && eq > 0 && !t.StartsWith(";"))
                {
                    string k = t.Substring(0, eq).Trim();
                    if (setzen.ContainsKey(k))
                    {
                        if (erledigt.Add(k)) outp.Add(k + "=" + setzen[k]);
                        continue;
                    }
                    if (weg.Contains(k)) continue;
                }
                outp.Add(z);
            }
            if (inSek) rest();
            if (!sekDa && setzen.Count > 0)
            {
                var neu = new List<string> { "[.ShellClassInfo]" };
                foreach (var kv in setzen) neu.Add(kv.Key + "=" + kv.Value);
                neu.AddRange(outp); outp = neu;
            }
            bool nurLeer = outp.All(l => l.Trim().Length == 0 ||
                string.Equals(l.Trim(), "[.ShellClassInfo]", StringComparison.OrdinalIgnoreCase));
            if (leerLoeschen && nurLeer)
            {
                if (File.Exists(ini)) File.Delete(ini);
                return true;
            }
            File.WriteAllLines(ini, outp, Encoding.Unicode);
            File.SetAttributes(ini, FileAttributes.Hidden | FileAttributes.System | FileAttributes.Archive);
            return false;
        }

        // BOM (UTF-16/UTF-8) erkennen, sonst UTF-8 versuchen, sonst ANSI
        static string[] IniLesen(string ini)
        {
            byte[] b = File.ReadAllBytes(ini);
            string txt;
            if (b.Length >= 2 && ((b[0] == 0xFF && b[1] == 0xFE) || (b[0] == 0xFE && b[1] == 0xFF)) ||
                b.Length >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF)
                using (var r = new StreamReader(new MemoryStream(b), Encoding.Default, true)) txt = r.ReadToEnd();
            else
            {
                try { txt = new UTF8Encoding(false, true).GetString(b); }
                catch (DecoderFallbackException) { txt = Encoding.Default.GetString(b); }
            }
            var l = txt.Replace("\r\n", "\n").Split('\n').Select(z => z.TrimEnd('\r')).ToList();
            while (l.Count > 0 && l[l.Count - 1].Trim().Length == 0) l.RemoveAt(l.Count - 1);
            return l.ToArray();
        }

        static void Melden(string ordner)
        {
            try
            {
                Native.SHChangeNotify(0x00002000, 0x0005, ordner, IntPtr.Zero); // SHCNE_UPDATEITEM
                string eltern = Path.GetDirectoryName(ordner);
                if (!string.IsNullOrEmpty(eltern)) Native.SHChangeNotify(0x00001000, 0x0005, eltern, IntPtr.Zero); // SHCNE_UPDATEDIR
            }
            catch { }
        }

        public static void ExplorerAktualisieren()
        {
            try { Native.SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero); } catch { }
        }
    }

    // ------------------------------------------------------------------ Vorlagen speichern/laden
    static class VorlagenSpeicher
    {
        public static string Ordner = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "OrdnerFarbe");
        static string Datei { get { return Path.Combine(Ordner, "vorlagen.txt"); } }

        public static string ZuCodes(string s)
        {
            var l = new List<string>();
            for (int i = 0; i < (s ?? "").Length; i++)
            {
                int cp = char.ConvertToUtf32(s, i);
                if (char.IsHighSurrogate(s[i])) i++;
                l.Add(cp.ToString("X"));
            }
            return string.Join("-", l);
        }

        public static string AusCodes(string s)
        {
            var sb = new StringBuilder();
            foreach (var p in (s ?? "").Split(new[] { '-' }, StringSplitOptions.RemoveEmptyEntries))
            {
                int cp; if (int.TryParse(p, System.Globalization.NumberStyles.HexNumber, null, out cp)) sb.Append(char.ConvertFromUtf32(cp));
            }
            return sb.ToString();
        }

        static string Sauber(string s) { return (s ?? "").Replace("\t", " ").Replace("\r", " ").Replace("\n", " "); }

        public static string Hex(Color c) { return string.Format("#{0:X2}{1:X2}{2:X2}", c.R, c.G, c.B); }

        public static bool AusHex(string h, out Color c)
        {
            c = Color.Empty; h = (h ?? "").Trim().TrimStart('#');
            int v;
            if (h.Length != 6 || !int.TryParse(h, System.Globalization.NumberStyles.HexNumber, null, out v)) return false;
            c = Color.FromArgb(255, (v >> 16) & 255, (v >> 8) & 255, v & 255); return true;
        }

        public static List<Vorlage> Laden()
        {
            try
            {
                if (File.Exists(Datei))
                {
                    var l = new List<Vorlage>();
                    foreach (var z in File.ReadAllLines(Datei, Encoding.UTF8))
                    {
                        var f = z.Split('\t');
                        if (f.Length < 7 || f[0].StartsWith("#")) continue;
                        var s = new Stil();
                        Color c; if (AusHex(f[1], out c)) s.Farbe = c;
                        SymbolTyp t; if (Enum.TryParse(f[2], out t)) s.Typ = t;
                        s.Symbol = AusCodes(f[3]);
                        SymbolFarbeModus m; if (Enum.TryParse(f[4], out m)) s.SymbolFarbe = m;
                        s.Fett = f[5] == "1";
                        s.Tooltip = f[6];
                        l.Add(new Vorlage { Name = f[0], Stil = s });
                    }
                    return l;
                }
            }
            catch { }
            return Standard();
        }

        public static void Speichern(List<Vorlage> l)
        {
            Directory.CreateDirectory(Ordner);
            var z = new List<string> { "# Name\tFarbe\tTyp\tSymbol\tSymbolfarbe\tFett\tTooltip" };
            foreach (var v in l)
                z.Add(string.Join("\t", Sauber(v.Name), Hex(v.Stil.Farbe), v.Stil.Typ, ZuCodes(v.Stil.Symbol),
                    v.Stil.SymbolFarbe, v.Stil.Fett ? "1" : "0", Sauber(v.Stil.Tooltip)));
            File.WriteAllLines(Datei, z, new UTF8Encoding(true));
        }

        static Vorlage V(string name, string hex, SymbolTyp t, string sym)
        {
            var s = new Stil(); Color c; AusHex(hex, out c); s.Farbe = c; s.Typ = t; s.Symbol = sym;
            return new Vorlage { Name = name, Stil = s };
        }

        public static List<Vorlage> Standard()
        {
            return new List<Vorlage> {
                V("Personal",   "#1E88E5", SymbolTyp.Glyph, "\uE716"),
                V("Verträge",   "#5E35B1", SymbolTyp.Glyph, "\uE8A5"),
                V("Kunden",     "#00897B", SymbolTyp.Glyph, "\uE77B"),
                V("Angebote",   "#FB8C00", SymbolTyp.Glyph, "\uE8EC"),
                V("Rechnungen", "#43A047", SymbolTyp.Glyph, "\uE8EF"),
                V("Schulungen", "#FDD835", SymbolTyp.Glyph, "\uE7BE"),
                V("Sicherheit", "#E53935", SymbolTyp.Glyph, "\uEA18"),
                V("Wichtig",    "#D81B60", SymbolTyp.Glyph, "\uE734"),
                V("Erledigt",   "#757575", SymbolTyp.Glyph, "\uE73E"),
                V("Archiv",     "#6D4C41", SymbolTyp.Glyph, "\uE8F1"),
            };
        }
    }

    // ------------------------------------------------------------------ Symbol-Auswahlraster
    class SymbolRaster : Panel
    {
        public List<SymbolEintrag> Items = new List<SymbolEintrag>();
        public int Auswahl = -1, Hover = -1;
        public event Action<SymbolEintrag> Gewaehlt;
        public event Action<SymbolEintrag> Ueber;
        readonly int zelle; readonly float fontPt;
        readonly Dictionary<string, Font> fonts = new Dictionary<string, Font>();
        static readonly SolidBrush brAuswahl = new SolidBrush(Color.FromArgb(204, 228, 247));
        static readonly SolidBrush brHover = new SolidBrush(Color.FromArgb(235, 240, 245));
        static readonly Pen penAuswahl = new Pen(Color.FromArgb(0, 120, 215), 2);

        public SymbolRaster(int zelle, float fontPt)
        {
            this.zelle = zelle; this.fontPt = fontPt; DoubleBuffered = true; ResizeRedraw = true; BackColor = Color.White;
        }

        int Spalten { get { return Math.Max(1, Width / zelle); } }

        public void Setze(List<SymbolEintrag> items, string auswahl)
        {
            Items = items; Hover = -1; Anpassen();
            var sc = Parent as ScrollableControl; if (sc != null) sc.AutoScrollPosition = new Point(0, 0);
            Waehle(auswahl);
        }

        public void Anpassen()
        {
            if (Parent == null) return;
            int w = Parent.ClientSize.Width - SystemInformation.VerticalScrollBarWidth;
            int cols = Math.Max(1, w / zelle);
            int rows = (Items.Count + cols - 1) / cols;
            Size = new Size(cols * zelle, Math.Max(1, rows * zelle));
            Invalidate();
        }

        public void Waehle(string text)
        {
            Auswahl = text == null ? -1 : Items.FindIndex(i => i.Text == text);
            Invalidate();
        }

        public SymbolEintrag Ausgewaehlt { get { return Auswahl >= 0 && Auswahl < Items.Count ? Items[Auswahl] : null; } }

        int Index(Point p)
        {
            int c = p.X / zelle, r = p.Y / zelle;
            if (c >= Spalten || p.X < 0 || p.Y < 0) return -1;
            int i = r * Spalten + c;
            return i < Items.Count ? i : -1;
        }

        Font F(string name)
        {
            Font f; if (!fonts.TryGetValue(name, out f)) { f = new Font(name, fontPt); fonts[name] = f; }
            return f;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            int cols = Spalten;
            int r0 = Math.Max(0, e.ClipRectangle.Top / zelle), r1 = (e.ClipRectangle.Bottom - 1) / zelle;
            var flags = TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
            for (int r = r0; r <= r1; r++)
                for (int c = 0; c < cols; c++)
                {
                    int i = r * cols + c; if (i >= Items.Count) break;
                    var rect = new Rectangle(c * zelle, r * zelle, zelle, zelle);
                    if (i == Auswahl) { e.Graphics.FillRectangle(brAuswahl, rect); e.Graphics.DrawRectangle(penAuswahl, rect.X + 1, rect.Y + 1, rect.Width - 3, rect.Height - 3); }
                    else if (i == Hover) e.Graphics.FillRectangle(brHover, rect);
                    TextRenderer.DrawText(e.Graphics, Items[i].Text, F(Items[i].Font), rect, Color.FromArgb(40, 40, 40), flags);
                }
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            int i = Index(e.Location);
            if (i != Hover) { Hover = i; Invalidate(); if (Ueber != null) Ueber(i >= 0 ? Items[i] : null); }
            Cursor = i >= 0 ? Cursors.Hand : Cursors.Default;
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e); Hover = -1; Invalidate(); if (Ueber != null) Ueber(null);
        }

        protected override void OnMouseClick(MouseEventArgs e)
        {
            base.OnMouseClick(e);
            int i = Index(e.Location);
            if (i >= 0) { Auswahl = i; Invalidate(); if (Gewaehlt != null) Gewaehlt(Items[i]); }
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            var sc = Parent as ScrollableControl;
            if (sc != null)
            {
                int y = -sc.AutoScrollPosition.Y - e.Delta / 120 * zelle * 2;
                sc.AutoScrollPosition = new Point(0, Math.Max(0, y));
                var he = e as HandledMouseEventArgs; if (he != null) he.Handled = true;
            }
            else base.OnMouseWheel(e);
        }
    }

    // ------------------------------------------------------------------ Hauptfenster
    class HauptFenster : Form
    {
        public const string Titel = "Ordner einfärben – Farbe und Symbol";
        readonly float dpi, ff = 1f;
        int S(double v) { return (int)Math.Round(v * dpi); }
        float Pt(float p) { return p * ff; }

        Stil stil = new Stil();
        bool laden;
        readonly Dictionary<SymbolTyp, string> symbolJeModus = new Dictionary<SymbolTyp, string>();
        List<Vorlage> vorlagen;
        List<SymbolEintrag> glyphKurz, glyphAlle, emojis;
        readonly List<Button> farbKnoepfe = new List<Button>();
        readonly ToolTip tt = new ToolTip();

        ListBox lbOrdner; Button btnHinzu, btnEntf, btnAnwenden, btnReset, btnEigene, btnSpeichern;
        PictureBox pbGross; PictureBox[] pbKlein; TextBox tbTooltip, tbHex, tbEingabe;
        Panel pnlAktuell, rasterRahmen; SymbolRaster raster;
        RadioButton rbKein, rbGlyph, rbEmoji, rbText; Label lblEingabe, lblHover, lblStatus;
        CheckBox cbFett, cbAlle; ComboBox cbSymFarbe; FlowLayoutPanel flowVorlagen;

        static readonly string[][] Palette = {
            new[]{"Windows-Gelb","#F4C542"}, new[]{"Gelb","#FDD835"}, new[]{"Bernstein","#FFB300"}, new[]{"Orange","#FB8C00"},
            new[]{"Rotorange","#F4511E"}, new[]{"Rot","#E53935"}, new[]{"Dunkelrot","#A31515"}, new[]{"Pink","#D81B60"},
            new[]{"Lila","#8E24AA"}, new[]{"Violett","#5E35B1"}, new[]{"Indigo","#3949AB"}, new[]{"Blau","#1E88E5"},
            new[]{"Hellblau","#039BE5"}, new[]{"Türkis","#00ACC1"}, new[]{"Petrol","#00897B"}, new[]{"Grün","#43A047"},
            new[]{"Hellgrün","#7CB342"}, new[]{"Oliv","#827717"}, new[]{"Braun","#6D4C41"}, new[]{"Grau","#757575"},
            new[]{"Blaugrau","#546E7A"}, new[]{"Anthrazit","#37474F"}, new[]{"Schwarz","#212121"}, new[]{"Hellgrau","#CFD8DC"} };

        static readonly object[][] Glyphen = {
            new object[]{"Dokument",0xE8A5}, new object[]{"Seite",0xE7C3}, new object[]{"Ordner",0xE8B7}, new object[]{"Neuer Ordner",0xE8F4},
            new object[]{"Personen",0xE716}, new object[]{"Kontakt",0xE77B}, new object[]{"Kalender",0xE787}, new object[]{"Uhr / Zeit",0xE823},
            new object[]{"Verlauf",0xE81C}, new object[]{"E-Mail",0xE715}, new object[]{"Telefon",0xE717}, new object[]{"Nachricht",0xE8BD},
            new object[]{"Gebäude / Haus",0xE80F}, new object[]{"Schloss",0xE72E}, new object[]{"Schild / Sicherheit",0xEA18}, new object[]{"Schlüssel",0xE8D7},
            new object[]{"Werkzeug",0xE90F}, new object[]{"Einstellungen",0xE713}, new object[]{"Auto",0xE804}, new object[]{"Flugzeug",0xE709},
            new object[]{"Einkauf",0xE719}, new object[]{"Karte / Zahlung",0xE8C7}, new object[]{"Rechner",0xE8EF}, new object[]{"Schulung",0xE7BE},
            new object[]{"Bibliothek",0xE8F1}, new object[]{"Liste",0xE8FD}, new object[]{"Etikett",0xE8EC}, new object[]{"Bearbeiten",0xE70F},
            new object[]{"Stern",0xE734}, new object[]{"Herz",0xEB51}, new object[]{"Daumen hoch",0xE8E1}, new object[]{"Häkchen",0xE73E},
            new object[]{"Warnung",0xE7BA}, new object[]{"Info",0xE946}, new object[]{"Frage",0xE897}, new object[]{"Blitz",0xE945},
            new object[]{"Stecknadel",0xE718}, new object[]{"Ort",0xE707}, new object[]{"Weltkugel",0xE774}, new object[]{"Cloud",0xE753},
            new object[]{"Download",0xE896}, new object[]{"Speichern",0xE74E}, new object[]{"Drucker",0xE749}, new object[]{"Suche",0xE721},
            new object[]{"Bild",0xE8B9}, new object[]{"Kamera",0xE722}, new object[]{"Musik",0xE8D6}, new object[]{"Video",0xE714},
            new object[]{"Bildschirm",0xE7F4}, new object[]{"Diagnose",0xE9D9}, new object[]{"Puzzle",0xEA86}, new object[]{"Spiel",0xE7FC},
            new object[]{"Kopieren",0xE8C8}, new object[]{"Sortieren",0xE8CB}, new object[]{"Papierkorb",0xE74D}, new object[]{"Ein/Aus",0xE7E8} };

        static readonly object[][] Emojis = {
            new object[]{"Ordner",0x1F4C1}, new object[]{"Offener Ordner",0x1F4C2}, new object[]{"Dokument",0x1F4C4}, new object[]{"Notiz",0x1F4DD},
            new object[]{"Karteikasten",0x1F5C2}, new object[]{"Aktenschrank",0x1F5C4}, new object[]{"Paket",0x1F4E6}, new object[]{"Aktentasche",0x1F4BC},
            new object[]{"Diagramm",0x1F4CA}, new object[]{"Kurve",0x1F4C8}, new object[]{"Kalender",0x1F4C5}, new object[]{"Wecker",0x23F0},
            new object[]{"Stecknadel",0x1F4CC}, new object[]{"Büroklammer",0x1F4CE}, new object[]{"Telefon",0x1F4DE}, new object[]{"E-Mail",0x1F4E7},
            new object[]{"Geld",0x1F4B0}, new object[]{"Euro",0x1F4B6}, new object[]{"Beleg",0x1F9FE}, new object[]{"Bank",0x1F3E6},
            new object[]{"Büro",0x1F3E2}, new object[]{"Hotel",0x1F3E8}, new object[]{"Haus",0x1F3E0}, new object[]{"Fabrik",0x1F3ED},
            new object[]{"Schloss",0x1F512}, new object[]{"Schlüssel",0x1F511}, new object[]{"Schild",0x1F6E1}, new object[]{"Alarm",0x1F6A8},
            new object[]{"Schraubenschlüssel",0x1F527}, new object[]{"Hammer",0x1F528}, new object[]{"Besen",0x1F9F9}, new object[]{"Auto",0x1F697},
            new object[]{"Person",0x1F464}, new object[]{"Personen",0x1F465}, new object[]{"Bauarbeiter",0x1F477}, new object[]{"Schulung",0x1F393},
            new object[]{"Bücher",0x1F4DA}, new object[]{"Glühbirne",0x1F4A1}, new object[]{"Häkchen",0x2705}, new object[]{"Kreuz",0x274C},
            new object[]{"Warnung",0x26A0}, new object[]{"Stern",0x2B50}, new object[]{"Herz",0x2764}, new object[]{"Feuer",0x1F525},
            new object[]{"Pokal",0x1F3C6}, new object[]{"Geschenk",0x1F381}, new object[]{"Party",0x1F389}, new object[]{"Kamera",0x1F4F7},
            new object[]{"Laptop",0x1F4BB}, new object[]{"Drucker",0x1F5A8}, new object[]{"Musik",0x1F3B5}, new object[]{"Wein",0x1F377},
            new object[]{"Besteck",0x1F37D}, new object[]{"Flugzeug",0x2708}, new object[]{"Schiff",0x1F6A2}, new object[]{"Weltkugel",0x1F30D} };

        public HauptFenster(string[] args)
        {
            float echt;
            using (var g = Graphics.FromHwnd(IntPtr.Zero)) echt = g.DpiX / 96f;
            dpi = echt;
            try
            {
                var wa = Screen.PrimaryScreen.WorkingArea;
                float max = Math.Min((wa.Height - 50f) / 692f, (wa.Width - 20f) / 960f);
                if (dpi > max) dpi = Math.Max(0.75f, max);
            }
            catch { }
            ff = dpi / echt;
            symbolJeModus[SymbolTyp.Glyph] = "\uE8A5";
            symbolJeModus[SymbolTyp.Emoji] = char.ConvertFromUtf32(0x1F4C1);
            symbolJeModus[SymbolTyp.Text] = "AB";
            glyphKurz = Glyphen.Select(o => new SymbolEintrag(((char)(int)o[1]).ToString(), Renderer.IconFont, (string)o[0])).ToList();
            emojis = Emojis.Select(o => new SymbolEintrag(char.ConvertFromUtf32((int)o[1]), Renderer.EmojiFont, (string)o[0])).ToList();
            vorlagen = VorlagenSpeicher.Laden();
            Aufbau();
            OrdnerHinzu(args);
            SetzeFarbe(stil.Farbe);
            SetzeModus(SymbolTyp.Glyph);
            VorlagenAnzeigen();
        }

        T Neu<T>(Control parent, int x, int y, int w, int h, string text = null) where T : Control, new()
        {
            var c = new T(); c.Location = new Point(S(x), S(y));
            if (w > 0) c.Size = new Size(S(w), S(h));
            if (text != null) c.Text = text;
            parent.Controls.Add(c); return c;
        }

        void Aufbau()
        {
            Text = Titel;
            Font = new Font("Segoe UI", Pt(9.5f));
            AutoScaleMode = AutoScaleMode.None;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedSingle; MaximizeBox = false;
            ClientSize = new Size(S(960), S(692));
            BackColor = Color.FromArgb(248, 249, 251);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            AllowDrop = true;
            DragEnter += DragRein; DragDrop += DragFallen;
            tt.AutoPopDelay = 8000;

            // 1. Ordner
            var gbOrdner = Neu<GroupBox>(this, 12, 8, 360, 232, "1.  Ordner auswählen");
            gbOrdner.AllowDrop = true; gbOrdner.DragEnter += DragRein; gbOrdner.DragDrop += DragFallen;
            lbOrdner = Neu<ListBox>(gbOrdner, 12, 26, 336, 138);
            lbOrdner.HorizontalScrollbar = true; lbOrdner.SelectionMode = SelectionMode.MultiExtended;
            lbOrdner.AllowDrop = true; lbOrdner.DragEnter += DragRein; lbOrdner.DragDrop += DragFallen;
            lbOrdner.KeyDown += (s, e) => { if (e.KeyCode == Keys.Delete) Entfernen(); };
            btnHinzu = Neu<Button>(gbOrdner, 12, 170, 165, 30, "Ordner hinzufügen …");
            btnHinzu.Click += (s, e) => OrdnerWaehlen();
            btnEntf = Neu<Button>(gbOrdner, 183, 170, 165, 30, "Aus Liste entfernen");
            btnEntf.Click += (s, e) => Entfernen();
            var lblDrop = Neu<Label>(gbOrdner, 12, 205, 336, 20, "Tipp: Ordner einfach aus dem Explorer hierher ziehen.");
            lblDrop.ForeColor = Color.DimGray;

            // Vorschau
            var gbVor = Neu<GroupBox>(this, 12, 248, 360, 296, "Vorschau");
            pbGross = Neu<PictureBox>(gbVor, 12, 24, 200, 200);
            pbGross.SizeMode = PictureBoxSizeMode.Zoom; pbGross.BackColor = Color.White;
            var hellP = Neu<Panel>(gbVor, 222, 24, 126, 96); hellP.BackColor = Color.White;
            var dunkP = Neu<Panel>(gbVor, 222, 128, 126, 96); dunkP.BackColor = Color.FromArgb(32, 32, 32);
            tt.SetToolTip(hellP, "So sieht es im hellen Explorer aus");
            tt.SetToolTip(dunkP, "So sieht es im dunklen Explorer aus");
            pbKlein = new PictureBox[6];
            int[] gr = { 48, 32, 16 };
            for (int i = 0; i < 6; i++)
            {
                var par = i < 3 ? hellP : dunkP; int g = gr[i % 3];
                int x = new[] { 6, 60, 98 }[i % 3];
                var pb = Neu<PictureBox>(par, x, 48 - g / 2, g, g);
                pb.SizeMode = PictureBoxSizeMode.CenterImage; pb.Tag = S(g); pb.BackColor = par.BackColor;
                pbKlein[i] = pb;
            }
            Neu<Label>(gbVor, 12, 232, 336, 20, "Beschreibung beim Darüberfahren (optional):");
            tbTooltip = Neu<TextBox>(gbVor, 12, 254, 336, 26);
            tbTooltip.TextChanged += (s, e) => stil.Tooltip = tbTooltip.Text;
            tt.SetToolTip(tbTooltip, "Erscheint im Explorer, wenn die Maus über dem Ordner steht.");

            // Aktionen
            btnAnwenden = Neu<Button>(this, 12, 552, 360, 46, "Farbe anwenden");
            btnAnwenden.BackColor = Color.FromArgb(46, 125, 50); btnAnwenden.ForeColor = Color.White;
            btnAnwenden.FlatStyle = FlatStyle.Flat; btnAnwenden.FlatAppearance.BorderSize = 0;
            btnAnwenden.Font = new Font("Segoe UI", Pt(11f), FontStyle.Bold); btnAnwenden.Cursor = Cursors.Hand;
            btnAnwenden.Click += (s, e) => Anwenden();
            btnReset = Neu<Button>(this, 12, 604, 360, 32, "Ordner auf Standard zurücksetzen");
            btnReset.Click += (s, e) => Zuruecksetzen();
            lblStatus = Neu<Label>(this, 12, 642, 360, 44, "");
            lblStatus.ForeColor = Color.FromArgb(46, 125, 50);

            // 2. Farbe
            var gbFarbe = Neu<GroupBox>(this, 388, 8, 560, 142, "2.  Farbe");
            for (int i = 0; i < Palette.Length; i++)
            {
                Color c; VorlagenSpeicher.AusHex(Palette[i][1], out c);
                var b = Neu<Button>(gbFarbe, 12 + (i % 12) * 44, 26 + (i / 12) * 40, 36, 34);
                b.FlatStyle = FlatStyle.Flat; b.BackColor = c; b.Tag = c; b.Cursor = Cursors.Hand;
                b.FlatAppearance.BorderSize = 1; b.FlatAppearance.BorderColor = Color.Silver;
                tt.SetToolTip(b, Palette[i][0]);
                b.Click += (s, e) => SetzeFarbe((Color)((Button)s).Tag);
                farbKnoepfe.Add(b);
            }
            btnEigene = Neu<Button>(gbFarbe, 12, 106, 140, 28, "Eigene Farbe …");
            btnEigene.Click += (s, e) =>
            {
                using (var cd = new ColorDialog { FullOpen = true, Color = stil.Farbe, AnyColor = true })
                    if (cd.ShowDialog(this) == DialogResult.OK) SetzeFarbe(cd.Color);
            };
            Neu<Label>(gbFarbe, 166, 111, 40, 20, "Hex:");
            tbHex = Neu<TextBox>(gbFarbe, 206, 107, 90, 26);
            tbHex.KeyDown += (s, e) => { if (e.KeyCode == Keys.Enter) { HexUebernehmen(); e.SuppressKeyPress = true; } };
            tbHex.Leave += (s, e) => HexUebernehmen();
            pnlAktuell = Neu<Panel>(gbFarbe, 306, 106, 60, 28); pnlAktuell.BorderStyle = BorderStyle.FixedSingle;
            tt.SetToolTip(pnlAktuell, "Aktuelle Farbe");

            // 3. Symbol
            var gbSym = Neu<GroupBox>(this, 388, 156, 560, 322, "3.  Symbol");
            rbKein = Neu<RadioButton>(gbSym, 12, 24, 120, 24, "Kein Symbol");
            rbGlyph = Neu<RadioButton>(gbSym, 138, 24, 100, 24, "Symbol");
            rbEmoji = Neu<RadioButton>(gbSym, 244, 24, 90, 24, "Emoji");
            rbText = Neu<RadioButton>(gbSym, 340, 24, 140, 24, "Kürzel / Text");
            rbKein.Tag = SymbolTyp.Keins; rbGlyph.Tag = SymbolTyp.Glyph; rbEmoji.Tag = SymbolTyp.Emoji; rbText.Tag = SymbolTyp.Text;
            foreach (var rb in new[] { rbKein, rbGlyph, rbEmoji, rbText })
                rb.CheckedChanged += (s, e) => { var r = (RadioButton)s; if (r.Checked && !laden) SetzeModus((SymbolTyp)r.Tag); };

            lblEingabe = Neu<Label>(gbSym, 12, 60, 250, 22, "");
            tbEingabe = Neu<TextBox>(gbSym, 264, 55, 130, 30);
            tbEingabe.TextChanged += (s, e) => EingabeGeaendert();
            cbFett = Neu<CheckBox>(gbSym, 404, 58, 80, 24, "Fett");
            cbFett.CheckedChanged += (s, e) => { if (laden) return; stil.Fett = cbFett.Checked; Vorschau(); };
            cbAlle = Neu<CheckBox>(gbSym, 12, 58, 420, 24, "Alle Symbole der Windows-Symbolschrift anzeigen (über 1.000)");
            cbAlle.CheckedChanged += (s, e) => { if (!laden && stil.Typ == SymbolTyp.Glyph) RasterFuellen(); };

            rasterRahmen = Neu<Panel>(gbSym, 12, 90, 536, 190);
            rasterRahmen.AutoScroll = true; rasterRahmen.BorderStyle = BorderStyle.FixedSingle; rasterRahmen.BackColor = Color.White;
            raster = new SymbolRaster(S(44), Pt(16f)); raster.Location = new Point(0, 0);
            rasterRahmen.Controls.Add(raster);
            raster.Gewaehlt += SymbolGewaehlt;
            raster.Ueber += e => lblHover.Text = e != null ? e.Label : AuswahlText();

            lblHover = Neu<Label>(gbSym, 12, 288, 280, 22, "");
            lblHover.ForeColor = Color.DimGray;
            Neu<Label>(gbSym, 300, 290, 90, 22, "Symbolfarbe:");
            cbSymFarbe = Neu<ComboBox>(gbSym, 392, 286, 156, 26);
            cbSymFarbe.DropDownStyle = ComboBoxStyle.DropDownList;
            cbSymFarbe.Items.AddRange(new object[] { "Automatisch", "Weiß", "Dunkel", "Dunkler Farbton" });
            cbSymFarbe.SelectedIndex = 0;
            cbSymFarbe.SelectedIndexChanged += (s, e) => { if (laden) return; stil.SymbolFarbe = (SymbolFarbeModus)cbSymFarbe.SelectedIndex; Vorschau(); };

            // Vorlagen
            var gbVorl = Neu<GroupBox>(this, 388, 484, 560, 170, "Vorlagen  (Klick = laden · Rechtsklick = anwenden / löschen)");
            flowVorlagen = Neu<FlowLayoutPanel>(gbVorl, 10, 24, 540, 100);
            flowVorlagen.AutoScroll = true;
            btnSpeichern = Neu<Button>(gbVorl, 12, 130, 310, 30, "Aktuelle Einstellung als Vorlage speichern …");
            btnSpeichern.Click += (s, e) => VorlageSpeichern();
            var llStd = Neu<LinkLabel>(gbVorl, 336, 136, 214, 22, "Standard wiederherstellen");
            llStd.AutoSize = false; llStd.Size = new Size(S(214), S(22));
            llStd.LinkClicked += (s, e) =>
            {
                if (MessageBox.Show(this, "Die Vorlagenliste auf die Standardvorlagen zurücksetzen?\nEigene Vorlagen gehen dabei verloren.",
                    Titel, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
                vorlagen = VorlagenSpeicher.Standard(); VorlagenSichern(); VorlagenAnzeigen();
            };

            var llHilfe = Neu<LinkLabel>(this, 388, 664, 80, 22, "Hilfe");
            llHilfe.LinkClicked += (s, e) => Hilfe();
            var llInfo = Neu<Label>(this, 470, 664, 478, 22, "Rechtsklick auf einen Ordner → „Ordner einfärben …“");
            llInfo.ForeColor = Color.DimGray;
        }

        // ------------------------------------------------ Ordnerliste
        public void OrdnerHinzu(IEnumerable<string> liste)
        {
            if (liste == null) return;
            foreach (var roh in liste)
            {
                if (string.IsNullOrWhiteSpace(roh)) continue;
                string p = roh.Trim().Trim('"');
                if (p.Length > 3) p = p.TrimEnd('\\');
                if (Directory.Exists(p) && !lbOrdner.Items.Contains(p)) lbOrdner.Items.Add(p);
            }
            KnoepfeAktualisieren();
        }

        void Entfernen()
        {
            var weg = lbOrdner.SelectedItems.Cast<object>().ToList();
            foreach (var o in weg) lbOrdner.Items.Remove(o);
            KnoepfeAktualisieren();
        }

        void OrdnerWaehlen()
        {
            using (var fd = new FolderBrowserDialog { Description = "Ordner auswählen, der eingefärbt werden soll", ShowNewFolderButton = false })
                if (fd.ShowDialog(this) == DialogResult.OK) OrdnerHinzu(new[] { fd.SelectedPath });
        }

        void KnoepfeAktualisieren()
        {
            int n = lbOrdner.Items.Count;
            btnAnwenden.Enabled = btnReset.Enabled = n > 0;
            btnAnwenden.BackColor = n > 0 ? Color.FromArgb(46, 125, 50) : Color.FromArgb(160, 180, 160);
            btnAnwenden.Text = n == 0 ? "Erst Ordner auswählen" : n == 1 ? "Farbe auf 1 Ordner anwenden" : "Farbe auf " + n + " Ordner anwenden";
        }

        void DragRein(object s, DragEventArgs e)
        {
            if (e.Data.GetDataPresent(DataFormats.FileDrop)) e.Effect = DragDropEffects.Copy;
        }

        void DragFallen(object s, DragEventArgs e)
        {
            var f = e.Data.GetData(DataFormats.FileDrop) as string[];
            if (f != null) OrdnerHinzu(f);
        }

        // ------------------------------------------------ Farbe
        void SetzeFarbe(Color c)
        {
            stil.Farbe = Color.FromArgb(255, c.R, c.G, c.B);
            tbHex.Text = VorlagenSpeicher.Hex(stil.Farbe);
            pnlAktuell.BackColor = stil.Farbe;
            foreach (var b in farbKnoepfe)
            {
                bool sel = ((Color)b.Tag).ToArgb() == stil.Farbe.ToArgb();
                b.FlatAppearance.BorderSize = sel ? 3 : 1;
                b.FlatAppearance.BorderColor = sel ? Color.FromArgb(30, 30, 30) : Color.Silver;
            }
            Vorschau();
        }

        void HexUebernehmen()
        {
            Color c;
            if (VorlagenSpeicher.AusHex(tbHex.Text, out c)) SetzeFarbe(c);
            else tbHex.Text = VorlagenSpeicher.Hex(stil.Farbe);
        }

        // ------------------------------------------------ Symbol
        void SetzeModus(SymbolTyp m)
        {
            laden = true;
            stil.Typ = m;
            RadioButton rb = m == SymbolTyp.Keins ? rbKein : m == SymbolTyp.Glyph ? rbGlyph : m == SymbolTyp.Emoji ? rbEmoji : rbText;
            rb.Checked = true;
            bool rasterSicht = m == SymbolTyp.Glyph || m == SymbolTyp.Emoji;
            rasterRahmen.Visible = rasterSicht; lblHover.Visible = rasterSicht;
            cbAlle.Visible = m == SymbolTyp.Glyph;
            lblEingabe.Visible = tbEingabe.Visible = m == SymbolTyp.Emoji || m == SymbolTyp.Text;
            cbFett.Visible = m == SymbolTyp.Text;
            stil.Symbol = symbolJeModus.ContainsKey(m) ? symbolJeModus[m] : "";
            if (m == SymbolTyp.Emoji)
            {
                lblEingabe.Text = "Emoji (Tipp: Windows-Taste + Punkt):";
                tbEingabe.MaxLength = 16;
                tbEingabe.Font = new Font(Renderer.EmojiFont, Pt(13f));
                tbEingabe.Text = stil.Symbol;
            }
            else if (m == SymbolTyp.Text)
            {
                lblEingabe.Text = "Kürzel oder Zahl (max. 4 Zeichen):";
                tbEingabe.MaxLength = 4;
                tbEingabe.Font = new Font("Segoe UI", Pt(12f), FontStyle.Bold);
                tbEingabe.Text = stil.Symbol;
                cbFett.Checked = stil.Fett;
            }
            laden = false;
            if (rasterSicht) RasterFuellen();
            if (m == SymbolTyp.Text) { tbEingabe.Focus(); tbEingabe.SelectAll(); }
            Vorschau();
        }

        void RasterFuellen()
        {
            List<SymbolEintrag> items;
            if (stil.Typ == SymbolTyp.Emoji) items = emojis;
            else if (cbAlle.Checked)
            {
                if (glyphAlle == null)
                {
                    Cursor = Cursors.WaitCursor;
                    var namen = new Dictionary<string, string>();
                    foreach (var g in glyphKurz) namen[g.Text] = g.Label;
                    glyphAlle = Renderer.FontZeichen(Renderer.IconFont).Select(c =>
                    {
                        string t = ((char)c).ToString(); string l;
                        return new SymbolEintrag(t, Renderer.IconFont, namen.TryGetValue(t, out l) ? l : "Symbol U+" + c.ToString("X4"));
                    }).ToList();
                    Cursor = Cursors.Default;
                }
                items = glyphAlle;
            }
            else items = glyphKurz;
            raster.Setze(items, stil.Symbol);
            lblHover.Text = AuswahlText();
        }

        string AuswahlText()
        {
            var a = raster.Ausgewaehlt;
            return a != null ? "Ausgewählt: " + a.Label : "Maus über ein Symbol bewegen, um den Namen zu sehen";
        }

        void SymbolGewaehlt(SymbolEintrag e)
        {
            if (stil.Typ == SymbolTyp.Emoji) { tbEingabe.Text = e.Text; }
            else { stil.Symbol = e.Text; symbolJeModus[stil.Typ] = e.Text; Vorschau(); }
            lblHover.Text = "Ausgewählt: " + e.Label;
        }

        void EingabeGeaendert()
        {
            if (laden) return;
            stil.Symbol = tbEingabe.Text.Trim();
            symbolJeModus[stil.Typ] = stil.Symbol;
            if (stil.Typ == SymbolTyp.Emoji) { raster.Waehle(stil.Symbol); lblHover.Text = AuswahlText(); }
            Vorschau();
        }

        // ------------------------------------------------ Vorschau
        void Vorschau()
        {
            if (laden || pbGross == null) return;
            try
            {
                Ersetze(pbGross, Renderer.Ordner(stil, 256));
                foreach (var pb in pbKlein) Ersetze(pb, Renderer.Ordner(stil, (int)pb.Tag));
            }
            catch (Exception ex) { Status("Vorschau nicht möglich: " + ex.Message, true); }
        }

        static void Ersetze(PictureBox pb, Image neu)
        {
            var alt = pb.Image; pb.Image = neu; if (alt != null) alt.Dispose();
        }

        void Status(string t, bool fehler)
        {
            lblStatus.ForeColor = fehler ? Color.FromArgb(198, 40, 40) : Color.FromArgb(46, 125, 50);
            lblStatus.Text = t;
        }

        // ------------------------------------------------ Anwenden / Zurücksetzen
        void Anwenden() { Ausfuehren(stil.Kopie(), false); }
        void Zuruecksetzen() { Ausfuehren(null, true); }

        void Ausfuehren(Stil s, bool reset)
        {
            if (lbOrdner.Items.Count == 0) { Status("Bitte zuerst einen Ordner hinzufügen.", true); return; }
            if (!reset) s.Tooltip = tbTooltip.Text;
            Cursor = Cursors.WaitCursor;
            int ok = 0; var fehler = new List<string>();
            foreach (string o in lbOrdner.Items.Cast<string>().ToList())
            {
                try { if (reset) OrdnerDienst.Zuruecksetzen(o); else OrdnerDienst.Anwenden(o, s); ok++; }
                catch (UnauthorizedAccessException) { fehler.Add(o + "\n    → Keine Schreibrechte in diesem Ordner."); }
                catch (Exception ex) { fehler.Add(o + "\n    → " + ex.Message); }
            }
            OrdnerDienst.ExplorerAktualisieren();
            Cursor = Cursors.Default;
            if (reset) Status("✔ " + ok + " Ordner auf Standard zurückgesetzt.", false);
            else Status("✔ " + ok + " Ordner eingefärbt. Sieht ein Ordner noch alt aus: im Explorer F5 drücken.", false);
            if (fehler.Count > 0)
                MessageBox.Show(this, "Bei " + fehler.Count + " Ordner(n) hat es nicht geklappt:\n\n" + string.Join("\n", fehler),
                    Titel, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }

        // ------------------------------------------------ Vorlagen
        void VorlagenAnzeigen()
        {
            flowVorlagen.SuspendLayout();
            foreach (Control c in flowVorlagen.Controls.Cast<Control>().ToList()) c.Dispose();
            flowVorlagen.Controls.Clear();
            for (int i = 0; i < vorlagen.Count; i++)
            {
                var v = vorlagen[i];
                var b = new Button
                {
                    Text = " " + v.Name, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
                    TextImageRelation = TextImageRelation.ImageBeforeText, ImageAlign = ContentAlignment.MiddleLeft,
                    FlatStyle = FlatStyle.Flat, BackColor = Color.White, Tag = i, Cursor = Cursors.Hand,
                    Padding = new Padding(S(2)), Margin = new Padding(S(3)), MinimumSize = new Size(0, S(34))
                };
                b.FlatAppearance.BorderColor = Color.FromArgb(210, 210, 210);
                try { b.Image = Renderer.Ordner(v.Stil, S(24)); } catch { }
                if (!string.IsNullOrWhiteSpace(v.Stil.Tooltip)) tt.SetToolTip(b, v.Stil.Tooltip);
                b.Click += (s, e) => VorlageLaden(vorlagen[(int)((Button)s).Tag]);
                var cm = new ContextMenuStrip();
                var miAnw = cm.Items.Add("Direkt auf die Ordner in der Liste anwenden");
                miAnw.Click += (s, e) => { var vv = vorlagen[(int)b.Tag]; VorlageLaden(vv); Anwenden(); };
                var miUm = cm.Items.Add("Umbenennen …");
                miUm.Click += (s, e) => VorlageUmbenennen((int)b.Tag);
                cm.Items.Add(new ToolStripSeparator());
                var miDel = cm.Items.Add("Vorlage löschen");
                miDel.Click += (s, e) => VorlageLoeschen((int)b.Tag);
                b.ContextMenuStrip = cm;
                flowVorlagen.Controls.Add(b);
            }
            flowVorlagen.ResumeLayout();
        }

        void VorlageLaden(Vorlage v)
        {
            var s = v.Stil.Kopie();
            laden = true;
            stil = s;
            if (s.Typ != SymbolTyp.Keins) symbolJeModus[s.Typ] = s.Symbol;
            tbTooltip.Text = s.Tooltip ?? "";
            cbSymFarbe.SelectedIndex = (int)s.SymbolFarbe;
            cbFett.Checked = s.Fett;
            laden = false;
            SetzeModus(s.Typ);
            SetzeFarbe(s.Farbe);
            Status("Vorlage „" + v.Name + "“ geladen.", false);
        }

        void VorlageSpeichern()
        {
            string name = Eingabe("Name der Vorlage (z. B. „Personal“):", "");
            if (string.IsNullOrWhiteSpace(name)) return;
            name = name.Trim();
            var s = stil.Kopie(); s.Tooltip = tbTooltip.Text;
            int idx = vorlagen.FindIndex(v => string.Equals(v.Name, name, StringComparison.OrdinalIgnoreCase));
            if (idx >= 0)
            {
                if (MessageBox.Show(this, "Eine Vorlage „" + name + "“ gibt es schon. Überschreiben?", Titel,
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
                vorlagen[idx] = new Vorlage { Name = name, Stil = s };
            }
            else vorlagen.Add(new Vorlage { Name = name, Stil = s });
            VorlagenSichern(); VorlagenAnzeigen();
            Status("Vorlage „" + name + "“ gespeichert.", false);
        }

        void VorlageUmbenennen(int i)
        {
            string name = Eingabe("Neuer Name der Vorlage:", vorlagen[i].Name);
            if (string.IsNullOrWhiteSpace(name)) return;
            vorlagen[i].Name = name.Trim(); VorlagenSichern(); VorlagenAnzeigen();
        }

        void VorlageLoeschen(int i)
        {
            if (MessageBox.Show(this, "Vorlage „" + vorlagen[i].Name + "“ löschen?", Titel, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
            vorlagen.RemoveAt(i); VorlagenSichern(); VorlagenAnzeigen();
        }

        void VorlagenSichern()
        {
            try { VorlagenSpeicher.Speichern(vorlagen); }
            catch (Exception ex) { Status("Vorlagen konnten nicht gespeichert werden: " + ex.Message, true); }
        }

        string Eingabe(string frage, string vorgabe)
        {
            using (var f = new Form())
            {
                f.Text = Titel; f.Font = Font; f.FormBorderStyle = FormBorderStyle.FixedDialog;
                f.StartPosition = FormStartPosition.CenterParent; f.MinimizeBox = f.MaximizeBox = false; f.ShowInTaskbar = false;
                f.ClientSize = new Size(S(380), S(130));
                var l = new Label { Text = frage, Location = new Point(S(12), S(14)), Size = new Size(S(356), S(22)) };
                var t = new TextBox { Text = vorgabe, Location = new Point(S(12), S(42)), Size = new Size(S(356), S(26)) };
                var ok = new Button { Text = "OK", DialogResult = DialogResult.OK, Location = new Point(S(196), S(86)), Size = new Size(S(84), S(30)) };
                var ab = new Button { Text = "Abbrechen", DialogResult = DialogResult.Cancel, Location = new Point(S(284), S(86)), Size = new Size(S(84), S(30)) };
                f.Controls.AddRange(new Control[] { l, t, ok, ab });
                f.AcceptButton = ok; f.CancelButton = ab;
                return f.ShowDialog(this) == DialogResult.OK ? t.Text : null;
            }
        }

        void Hilfe()
        {
            MessageBox.Show(this,
                "So geht's:\n\n" +
                "1. Ordner hinzufügen (Knopf, Ziehen aus dem Explorer oder Rechtsklick auf einen Ordner → „Ordner einfärben …“).\n" +
                "2. Farbe wählen – aus der Palette, über „Eigene Farbe …“ oder als Hex-Wert.\n" +
                "3. Symbol wählen – Windows-Symbol, Emoji oder ein Kürzel wie „HR“.\n" +
                "4. „Farbe anwenden“ klicken.\n\n" +
                "Vorlagen: Häufige Kombinationen als Vorlage speichern und mit einem Klick laden.\n" +
                "Rechtsklick auf eine Vorlage wendet sie direkt an.\n\n" +
                "Hinweise:\n" +
                "• Windows 11 zeigt den Eintrag „Ordner einfärben …“ unter „Weitere Optionen anzeigen“, " +
                "außer das klassische Menü wurde bei der Installation aktiviert.\n" +
                "• Bei mehreren markierten Ordnern landen alle in einem Fenster.\n" +
                "• Auf Netzlaufwerken sehen Kollegen die Farbe ebenfalls.\n" +
                "• Zeigt der Explorer noch das alte Bild: F5 drücken.\n" +
                "• „Ordner auf Standard zurücksetzen“ entfernt Farbe und Symbol wieder.",
                Titel, MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        // ------------------------------------------------ Mehrere Ordner aus dem Explorer empfangen
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try { Native.ChangeWindowMessageFilterEx(Handle, Native.WM_COPYDATA, 1, IntPtr.Zero); } catch { }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == Native.WM_COPYDATA)
            {
                try
                {
                    var cds = (Native.COPYDATASTRUCT)Marshal.PtrToStructure(m.LParam, typeof(Native.COPYDATASTRUCT));
                    if (cds.dwData == Native.KENNUNG)
                    {
                        string p = Marshal.PtrToStringUni(cds.lpData, cds.cbData / 2).TrimEnd('\0');
                        OrdnerHinzu(new[] { p });
                        m.Result = (IntPtr)1; return;
                    }
                }
                catch { }
            }
            base.WndProc(ref m);
        }
    }

    // ------------------------------------------------------------------ Start
    static class Programm
    {
        [STAThread]
        static int Main(string[] args)
        {
            // Werkzeug-Modi (für Build/Test)
            if (args.Length >= 2 && args[0] == "--ico")
            {
                var s = new Stil { Farbe = Color.FromArgb(0x1E, 0x88, 0xE5), Typ = SymbolTyp.Keins };
                Renderer.SpeichereIco(s, args[1]); return 0;
            }
            if (args.Length >= 2 && args[0] == "--test")
            {
                TestBild(args[1]); return 0;
            }

            try { Native.SetProcessDPIAware(); } catch { }
            bool neu;
            using (var mtx = new Mutex(true, "Local\\OrdnerFarbe_Einzelstart", out neu))
            {
                if (!neu && args.Length > 0 && AnVorhandeneSenden(args)) return 0;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.ThreadException += (s, e) =>
                    MessageBox.Show("Unerwarteter Fehler:\n\n" + e.Exception.Message, HauptFenster.Titel, MessageBoxButtons.OK, MessageBoxIcon.Error);
                Application.Run(new HauptFenster(args));
                GC.KeepAlive(mtx);
            }
            return 0;
        }

        static bool AnVorhandeneSenden(string[] args)
        {
            for (int versuch = 0; versuch < 50; versuch++)
            {
                IntPtr h = Native.FindWindow(null, HauptFenster.Titel);
                if (h != IntPtr.Zero)
                {
                    bool alle = true;
                    foreach (var a in args)
                    {
                        byte[] b = Encoding.Unicode.GetBytes(a + "\0");
                        IntPtr mem = Marshal.AllocHGlobal(b.Length);
                        try
                        {
                            Marshal.Copy(b, 0, mem, b.Length);
                            var cds = new Native.COPYDATASTRUCT { dwData = Native.KENNUNG, cbData = b.Length, lpData = mem };
                            if (Native.SendMessage(h, Native.WM_COPYDATA, IntPtr.Zero, ref cds) == IntPtr.Zero) alle = false;
                        }
                        finally { Marshal.FreeHGlobal(mem); }
                    }
                    if (!alle) return false;
                    if (Native.IsIconic(h)) Native.ShowWindow(h, 9);
                    Native.SetForegroundWindow(h);
                    return true;
                }
                Thread.Sleep(100);
            }
            return false;
        }

        static void TestBild(string pfad)
        {
            var stile = new List<Stil>();
            string[] farben = { "#F4C542", "#1E88E5", "#E53935", "#43A047", "#5E35B1", "#FB8C00", "#757575", "#CFD8DC" };
            string[] texte = { "", "HR", "TN", "AB", "1", "2027", "GU", "OK" };
            for (int i = 0; i < farben.Length; i++)
            {
                var s = new Stil(); Color c; VorlagenSpeicher.AusHex(farben[i], out c); s.Farbe = c;
                s.Typ = texte[i] == "" ? SymbolTyp.Keins : SymbolTyp.Text; s.Symbol = texte[i]; stile.Add(s);
            }
            using (var bmp = new Bitmap(8 * 140, 140 + 60))
            using (var g = Graphics.FromImage(bmp))
            {
                g.Clear(Color.White);
                for (int i = 0; i < stile.Count; i++)
                {
                    using (var b = Renderer.Ordner(stile[i], 128)) g.DrawImage(b, i * 140 + 6, 6);
                    using (var b = Renderer.Ordner(stile[i], 48)) g.DrawImage(b, i * 140 + 6, 140);
                    using (var b = Renderer.Ordner(stile[i], 32)) g.DrawImage(b, i * 140 + 60, 148);
                    using (var b = Renderer.Ordner(stile[i], 16)) g.DrawImage(b, i * 140 + 100, 156);
                }
                bmp.Save(pfad, ImageFormat.Png);
            }
        }
    }
}
