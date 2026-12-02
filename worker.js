// willgagnon.com Worker
// Static pages (/wait, /curb, ...) are served straight from the assets in this repo.
// Requests that don't match a file land here:
//   /api/curb       sends a home photo to Cloudflare Workers AI and returns a curb appeal report as JSON.
//   /api/streetview fetches a Street View photo for an address (needs secret GOOGLE_MAPS_KEY).
//   /api/match      Neighborhood Matchmaker: turns quiz answers into 3 neighborhood matches as JSON.
//   /api/maximizer  Home Value Maximizer: {mode:"room"} reviews one room photo; {mode:"plan"} writes the plan's summary text.
//   /api/outing     Family Outing Planner: turns quiz answers into a timed outing plan (+ forecast from Open-Meteo when the date is close).
//   /api/nightout   Plan A Night Out: turns date-night quiz answers into an itinerary with conversation starters and backups (+ forecast).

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
    if (url.pathname === "/api/maximizer" || url.pathname === "/api/maximizer/") {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      if (request.method !== "POST") return json({ error: "Use POST" }, 405);
      try {
        return await handleMaximizer(request, env);
      } catch (e) {
        return json({ error: "server_error", detail: String(e && e.message || e).slice(0, 300) }, 500);
      }
    }
    if (url.pathname === "/api/nightout" || url.pathname === "/api/nightout/") {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      if (request.method !== "POST") return json({ error: "Use POST" }, 405);
      try {
        return await handleNightout(request, env);
      } catch (e) {
        return json({ error: "server_error", detail: String(e && e.message || e).slice(0, 300) }, 500);
      }
    }
    if (url.pathname === "/api/outing" || url.pathname === "/api/outing/") {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      if (request.method !== "POST") return json({ error: "Use POST" }, 405);
      try {
        return await handleOuting(request, env);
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

// ---------- Home Value Maximizer ----------
// POST /api/maximizer {mode:"room", image, label, address}  -> { room }   (one photo per call)
// POST /api/maximizer {mode:"plan", address, notes, timeline, rooms[], projects[]} -> { plan } (prose only; the page does the math)
// Photos are not stored.
const ROOM_CATS = ["declutter", "clean", "paint", "lighting", "staging", "repair", "fixtures", "flooring", "exterior", "other"];

async function handleMaximizer(request, env) {
  if (!env.AI) return json({ error: "ai_unavailable" }, 503);
  const len = Number(request.headers.get("content-length") || 0);
  if (len > MAX_BODY) return json({ error: "too_large" }, 413);
  let b;
  try { b = await request.json(); } catch { return json({ error: "bad_json" }, 400); }

  if (b.mode === "plan") {
    const messages = [
      { role: "system", content: "You are a listing-prep strategist working for a real estate agent. You are honest, specific and encouraging, and you protect the seller's budget. You reply with JSON only, no markdown." },
      { role: "user", content: maxPlanPrompt(b) },
    ];
    let lastErr = "";
    for (const model of TEXT_MODELS) {
      try {
        const out = await env.AI.run(model, { messages, max_tokens: 1600, temperature: 0.5 });
        const r = out && (out.response ?? out.result?.response ?? out.choices?.[0]?.message?.content);
        const d = extractJson(typeof r === "string" ? r : r ? JSON.stringify(r) : "");
        if (d && str(d.summary, 10)) {
          return json({ plan: {
            headline: str(d.headline, 90), summary: str(d.summary, 900),
            keep_text: str(d.keep_text, 500), callouts: cleanList(d.callouts, 2, 260),
            plan_note: str(d.plan_note, 600), market_rewards: cleanList(d.market_rewards, 3, 300),
            market_note: str(d.market_note, 500),
          }, model });
        }
        lastErr = model + ": unreadable";
      } catch (e) {
        lastErr = model + ": " + String(e && e.message || e).slice(0, 200);
      }
    }
    return json({ error: "ai_failed", detail: lastErr }, 502);
  }

  // mode: room
  const image = String(b.image || "");
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,/.test(image)) return json({ error: "missing_image" }, 400);
  const label = str(b.label, 40);
  const messages = [
    { role: "system", content: "You are a listing-prep and home staging expert helping a seller get ready to list. You judge only what is visible in the photo. You reply with JSON only, no markdown." },
    { role: "user", content: [
      { type: "text", text: maxRoomPrompt(label, str(b.address, 160)) },
      { type: "image_url", image_url: { url: image } },
    ] },
  ];
  let lastErr = "";
  for (const model of MODELS) {
    try {
      const out = await env.AI.run(model, { messages, max_tokens: 1400, temperature: 0.3 });
      const r = out && (out.response ?? out.result?.response ?? out.choices?.[0]?.message?.content);
      const d = extractJson(typeof r === "string" ? r : r ? JSON.stringify(r) : "");
      if (d && (d.name || d.bullets)) return json({ room: cleanMaxRoom(d, label), model });
      lastErr = model + ": unreadable";
    } catch (e) {
      lastErr = model + ": " + String(e && e.message || e).slice(0, 200);
    }
  }
  return json({ error: "ai_failed", detail: lastErr }, 502);
}

function maxRoomPrompt(label, address) {
  return `This is one photo from a home that is about to be listed for sale${address ? " (" + address + ")" : ""}.${label ? " The seller says it shows: " + label + "." : ""}
Review it the way a buyer scrolling listing photos would, and the way a stager would. Judge ONLY what is visible. Be honest about what hurts the sale and generous about what already works. Protect the seller's budget: favor cleaning, decluttering, paint, lighting and simple staging over renovation. Most lived-in rooms score 4 to 7.

Return ONLY this JSON:
{
  "is_home": true or false (false if this is not a photo of a room or the outside of a home),
  "name": "room name, e.g. Kitchen, Primary Bedroom, Living Room - Fireplace Wall, Front Exterior, Backyard",
  "score": integer 0-10 for how listing-ready it looks today,
  "verdict": "stage" (just needs tidying/styling) | "update" (cosmetic work like paint, lighting, fixtures) | "fix" (needs real repair attention),
  "bullets": [3 specific observations, each naming something actually visible (a finish, an item, the light, the layout); mix what works and what hurts],
  "buyers": "one sentence on what a buyer will think, written from their point of view",
  "keep": [1-2 short things that already look good and should be left alone],
  "fixes": [1 to 3 recommended projects for THIS room, most valuable first, each:
     {"title": "short action, e.g. Clear the countertops", "category": one of ${ROOM_CATS.map(c => '"' + c + '"').join(", ")},
      "who": "diy" | "pro", "impact": "high" | "med", "cost_low": integer US dollars, "cost_high": integer US dollars (national 2026 averages; 0 for free tasks),
      "hours": integer estimated hours of work, "why": "one sentence on why it helps the sale"}],
  "staging": {"now": "short phrase on how it looks today", "move": "the single best staging move", "cost_low": integer, "cost_high": integer, "toward": integer 0-10 score it could reach}
}`;
}

function cleanMaxRoom(d, label) {
  const fixes = (Array.isArray(d.fixes) ? d.fixes : []).slice(0, 3).map(f => {
    let lo = int(f && f.cost_low, 0, 100000, 0), hi = int(f && f.cost_high, 0, 150000, 0);
    if (hi < lo) [lo, hi] = [hi, lo];
    return {
      title: str(f && f.title, 70), category: pick(f && f.category, ROOM_CATS, "other"),
      who: pick(f && f.who, ["diy", "pro"], "diy"), impact: pick(f && f.impact, ["high", "med"], "med"),
      cost_low: lo, cost_high: hi, hours: int(f && f.hours, 0, 200, 3), why: str(f && f.why, 220),
    };
  }).filter(f => f.title);
  const st = d.staging && typeof d.staging === "object" ? d.staging : {};
  let slo = int(st.cost_low, 0, 20000, 0), shi = int(st.cost_high, 0, 30000, 0);
  if (shi < slo) [slo, shi] = [shi, slo];
  const score = int(d.score, 0, 10, 6);
  return {
    is_home: d.is_home !== false,
    name: str(d.name, 50) || label || "Room",
    score,
    verdict: pick(d.verdict, ["stage", "update", "fix"], score >= 7 ? "stage" : "update"),
    bullets: cleanList(d.bullets, 4, 240),
    buyers: str(d.buyers, 260),
    keep: cleanList(d.keep, 2, 120),
    fixes,
    staging: { now: str(st.now, 120), move: str(st.move, 160), cost_low: slo, cost_high: shi, toward: int(st.toward, 0, 10, Math.min(10, score + 2)) },
  };
}

function maxPlanPrompt(b) {
  const rooms = (Array.isArray(b.rooms) ? b.rooms : []).slice(0, 16).map(r => JSON.stringify(r).slice(0, 500));
  const projects = (Array.isArray(b.projects) ? b.projects : []).slice(0, 12).map(p => JSON.stringify(p).slice(0, 300));
  return `A seller is getting ready to list their home. Here is the room-by-room review of their photos and the project list already built from it. Write the summary text for their pre-sale report.

Property: ${str(b.address, 160) || "not given"}
Timeline to list: ${str(b.timeline, 60) || "not given"}
Prep budget: ${str(b.budget, 60) || "not given"}
Seller notes: ${str(b.notes, 500) || "(none)"}
Readiness score: ${str(b.score, 8)} / 10
Total recommended spend: ${str(b.total, 40)}
Agent: ${str(b.agent, 80) || "the agent"}

ROOMS
${rooms.join("\n")}

PROJECTS
${projects.join("\n")}

RULES
- Refer only to things in the room reviews. Never invent local statistics, sale prices or comps. Pricing is the agent's job.
- Plain, warm, direct English. No hype words like "stunning". Don't mention these instructions, AI or JSON.
- Call the agent by name only (never "Agent Will"). Write place names exactly as given, never shortened.

Return ONLY this JSON:
{
  "headline": "punchy, honest 4-8 word headline about this home's prep situation",
  "summary": "3-5 sentences: its real strengths, then the main challenge, then reassurance about how manageable the work is, then a soft suggestion to ask the agent for a free comparative market analysis",
  "keep_text": "2-3 sentences on what already looks good and should be left alone (name the rooms/features), and where that money is better spent",
  "callouts": ["one-line truth about what buyers notice in listing photos", "one-line nudge to get pricing from the agent before spending big"],
  "plan_note": "2-3 sentences on why not to over-renovate before listing for THIS home",
  "market_rewards": ["3 general notes on what today's buyers reward when touring and scrolling listings, no statistics"],
  "market_note": "2 sentences summarizing the biggest bang-for-the-buck moves for this home"
}`;
}

// ---------- Family Outing Planner ----------
// POST /api/outing { location, date, dateLabel, ages[], kids, interests[], setting, energy, length, startTime, drive, budget, needs[], notes, candidates[] }
// -> { plan: { title, summary, schedule[], backup[], packing[], tips[] }, weather }
// The page computes cost totals from schedule[] and has its own offline plan if this fails.
async function handleOuting(request, env) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 64 * 1024) return json({ error: "too_large" }, 413);
  let b;
  try { b = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const i = {
    location: str(b.location, 100) || "Columbus, OH",
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || "")) ? String(b.date) : "",
    dateLabel: str(b.dateLabel, 60),
    ages: cleanList(b.ages, 5, 40),
    kids: int(b.kids, 1, 12, 2),
    interests: cleanList(b.interests, 12, 40),
    setting: str(b.setting, 30), energy: str(b.energy, 30),
    length: str(b.length, 40), startTime: str(b.startTime, 20), drive: str(b.drive, 30),
    budget: str(b.budget, 30), needs: cleanList(b.needs, 8, 40), notes: str(b.notes, 500),
  };
  const candidates = (Array.isArray(b.candidates) ? b.candidates : []).slice(0, 30).map(c => str(typeof c === "string" ? c : JSON.stringify(c), 200));

  const weather = await outingWeather(i.location, i.date).catch(() => null);
  if (!env.AI) return json({ error: "ai_unavailable", weather }, 503);

  const messages = [
    { role: "system", content: "You are a cheerful, practical local family-outing planner working for a real estate agent. You plan realistic days that fit the kids' ages, the family's budget and the weather. You reply with JSON only, no markdown." },
    { role: "user", content: outingPrompt(i, candidates, weather) },
  ];
  let lastErr = "";
  for (const model of TEXT_MODELS) {
    try {
      const out = await env.AI.run(model, { messages, max_tokens: 2600, temperature: 0.6 });
      const r = out && (out.response ?? out.result?.response ?? out.choices?.[0]?.message?.content);
      const d = extractJson(typeof r === "string" ? r : r ? JSON.stringify(r) : "");
      const plan = d && cleanOuting(d);
      if (plan && plan.schedule.length >= 2) return json({ plan, weather, model });
      lastErr = model + ": unreadable";
    } catch (e) {
      lastErr = model + ": " + String(e && e.message || e).slice(0, 200);
    }
  }
  return json({ error: "ai_failed", detail: lastErr, weather }, 502);
}

