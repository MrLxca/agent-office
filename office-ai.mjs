import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const AI_THREAD_TITLE = "Agent-Buero-KI-Chat";
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;
const CHAT_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const COLOR = /^#[0-9a-f]{6}$/i;
const FIELDS = ["skin", "hair", "shirt", "pants"];
const WIDTH = 24, HEIGHT = 36;
const THEME_KEYS = ["bg", "panel", "raise", "line", "ink", "dim", "need", "work", "bad", "bar", "shade", "accent", "accentLine", "bubble"];
const LANGUAGES = ["de", "en"];
const GENDERS = ["m", "w"];
const rows = { type: ["array", "null"], items: { type: "string" } };
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["reply", "nameRule", "names", "skinForName", "pixelSkin", "skinGender", "theme", "namePack", "language"],
  properties: {
    reply: { type: "string" },
    nameRule: { type: ["string", "null"] },
    names: { type: ["array", "null"], items: { type: "string" } },
    skinForName: {
      type: ["object", "null"], additionalProperties: false, required: ["name", ...FIELDS],
      properties: Object.fromEntries(["name", ...FIELDS].map((key) => [key, { type: "string" }])),
    },
    pixelSkin: {
      type: ["object", "null"], additionalProperties: false, required: ["name", "palette", "front", "back"],
      properties: { name: { type: "string" }, palette: { type: "array", items: { type: "string" } }, front: rows, back: rows },
    },
    theme: {
      type: ["object", "null"], additionalProperties: false, required: ["name", ...THEME_KEYS],
      properties: Object.fromEntries(["name", ...THEME_KEYS].map((key) => [key, { type: "string" }])),
    },
    namePack: {
      type: ["object", "null"], additionalProperties: false, required: ["name", "names", "gender"],
      properties: { name: { type: "string" }, names: { type: "array", items: { type: "string" } }, gender: { type: ["string", "null"], enum: [...GENDERS, null] } },
    },
    language: { type: ["string", "null"], enum: [...LANGUAGES, null] },
    skinGender: { type: ["string", "null"], enum: [...GENDERS, null] },
  },
};

// Zeilen aus Palettenziffern (0-f) und "." für transparent, gepackt als 6 Zeichen pro Pixel wie im Büro.
// Kleine Modelle verzählen sich oft um ein paar Zeichen. Deshalb werden Zeilen aufgefüllt oder gekürzt, unbekannte Zeichen bleiben transparent.
function packRows(lines, palette) {
  if (!Array.isArray(lines)) return null;
  let packed = "", filled = 0;
  for (let y = 0; y < HEIGHT; y++) {
    const line = typeof lines[y] === "string" ? lines[y] : "";
    for (let x = 0; x < WIDTH; x++) {
      const color = /^[0-9a-f]$/i.test(line[x] ?? "") ? palette[parseInt(line[x], 16)] : null;
      if (color) filled++;
      packed += color ? color.slice(1).toLowerCase() : "------";
    }
  }
  return filled ? packed : null;
}

function readPixelSkin(skin) {
  if (typeof skin?.name !== "string" || !skin.name.trim() || !Array.isArray(skin.palette)) return null;
  const palette = skin.palette.slice(0, 16).map((color) => COLOR.test(color) ? color : null);
  const front = packRows(skin.front, palette);
  if (!front) return null;
  return { name: skin.name.trim().slice(0, 120), front, back: skin.back ? packRows(skin.back, palette) : null };
}

function readTheme(theme) {
  if (typeof theme?.name !== "string" || !theme.name.trim() || !THEME_KEYS.every((key) => COLOR.test(theme[key]))) return null;
  return { name: theme.name.trim().slice(0, 60), ...Object.fromEntries(THEME_KEYS.map((key) => [key, theme[key].toLowerCase()])) };
}

function readNamePack(pack) {
  const names = Array.isArray(pack?.names) ? pack.names.filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim().slice(0, 120)).slice(0, 200) : [];
  return typeof pack?.name === "string" && pack.name.trim() && names.length ? { name: pack.name.trim().slice(0, 60), names, gender: GENDERS.includes(pack.gender) ? pack.gender : "" } : null;
}

