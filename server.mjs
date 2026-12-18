// Agent-Büro: zeigt deine T3-Code-Agents als Figuren in einem Büro.
// Start:  node server.mjs   [--db <Pfad zu statev2.sqlite>] [--port 4747] [--stunden 12]
// Braucht Node 22.13 oder neuer und npm ci.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { AI_THREAD_TITLE, createOfficeAi, officeModels } from "./office-ai.mjs";

const HERE = import.meta.dirname;
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const PORT = Number(arg("port", 4747));
const HOURS = Number(arg("stunden", 12));
const DB_PATH = arg(
  "db",
  path.join(process.env.T3CODE_HOME ?? path.join(os.homedir(), ".t3"), "userdata", "statev2.sqlite"),
);
const MAX_THREADS = 40;
const SETTINGS_PATH = process.env.BUERO_SETTINGS ?? path.join(HERE, "settings.json"); // Skins, Themes, Namen und Sprache bleiben hier dauerhaft erhalten
const SETTINGS_MAX = 4_000_000;
const T3_HOME = path.dirname(path.dirname(path.resolve(DB_PATH)));
const STALE_MS = 10 * 60_000; // MCP-only Agents ohne neue Meldung gelten danach als "unbekannt"

// ---------------------------------------------------------------- T3-Datenbank (nur lesend)
let db = null;
function openDb() {
  if (db) return db;
  if (!fs.existsSync(DB_PATH)) throw new Error(`T3-Datenbank nicht gefunden: ${DB_PATH}`);
  db = new DatabaseSync(DB_PATH, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 2000");
  return db;
}

const P = "orchestration_v2_projection_";
const ACTIVE = "('preparing','starting','running','waiting','queued')";

const RUN_STATUS = {
  preparing: "arbeitet", starting: "arbeitet", running: "arbeitet", waiting: "wartet", queued: "wartet",
  completed: "fertig", rolled_back: "fertig", failed: "fehler", cancelled: "gestoppt", interrupted: "gestoppt",
};
const SUB_STATUS = {
  pending: "wartet", running: "arbeitet", waiting: "wartet", idle: "fertig", completed: "fertig",
  failed: "fehler", cancelled: "gestoppt", interrupted: "gestoppt",
};

const short = (s, n = 90) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const marks = (list) => list.map(() => "?").join(",");

// Letzter Schritt eines Threads: act steuert Bildschirm und Symbol der Figur
const STEP_COLS = `type, status, updated_at,
      substr(json_extract(payload_json,'$.description'),1,200) AS description,
      substr(json_extract(payload_json,'$.input'),1,200) AS input,
      json_extract(payload_json,'$.fileName') AS file,
      json_extract(payload_json,'$.toolName') AS tool,
      json_extract(payload_json,'$.title') AS title`;
function describeStep(it) {
  const input = typeof it.input === "string" && !it.input.startsWith("{") ? it.input : "";
  switch (it.type) {
    case "command_execution": return ["befehl", short(it.description || `$ ${input}`)];
    case "file_change": return ["code", it.file ? `Bearbeitet ${baseName(it.file)}` : "Bearbeitet Dateien"];
    case "file_search": return ["suche", "Durchsucht den Code"];
    case "web_search": return ["web", "Sucht im Web"];
    case "reasoning": return ["denken", "Denkt nach"];
    case "assistant_message": return ["text", "Schreibt eine Antwort"];
    case "todo_list": case "proposed_plan": return ["plan", "Macht einen Plan"];
    case "subagent": case "thread_created": return ["team", "Verteilt Aufgaben"];
    case "compaction": return ["denken", "Fasst den Verlauf zusammen"];
    case "dynamic_tool": return ["befehl", short(it.title || it.tool || "Nutzt ein Tool")];
    default: return ["denken", it.title ? short(it.title) : null];
  }
}
const baseName = (f) => String(f).split(/[\\/]/).pop();

// Link in die T3-Oberfläche. Liest nur Adresse und Umgebungs-ID, keine Zugangsdaten.
let linkCache = { at: 0, base: null };
function t3Base() {
  if (Date.now() - linkCache.at < 15_000) return linkCache.base;
  let base = null;
  try {
    const dir = path.dirname(DB_PATH);
    const env = fs.readFileSync(path.join(dir, "environment-id"), "utf8").trim();
    const run = JSON.parse(fs.readFileSync(path.join(dir, "server-runtime.json"), "utf8"));
    const u = new URL(run.devUrl ?? run.origin);
    if (env && /^https?:$/.test(u.protocol)) base = `${u.origin}/${encodeURIComponent(env)}/`;
  } catch {} // T3 Code läuft gerade nicht
  linkCache = { at: Date.now(), base };
  return base;
}

function readT3() {
  const d = openDb();
  const since = new Date(Date.now() - HOURS * 3600_000).toISOString();
  const threads = d.prepare(`
    SELECT t.thread_id AS id, t.title, COALESCE(r.provider, t.default_provider) AS provider,
      t.updated_at, t.created_at, r.run_id,
      p.title AS project,
      COALESCE(json_extract(r.payload_json,'$.executedModel'), json_extract(r.payload_json,'$.modelSelection.model'),
        json_extract(t.payload_json,'$.modelSelection.model')) AS model,
      r.status AS run_status
    FROM ${P}threads t LEFT JOIN projection_projects p ON p.project_id = t.project_id
    JOIN ${P}runs r ON r.run_id = (
      SELECT run_id FROM ${P}runs WHERE thread_id = t.thread_id
      ORDER BY (status IN ${ACTIVE}) DESC, (status = 'queued') ASC, ordinal DESC LIMIT 1)
    WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
      AND t.title <> '${AI_THREAD_TITLE}'
      AND COALESCE(json_extract(t.payload_json,'$.lineage.relationshipToParent'),'') <> 'subagent'
      AND (t.updated_at >= ? OR EXISTS (
        SELECT 1 FROM ${P}runs r WHERE r.thread_id = t.thread_id AND r.status IN ${ACTIVE}))
    ORDER BY (r.status IN ${ACTIVE}) DESC, t.updated_at DESC LIMIT ${MAX_THREADS}`).all(since);

  const agents = new Map();
  for (const t of threads) {
    agents.set(`t:${t.id}`, {
      id: `t:${t.id}`, threadId: t.id, parent: null, title: t.title, provider: t.provider, model: t.model,
      project: t.project, source: "t3", rawStatus: t.run_status,
      status: RUN_STATUS[t.run_status] ?? "unbekannt", since: t.updated_at, created: t.created_at,
    });
  }

  // Subagents holen, Ebene für Ebene (Subagents können selbst welche starten)
  let level = [...agents.values()].map((a) => a.threadId);
  for (let depth = 0; depth < 4 && level.length; depth++) {
    const subs = d.prepare(`
      SELECT subagent_id AS id, thread_id, child_thread_id AS child, provider, status, started_at, updated_at,
        json_extract(payload_json,'$.title') AS title,
        substr(json_extract(payload_json,'$.prompt'),1,300) AS prompt,
        json_extract(payload_json,'$.progress') AS progress,
        json_extract(payload_json,'$.parked') AS parked,
        COALESCE(json_extract(payload_json,'$.executedModel'), json_extract(payload_json,'$.modelSelection.model'),
          json_extract(payload_json,'$.model')) AS model
      FROM ${P}subagents
      WHERE thread_id IN (${marks(level)}) AND (updated_at >= ? OR status IN ('pending','running','waiting'))
      ORDER BY started_at`).all(...level, since);
    level = [];
    for (const s of subs) {
      const id = s.child ? `t:${s.child}` : `s:${s.id}`;
      if (s.child && !agents.has(id)) level.push(s.child);
      agents.set(id, {
        id, threadId: s.child, subagentId: s.id, parent: `t:${s.thread_id}`, title: s.title || short(s.prompt, 60) || "Subagent",
        provider: s.provider, model: s.model, project: agents.get(`t:${s.thread_id}`)?.project,
        source: "t3", rawStatus: s.status,
        status: s.parked ? "wartet" : (SUB_STATUS[s.status] ?? "unbekannt"),
        task: s.progress ? short(s.progress) : null, since: s.updated_at, created: s.started_at ?? s.updated_at,
      });
    }
  }

  const ids = [...agents.values()].map((a) => a.threadId).filter(Boolean);
  if (ids.length) {
    const waiting = d.prepare(`SELECT thread_id, kind FROM ${P}runtime_requests
      WHERE status = 'pending' AND thread_id IN (${marks(ids)})`).all(...ids);
    for (const w of waiting) {
      const a = agents.get(`t:${w.thread_id}`);
      if (a) { a.status = "braucht dich"; a.task = w.kind === "user_input" ? "Hat eine Frage an dich" : "Wartet auf deine Freigabe"; }
    }
  }
  const runs = new Map(threads.map((t) => [t.id, t.run_id]));
  const latestStep = d.prepare(`SELECT ${STEP_COLS} FROM ${P}turn_items WHERE thread_id = ?
    AND (? IS NULL OR run_id = ?) ORDER BY ordinal DESC LIMIT 1`);
  for (const a of agents.values()) {
    if (a.status !== "arbeitet" || !a.threadId) continue;
    const run = runs.get(a.threadId) ?? null;
    const it = latestStep.get(a.threadId, run, run);
    if (!it) continue;
    const [act, text] = describeStep(it);
    a.act = act; a.task ??= text; a.stepAt = it.updated_at;
  }
  return { agents: [...agents.values()], warnings: fileConflicts(d, [...agents.values()]), meetings: agentTalks(d, agents) };
}

// Agents, die sich in den letzten 3 Minuten geschrieben haben, sitzen zusammen im Meeting.
// Der erste Auftrag an einen Thread zählt nicht, sonst wäre jeder neue Subagent gleich im Meeting.
function agentTalks(d, agents) {
  const busy = [...agents.values()].filter((a) => a.threadId && ["arbeitet", "wartet", "braucht dich"].includes(a.status));
  const ids = new Map(busy.map((a) => [a.threadId, a.id]));
  if (ids.size < 2) return [];
  const since = new Date(Date.now() - 3 * 60_000).toISOString();
  const rows = d.prepare(`SELECT m.thread_id AS t, json_extract(m.payload_json,'$.senderThreadId') AS sender, m.created_at AS at
    FROM ${P}messages m WHERE m.thread_id IN (${marks([...ids.keys()])}) AND m.role = 'user' AND m.created_at >= ?
      AND json_extract(m.payload_json,'$.createdBy') = 'agent'
      AND EXISTS (SELECT 1 FROM ${P}messages e WHERE e.thread_id = m.thread_id AND e.created_at < m.created_at)
    ORDER BY m.created_at`).all(...ids.keys(), since);
  const groups = [];
  for (const row of rows) {
    const pair = [ids.get(row.t), ids.get(row.sender)];
    if (!pair[0] || !pair[1] || pair[0] === pair[1]) continue;
    const hit = groups.filter((g) => pair.some((id) => g.has(id)));
    const merged = new Set([...pair, ...hit.flatMap((g) => [...g])]);
    for (const g of hit) groups.splice(groups.indexOf(g), 1);
    groups.push(merged);
  }
  return groups.map((g) => { const list = [...g].sort(); return { id: `t3:${list[0]}`, topic: "Absprache", ids: list }; });
}

// Zwei laufende Agents, die in den letzten 15 Minuten dieselbe Datei im selben Ordner geändert haben
function fileConflicts(d, agents) {
  const since = new Date(Date.now() - 15 * 60_000).toISOString(), touched = new Map();
  for (const a of agents) {
    if (!a.threadId || !["arbeitet", "wartet", "braucht dich"].includes(a.status)) continue;
    const t = d.prepare(`SELECT json_extract(t.payload_json,'$.worktreePath') AS worktree, p.workspace_root AS root
      FROM ${P}threads t LEFT JOIN projection_projects p ON p.project_id = t.project_id WHERE t.thread_id = ?`).get(a.threadId);
    const base = t?.worktree || t?.root || "";
    const rows = d.prepare(`SELECT json_extract(payload_json,'$.fileName') AS file, json_extract(payload_json,'$.changes') AS changes
      FROM ${P}turn_items WHERE thread_id = ? AND type = 'file_change' AND updated_at >= ? ORDER BY ordinal DESC LIMIT 60`).all(a.threadId, since);
    for (const row of rows) {
      const files = row.changes ? JSON.parse(row.changes).map((c) => c.path) : [row.file];
      for (const f of files) {
        if (!f) continue;
        const full = path.resolve(base || "/", f);
        if (!touched.has(full)) touched.set(full, new Set());
        touched.get(full).add(a.id);
      }
    }
  }
  return [...touched].filter(([, ids]) => ids.size > 1).slice(0, 5).map(([file, ids]) => ({ file: baseName(file), ids: [...ids] }));
}

function readChat(id) {
  const reported = reports.get(id);
  if (reported) return { files: [], messages: reported.log.map((l) => ({ role: "assistant", text: l.text, at: l.at })) };
  const d = openDb();
  if (id.startsWith("s:")) {
    const s = d.prepare(`SELECT json_extract(payload_json,'$.prompt') AS prompt, json_extract(payload_json,'$.result') AS result,
      started_at, completed_at FROM ${P}subagents WHERE subagent_id = ?`).get(id.slice(2));
    if (!s) return { files: [], messages: [] };
    return { files: [], messages: [{ role: "user", text: s.prompt, at: s.started_at }, { role: "assistant", text: s.result, at: s.completed_at }].filter((m) => m.text) };
  }
  const tid = id.slice(2);
  const messages = d.prepare(`SELECT role, substr(json_extract(payload_json,'$.text'),1,6000) AS text, created_at AS at
    FROM ${P}messages WHERE thread_id = ? AND role IN ('user','assistant')
    ORDER BY created_at DESC, message_id DESC LIMIT 60`).all(tid).filter((m) => m.text);
  const steps = d.prepare(`SELECT ${STEP_COLS}, COALESCE(json_extract(payload_json,'$.startedAt'), updated_at) AS at
    FROM ${P}turn_items WHERE thread_id = ? AND type IN ('command_execution','file_change','file_search','web_search','dynamic_tool','todo_list','subagent')
    ORDER BY ordinal DESC LIMIT 120`).all(tid).map((it) => {
    const [act, text] = describeStep(it);
    return { role: "step", act, text, at: it.at, status: SUB_STATUS[it.status] };
  });
  // Beide Listen sind begrenzt: nur den Zeitraum zeigen, den beide abdecken
  const start = [messages.length === 60 && messages.at(-1).at, steps.length === 120 && steps.at(-1).at].filter(Boolean).sort().at(-1) ?? "";
  const all = [...messages, ...steps].filter((m) => m.at >= start).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const files = d.prepare(`SELECT json_extract(payload_json,'$.fileName') AS file, SUM(json_extract(payload_json,'$.additions')) AS plus,
      SUM(json_extract(payload_json,'$.deletions')) AS minus, MAX(ordinal) AS o
    FROM ${P}turn_items WHERE thread_id = ? AND type = 'file_change' AND status = 'completed' GROUP BY file ORDER BY o DESC LIMIT 12`).all(tid)
    .filter((f) => f.file).map((f) => ({ file: baseName(f.file), path: f.file, plus: f.plus ?? 0, minus: f.minus ?? 0 }));
  return { files, messages: all };
}

// ---------------------------------------------------------------- Meldungen per MCP
const reports = new Map(); // "m:<name>" -> Meldung
const STATUS = ["arbeitet", "wartet", "braucht dich", "fertig", "fehler"];
const TOOLS = [
  {
    name: "agent_melden",
    description: "Meldet einen Agent im Agent-Büro an oder aktualisiert ihn. Rufe es auf, wenn du einen Subagent startest, wenn sich seine Aufgabe ändert und wenn er fertig ist. Gib thread_id an, wenn du sie kennst.",
    inputSchema: {
      type: "object", required: ["name", "status"],
      properties: {
        name: { type: "string", description: "Vorname der Figur, z. B. Maja. Pro Agent immer derselbe." },
        status: { type: "string", enum: STATUS },
        rolle: { type: "string", description: "Fachrolle, z. B. Frontend oder Tests" },
        aufgabe: { type: "string", description: "Woran er gerade arbeitet, ein kurzer Satz" },
        thread_id: { type: "string", description: "T3-Thread-ID des Agents, damit er mit dem echten Chat verknüpft wird" },
        abteilung: { type: "string", enum: ["entwicklung", "research"], description: "In welchem Raum er sitzt. Ohne Angabe entscheidet die Rolle." },
        chef: { type: "string", description: "Name des Agents, der ihn gestartet hat" },
      },
    },
  },
  { name: "meeting_starten", description: "Öffnet einen Meetingraum, wenn mehrere Agents zusammen an etwas arbeiten. Alle Teilnehmer gehen dorthin. Beende es mit meeting_beenden.",
    inputSchema: { type: "object", required: ["thema", "teilnehmer"], properties: { thema: { type: "string", description: "Worum es geht, höchstens ein paar Wörter" }, teilnehmer: { type: "array", minItems: 2, maxItems: 8, items: { type: "string" }, description: "Namen der Figuren, wie in buero_ansehen" } } } },
  { name: "meeting_beenden", description: "Beendet ein Meeting, der Raum verschwindet wieder.", inputSchema: { type: "object", required: ["thema"], properties: { thema: { type: "string" } } } },
  { name: "agent_entfernen", description: "Nimmt einen per agent_melden angemeldeten Agent aus dem Büro.",
    inputSchema: { type: "object", required: ["name"], properties: { name: { type: "string" } } } },
  { name: "buero_ansehen", description: "Listet alle Agents im Büro mit Status und Aufgabe.", inputSchema: { type: "object", properties: {} } },
  { name: "t3_status", description: "Liefert echte T3-Threads und Subagents mit Laufstatus, Modell, Projekt und Zeitstempeln.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false } },
];
const meetings = new Map(); // Thema -> { topic, names, at }
const MEETING_MS = 30 * 60_000; // vergessene Meetings enden von selbst
const key = (name) => `m:${String(name).trim().toLowerCase()}`;

function callTool(name, a = {}) {
  if (name === "agent_melden") {
    if (typeof a.name !== "string" || !a.name.trim()) throw new Error("name fehlt");
    if (!STATUS.includes(a.status)) throw new Error(`status muss eins davon sein: ${STATUS.join(", ")}`);
    if (!reports.has(key(a.name)) && reports.size >= 200) throw new Error("Das Büro ist voll (200 Meldungen)");
    const old = reports.get(key(a.name));
    const now = new Date().toISOString();
    const r = {
      name: short(a.name, 24), status: a.status, dept: a.abteilung ?? old?.dept, role: a.rolle ? short(a.rolle, 40) : old?.role, task: a.aufgabe ? short(a.aufgabe, 140) : old?.task,
      threadId: a.thread_id ?? old?.threadId, boss: a.chef ?? old?.boss, at: now, created: old?.created ?? now, log: old?.log ?? [],
    };
    r.log = [...r.log, { text: `${a.status}${a.aufgabe ? `: ${short(a.aufgabe, 300)}` : ""}`, status: a.status, at: now }].slice(-60);
    reports.set(key(a.name), r);
    return `${r.name} ist im Büro: ${r.status}`;
  }
  if (name === "meeting_starten") {
    const who = Array.isArray(a.teilnehmer) ? [...new Set(a.teilnehmer.map((n) => String(n).trim().toLowerCase()))].slice(0, 8) : [];
    if (typeof a.thema !== "string" || !a.thema.trim() || who.length < 2) throw new Error("thema und mindestens zwei teilnehmer angeben");
    const known = new Set(getState().agents.map((x) => x.name.toLowerCase())), missing = who.filter((n) => !known.has(n));
    if (missing.length) throw new Error(`Nicht im Büro: ${missing.join(", ")}`);
    if (meetings.size >= 20) throw new Error("Zu viele offene Meetings");
    meetings.set(a.thema.trim().toLowerCase(), { topic: short(a.thema, 40), names: who, at: Date.now() });
    return `Meeting läuft: ${short(a.thema, 40)}`;
  }
  if (name === "meeting_beenden") return meetings.delete(String(a.thema).trim().toLowerCase()) ? "Meeting beendet" : "Kein Meeting mit diesem Thema";
  if (name === "agent_entfernen") return reports.delete(key(a.name)) ? "Entfernt" : "Kein Agent mit diesem Namen angemeldet";
  if (name === "buero_ansehen") {
    const { agents, error } = getState();
    const lines = agents.map((x) => `${x.name}${x.role ? ` (${x.role})` : ""}: ${x.status}${x.task ? `, ${x.task}` : ""}`);
    return [error, ...lines].filter(Boolean).join("\n") || "Niemand da";
  }
  if (name === "t3_status") {
    const { agents, error, now } = getState();
    if (error) throw new Error(error);
    const live = agents.filter((a) => a.source === "t3");
    const counts = {};
    for (const { status } of live) counts[status] = (counts[status] ?? 0) + 1;
    return { source: "t3", updatedAt: now, hours: HOURS, threadLimit: MAX_THREADS, counts, agents: live };
  }
  throw new Error(`Unbekanntes Tool: ${name}`);
}

async function handleMcp(req, res) {
  const mcp = new Server({ name: "agent-buero", version: "0.1.0" }, { capabilities: { tools: {} } });
  mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));
  mcp.setRequestHandler(CallToolRequestSchema, ({ params }) => {
    try {
      const result = callTool(params.name, params.arguments);
      if (params.name !== "t3_status" && params.name !== "buero_ansehen") cache.at = 0;
      if (typeof result === "string") return { content: [{ type: "text", text: result }] };
      return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: e.message }] };
    }
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.once("close", () => { void mcp.close(); });
  await mcp.connect(transport);
  await transport.handleRequest(req, res);
}