// Free Open-Meteo geocoding + daily forecast (no key). Only for dates 0-15 days out.
async function outingWeather(location, date) {
  if (!date) return null;
  const days = Math.round((Date.parse(date + "T12:00:00Z") - Date.now()) / 86400000);
  if (days < -1 || days > 15) return null;
  const q = location.split(",")[0].trim();
  const g = await fetchJson("https://geocoding-api.open-meteo.com/v1/search?count=5&language=en&format=json&name=" + encodeURIComponent(q));
  const res = (g && g.results) || [];
  if (!res.length) return null;
  const st = (location.split(",")[1] || "").trim().toLowerCase();
  const US = { oh: "ohio", in: "indiana", ky: "kentucky", mi: "michigan", pa: "pennsylvania", wv: "west virginia" };
  const want = US[st] || st;
  const place = res.find(r => want && r.admin1 && r.admin1.toLowerCase() === want) || res.find(r => r.country_code === "US") || res[0];
  const f = await fetchJson("https://api.open-meteo.com/v1/forecast?latitude=" + place.latitude + "&longitude=" + place.longitude +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=fahrenheit&timezone=auto&start_date=" + date + "&end_date=" + date);
  const d = f && f.daily;
  if (!d || !d.time || !d.time.length) return null;
  const code = d.weather_code[0];
  return {
    place: place.name + (place.admin1 ? ", " + place.admin1 : ""),
    date, high: Math.round(d.temperature_2m_max[0]), low: Math.round(d.temperature_2m_min[0]),
    rain: d.precipitation_probability_max[0] == null ? null : Math.round(d.precipitation_probability_max[0]),
    code, text: wxText(code),
  };
}

async function fetchJson(u) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 4000);
  try {
    const r = await fetch(u, { signal: ctl.signal, headers: { "User-Agent": "willgagnon.com outing planner" } });
    return r.ok ? await r.json() : null;
  } finally { clearTimeout(t); }
}

