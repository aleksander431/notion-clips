using System;
using System.Diagnostics;
using System.IO;
using System.Drawing.Imaging;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text;

class Snip {
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

    static void Send(string json) {
        byte[] data = Encoding.UTF8.GetBytes(json);
        var stream = Console.OpenStandardOutput();
        stream.Write(BitConverter.GetBytes(data.Length), 0, 4);
        stream.Write(data, 0, data.Length);
        stream.Flush();
    }

    [STAThread]
    static void Main() {
        try {
            var reader = new BinaryReader(Console.OpenStandardInput());
            int size = reader.ReadInt32();
            if (size < 1 || size > 128) return;
            var request = Encoding.UTF8.GetString(reader.ReadBytes(size)).Replace(" ", "");
            if (request == "{\"command\":\"ping\"}") { Send("{\"ready\":true}"); return; }
            if (request != "{\"command\":\"snip\"}") return;
            Thread.Sleep(350);
            uint before = GetClipboardSequenceNumber();
            Process.Start(new ProcessStartInfo("ms-screenclip:") { UseShellExecute = true });
            for (int i = 0; i < 600; i++) {
                Thread.Sleep(100);
                uint sequence = GetClipboardSequenceNumber();
                if (sequence == before) continue;
                uint pid;
                GetWindowThreadProcessId(GetClipboardOwner(), out pid);
                if (pid == 0) continue;
                var owner = Process.GetProcessById((int)pid).ProcessName;
                if (!String.Equals(owner,"SnippingTool",StringComparison.OrdinalIgnoreCase) &&
                    !String.Equals(owner,"ScreenClippingHost",StringComparison.OrdinalIgnoreCase)) break;
                if (!Clipboard.ContainsImage()) continue;
                using (var image = Clipboard.GetImage())
                using (var bytes = new MemoryStream()) {
                    if (image == null || sequence != GetClipboardSequenceNumber()) continue;
                    image.Save(bytes, ImageFormat.Png);
                    if (bytes.Length > 20*1024*1024) break;
                    var data = bytes.ToArray();
                    for (int j=0; j<data.Length; j+=393216) {
                        Send("{\"chunk\":\"" + Convert.ToBase64String(data,j,Math.Min(393216,data.Length-j)) + "\"}");
                    }
                    Send("{\"done\":true}");
                    return;
                }
            }
            Send("{\"cancel\":true}");
        } catch { Send("{\"error\":true}"); }
    }
}
