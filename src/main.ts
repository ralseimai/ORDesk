import { existsSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { getLastPingAt, isOnboardDone, startServer } from "./server";
import { dataDir, readConfig } from "./store";

const mainSize = { w: Number(process.env.ORDESK_WIDTH) || 430, h: Number(process.env.ORDESK_HEIGHT) || 620 };
const welcomeSize = { w: 440, h: 560 };
const margin = 12;
const setupTimeout = 30 * 60 * 1000;
const shellDir = join(import.meta.dir, "..", "shell");

type Size = { w: number; h: number };
type Point = { x: number; y: number };

function findBrowser(): string | null {
  const override = process.env.ORDESK_BROWSER;
  if (override && existsSync(override)) return override;

  const os = platform();
  const local = process.env.LOCALAPPDATA ?? "";
  const pf = process.env.PROGRAMFILES ?? "";
  const pf86 = process.env["PROGRAMFILES(X86)"] ?? "";

  if (os === "win32") {
    const candidates = [
      join(local, "Google/Chrome/Application/chrome.exe"),
      join(pf, "Google/Chrome/Application/chrome.exe"),
      join(pf86, "Google/Chrome/Application/chrome.exe"),
      join(pf86, "Microsoft/Edge/Application/msedge.exe"),
      join(pf, "Microsoft/Edge/Application/msedge.exe"),
    ];
    return candidates.find((p) => p && existsSync(p)) ?? null;
  }
  if (os === "darwin") {
    const candidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ];
    return candidates.find((p) => existsSync(p)) ?? null;
  }
  const names = ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"];
  for (const name of names) {
    const found = Bun.which(name);
    if (found) return found;
  }
  return null;
}

/**
 * The window host is a small .NET program that shows the page without any window
 * chrome, so ORDesk can draw its own border and title bar. Build it once if needed.
 */