function command(home, cwd, args, input = "") {
  const windows = process.platform === "win32";
  const cli = path.join(home, "bin", windows ? "t3.cmd" : "t3");
  return new Promise((resolve, reject) => {
    // Arguments are fixed flags or allowlisted T3 IDs. User text travels on stdin.
    const child = windows
      ? spawn("cmd.exe", ["/d", "/v:off", "/s", "/c", '""%OFFICE_T3_CLI%" ' + args.join(" ") + '"'], {
        cwd, windowsHide: true, windowsVerbatimArguments: true,
        env: { ...process.env, OFFICE_T3_CLI: cli, T3CODE_HOME: home },
      })
      : spawn(cli, args, { cwd, env: { ...process.env, T3CODE_HOME: home } });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout = (stdout + chunk).slice(-200_000); });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    const timer = setTimeout(() => { child.kill(); reject(new Error("T3 hat zu lange gebraucht.")); }, 150_000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else if (code === 2) reject(new Error("T3 wartet auf eine Eingabe oder Freigabe."));
      else reject(new Error(stderr.trim().slice(-600) || `T3 konnte den Chat nicht ausführen (Code ${code}).`));
    });
  });
}

// T3 bietet in der Befehlszeile kein Löschen für Chats. Darum wird mit einem kurzlebigen Token derselbe Weg genutzt wie in der T3-Oberfläche.
function deleteRequest(socket, requestId, threadId) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.removeEventListener("message", onMessage); reject(new Error("T3 hat das Löschen nicht bestätigt.")); }, 15_000);
    function onMessage({ data }) {
      const message = JSON.parse(String(data));
      if (message.requestId !== requestId) return;
      clearTimeout(timer);
      socket.removeEventListener("message", onMessage);
      if (message.exit?._tag === "Success") resolve(); else reject(new Error("T3 konnte den KI-Chat nicht löschen."));
    }
    socket.addEventListener("message", onMessage);
    socket.send(JSON.stringify({
      _tag: "Request", id: requestId, tag: "orchestration.dispatchCommand", headers: [],
      payload: { type: "thread.delete", commandId: crypto.randomUUID(), threadId },
    }));
  });
}

async function deleteThreads(home, threadIds, run) {
  if (!threadIds.length || !threadIds.every((threadId) => SAFE_ID.test(threadId))) return;
  const { origin } = JSON.parse(await fs.readFile(path.join(home, "userdata", "server-runtime.json"), "utf8"));
  const issued = await run(home, os.tmpdir(), ["auth", "session", "issue", "--scope", "orchestration:read", "--scope", "orchestration:operate", "--ttl", "5m", "--label", "buero-ki", "--token-only"]);
  const socket = new WebSocket(`${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=2`, { headers: { authorization: `Bearer ${issued.split(/\r?\n/).pop().trim()}` } });
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("T3 war zum Löschen nicht erreichbar.")); });
  try {
    for (const [index, threadId] of threadIds.entries()) await deleteRequest(socket, String(index + 1), threadId);
  } finally { socket.close(); }
}

export async function officeModels(home) {
  const read = async (name) => JSON.parse(await fs.readFile(path.join(home, "userdata", name), "utf8"));
  const [settings, { manifest }] = await Promise.all([read("settings.json"), read("model-manifest.json")]);
  return Object.entries(settings.providerInstances ?? {}).filter(([id, provider]) => SAFE_ID.test(id) && provider.enabled !== false)
    .flatMap(([provider, { driver }]) => {
      const current = manifest.currentModels?.[driver] ?? [];
      return (manifest.providers?.[driver]?.models ?? [])
        .filter(({ slug }) => SAFE_ID.test(slug) && (!current.length || current.includes(slug)))
        .map(({ slug, name }) => ({ provider, model: slug, label: `${name ?? slug} · ${provider}` }));
    });
}