function wxText(c) {
  if (c === 0) return "Sunny";
  if (c <= 2) return "Partly cloudy";
  if (c === 3) return "Cloudy";
  if (c <= 48) return "Foggy";
  if (c <= 57) return "Drizzle";
  if (c <= 67) return "Rain";
  if (c <= 77) return "Snow";
  if (c <= 82) return "Showers";
  if (c <= 86) return "Snow showers";
  return "Thunderstorms";
}

function outingPrompt(i, candidates, w) {
  return `A parent filled out a family outing planner. Build one realistic, fun outing plan for their family.

FAMILY ANSWERS
- Where: ${i.location}${i.drive ? " (willing to drive " + i.drive + ")" : ""}
- When: ${i.dateLabel || i.date || "flexible"}; length: ${i.length || "half day"}; start around ${i.startTime || "10:00 AM"}
- Kids: ${i.kids} kid(s), ages: ${i.ages.join(", ") || "mixed"}
- Interests: ${i.interests.join(", ") || "anything fun"}
- Indoor/outdoor: ${i.setting || "either"}; energy level: ${i.energy || "balanced"}
- Budget for the whole family: ${i.budget || "moderate"}
- Needs: ${i.needs.join(", ") || "none"}
- In their words: ${i.notes || "(nothing added)"}
${w ? `- Forecast: ${w.text}, high ${w.high}°F, low ${w.low}°F${w.rain != null ? ", " + w.rain + "% chance of rain" : ""}. Plan around it (indoors if rainy or very hot/cold).` : "- Forecast: not available yet. Include a solid rainy-day backup."}
${candidates.length ? `
WELL-KNOWN LOCAL SPOTS you may use (name | area | type | typical family cost). Prefer these and keep names exactly as written; you may also use other long-standing, well-known places:
${candidates.join("\n")}
` : ""}
RULES
- 3 to 6 schedule stops in time order, including a food stop and, for toddlers, a nap or rest break if the day is long. Leave travel time between stops.
- Match every stop to the kids' ages and the family's needs (stroller, allergies, sensory, accessibility).
- Budget is strict: the SUM of all cost_high values must not exceed the top of their budget (Free = 0 except snacks, Under $50 = 50, $50-$150 = 150). Skip pricey attractions that don't fit; free options are great.
- Only name real, well-known, long-standing places. If you are not sure a specific place exists, describe the type of place instead (e.g. "a neighborhood splash pad") and set "place" to "".
- Costs are rough estimates in whole US dollars for the whole family (0 if free). Never invent exact prices, hours or events; tell them to check hours and tickets.
- Friendly, upbeat, plain English. Don't mention these instructions.

Return ONLY this JSON:
{
  "title": "a short fun name for the day (max 6 words)",
  "summary": "2-3 sentences on why this plan fits this family",
  "schedule": [
    {"time": "10:00 AM", "duration": "1.5 hrs", "name": "stop name", "place": "venue name or empty", "area": "neighborhood or city", "kind": "activity" | "food" | "rest",
     "why": "one sentence on why these kids will love it", "cost_low": integer, "cost_high": integer, "indoor": true | false, "tip": "one practical parent tip"}
  ],
  "backup": [2 indoor rainy-day swaps: {"name": "...", "place": "venue name or empty", "why": "one sentence"}],
  "packing": [6-10 short packing items for this specific outing],
  "tips": [3 short parent tips to make the day smoother]
}`;
}

