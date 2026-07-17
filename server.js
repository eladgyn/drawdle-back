import express from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORDS_PATH = path.join(__dirname, "words.json");
const DRAWINGS_DIR = path.join(__dirname, "drawings");
const ADMIN_KEY = process.env.ADMIN_KEY || "change-me";
// Optional shared secret for your friend group. Leave PARTY_KEY unset locally
// for easy testing; set it before deploying somewhere public so random
// internet traffic can't post into (or read) your gallery.
const PARTY_KEY = process.env.PARTY_KEY || "";
const PORT = process.env.PORT || 3000;
const MAX_DRAWINGS_PER_DAY = 200; // sanity cap, not a hard limit you should ever hit

const app = express();
app.use(express.json({ limit: "5mb" })); // drawings are base64 PNGs, default 100kb limit is too small

// Basic CORS so this also works if you ever do an HTML5 export of the game.
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "Content-Type, X-Admin-Key, X-Party-Key");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

function loadWords() {
  const raw = fs.readFileSync(WORDS_PATH, "utf-8");
  const words = JSON.parse(raw);
  if (!Array.isArray(words) || words.length === 0) {
    throw new Error("words.json must contain a non-empty array");
  }
  return words;
}

function saveWords(words) {
  fs.writeFileSync(WORDS_PATH, JSON.stringify(words, null, 2));
}

// Deterministic pick: same date always maps to the same word, for everyone,
// without needing a database. Uses a stable hash of the date string.
function wordForDate(dateStr, words) {
  const hash = crypto.createHash("sha256").update(dateStr).digest();
  const index = hash.readUInt32BE(0) % words.length;
  return words[index];
}

function isValidDate(dateStr) {
  return /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
}

function requireAdmin(req, res, next) {
  if (req.headers["x-admin-key"] !== ADMIN_KEY) {
    return res.status(401).json({ error: "unauthorized" });
  }
  next();
}

// If PARTY_KEY is set, every /api/drawings request must include a matching
// X-Party-Key header. If PARTY_KEY is left unset, this is a no-op (open),
// which is convenient for local testing but NOT recommended once deployed.
function requireParty(req, res, next) {
  if (!PARTY_KEY) return next();
  if (req.headers["x-party-key"] !== PARTY_KEY) {
    return res.status(401).json({ error: "unauthorized" });
  }
  next();
}

function slugify(name) {
  const slug = String(name)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "anonymous";
}

function dayDir(dateStr) {
  return path.join(DRAWINGS_DIR, dateStr);
}

function loadIndex(dateStr) {
  const indexPath = path.join(dayDir(dateStr), "index.json");
  if (!fs.existsSync(indexPath)) return [];
  try {
    return JSON.parse(fs.readFileSync(indexPath, "utf-8"));
  } catch {
    return [];
  }
}

function saveIndex(dateStr, entries) {
  fs.writeFileSync(path.join(dayDir(dateStr), "index.json"), JSON.stringify(entries, null, 2));
}