// ---------------------------------------------------------------- Beides zusammenführen
const NAMES = "Luis Yuna Maja Ben Kira Jona Ida Oskar Pia Nora Emre Lotte Juri Selma Nils Aylin Bela Frida Henri Zoe Anton Romy Karim Greta Milo Leni Taro Alma Vito Runa Mira Kim Theo Lina Finn Ada Leo Elif Mats Sami Emilia Tom Paul Emma Noah Mia Elias Hanna Felix Lea Jonas Clara Lukas Marie Max Sofia David Lara Moritz Nele Mateo Aria Kenji Amara Omar Leila Ravi Priya Hugo Inès Lars Saga Iker Lucía Tariq Noor Arjun Mei Kofi Ayana Diego Valentina Yusuf Zeynep Pavel Anya Tomas Ilse Rafael Bianca Joon Hana Sven Tilda Malik Amina Enzo Chiara Bruno Nina Otto Fenja Kai Jule Levi Ronja Aaron Merle Jakob Smilla Carlo Wanda Rasmus Edda Linus Thea Matteo Giulia Dario Bea Ivo Mila Kasimir Ylvi Lio Esra Can Defne Mert Ayse Jamal Sara Idris Lilou Basil Ophelia Cosmo Juna Raik Selin Tarek Hira Ilias Mona Quentin Elodie Dorian Fiona Gideon Holly Isak Jorun Konrad Livia Magnus Nova Orla Pepe Rosa Silas Tove Ugo Vera Wim Xenia Yannik Zara Arne Brit Cyril Dilan Eskil Flora Goran Hedda Iwan Jasna Kaja Loris Maren Nando Odin Pola Rune Stine Tjark Uma Viggo Wilma Yara Zeno Alva Bodo Cleo Dante Ebba Fritz Gesa Hamza Ines Jaro Kalle Luna Mika Nuri Olli Pina Rico Senta Timo Ulla Vinz Willa Yves Zola Asta Birk Coco Dina Erik Fee Gil Hjalmar Inka Joscha Keno Lotta Mads Noa".split(" ");
const given = new Map();
function nameFor(id) {
  const reserved = new Set([...reports.values()].map((r) => r.name.toLowerCase())); // vom Orchestrator vergeben
  if (given.has(id) && !reserved.has(given.get(id).toLowerCase())) return given.get(id);
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const used = new Set(given.values());
  for (let i = 0; i < 2000; i++) {
    const n = NAMES[(h + i) % NAMES.length] + (i >= NAMES.length ? ` ${Math.floor(i / NAMES.length) + 1}` : "");
    if (!used.has(n) && !reserved.has(n.toLowerCase())) { given.set(id, n); return n; }
  }
  return "Agent";
}