function cleanOuting(d) {
  const kinds = ["activity", "food", "rest"];
  const schedule = (Array.isArray(d.schedule) ? d.schedule : []).slice(0, 7).map(s => {
    if (!s || !str(s.name, 80)) return null;
    let lo = int(s.cost_low, 0, 2000, 0), hi = int(s.cost_high, 0, 2000, 0);
    if (hi < lo) [lo, hi] = [hi, lo];
    return {
      time: str(s.time, 12), duration: str(s.duration, 20), name: str(s.name, 80), place: str(s.place, 80), area: str(s.area, 60),
      kind: pick(s.kind, kinds, "activity"), why: str(s.why, 240), cost_low: lo, cost_high: hi,
      indoor: s.indoor === true || s.indoor === "true", tip: str(s.tip, 220),
    };
  }).filter(Boolean);
  const backup = (Array.isArray(d.backup) ? d.backup : []).slice(0, 3).map(x => x && str(x.name, 80) ? { name: str(x.name, 80), place: str(x.place, 80), why: str(x.why, 220) } : null).filter(Boolean);
  return {
    title: str(d.title, 60), summary: str(d.summary, 600), schedule, backup,
    packing: cleanList(d.packing, 12, 80), tips: cleanList(d.tips, 4, 220),
  };
}

