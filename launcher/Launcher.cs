// 听雨园 · 全硬件畅享便携版 无黑框原生桌面启动器 (Windows .NET 4.x 零依赖 WinExe)
// 编译: csc /target:winexe /optimize+ /out:听雨园.exe Launcher.cs
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace TingYuYuanLauncher
{
    static class Program
    {
        static readonly Dictionary<string, string> MimeMap = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            { ".html", "text/html; charset=utf-8" },
            { ".js",   "application/javascript; charset=utf-8" },
            { ".mjs",  "application/javascript; charset=utf-8" },
            { ".css",  "text/css; charset=utf-8" },
            { ".json", "application/json; charset=utf-8" },
            { ".wasm", "application/wasm" },
            { ".ktx2", "image/ktx2" },
            { ".webp", "image/webp" },
            { ".png",  "image/png" },
            { ".jpg",  "image/jpeg" },
            { ".svg",  "image/svg+xml" },
            { ".gz",   "application/gzip" },
            { ".bin",  "application/octet-stream" },
            { ".ico",  "image/x-icon" }
        };

        static volatile bool _running = true;
        static long _lastSeenTicks = DateTime.UtcNow.Ticks;
        static long _byeTicks = 0;
        static bool _hasClient = false;

        static int GetFreePort()
        {
            // Try preferred stable port first so localStorage & HTTP/shader cache persist across launches
            try
            {
                var pref = new TcpListener(IPAddress.Loopback, 19847);
                pref.Start();
                pref.Stop();
                return 19847;
            }
            catch { }
            var tcp = new TcpListener(IPAddress.Loopback, 0);
            tcp.Start();
            int port = ((IPEndPoint)tcp.LocalEndpoint).Port;
            tcp.Stop();
            return port;
        }

        static string FindBrowser()
        {
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] candidates = new string[]
            {
                Path.Combine(pf86, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf,   @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf,   @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(pf86, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(local,@"Google\Chrome\Application\chrome.exe")
            };
            foreach (var c in candidates)
            {
                if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
            }
            return null;
        }

        static void HandleContext(HttpListenerContext ctx, string distFull)
        {
            var req = ctx.Request;
            var res = ctx.Response;
            try
            {
                string rawPath = Uri.UnescapeDataString(req.Url.AbsolutePath ?? "/").TrimStart('/');
                if (rawPath == "__ping")
                {
                    _hasClient = true;
                    Interlocked.Exchange(ref _lastSeenTicks, DateTime.UtcNow.Ticks);
                    Interlocked.Exchange(ref _byeTicks, 0);
                    res.StatusCode = 204;
                    res.Close();
                    return;
                }
                if (rawPath == "__bye")
                {
                    Interlocked.Exchange(ref _byeTicks, DateTime.UtcNow.Ticks);
                    res.StatusCode = 204;
                    res.Close();
                    return;
                }

                _hasClient = true;
                Interlocked.Exchange(ref _lastSeenTicks, DateTime.UtcNow.Ticks);
                Interlocked.Exchange(ref _byeTicks, 0);

                if (string.IsNullOrEmpty(rawPath)) rawPath = "index.html";
                string filePath = Path.GetFullPath(Path.Combine(distFull, rawPath.Replace('/', Path.DirectorySeparatorChar)));

                if (filePath.StartsWith(distFull, StringComparison.OrdinalIgnoreCase) && File.Exists(filePath))
                {
                    string ext = Path.GetExtension(filePath);
                    string mime;
                    res.ContentType = MimeMap.TryGetValue(ext, out mime) ? mime : "application/octet-stream";
                    if (!ext.Equals(".html", StringComparison.OrdinalIgnoreCase))
                        res.Headers.Add("Cache-Control", "public, max-age=86400");
                    else
                        res.Headers.Add("Cache-Control", "no-cache");

                    var fi = new FileInfo(filePath);
                    res.ContentLength64 = fi.Length;
                    res.StatusCode = 200;
                    using (var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 65536))
                    {
                        fs.CopyTo(res.OutputStream, 65536);
                    }
                }
                else
                {
                    res.StatusCode = 404;
                }
                res.Close();
            }
            catch
            {
                try { res.Abort(); } catch { }
            }
        }

        [STAThread]
        static void Main(string[] args)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string distDir = args.Length > 0 ? args[0] : Path.Combine(baseDir, "app");
            string distFull = Path.GetFullPath(distDir);

            if (!File.Exists(Path.Combine(distFull, "index.html")))
            {
                MessageBox.Show("未找到应用资源目录：\n" + distFull + "\n\n请保持 听雨园.exe 与 app 文件夹在同一目录下。", "听雨园 · 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            int port = GetFreePort();
            string prefix = "http://127.0.0.1:" + port + "/";
            var listener = new HttpListener();
            listener.Prefixes.Add(prefix);
            try
            {
                listener.Start();
            }
            catch (Exception ex)
            {
                MessageBox.Show("本地服务启动失败：\n" + ex.Message, "听雨园 · 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            // Async request accept loop
            ThreadPool.QueueUserWorkItem(_ =>
            {
                while (_running && listener.IsListening)
                {
                    try
                    {
                        var ctx = listener.GetContext();
                        ThreadPool.QueueUserWorkItem(__ => HandleContext(ctx, distFull));
                    }
                    catch
                    {
                        if (!_running) break;
                    }
                }
            });

            string url = prefix + "index.html";
            string browser = FindBrowser();
            Process proc = null;
            try
            {
                if (browser != null)
                {
                    string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                    string profileDir = Path.Combine(string.IsNullOrEmpty(localApp) ? Path.GetTempPath() : localApp, @"TingYuYuan\Profile");
                    Directory.CreateDirectory(profileDir);
                    string browserArgs = string.Format(
                        "--app=\"{0}\" --user-data-dir=\"{1}\" --window-size=1440,860 --no-first-run --no-default-browser-check --ignore-gpu-blocklist",
                        url, profileDir);
                    proc = Process.Start(new ProcessStartInfo
                    {
                        FileName = browser,
                        Arguments = browserArgs,
                        UseShellExecute = false
                    });
                }
                else
                {
                    Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("无法打开图形窗口：\n" + ex.Message, "听雨园 · 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                _running = false;
                try { listener.Stop(); } catch { }
                return;
            }

            // Lifecycle watchdog:
            // - Wait up to 45s for first client request.
            // - On /__bye (window close or quality reload), wait 3.5s grace window so quality reload never kills server!
            // - Also exit if heartbeat stops for >18s AND launcher browser process has exited.
            DateTime startTime = DateTime.UtcNow;
            while (_running)
            {
                Thread.Sleep(400);
                DateTime now = DateTime.UtcNow;
                long bye = Interlocked.Read(ref _byeTicks);
                long last = Interlocked.Read(ref _lastSeenTicks);
                bool procDead = false;
                try { procDead = (proc != null && proc.HasExited); } catch { procDead = true; }

                if (bye > 0 && (now - new DateTime(bye, DateTimeKind.Utc)).TotalSeconds >= 3.5)
                {
                    break;
                }
                if (_hasClient && procDead && (now - new DateTime(last, DateTimeKind.Utc)).TotalSeconds >= 12.0)
                {
                    break;
                }
                if (!_hasClient && (now - startTime).TotalSeconds >= 45.0)
                {
                    break;
                }
            }

            _running = false;
            try { listener.Stop(); listener.Close(); } catch { }
        }
    }
}