let cache = { at: 0, value: null };
function getState() {
  if (Date.now() - cache.at < 700) return cache.value;
  let agents = [], warnings = [], talks = [], error = null;
  try { ({ agents, warnings, meetings: talks } = readT3()); }
  catch (e) {
    error = e.message; // z. B. nach einem T3-Update mit neuem Format
    try { db?.close(); } catch {}
    db = null;
  }
  agents.sort((a, b) => (a.created < b.created ? -1 : 1));
  const byThread = new Map(agents.filter((a) => a.threadId).map((a) => [a.threadId, a]));
  const extra = [];
  const idOfReport = new Map();
  for (const [k, r] of reports) {
    const a = r.threadId && byThread.get(r.threadId);
    idOfReport.set(k, a ? a.id : k);
    if (a) { // Status kommt aus T3, Name/Rolle/Aufgabe vom Orchestrator
      a.name = r.name; a.role = r.role; a.dept = r.dept;
      if (r.task && a.status === "arbeitet") a.task = r.task;
    } else {
      const stale = r.status === "arbeitet" && Date.now() - Date.parse(r.at) > STALE_MS;
      extra.push({ id: k, name: r.name, role: r.role, dept: r.dept, title: r.role || r.name, status: stale ? "unbekannt" : r.status, task: r.task, boss: r.boss, parent: null, provider: "MCP", source: "mcp", since: r.at, created: r.created });
    }
  }
  const all = [...agents, ...extra];
  for (const a of all) a.name ??= nameFor(a.id);
  for (const a of extra) if (a.boss) {
    const boss = idOfReport.get(key(a.boss)) ?? all.find((x) => x.name.toLowerCase() === a.boss.toLowerCase())?.id;
    if (boss !== a.id) a.parent = boss ?? null;
  }
  // Angesagte Meetings gehen vor, danach die aus T3 erkannten. Jeder sitzt nur in einem, und Fertige sind raus.
  const seated = new Set(), open = [];
  for (const [k, m] of meetings) {
    if (Date.now() - m.at > MEETING_MS) { meetings.delete(k); continue; }
    open.push({ id: `mcp:${k}`, topic: m.topic, ids: m.names.map((n) => all.find((a) => a.name.toLowerCase() === n)?.id) });
  }
  const rooms = [];
  for (const m of [...open, ...talks]) {
    const ids = m.ids.filter((id) => id && !seated.has(id) && !["fertig", "gestoppt"].includes(all.find((a) => a.id === id)?.status));
    if (ids.length < 2) continue;
    ids.forEach((id) => seated.add(id));
    rooms.push({ ...m, ids });
  }
  const base = t3Base();
  if (base) for (const a of all) if (a.threadId) a.href = base + encodeURIComponent(a.threadId);
  cache = { at: Date.now(), value: { agents: all, names: NAMES, warnings, meetings: rooms, error, t3: !!base, now: new Date().toISOString() } };
  return cache.value;
}

