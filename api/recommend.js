// Hidden Shelf: the AI step of Discover (runs on Vercel, never in the browser).
//
// The phone sends: the book the reader loved, the category they picked, up to 3
// feeling words from their log, and ~20 candidate books found on Open Library.
// This function asks an AI model (through OpenRouter) to pick the best 6 and
// write one short reason for each. The API key lives only in Vercel's
// environment variables (OPENROUTER_API_KEY), so visitors can never see it.
//
// Safety limits:
//   - inputs are trimmed and capped, so one request can't be huge
//   - max 8 requests per minute and 60 per day from one visitor (429 after that)
//   - the AI answer is capped at 700 tokens
//   - the real spending cap is set on the OpenRouter key itself

const MAX_CANDIDATES = 20;
const PER_MINUTE = 8;
const PER_DAY = 60;
const hits = new Map(); // visitor -> list of request times (resets when Vercel restarts the function)

function str(v, max) { return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : ""; }
function num(v) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : 0; }

function tooMany(visitor) {
  const now = Date.now();
  const list = (hits.get(visitor) || []).filter(t => now - t < 86400000);
  const lastMinute = list.filter(t => now - t < 60000).length;
  if (lastMinute >= PER_MINUTE || list.length >= PER_DAY) { hits.set(visitor, list); return true; }
  list.push(now);
  hits.set(visitor, list);
  if (hits.size > 5000) hits.clear(); // keep memory small
  return false;
}

// Turn whatever the phone sent into a small, safe object
function cleanInput(body) {
  const b = body && typeof body === "object" ? body : {};
  const loved = { title: str(b.loved && b.loved.title, 150), author: str(b.loved && b.loved.author, 100) };
  const category = str(b.category, 60);
  const feelings = (Array.isArray(b.feelings) ? b.feelings : []).map(f => str(f, 30)).filter(Boolean).slice(0, 3);
  const alsoLoved = (Array.isArray(b.alsoLoved) ? b.alsoLoved : []).slice(0, 5)
    .map(x => ({ title: str(x && x.title, 150), author: str(x && x.author, 100) })).filter(x => x.title);
  const candidates = (Array.isArray(b.candidates) ? b.candidates : []).slice(0, MAX_CANDIDATES).map(c => ({
    title: str(c && c.title, 150),
    author: str(c && c.author, 100),
    year: num(c && c.year),
    subjects: (Array.isArray(c && c.subjects) ? c.subjects : []).map(s => str(s, 60)).filter(Boolean).slice(0, 6),
    readers: num(c && c.readers),
    rating: num(c && c.rating),
    group: str(c && c.group, 80)
  })).filter(c => c.title);
  return { loved, category, feelings, alsoLoved, candidates };
}

function buildPrompt(x, howMany) {
  const list = x.candidates.map((c, i) =>
    `${i + 1}. "${c.title}" by ${c.author || "unknown"}${c.year ? ` (${c.year})` : ""}` +
    `${c.subjects.length ? ` | tags: ${c.subjects.join(", ")}` : ""}` +
    `${c.rating ? ` | rating ${c.rating}/5` : ""} | ${c.readers} readers${c.group ? ` | found as: ${c.group}` : ""}`
  ).join("\n");
  return [
    `A reader loved "${x.loved.title}"${x.loved.author ? ` by ${x.loved.author}` : ""}.`,
    x.feelings.length ? `In their reading log they described it as: ${x.feelings.join(", ")}.` : null,
    x.alsoLoved.length ? `Other books they rated highly: ${x.alsoLoved.map(b => `"${b.title}"${b.author ? ` by ${b.author}` : ""}`).join("; ")}.` : null,
    x.category ? `They want to read next: ${x.category}.` : null,
    "",
    "Candidate books (found on Open Library; the tags can be noisy, so trust what you know about each book):",
    list,
    "",
    `Pick the ${howMany} candidates this reader is most likely to love. Match the feeling, themes and style of the book they loved, not just the tags.`,
    "Rules:",
    "- Only pick from the numbered list. Never invent a book.",
    "- Skip children's books unless the book they loved is a children's book.",
    "- Prefer variety: at most 2 books by the same author.",
    "- For each pick write one sentence (max 25 words) in plain English, speaking to the reader as \"you\", saying why it fits them.",
    "",
    'Reply with JSON only, no other text: {"picks":[{"n":<number from the list>,"why":"<sentence>"}]}'
  ].filter(line => line !== null).join("\n");
}