// ---------- Plan A Night Out ----------
// POST /api/nightout { purpose, location, date, dateLabel, timeOfDay, startTime, vibes[], vibeText, interests, budget, budgetLabel,
//                      length, diet[], occasion, notes, avoid, starters, backup, candidates[] }
// -> { plan: { title, tagline, summary, glance{}, schedule[], touches[], starters[], backup[] }, weather }
// The page totals the costs and has its own offline plan if this fails.
async function handleNightout(request, env) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 64 * 1024) return json({ error: "too_large" }, 413);
  let b;
  try { b = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const i = {
    purpose: str(b.purpose, 60) || "Me and my partner",
    location: str(b.location, 100) || "Columbus, OH",
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || "")) ? String(b.date) : "",
    dateLabel: str(b.dateLabel, 60), timeOfDay: str(b.timeOfDay, 20), startTime: str(b.startTime, 20),
    vibes: cleanList(b.vibes, 8, 30), vibeText: str(b.vibeText, 200), interests: str(b.interests, 200),
    budget: int(b.budget, 20, 5000, 170), length: str(b.length, 40), diet: cleanList(b.diet, 10, 30),
    occasion: str(b.occasion, 40), notes: str(b.notes, 500), avoid: str(b.avoid, 200),
  };
  const candidates = (Array.isArray(b.candidates) ? b.candidates : []).slice(0, 50).map(c => str(typeof c === "string" ? c : JSON.stringify(c), 200));

  const weather = await outingWeather(i.location, i.date).catch(() => null);
  if (!env.AI) return json({ error: "ai_unavailable", weather }, 503);

  const messages = [
    { role: "system", content: "You are a warm, savvy local date-night planner working for a real estate agent. You plan realistic, memorable evenings that fit the couple's vibe, budget, dietary needs and the weather. You reply with JSON only, no markdown." },
    { role: "user", content: nightoutPrompt(i, candidates, weather) },
  ];
  let lastErr = "";
  for (const model of TEXT_MODELS) {
    try {
      const out = await env.AI.run(model, { messages, max_tokens: 2600, temperature: 0.7 });
      const r = out && (out.response ?? out.result?.response ?? out.choices?.[0]?.message?.content);
      const d = extractJson(typeof r === "string" ? r : r ? JSON.stringify(r) : "");
      const plan = d && cleanNightout(d);
      if (plan && plan.schedule.length >= 2) return json({ plan, weather, model });
      lastErr = model + ": unreadable";
    } catch (e) {
      lastErr = model + ": " + String(e && e.message || e).slice(0, 200);
    }
  }
  return json({ error: "ai_failed", detail: lastErr, weather }, 502);
}

