import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

const isWin = platform() === "win32";

/** All app data lives in the user profile, never in the project folder. */
export const dataDir = isWin
  ? join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "ORDesk")
  : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "ordesk");

const configPath = join(dataDir, "config.json");
const chatPath = join(dataDir, "chat.json");
export const modelsCachePath = join(dataDir, "models.json");

mkdirSync(dataDir, { recursive: true });

export type Config = {
  name?: string;
  model?: string;
  /** Key encrypted with Windows DPAPI (only this user account can decrypt it). */
  keyDpapi?: string;
  /** Plain text fallback on systems without DPAPI. */
  keyPlain?: string;
};

export function readConfig(): Config {
  if (!existsSync(configPath)) return {};
  try {
    return JSON.parse(readFileSync(configPath, "utf8")) as Config;
  } catch {
    return {};
  }
}

export function writeConfig(cfg: Config): void {
  writeFileSync(configPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

const PS_ENCRYPT =
  "$s=[Console]::In.ReadToEnd().Trim();$p=ConvertTo-SecureString $s -AsPlainText -Force;ConvertFrom-SecureString $p";
const PS_DECRYPT =
  "$h=[Console]::In.ReadToEnd().Trim();$p=ConvertTo-SecureString $h;$b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($p);[Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)";

/** Run a short PowerShell script and pass the secret on stdin, not on the command line. */
async function runPowerShell(script: string, input: string): Promise<string | null> {
  try {
    const proc = Bun.spawn(
      ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
    );
    proc.stdin.write(input);
    await proc.stdin.end();
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const value = out.trim();
    if (code !== 0 || !value) {
      if (err.trim()) console.error("[ordesk] secure storage: " + err.trim().split("\n")[0]);
      return null;
    }
    return value;
  } catch (error) {
    console.error("[ordesk] secure storage unavailable:", error);
    return null;
  }
}

/** Save the key encrypted where possible, and never leave the old copy behind. */
export async function saveKey(key: string): Promise<Config> {
  const cfg = readConfig();
  delete cfg.keyDpapi;
  delete cfg.keyPlain;

  if (isWin) {
    const encrypted = await runPowerShell(PS_ENCRYPT, key);
    if (encrypted) {
      cfg.keyDpapi = encrypted;
      writeConfig(cfg);
      return cfg;
    }
  }

  cfg.keyPlain = key;
  writeConfig(cfg);
  return cfg;
}

export function clearKey(): void {
  const cfg = readConfig();
  delete cfg.keyDpapi;
  delete cfg.keyPlain;
  writeConfig(cfg);
}

export async function loadKey(): Promise<string | null> {
  const cfg = readConfig();
  if (cfg.keyDpapi) {
    const decrypted = await runPowerShell(PS_DECRYPT, cfg.keyDpapi);
    if (decrypted) return decrypted;
  }
  return cfg.keyPlain ?? null;
}

export function hasKey(): boolean {
  const cfg = readConfig();
  return Boolean(cfg.keyDpapi || cfg.keyPlain);
}

export type ChatMessage = { role: "user" | "assistant"; content: string };

const MAX_MESSAGES = 100;
const MAX_CHARS = 20_000;

/** Read the saved conversation from this computer. Broken or missing files give an empty chat. */
export function readChat(): ChatMessage[] {
  if (!existsSync(chatPath)) return [];
  try {
    const data = JSON.parse(readFileSync(chatPath, "utf8"));
    if (!Array.isArray(data?.messages)) return [];
    return data.messages
      .filter((m: ChatMessage) => (m?.role === "user" || m?.role === "assistant") && typeof m?.content === "string")
      .map((m: ChatMessage) => ({ role: m.role, content: m.content }));
  } catch {
    return [];
  }
}

/** Keep the conversation short, so the file stays small and the next request is not huge. */
export function writeChat(messages: ChatMessage[]): void {
  const keep = messages.slice(-MAX_MESSAGES).map((m) => ({
    role: m.role,
    content: String(m.content).slice(0, MAX_CHARS),
  }));
  writeFileSync(chatPath, JSON.stringify({ savedAt: Date.now(), messages: keep }), { mode: 0o600 });
}

export function clearChatFile(): void {
  try {
    rmSync(chatPath, { force: true });
  } catch {
    /* nothing to remove */
  }
}

export function readName(): string {
  const name = readConfig().name;
  return typeof name === "string" ? name : "";
}

export function saveName(name: string): void {
  const cfg = readConfig();
  cfg.name = name;
  writeConfig(cfg);
}

export function saveModel(model: string): void {
  const cfg = readConfig();
  cfg.model = model;
  writeConfig(cfg);
}