async function prepareHost(): Promise<string | null> {
  if (platform() !== "win32") return null;
  const exe = join(shellDir, "OrDeskHost.exe");
  const core = join(shellDir, "Microsoft.Web.WebView2.Core.dll");
  const forms = join(shellDir, "Microsoft.Web.WebView2.WinForms.dll");
  const loader = join(shellDir, "WebView2Loader.dll");
  if (!existsSync(loader) || !existsSync(forms) || !existsSync(core)) return null;
  if (existsSync(exe)) return exe;

  const source = join(shellDir, "OrDeskHost.cs");
  const csc = join(process.env.WINDIR ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  if (!existsSync(source) || !existsSync(csc)) return null;

  console.log("Building the ORDesk window host...");
  const build = Bun.spawn(
    [
      csc,
      "/nologo",
      "/target:winexe",
      "/platform:x64",
      `/out:${exe}`,
      `/r:${core}`,
      `/r:${forms}`,
      "/r:System.Windows.Forms.dll",
      "/r:System.Drawing.dll",
      source,
    ],
    { cwd: shellDir, stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(build.stdout).text(),
    new Response(build.stderr).text(),
    build.exited,
  ]);
  if (code !== 0 || !existsSync(exe)) {
    console.error("Cannot build the window host. ORDesk will use a browser window instead.");
    console.error((err || out).trim());
    return null;
  }
  return exe;
}

/** The free space on the desktop, so windows can be centered or put in a corner. */
async function workingArea(): Promise<{ x: number; y: number; w: number; h: number } | null> {
  try {
    if (platform() === "win32") {
      const script =
        "Add-Type -AssemblyName System.Windows.Forms;$a=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea;Write-Output \"$($a.X) $($a.Y) $($a.Width) $($a.Height)\"";
      const proc = Bun.spawn(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        { stdout: "pipe", stderr: "ignore" },
      );
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      const [x, y, w, h] = out.trim().split(/\s+/).map(Number);
      if ([x, y, w, h].every(Number.isFinite)) return { x, y, w, h };
    }
  } catch {
    /* fall back to the window manager's choice */
  }
  return null;
}

const token = crypto.randomUUID();
const server = startServer(token);
const base = `http://127.0.0.1:${server.port}`;

let closing = false;
function shutdown(code = 0): never {
  if (!closing) {
    closing = true;
    server.stop(true);
  }
  process.exit(code);
}

/** Stop the server when the open window closes (the page pings every few seconds). */
function watchWindow(window: { exited: Promise<number> }) {
  window.exited.then(async () => {
    await Bun.sleep(1500);
    const ping = getLastPingAt();
    if (!ping || Date.now() - ping > 5000) shutdown(0);
  });
}

function launchHost(host: string, path: string, title: string, size: Size, position?: Point) {
  const args = [
    host,
    `--url=${base}${path}#t=${token}`,
    `--title=${title}`,
    `--data=${join(dataDir, "window")}`,
    `--w=${size.w}`,
    `--h=${size.h}`,
  ];
  if (position) args.push(`--x=${position.x}`, `--y=${position.y}`);
  return Bun.spawn(args, { stdout: "ignore", stderr: "ignore" });
}

function launchBrowser(browser: string, path: string, size: Size, profile: string, position?: Point) {
  const args = [
    `--app=${base}${path}#t=${token}`,
    `--user-data-dir=${join(dataDir, profile)}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=Translate,MediaRouter,OptimizationHints",
    `--window-size=${size.w},${size.h}`,
  ];
  if (position) args.push(`--window-position=${position.x},${position.y}`);
  return Bun.spawn([browser, ...args], { stdout: "ignore", stderr: "ignore" });
}

function corner(area: { x: number; y: number; w: number; h: number } | null): Point | undefined {
  if (!area) return undefined;
  return {
    x: Math.max(0, area.x + area.w - mainSize.w - margin),
    y: Math.max(0, area.y + area.h - mainSize.h - margin),
  };
}

function center(area: { x: number; y: number; w: number; h: number } | null): Point | undefined {
  if (!area) return undefined;
  return {
    x: Math.max(0, area.x + Math.round((area.w - welcomeSize.w) / 2)),
    y: Math.max(0, area.y + Math.round((area.h - welcomeSize.h) / 2)),
  };
}

const browser = findBrowser();
const host = await prepareHost();
const area = await workingArea();
const cfg = readConfig();
const needsSetup = !cfg.name || !(cfg.keyDpapi || cfg.keyPlain);

console.log(`ORDesk listening on 127.0.0.1:${server.port}`);
console.log(`Name, key and chat stay in: ${dataDir}`);
console.log(host ? "Window: ORDesk draws its own frame." : "Window: browser app mode (no frame of its own).");

function openWelcome() {
  if (host) return launchHost(host, "/welcome", "Welcome to ORDesk", welcomeSize, center(area));
  if (browser) return launchBrowser(browser, "/welcome", welcomeSize, "browser-welcome", center(area));
  return null;
}

function openMain() {
  if (host) return launchHost(host, "/", "ORDesk", mainSize, corner(area));
  if (browser) return launchBrowser(browser, "/", mainSize, "browser", corner(area));
  return null;
}

if (!host && !browser) {
  console.error("No window can be opened. Use a .NET Framework 4 with the WebView2 runtime, or set ORDESK_BROWSER to a browser path:");
  console.log(`${base}${needsSetup ? "/welcome" : "/"}#t=${token}`);
} else if (needsSetup) {
  const welcome = openWelcome();
  let welcomeClosed = false;
  welcome?.exited.then(() => {
    welcomeClosed = true;
  });

  // The welcome window is done when the page says so. Then swap it for the main window.
  const waitStart = Date.now();
  while (!isOnboardDone() && !closing && !welcomeClosed && Date.now() - waitStart < setupTimeout) {
    await Bun.sleep(400);
  }
  welcome?.kill();
  await Bun.sleep(400);
  if (!closing && isOnboardDone()) {
    const main = openMain();
    if (main) watchWindow(main);
  } else if (!closing) {
    // The setup window closed before the setup was done, so ORDesk stops too.
    shutdown(0);
  }
} else {
  const main = openMain();
  if (main) watchWindow(main);
}

// Stop the server when no window is left.
const startedAt = Date.now();
setInterval(() => {
  const ping = getLastPingAt();
  if (ping === 0) {
    if (Date.now() - startedAt > 300_000) shutdown(0);
    return;
  }
  if (Date.now() - ping > 30_000) shutdown(0);
}, 5_000);

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
