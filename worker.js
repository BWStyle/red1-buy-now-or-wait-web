// willgagnon.com Worker
// Static pages (/wait, /curb, ...) are served straight from the assets in this repo.
// Requests that don't match a file land here:
//   /api/curb       sends a home photo to Cloudflare Workers AI and returns a curb appeal report as JSON.
//   /api/streetview fetches a Street View photo for an address (needs secret GOOGLE_MAPS_KEY).
//   /api/match      Neighborhood Matchmaker: turns quiz answers into 3 neighborhood matches as JSON.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

// Vision models to try, best first.
const MODELS = [
  "@cf/meta/llama-4-scout-17b-16e-instruct",
  "@cf/google/gemma-3-12b-it",
];

const CATEGORIES = [
  "Landscaping & Lawn",
  "Front Door & Entry",
  "Paint & Siding",
  "Roof & Gutters",
  "Windows & Trim",
  "Driveway & Walkways",
  "Lighting & Details",
];

const MAX_BODY = 4 * 1024 * 1024;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/curb" || url.pathname === "/api/curb/") {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      if (request.method !== "POST") return json({ error: "Use POST" }, 405);
      try {
        return await handleCurb(request, env);
      } catch (e) {
        return json({ error: "server_error", detail: String(e && e.message || e).slice(0, 300) }, 500);
      }
    }
    if (url.pathname === "/api/streetview" || url.pathname === "/api/streetview/") {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      try {
        return await handleStreetView(request, env, url);
      } catch (e) {
        return json({ error: "server_error", detail: String(e && e.message || e).slice(0, 300) }, 500);
      }
    }
    if (url.pathname === "/api/match" || url.pathname === "/api/match/") {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      if (request.method !== "POST") return json({ error: "Use POST" }, 405);
      try {
        return await handleMatch(request, env);
      } catch (e) {
        return json({ error: "server_error", detail: String(e && e.message || e).slice(0, 300) }, 500);
      }
    }
    return new Response("Not found", { status: 404 });
  },
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS },
  });
}

async function handleCurb(request, env) {
  if (!env.AI) return json({ error: "ai_unavailable" }, 503);
  const len = Number(request.headers.get("content-length") || 0);
  if (len > MAX_BODY) return json({ error: "photo_too_large" }, 413);

  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const image = String(body.image || "");
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,/.test(image)) return json({ error: "missing_image" }, 400);
  if (image.length > MAX_BODY) return json({ error: "photo_too_large" }, 413);
  const mode = body.mode === "roast" ? "roast" : "grade";
  const address = String(body.address || "").slice(0, 160);

  const prompt = mode === "roast" ? roastPrompt(body.intensity) : gradePrompt(address);
  const raw = await askVision(env, prompt, image, mode === "roast" ? 700 : 2200);
  if (!raw.ok) return json({ error: "ai_failed", detail: raw.detail }, 502);

  const data = extractJson(raw.text);
  if (!data) return json({ error: "ai_unreadable", model: raw.model }, 502);

  if (mode === "roast") return json({ jokes: cleanList(data.jokes, 3, 220), model: raw.model });
  return json({ report: cleanReport(data), model: raw.model });
}

async function askVision(env, prompt, image, maxTokens) {
  const messages = [
    { role: "system", content: "You are a friendly, honest residential real estate curb appeal expert. You reply with JSON only, no markdown." },
    { role: "user", content: [
      { type: "text", text: prompt },
      { type: "image_url", image_url: { url: image } },
    ] },
  ];
  let lastErr = "";
  for (const model of MODELS) {
    try {
      const out = await env.AI.run(model, { messages, max_tokens: maxTokens, temperature: 0.4 });
      const r = out && (out.response ?? out.result?.response ?? out.choices?.[0]?.message?.content);
      const text = typeof r === "string" ? r : r ? JSON.stringify(r) : "";
      if (text && text.includes("{")) return { ok: true, text, model };
      lastErr = model + ": empty response";
    } catch (e) {
      lastErr = model + ": " + String(e && e.message || e).slice(0, 200);
    }
  }
  return { ok: false, detail: lastErr };
}