// Pull the JSON out of the model's reply and keep only valid picks
function parsePicks(text, count) {
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let data;
  try { data = JSON.parse(text.slice(start, end + 1)); } catch (e) { return []; }
  const seen = new Set();
  return (Array.isArray(data.picks) ? data.picks : []).map(p => ({ n: Math.round(Number(p && p.n)), why: str(p && p.why, 220) }))
    .filter(p => p.n >= 1 && p.n <= count && p.why && !seen.has(p.n) && seen.add(p.n))
    .map(p => ({ index: p.n - 1, why: p.why }));
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });

  // Only our own page may call this (blocks other websites from using our AI budget)
  const origin = req.headers.origin;
  if (origin) {
    let host = "";
    try { host = new URL(origin).host; } catch (e) {}
    if (host !== req.headers.host) return res.status(403).json({ error: "Not allowed." });
  }

  const visitor = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (tooMany(visitor)) {
    console.log("[recommend] 429 rate limit");
    return res.status(429).json({ error: "Too many requests. Please wait a minute and try again." });
  }

  const key = process.env.OPENROUTER_API_KEY;
  const model = process.env.OPENROUTER_MODEL;
  if (!key || !model) {
    console.error("[recommend] missing OPENROUTER_API_KEY or OPENROUTER_MODEL");
    return res.status(503).json({ error: "AI is not set up yet." });
  }

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const input = cleanInput(body);
  if (!input.loved.title || input.candidates.length < 3) return res.status(400).json({ error: "Need a book and at least 3 candidates." });

  const howMany = Math.min(6, input.candidates.length);
  const started = Date.now();
  const timer = new AbortController();
  const stop = setTimeout(() => timer.abort(), 25000);
  try {
    const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      signal: timer.signal,
      headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json", "X-Title": "Hidden Shelf" },
      body: JSON.stringify({
        model,
        max_tokens: 700,
        temperature: 0.4,
        usage: { include: true },
        messages: [
          { role: "system", content: "You are a thoughtful bookseller who recommends books. You answer with JSON only." },
          { role: "user", content: buildPrompt(input, howMany) }
        ]
      })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error(`[recommend] OpenRouter error ${r.status}: ${str(data.error && data.error.message, 200)}`);
      return res.status(502).json({ error: "The AI service had a problem." });
    }
    const text = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
    const picks = parsePicks(text, input.candidates.length).slice(0, howMany);
    const usage = data.usage || {};
    const ms = Date.now() - started;
    // One short line per request in Vercel's runtime logs (no reader data)
    console.log(`[recommend] ok model=${data.model || model} picks=${picks.length}/${input.candidates.length} tokens=${usage.total_tokens || 0} cost=$${usage.cost || 0} ms=${ms}`);
    if (!picks.length) return res.status(502).json({ error: "The AI answer could not be read." });
    return res.status(200).json({
      picks,
      model: data.model || model,
      tokens: usage.total_tokens || 0,
      cost: usage.cost || 0,
      ms
    });
  } catch (e) {
    console.error(`[recommend] failed: ${e.name === "AbortError" ? "timeout" : e.message}`);
    return res.status(504).json({ error: "The AI took too long." });
  } finally {
    clearTimeout(stop);
  }
};

module.exports.buildPrompt = buildPrompt;
module.exports.parsePicks = parsePicks;
module.exports.cleanInput = cleanInput;