// Die Chats laufen im T3-Bereich "No project". lookup liefert dessen Projekt-ID und übrig gebliebene KI-Chats.
const IDLE_MS = 60 * 60_000;
export function createOfficeAi(home, lookup, run = command) {
  const chats = new Map();
  function scratchProject() {
    const projectId = lookup.scratchProject(path.join(home, "scratch"));
    if (!projectId || !SAFE_ID.test(projectId)) throw new Error("Der T3-Bereich „No project“ wurde nicht gefunden. Öffne in T3 einmal einen Chat ohne Projekt.");
    return projectId;
  }
  async function close(id) {
    const chat = chats.get(id);
    if (!chat) return;
    if (chat.busy) { chat.expires = 0; return; }
    if (chat.closing) return chat.closing;
    chat.closing = (async () => {
      await fs.unlink(path.join(chat.dir, "response.json")).catch(() => {});
      await fs.rmdir(chat.dir).catch(() => {});
      chats.delete(id);
      if (chat.threadId) await deleteThreads(home, [chat.threadId], run).catch((error) => console.error("KI-Chat nicht gelöscht:", error.message));
    })();
    try { await chat.closing; } finally { chat.closing = null; }
  }
  setInterval(() => {
    for (const [id, chat] of chats) {
      if (Date.now() >= chat.expires && !chat.busy) void close(id).catch(() => {});
    }
  }, 30_000).unref();
  // Nach einem Serverabbruch bleiben Chats zurück, die niemand mehr nutzt.
  setTimeout(() => {
    if (chats.size) return;
    void deleteThreads(home, lookup.chatThreads(), run).catch((error) => console.error("Alte KI-Chats nicht gelöscht:", error.message));
  }, 5_000).unref();

  async function send({ id, provider, model, message, namesInOffice }) {
    if (typeof id !== "string" || !CHAT_ID.test(id) || typeof message !== "string" || !message.trim() || message.length > 2000) {
      throw new Error("Bitte eine Nachricht mit bis zu 2.000 Zeichen eingeben.");
    }
    if (!(await officeModels(home)).some((item) => item.provider === provider && item.model === model)) {
      throw new Error("Bitte ein verfügbares T3-Modell auswählen.");
    }
    let chat = chats.get(id);
    if (chat?.busy || chat?.closing) throw new Error("Der KI-Chat ist noch beschäftigt.");
    if (chat && (chat.model !== model || chat.provider !== provider)) throw new Error("Für einen Modellwechsel einen neuen Chat öffnen.");
    if (!chat) {
      if (chats.size >= 8) throw new Error("Zu viele offene KI-Chats.");
      chat = { provider, model, busy: true, expires: Date.now() + IDLE_MS };
      chats.set(id, chat);
      try {
        chat.dir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-buero-ki-"));
        await fs.writeFile(path.join(chat.dir, "response.json"), JSON.stringify(SCHEMA));
      } catch (error) {
        chat.busy = false;
        if (chat.dir) await close(id).catch(() => { chat.expires = 0; });
        else chats.delete(id);
        throw error;
      }
    }
    chat.busy = true;
    try {
      if (chat.expires === 0) throw new Error("Der KI-Chat wurde geschlossen.");
      chat.expires = Date.now() + IDLE_MS;
      const args = chat.threadId
        ? ["thread", "send", "--wait", "--json", "--output-schema", "response.json", chat.threadId, "-"]
        : ["thread", "start", "--title", AI_THREAD_TITLE, "--provider", provider, "--model", model, "--wait", "--json", "--output-schema", "response.json", scratchProject(), "-"];
      const prompt = [
        "Du bist der Assistent für das Agent-Büro. Antworte auf Deutsch. Verwende keine Tools und ändere keine Dateien oder T3-Threads.",
        "Du kannst Änderungen an der Anzeige vorschlagen: names ist die gesamte Namensliste, nameRule überschreibt alle sichtbaren Namen.",
        "nameRule ist Klartext und unterstützt {name} und {n}. Für exakt gleiche Namen gib nur den gewünschten Text ein, ohne {n}. Ein Leerstring deaktiviert die Regel.",
        "skinForName ordnet genau einem Anzeigenamen eine Haut-, Haar-, Oberteil- und Hosenfarbe als #RRGGBB zu. Nicht angeforderte Änderungen sind null.",
        `pixelSkin zeichnet einen eigenen Pixel-Skin für genau einen Anzeigenamen. Nutze ihn, wenn der Nutzer etwas Gezeichnetes will, und skinForName nur für reine Farbwechsel. palette hat bis zu 16 Farben als #RRGGBB. front und back haben je genau ${HEIGHT} Zeilen mit je genau ${WIDTH} Zeichen. Jedes Zeichen ist eine Palettenziffer (0-9, a-f) oder . für transparent. back ist die Rückansicht und darf null sein.`,
        "Die Figur steht mittig, Füße auf Zeile 33. Kopf: Zeilen 6 bis 15, Spalten 7 bis 16. Körper: Zeilen 16 bis 24, Spalten 8 bis 15. Beine: Zeilen 25 bis 32. Zeile 0 ist oben, Spalte 0 links. Zeichne keine Umrisslinie, die setzt das Büro selbst.",
        "theme legt ein Design für die Oberfläche an: name plus 14 Farben als #RRGGBB. bg Hintergrund, panel Flächen, raise erhöhte Flächen, line Linien, ink Text, dim Zweittext, need Achtung, work Aktiv, bad Fehler, bar Leisten, shade Schatten und Rahmen, accent Akzent, accentLine Akzentrand, bubble eigene Chat-Nachricht. ink und bg brauchen starken Kontrast.",
        "namePack legt ein Namenpaket an: name, gender (m für Jungennamen, w für Mädchennamen, sonst null) und mindestens fünf Einträge in names. skinGender ist m oder w, wenn der gezeichnete oder gefärbte Skin eindeutig männlich oder weiblich ist, sonst null. language ist de oder en und stellt die Oberfläche um. Alles Nichtgefragte ist null.",
        `Aktuell sichtbare Namen: ${JSON.stringify(Array.isArray(namesInOffice) ? namesInOffice.filter((name) => typeof name === "string").slice(0, 60).map((name) => name.slice(0, 100)) : [])}`,
        `Nachricht: ${message.trim()}`,
      ].join("\n");
      const result = JSON.parse(await run(home, chat.dir, args, prompt));
      if (!SAFE_ID.test(result.threadId ?? "")) throw new Error("T3 hat keine gültige Chat-ID geliefert.");
      chat.threadId = result.threadId;
      const output = result.output;
      if (!output || typeof output.reply !== "string") return { reply: result.reply || "T3 hat keinen Änderungsvorschlag geliefert." };
      const skin = output.skinForName;
      const pixelSkin = output.pixelSkin ? readPixelSkin(output.pixelSkin) : null;
      const invalidPixels = output.pixelSkin && !pixelSkin ? "\n\nDer Pixel-Skin war unvollständig und wurde verworfen. Bitte frag noch einmal." : "";
      return {
        reply: output.reply.slice(0, 4000) + invalidPixels,
        pixelSkin,
        theme: readTheme(output.theme),
        namePack: readNamePack(output.namePack),
        language: LANGUAGES.includes(output.language) ? output.language : null,
        skinGender: GENDERS.includes(output.skinGender) ? output.skinGender : null,
        nameRule: typeof output.nameRule === "string" ? output.nameRule.slice(0, 120) : null,
        names: Array.isArray(output.names) ? output.names.filter((name) => typeof name === "string").slice(0, 500) : null,
        skinForName: typeof skin?.name === "string" && FIELDS.every((field) => COLOR.test(skin[field])) ? skin : null,
      };
    } finally {
      chat.busy = false;
      if (chat.expires === 0) void close(id).catch(() => {});
    }
  }
  return { send, close };
}