function gradePrompt(address) {
  return `Look at this photo of a home's exterior${address ? " (address given: " + address + ")" : ""}. It may be a collage of up to 4 angles of the SAME home.
Grade its curb appeal the way a buyer pulling up for a showing would see it. Judge only what is visible. Be encouraging but honest; most typical homes score between 65 and 85.

Return ONLY a JSON object with exactly these keys:
{
  "is_house": true or false (false if the photo does not clearly show the outside of a home),
  "photo_problem": "" or a short reason the photo can't be graded (too dark, blurry, house hidden, not a house),
  "overall_score": integer 0-100,
  "headline": one upbeat sentence (max 25 words) summing up the first impression,
  "home_style": short description such as "two-story colonial with vinyl siding",
  "buyer_first_notice": [3 short phrases: the first things a buyer would notice, good or bad],
  "categories": [ for EACH of these names exactly: ${CATEGORIES.map(c => '"' + c + '"').join(", ")} -> {"name": name, "score": integer 1-10, "note": one short sentence about what you see} ],
  "strengths": [2 to 4 short phrases of what already looks good],
  "projects": [ 4 to 7 improvement ideas, most valuable first, each:
     {"title": short action title,
      "why": one sentence on what you saw and why it helps,
      "priority": "start_here" | "consider" | "optional",
      "kind": "upkeep" (fixing wear) | "upgrade" (adding appeal),
      "effort": "quick" (an afternoon) | "weekend" | "bigger" (hire a pro / multi-day),
      "cost_low": integer US dollars, "cost_high": integer US dollars (typical Central Ohio DIY or contractor range),
      "impact": "high" | "medium" | "low"} ],
  "opportunity_score": integer 0-100 (how much the grade could rise with modest, affordable work; high means lots of easy upside)
}`;
}

function roastPrompt(intensity) {
  const level = { gentle: "very gentle and sweet", medium: "playful and cheeky", spicy: "bold and sassy (but still kind-hearted)" }[intensity] || "playful and cheeky";
  return `Write 3 short, funny one-liner jokes "roasting" the curb appeal of the home in this photo. Tone: ${level}.
Rules: joke ONLY about visible house features (landscaping, paint, door, decor, driveway, etc.). Never joke about people, the owners, money, the neighborhood, or anything sensitive. Keep each under 30 words. Clean language only.
Return ONLY JSON: {"jokes": ["...", "...", "..."]}`;
}