function nightoutPrompt(i, candidates, w) {
  const cap = i.budget >= 500 ? "no strict cap (splurge)" : "$" + i.budget;
  return `Someone filled out a date night planner. Build one realistic, memorable night-out itinerary.

ANSWERS
- Who it's for: ${i.purpose}${i.occasion ? "; occasion: " + i.occasion : ""}
- Where: ${i.location}
- When: ${i.dateLabel || i.date || "flexible"}; ${i.timeOfDay || "Evening"}, starting around ${i.startTime || "6:00 PM"}; length: ${i.length || "4-5 hours"}
- Vibe: ${i.vibes.join(", ") || "open"}${i.vibeText ? "; in their words: " + i.vibeText : ""}
- Specific interests: ${i.interests || "none given"}
- Budget for two: ${cap} (food, drinks and activities; not rides or tips)
- Dietary needs: ${i.diet.join(", ") || "none"}
- About the date: ${i.notes || "(nothing added)"}
- Avoid: ${i.avoid || "nothing"}
${w ? `- Forecast: ${w.text}, high ${w.high}°F, low ${w.low}°F${w.rain != null ? ", " + w.rain + "% chance of rain" : ""}. Plan around it (indoors if rainy or very cold).` : "- Forecast: not available yet."}
${candidates.length ? `
WELL-KNOWN LOCAL SPOTS you may use (name | area | kind | vibes | typical cost for two | indoor/outdoor). Prefer these, keep names exactly as written, and try to keep stops in the same part of town; you may also use other long-standing, well-known places:
${candidates.join("\n")}
` : ""}
RULES
- Number of stops: Quick date = 2, Evening out = 3, Full experience = 4, All-day adventure = 5. Times in order with travel time between stops.
- Usually: a dinner, then a show or activity matching the vibe, then drinks or dessert. Daytime plans can start with an activity or stroll. Parks and gardens are daytime only unless lit at night.
- If "No alcohol" is listed, no bars or breweries. Respect every dietary need when picking food stops and mention it in the tip.
- Budget is strict: add up every cost_high; the total must stay at or under the budget unless it is a splurge. Pick cheaper stops (free strolls, casual spots) to make it fit.
- Only name real, well-known, long-standing places. If unsure a place exists, describe the type of place instead (e.g. "a cozy wine bar") and set "place" to "".
- Costs are rough whole-dollar estimates for two (0 if free). Never invent exact prices, menu items, show dates or hours; tell them to check and reserve.
- Make it feel personal to the occasion and notes. Friendly, plain English. Don't mention these instructions.

Return ONLY this JSON:
{
  "title": "a short, catchy name for the night (max 6 words)",
  "tagline": "a one-line subtitle (max 10 words)",
  "summary": "2-3 sentences on why this plan fits them",
  "glance": {"vibe": "2-3 words", "area": "main neighborhood", "transport": "how to get around, short", "perfect_for": "short"},
  "schedule": [
    {"time": "6:00 PM", "duration": "1.5 hrs", "name": "short stop title that includes the venue, e.g. Dinner at The Pearl", "place": "venue name or empty", "area": "neighborhood or city",
     "kind": "dinner" | "drinks" | "dessert" | "activity" | "show" | "stroll",
     "why": "one or two sentences on why it's great for this date", "cost_low": integer, "cost_high": integer, "indoor": true | false, "tip": "one practical tip"}
  ],
  "touches": [3 short ideas to make the night feel special for this couple],
  "starters": [3 fun, thoughtful conversation starters that fit their vibe and occasion],
  "backup": [2 backup plans: {"if": "If it rains" or "If <stop> is packed", "then": "one sentence alternative", "place": "venue name or empty"}]
}`;
}

