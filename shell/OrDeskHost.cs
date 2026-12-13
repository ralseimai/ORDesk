// ORDesk window host: a frameless WebView2 window. The page draws its own border
// and title bar, and asks this host to drag, minimize or close the window.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace OrDesk
{
    static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        static void Main(string[] args)
        {
            SetProcessDPIAware();
            Options options = Options.Parse(args);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new HostForm(options));
        }
    }

    class Options
    {
        public string Url = "";
        public string Title = "ORDesk";
        public string DataDir = "";
        public int X = 100;
        public int Y = 100;
        public int W = 430;
        public int H = 620;

        public static Options Parse(string[] args)
        {
            Options o = new Options();
            foreach (string arg in args)
            {
                if (!arg.StartsWith("--")) continue;
                int eq = arg.IndexOf('=');
                string key = eq < 0 ? arg.Substring(2) : arg.Substring(2, eq - 2);
                string value = eq < 0 ? "" : arg.Substring(eq + 1);
                switch (key)
                {
                    case "url": o.Url = value; break;
                    case "title": o.Title = value; break;
                    case "data": o.DataDir = value; break;
                    case "x": o.X = ToInt(value, o.X); break;
                    case "y": o.Y = ToInt(value, o.Y); break;
                    case "w": o.W = ToInt(value, o.W); break;
                    case "h": o.H = ToInt(value, o.H); break;
                }
            }
            return o;
        }

        private static int ToInt(string text, int fallback)
        {
            int value;
            return int.TryParse(text, out value) ? value : fallback;
        }
    }

    class HostForm : Form
    {
        private const int WM_NCHITTEST = 0x0084;
        private const int WM_NCLBUTTONDOWN = 0x00A1;
        private const int HTCLIENT = 1;
        private const int HTCAPTION = 2;
        private const int WS_THICKFRAME = 0x00040000;

        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();
        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        private readonly Options options;
        private readonly WebView2 web;

        public HostForm(Options options)
        {
            this.options = options;
            Text = options.Title;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = new Rectangle(options.X, options.Y, options.W, options.H);
            MinimumSize = new Size(360, 420);
            BackColor = Color.FromArgb(20, 22, 26);

            web = new WebView2();
            web.Dock = DockStyle.Fill;
            web.DefaultBackgroundColor = Color.FromArgb(20, 22, 26);
            Controls.Add(web);

            Load += delegate { Start(); };
            FormClosed += delegate { Application.Exit(); };
        }

        private async void Start()
        {
            try
            {
                CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(null, options.DataDir);
                await web.EnsureCoreWebView2Async(environment);

                CoreWebView2Settings settings = web.CoreWebView2.Settings;
                settings.AreDefaultContextMenusEnabled = false;
                settings.AreDevToolsEnabled = false;
                settings.IsStatusBarEnabled = false;
                settings.IsZoomControlEnabled = false;

                web.CoreWebView2.WebMessageReceived += OnMessage;
                web.CoreWebView2.NewWindowRequested += OnNewWindow;
                web.CoreWebView2.NavigationCompleted += OnNavigated;
                web.Source = new Uri(options.Url);
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("ORDesk window failed: " + error.Message);
                MessageBox.Show(
                    "ORDesk could not open its window. The Edge WebView2 runtime is needed." + Environment.NewLine + error.Message,
                    "ORDesk");
                Close();
            }
        }

        private void OnNavigated(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (e.IsSuccess) Console.Out.WriteLine("WINDOW_READY");
            else Console.Error.WriteLine("ORDesk page failed to load: " + e.WebErrorStatus);
        }

        private void OnNewWindow(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
            try { Process.Start(e.Uri); } catch { }
        }

        // The page sends plain words: drag, minimize, close.
        private void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string message;
            try { message = e.TryGetWebMessageAsString(); } catch { return; }

            if (message == "drag")
            {
                ReleaseCapture();
                SendMessage(Handle, WM_NCLBUTTONDOWN, HTCAPTION, 0);
            }
            else if (message == "minimize")
            {
                WindowState = FormWindowState.Minimized;
            }
            else if (message == "close")
            {
                Close();
            }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.Style |= WS_THICKFRAME;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int round = 2; // DWMWCP_ROUND, Windows 11 only
            DwmSetWindowAttribute(Handle, 33, ref round, 4);
        }

        // The window has no frame, so the host gives it resize edges.
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST)
            {
                base.WndProc(ref m);
                if ((int)m.Result == HTCLIENT)
                {
                    long packed = m.LParam.ToInt64();
                    Point screen = new Point(
                        unchecked((short)(packed & 0xFFFF)),
                        unchecked((short)((packed >> 16) & 0xFFFF)));
                    Point p = PointToClient(screen);
                    int edge = 6;
                    bool left = p.X < edge;
                    bool right = p.X >= ClientSize.Width - edge;
                    bool top = p.Y < edge;
                    bool bottom = p.Y >= ClientSize.Height - edge;

                    if (top && left) m.Result = (IntPtr)13;
                    else if (top && right) m.Result = (IntPtr)14;
                    else if (bottom && left) m.Result = (IntPtr)16;
                    else if (bottom && right) m.Result = (IntPtr)17;
                    else if (left) m.Result = (IntPtr)10;
                    else if (right) m.Result = (IntPtr)11;
                    else if (top) m.Result = (IntPtr)12;
                    else if (bottom) m.Result = (IntPtr)15;
                }
                return;
            }
            base.WndProc(ref m);
        }
    }
}