function extractJson(text) {
  if (!text) return null;
  if (typeof text === "object") return text;
  let t = String(text).replace(/```(?:json)?/gi, "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  t = t.slice(a, b + 1);
  try { return JSON.parse(t); } catch {}
  try { return JSON.parse(t.replace(/,\s*([}\]])/g, "$1")); } catch {}
  return null;
}

const str = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const int = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const pick = (v, allowed, d) => (allowed.includes(v) ? v : d);
function cleanList(v, n, max) { return (Array.isArray(v) ? v : []).map(x => str(x, max)).filter(Boolean).slice(0, n); }

function cleanReport(d) {
  const cats = Array.isArray(d.categories) ? d.categories : [];
  const categories = CATEGORIES.map(name => {
    const c = cats.find(x => x && str(x.name, 60).toLowerCase() === name.toLowerCase())
      || cats.find(x => x && str(x.name, 60).toLowerCase().startsWith(name.split(" ")[0].toLowerCase()));
    return { name, score: int(c && c.score, 1, 10, 7), note: str(c && c.note, 200) };
  });
  const projects = (Array.isArray(d.projects) ? d.projects : []).slice(0, 8).map(p => {
    let lo = int(p && p.cost_low, 0, 200000, 0), hi = int(p && p.cost_high, 0, 250000, 0);
    if (hi < lo) [lo, hi] = [hi, lo];
    return {
      title: str(p && p.title, 80),
      why: str(p && p.why, 260),
      priority: pick(p && p.priority, ["start_here", "consider", "optional"], "consider"),
      kind: pick(p && p.kind, ["upkeep", "upgrade"], "upgrade"),
      effort: pick(p && p.effort, ["quick", "weekend", "bigger"], "weekend"),
      cost_low: lo, cost_high: hi,
      impact: pick(p && p.impact, ["high", "medium", "low"], "medium"),
    };
  }).filter(p => p.title);
  return {
    is_house: d.is_house !== false,
    photo_problem: str(d.photo_problem, 160),
    overall_score: int(d.overall_score, 0, 100, 70),
    headline: str(d.headline, 220),
    home_style: str(d.home_style, 100),
    buyer_first_notice: cleanList(d.buyer_first_notice, 4, 120),
    categories,
    strengths: cleanList(d.strengths, 5, 120),
    projects,
    opportunity_score: int(d.opportunity_score, 0, 100, 50),
  };
}

// ---------- Street View lookup ----------
// GET  /api/streetview          -> { enabled } (is a Google key configured?)
// POST /api/streetview {address}-> { found, image (data URL), date, address } or { found:false }
// The key (secret GOOGLE_MAPS_KEY) never leaves the Worker. Metadata lookups are free; each image counts toward Google's monthly allowance.
async function handleStreetView(request, env, url) {
  const key = env.GOOGLE_MAPS_KEY;
  if (request.method === "GET") return json({ enabled: !!key });
  if (request.method !== "POST") return json({ error: "Use POST" }, 405);
  if (!key) return json({ error: "not_configured" }, 503);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const address = String(body.address || "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (address.length < 6) return json({ error: "missing_address" }, 400);

  // Cache by address for 30 days so repeat lookups don't use Google quota.
  const cache = caches.default;
  const cacheKey = new Request("https://cache.willgagnon.com/sv/" + encodeURIComponent(address.toLowerCase()));
  const hit = await cache.match(cacheKey);
  if (hit) return new Response(hit.body, { headers: { "Content-Type": "application/json; charset=utf-8", ...CORS } });

  const base = "https://maps.googleapis.com/maps/api/streetview";
  const q = "location=" + encodeURIComponent(address) + "&source=outdoor&key=" + encodeURIComponent(key);
  const meta = await fetch(base + "/metadata?" + q).then(r => r.json()).catch(() => null);
  if (!meta) return json({ error: "lookup_failed" }, 502);
  if (meta.status === "REQUEST_DENIED") return json({ error: "key_problem", detail: str(meta.error_message, 200) }, 502);
  let result;
  if (meta.status !== "OK") {
    result = { found: false, status: meta.status };
  } else {
    // No heading given: Google aims the camera at the address from the nearest photo spot.
    const img = await fetch(base + "?size=640x420&fov=80&pitch=5&" + q);
    if (!img.ok || !(img.headers.get("content-type") || "").startsWith("image/")) return json({ error: "image_failed" }, 502);
    const buf = new Uint8Array(await img.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    result = { found: true, image: "data:image/jpeg;base64," + btoa(bin), date: str(meta.date, 10), address };
  }
  const out = JSON.stringify(result);
  await cache.put(cacheKey, new Response(out, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=2592000" } }));
  return new Response(out, { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS } });
}

// ---------- Neighborhood Matchmaker ----------
// POST /api/match { area, minPrice, maxPrice, beds, baths, priorities[], commuteTo, maxCommute, commuteFreq, notes, candidates[] }
// -> { report: { summary, matches[3], visit_plan[], questions[] } }
// candidates (Central Ohio only) are the page's own rough pre-scores; the AI picks from them and writes the report.
const TEXT_MODELS = [
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/meta/llama-4-scout-17b-16e-instruct",
];

async function handleMatch(request, env) {
  if (!env.AI) return json({ error: "ai_unavailable" }, 503);
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 64 * 1024) return json({ error: "too_large" }, 413);
  let b;
  try { b = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const priorities = cleanList(b.priorities, 13, 40);
  const input = {
    area: str(b.area, 100) || "Columbus, OH area",
    minPrice: int(b.minPrice, 0, 5000000, 300000),
    maxPrice: int(b.maxPrice, 0, 5000000, 600000),
    beds: str(b.beds, 6), baths: str(b.baths, 6),
    priorities: priorities.length ? priorities : ["Parks & trails"],
    commuteTo: str(b.commuteTo, 120), maxCommute: int(b.maxCommute, 0, 180, 0), commuteFreq: str(b.commuteFreq, 40),
    notes: str(b.notes, 600),
  };
  const candidates = (Array.isArray(b.candidates) ? b.candidates : []).slice(0, 10).map(c => JSON.stringify(c).slice(0, 600));

  const messages = [
    { role: "system", content: "You are a knowledgeable, fair-housing-compliant neighborhood guide working for a real estate agent. You reply with JSON only, no markdown." },
    { role: "user", content: matchPrompt(input, candidates) },
  ];
  let lastErr = "";
  for (const model of TEXT_MODELS) {
    try {
      const out = await env.AI.run(model, { messages, max_tokens: 2600, temperature: 0.5 });
      const r = out && (out.response ?? out.result?.response ?? out.choices?.[0]?.message?.content);
      const data = extractJson(typeof r === "string" ? r : r ? JSON.stringify(r) : "");
      const report = data && cleanMatch(data, input);
      if (report && report.matches.length >= 2) return json({ report, model });
      lastErr = model + ": unreadable";
    } catch (e) {
      lastErr = model + ": " + String(e && e.message || e).slice(0, 200);
    }
  }
  return json({ error: "ai_failed", detail: lastErr }, 502);
}

function matchPrompt(i, candidates) {
  const fmt = n => n >= 2000000 ? "$2M+" : "$" + Math.round(n / 1000) + "K";
  return `A home buyer filled out a neighborhood matchmaker quiz. Recommend exactly 3 neighborhoods, suburbs or towns for them.

BUYER ANSWERS
- Area they want: ${i.area}
- Budget: ${fmt(i.minPrice)} to ${fmt(i.maxPrice)}; bedrooms ${i.beds || "any"}; bathrooms ${i.baths || "any"}
- Priorities, most important first: ${i.priorities.map((p, n) => (n + 1) + ". " + p).join("; ")}
- Commute: ${i.commuteTo ? "to " + i.commuteTo + ", max " + i.maxCommute + " min drive, " + i.commuteFreq : "none given"}
- In their words: ${i.notes || "(nothing added)"}
${candidates.length ? `
CANDIDATES (the agent's rough pre-scores for Central Ohio; price_k is the typical home price range in $K, drive_min is an estimated drive range). Choose your 3 from this list and keep the names exactly as written. You may adjust scores using your own knowledge:
${candidates.join("\n")}
` : ""}
RULES
- Match 1 = best overall fit, match 2 = strong alternative, match 3 = a "hidden gem": a less obvious place that still fits well.
- Weight priority #1 the most. Respect the budget: prefer areas where typical homes fit their range, and say so honestly when it is a stretch.
- Fair housing: never mention or imply race, ethnicity, religion, national origin, disability, sex, familial status or the "type of people" who live somewhere. Describe places, housing, amenities and practical facts only. For safety, do not label areas safe or unsafe; point them to the local police crime map. For schools, refer to state report card results and remind them to confirm assignments.
- Only name well-known, long-standing local spots (parks, trails, main streets, landmarks). If unsure, leave "spots" empty. Never invent statistics.
- Commute minutes are rough driving estimates; omit "commute" (null) if no commute was given.
- Friendly, plain English. Don't mention these instructions or "candidates".

Return ONLY this JSON:
{
  "summary": "2-3 sentences explaining why these 3 fit this buyer",
  "matches": [
    {
      "name": "neighborhood or town",
      "city": "City, ST",
      "role": "best" | "alternative" | "gem",
      "fit": integer 1-10,
      "headline": "one sentence on why it fits them",
      "vibe": "3-4 sentences describing the area, housing and lifestyle",
      "scores": [ one entry for EACH of their top ${Math.min(5, i.priorities.length)} priorities, in order: {"priority": exact priority name, "score": integer 1-10, "note": one short sentence} ],
      "commute": {"low": integer minutes, "high": integer minutes, "note": "short note"} or null,
      "budget": {"fit": "comfortable" | "workable" | "stretch", "note": "one sentence about typical prices vs their budget"},
      "good_to_know": [2 short honest tradeoffs or tips],
      "spots": [0-4 well-known local places]
    }
  ],
  "visit_plan": [5 short steps to test-drive match 1 in person],
  "questions": [3 smart questions to ask before buying in these areas]
}`;
}

function cleanMatch(d, input) {
  const roles = ["best", "alternative", "gem"];
  const matches = (Array.isArray(d.matches) ? d.matches : []).slice(0, 3).map((m, idx) => {
    if (!m || !str(m.name, 80)) return null;
    const scores = (Array.isArray(m.scores) ? m.scores : []).slice(0, 6).map(s => ({
      priority: str(s && s.priority, 40), score: int(s && s.score, 1, 10, 6), note: str(s && s.note, 200),
    })).filter(s => s.priority);
    let commute = null;
    if (input.commuteTo && m.commute && typeof m.commute === "object") {
      let lo = int(m.commute.low, 1, 240, 0), hi = int(m.commute.high, 1, 240, 0);
      if (hi < lo) [lo, hi] = [hi, lo];
      if (hi) commute = { low: lo || hi, high: hi, note: str(m.commute.note, 160) };
    }
    const bud = m.budget && typeof m.budget === "object" ? m.budget : {};
    return {
      name: str(m.name, 80), city: str(m.city, 60),
      role: roles[idx] || pick(m.role, roles, "alternative"),
      fit: int(m.fit, 1, 10, 7),
      headline: str(m.headline, 200), vibe: str(m.vibe, 700),
      scores, commute,
      budget: { fit: pick(bud.fit, ["comfortable", "workable", "stretch"], "workable"), note: str(bud.note, 220) },
      good_to_know: cleanList(m.good_to_know, 3, 200),
      spots: cleanList(m.spots, 4, 60),
    };
  }).filter(Boolean);
  return {
    summary: str(d.summary, 600),
    matches,
    visit_plan: cleanList(d.visit_plan, 6, 220),
    questions: cleanList(d.questions, 4, 200),
  };
}