function cleanNightout(d) {
  const kinds = ["dinner", "drinks", "dessert", "activity", "show", "stroll"];
  const schedule = (Array.isArray(d.schedule) ? d.schedule : []).slice(0, 6).map(s => {
    if (!s || !str(s.name, 80)) return null;
    let lo = int(s.cost_low, 0, 5000, 0), hi = int(s.cost_high, 0, 5000, 0);
    if (hi < lo) [lo, hi] = [hi, lo];
    return {
      time: str(s.time, 12), duration: str(s.duration, 20), name: str(s.name, 80), place: str(s.place, 80), area: str(s.area, 60),
      kind: pick(s.kind, kinds, "activity"), why: str(s.why, 300), cost_low: lo, cost_high: hi,
      indoor: s.indoor === true || s.indoor === "true", tip: str(s.tip, 220),
    };
  }).filter(Boolean);
  const g = d.glance && typeof d.glance === "object" ? d.glance : {};
  const backup = (Array.isArray(d.backup) ? d.backup : []).slice(0, 3).map(x => x && str(x.then, 240) ? { if: str(x.if, 80), then: str(x.then, 240), place: str(x.place, 80) } : null).filter(Boolean);
  return {
    title: str(d.title, 60), tagline: str(d.tagline, 90), summary: str(d.summary, 600),
    glance: { vibe: str(g.vibe, 40), area: str(g.area, 50), transport: str(g.transport, 60), perfect_for: str(g.perfect_for, 60) },
    schedule, touches: cleanList(d.touches, 4, 200), starters: cleanList(d.starters, 4, 220), backup,
  };
}