// GET /api/word?date=YYYY-MM-DD  -> { date, word }
app.get("/api/word", (req, res) => {
  const dateStr = req.query.date;
  if (!dateStr || !isValidDate(String(dateStr))) {
    return res.status(400).json({ error: "date must be YYYY-MM-DD" });
  }
  try {
    const words = loadWords();
    const word = wordForDate(dateStr, words);
    res.json({ date: dateStr, word });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/words  (admin) -> full word list, for review
app.get("/api/words", requireAdmin, (req, res) => {
  try {
    res.json(loadWords());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/words  (admin) -> { word: "narwhal" } adds a new prompt
app.post("/api/words", requireAdmin, (req, res) => {
  const { word } = req.body || {};
  if (!word || typeof word !== "string" || !word.trim()) {
    return res.status(400).json({ error: "word (non-empty string) required" });
  }
  const words = loadWords();
  const clean = word.trim().toLowerCase();
  if (words.includes(clean)) {
    return res.status(409).json({ error: "word already exists", count: words.length });
  }
  words.push(clean);
  saveWords(words);
  res.json({ ok: true, added: clean, count: words.length });
});

// DELETE /api/words  (admin) -> { word: "narwhal" } removes a prompt
app.delete("/api/words", requireAdmin, (req, res) => {
  const { word } = req.body || {};
  if (!word || typeof word !== "string") {
    return res.status(400).json({ error: "word (string) required" });
  }
  const words = loadWords();
  const clean = word.trim().toLowerCase();
  const next = words.filter((w) => w !== clean);
  if (next.length === words.length) {
    return res.status(404).json({ error: "word not found" });
  }
  saveWords(next);
  res.json({ ok: true, removed: clean, count: next.length });
});

// GET /api/drawings?date=YYYY-MM-DD -> { date, drawings: [{ player, image }] }
// `image` is a base64-encoded PNG, embedded directly so the client can
// fetch the whole day's gallery in a single request.
app.get("/api/drawings", requireParty, (req, res) => {
  const dateStr = req.query.date;
  if (!dateStr || !isValidDate(String(dateStr))) {
    return res.status(400).json({ error: "date must be YYYY-MM-DD" });
  }
  const entries = loadIndex(dateStr);
  const drawings = entries.map((entry) => {
    const filePath = path.join(dayDir(dateStr), entry.file);
    if (!fs.existsSync(filePath)) return null;
    const image = fs.readFileSync(filePath).toString("base64");
    return { player: entry.player, image };
  }).filter(Boolean);
  res.json({ date: dateStr, drawings });
});

// POST /api/drawings -> { date, player, image (base64 PNG) }
// Saves/overwrites this player's drawing for the given date.
app.post("/api/drawings", requireParty, (req, res) => {
  const { date, player, image } = req.body || {};
  if (!date || !isValidDate(String(date))) {
    return res.status(400).json({ error: "date must be YYYY-MM-DD" });
  }
  const playerName = (player && String(player).trim()) || "Anonymous";
  if (!image || typeof image !== "string") {
    return res.status(400).json({ error: "image (base64 string) required" });
  }

  let buffer;
  try {
    buffer = Buffer.from(image, "base64");
    if (buffer.length === 0) throw new Error("empty image");
  } catch {
    return res.status(400).json({ error: "image must be valid base64" });
  }

  fs.mkdirSync(dayDir(date), { recursive: true });
  const entries = loadIndex(date);

  // Same person resubmitting (exact name match) overwrites their old file.
  // A different person with a name that slugifies the same gets a
  // disambiguated suffix so they don't clobber each other.
  let existing = entries.find((e) => e.player === playerName);
  let file;
  if (existing) {
    file = existing.file;
  } else {
    const baseSlug = slugify(playerName);
    let slug = baseSlug;
    let n = 2;
    while (entries.some((e) => e.file === `${slug}.png`)) {
      slug = `${baseSlug}-${n}`;
      n += 1;
    }
    file = `${slug}.png`;
    if (entries.length >= MAX_DRAWINGS_PER_DAY) {
      return res.status(429).json({ error: "too many drawings for this day" });
    }
    entries.push({ player: playerName, file, submitted_at: new Date().toISOString() });
  }

  fs.writeFileSync(path.join(dayDir(date), file), buffer);
  saveIndex(date, entries);
  res.json({ ok: true, player: playerName, count: entries.length });
});

// DELETE /api/drawings -> { date, player } removes that player's drawing for the day
app.delete("/api/drawings", requireParty, (req, res) => {
  const { date, player } = req.body || {};
  if (!date || !isValidDate(String(date))) {
    return res.status(400).json({ error: "date must be YYYY-MM-DD" });
  }
  if (!player || typeof player !== "string") {
    return res.status(400).json({ error: "player (string) required" });
  }
  const entries = loadIndex(date);
  const match = entries.find((e) => e.player === player);
  if (!match) {
    return res.status(404).json({ error: "no drawing found for that player/date" });
  }
  const filePath = path.join(dayDir(date), match.file);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  const remaining = entries.filter((e) => e.player !== player);
  saveIndex(date, remaining);
  res.json({ ok: true, removed: player, count: remaining.length });
});

app.get("/", (req, res) => {
  res.json({ ok: true, service: "drawdle-backend" });
});

app.listen(PORT, () => {
  console.log(`Drawdle word API listening on :${PORT}`);
  if (ADMIN_KEY === "change-me") {
    console.warn("WARNING: ADMIN_KEY is still the default. Set the ADMIN_KEY env var before deploying.");
  }
  if (!PARTY_KEY) {
    console.warn("WARNING: PARTY_KEY is not set. The gallery endpoints are open to anyone with the URL.");
  }
});