// ---------------------------------------------------------------- HTTP, nur auf diesem Rechner
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const officeAi = createOfficeAi(T3_HOME, {
  scratchProject: (directory) => openDb().prepare(
    "SELECT project_id FROM projection_projects WHERE workspace_root = ? AND deleted_at IS NULL",
  ).get(directory)?.project_id,
  chatThreads: () => openDb().prepare(`SELECT thread_id FROM ${P}threads WHERE title = ? AND deleted_at IS NULL`).all(AI_THREAD_TITLE).map((row) => row.thread_id),
});

const server = http.createServer(async (req, res) => {
  const json = (code, body) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  // Fremde Webseiten dürfen deine Chats nicht über den Browser abfragen
  let originHost = null;
  try { originHost = req.headers.origin ? new URL(req.headers.origin).host : null; } catch { originHost = "ungueltig"; }
  if (!LOCAL.test(req.headers.host ?? "") || (originHost !== null && !LOCAL.test(originHost))) return json(403, { error: "Nur lokal erreichbar" });

  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/mcp") {
      if (req.method !== "POST") { res.writeHead(405, { allow: "POST" }); return res.end(); }
      await handleMcp(req, res);
      return;
    }
    if (url.pathname === "/api/office-ai/models" && req.method === "GET") return json(200, { models: await officeModels(T3_HOME) });
    if (url.pathname === "/api/office-ai" && req.method === "POST") {
      if (originHost !== req.headers.host || !/^application\/json\b/.test(req.headers["content-type"] ?? "")) return json(403, { error: "Nur aus dem Büro erreichbar." });
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 16_000) return json(413, { error: "Nachricht zu groß." });
      }
      const body = JSON.parse(raw);
      if (body.close === true) { await officeAi.close(body.id); return json(200, {}); }
      return json(200, await officeAi.send(body));
    }
    if (url.pathname === "/api/settings" && req.method === "PUT") {
      if (originHost !== req.headers.host || !/^application\/json\b/.test(req.headers["content-type"] ?? "")) return json(403, { error: "Nur aus dem Büro erreichbar." });
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > SETTINGS_MAX) return json(413, { error: "Einstellungen zu groß." });
      }
      const settings = JSON.parse(raw);
      if (!settings || typeof settings !== "object" || Array.isArray(settings)) return json(400, { error: "Ungültige Einstellungen." });
      fs.writeFileSync(`${SETTINGS_PATH}.tmp`, JSON.stringify(settings));
      fs.renameSync(`${SETTINGS_PATH}.tmp`, SETTINGS_PATH);
      return json(200, {});
    }
    if (req.method !== "GET") return json(405, { error: "Nur GET" });
    if (url.pathname === "/api/settings") return json(200, fs.existsSync(SETTINGS_PATH) ? JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8")) : {});
    if (url.pathname === "/api/state") return json(200, getState());
    if (url.pathname === "/api/chat") return json(200, readChat(url.searchParams.get("id") ?? ""));
    if (url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(fs.readFileSync(path.join(HERE, "index.html")));
    }
    json(404, { error: "Gibt es nicht" });
  } catch (e) {
    if (res.headersSent) res.destroy();
    else json(500, { error: e.message });
  }
});
server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} ist belegt. Nimm einen anderen: node server.mjs --port 4748` : e.message);
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(`\n  Agent-Büro:  http://localhost:${PORT}\n  MCP:         http://localhost:${PORT}/mcp\n  Datenbank:   ${DB_PATH}`);
  const { agents, error } = getState();
  if (error) console.log(`\n  Achtung: ${error}\n  Mit --db <Pfad> kannst du eine andere Datei angeben. MCP-Meldungen gehen trotzdem.`);
  else {
    console.log(`\n  ${agents.length} Agents aus den letzten ${HOURS} Stunden:`);
    for (const a of agents) console.log(`   ${a.parent ? "  └ " : "• "}${a.name.padEnd(9)} ${a.status.padEnd(13)} ${short(a.title, 60)}`);
  }
});
