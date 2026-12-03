// Facebook ads the team has described to the bot.
// Each ad clients arrive from is remembered under a key; the team tells the bot once
// what the ad shows (e.g. "600x300 Light Grey + 300x300 Dark Grey design") and the bot
// uses that for every client from that ad.
const { getSetting, setSetting } = require("./common");

const clean = (t) => String(t || "").replace(/\s+/g, " ").trim();

// The text of an ad, as stored at the start of the client's message by the webhook.
function adText(r) {
  return [r.headline, r.body].filter(Boolean).map(clean).join(" – ").replace(/"/g, "'").slice(0, 300);
}

function adKey(r) {
  if (!r) return "";
  if (r.source_id) return `id:${clean(r.source_id)}`;
  if (r.source_url) return `url:${clean(r.source_url)}`;
  const t = adText(r);
  return t ? `text:${t.toLowerCase()}` : "";
}

// "[From Facebook ad: "text" https://… (ad 123)] " at the start of a stored message.
const MARK = /^\[From Facebook (ad|post)(?:: "([^"]*)")?(?: (https?:\/\/\S+?))?(?: \(ad ([^)]+)\))?\] /;

function adFromBody(body) {
  const m = MARK.exec(String(body || ""));
  if (!m) return null;
  const r = { source_type: m[1], headline: m[2] || "", source_url: m[3] || "", source_id: m[4] || "" };
  const key = adKey(r);
  return key ? { key, label: r.headline || r.source_url || "Facebook ad", url: r.source_url } : null;
}

// The same ad can come with a new ID (or cut-off text). Recognise it by its text: the start of the text matches an ad the team already described.
const norm = (t) => clean(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function describedByText(text, ads) {
  const n = norm(text);
  if (n.length < 20) return null;
  for (const [key, a] of Object.entries(ads || {})) {
    if (!a || !a.design) continue;
    const m = norm(a.label);
    const p = Math.min(n.length, m.length);
    if (p >= 20 && n.slice(0, p) === m.slice(0, p)) return { key, ad: a };
  }
  return null;
}

// Same text (start of the text matches) = the same ad, whatever its ID.
function sameText(a, b) {
  const x = norm(a), y = norm(b);
  const p = Math.min(x.length, y.length);
  return p >= 20 && x.slice(0, p) === y.slice(0, p);
}

// One entry per ad text, for the Setup list: prefers the described one, else the newest. "keys" lists every ID of that ad.
function groupAds(ads) {
  const groups = [];
  const entries = Object.entries(ads || {}).filter(([, a]) => a).sort((x, y) => String(y[1].first_seen || "").localeCompare(String(x[1].first_seen || "")));
  for (const [key, a] of entries) {
    const g = groups.find((g) => sameText(g.label, a.label));
    if (!g) { groups.push({ key, ...a, keys: [key] }); continue; }
    g.keys.push(key);
    if (!g.design && a.design) Object.assign(g, { ...a, key, keys: g.keys });
  }
  return groups;
}

// The ad the client most recently came from (messages oldest first).
function latestAd(messages) {
  for (let i = (messages || []).length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.direction !== "in") continue;
    const ad = adFromBody(m.body);
    if (ad) return ad;
  }
  return null;
}

async function getAds() {
  const ads = await getSetting("ads", {});
  return ads && typeof ads === "object" && !Array.isArray(ads) ? ads : {};
}

// Remember an ad clients arrive from (design stays empty until the team describes it).
async function noteAd(r) {
  const key = adKey(r);
  if (!key) return;
  const ads = await getAds();
  const img = /^https:\/\//.test(String(r.image_url || "")) ? String(r.image_url) : "";
  if (ads[key]) {
    // Keep the ad's own picture (when WhatsApp passes it) so the bot can compare client photos with it.
    if (img && !ads[key].image_manual && ads[key].image !== img) { ads[key] = { ...ads[key], image: img }; await setSetting("ads", ads); }
    return;
  }
  if (Object.values(ads).some((a) => a && sameText(a.label, adText(r)))) return; // same ad, new ID: nothing new to save
  const same = describedByText(adText(r), ads);
  ads[key] = { label: adText(r) || clean(r.source_url) || "Facebook ad", url: clean(r.source_url), design: same ? same.ad.design : "", image: img, first_seen: new Date().toISOString() };
  await setSetting("ads", ads);
}

async function describeAd(key, design, extra = {}) {
  if (!key) throw new Error("Which ad?");
  const ads = await getAds();
  const prev = ads[key] || { label: clean(extra.label) || "Facebook ad", url: clean(extra.url), first_seen: new Date().toISOString() };
  ads[key] = { ...prev, design: clean(design).slice(0, 500), updated_at: new Date().toISOString() };
  for (const k of Object.keys(ads)) if (k !== key && ads[k] && sameText(ads[k].label, ads[key].label)) ads[k] = { ...ads[k], design: ads[key].design, updated_at: ads[key].updated_at };
  await setSetting("ads", ads);
  return ads[key];
}

// The picture of an ad uploaded by the team: kept for every ID of the same ad, never replaced by WhatsApp's short-lived link.
async function setAdImage(key, url) {
  const ads = await getAds();
  if (!ads[key]) throw new Error("That ad isn't in the list any more");
  for (const k of Object.keys(ads)) if (k === key || (ads[k] && sameText(ads[k].label, ads[key].label))) ads[k] = { ...ads[k], image: url, image_manual: true };
  for (const k of Object.keys(ads)) if (ads[k]) ads[k] = { ...ads[k], current: k === key || sameText(ads[k].label, ads[key].label) };
  await setSetting("ads", ads);
  return ads[key];
}

// The ad running now: the bot assumes it when WhatsApp doesn't say which ad a client came from. One at a time.
async function setCurrentAd(key) {
  const ads = await getAds();
  if (!ads[key]) throw new Error("That ad isn't in the list any more");
  for (const k of Object.keys(ads)) if (ads[k]) ads[k] = { ...ads[k], current: k === key || sameText(ads[k].label, ads[key].label) };
  await setSetting("ads", ads);
  return ads[key];
}

async function deleteAd(key) {
  const ads = await getAds();
  const label = ads[key] && ads[key].label;
  delete ads[key];
  if (label) for (const k of Object.keys(ads)) if (ads[k] && sameText(ads[k].label, label)) delete ads[k];
  await setSetting("ads", ads);
}

// When WhatsApp didn't pass the ad on, the team tells the bot which ad the client came from.
// Stored per client in setting "client_ads": { wa_id: ad key, or "none" for "not from an ad" }.
async function pickedAds() {
  const m = await getSetting("client_ads", {});
  return m && typeof m === "object" && !Array.isArray(m) ? m : {};
}

async function pickAd(waId, key) {
  const map = await pickedAds();
  if (key !== "none") {
    const ads = await getAds();
    if (!ads[key]) throw new Error("That ad isn't in the list any more");
  }
  map[waId] = key;
  const keys = Object.keys(map);
  if (keys.length > 1000) keys.slice(0, keys.length - 1000).forEach((k) => delete map[k]);
  await setSetting("client_ads", map);
}

// The client's ad: from their messages, otherwise the one the team picked.
function resolveAd(messages, picked, ads) {
  const fromChat = latestAd(messages);
  if (fromChat) {
    if (ads[fromChat.key] && ads[fromChat.key].design) return fromChat;
    const same = describedByText(fromChat.label, ads);
    return same ? { ...fromChat, key: same.key, label: same.ad.label || fromChat.label } : fromChat;
  }
  if (!picked || picked === "none" || !ads[picked]) return null;
  return { key: picked, label: ads[picked].label || "Facebook ad", url: ads[picked].url || "", picked: true };
}

// The client's first message didn't reach the Suite (very often the automatic text after tapping
// an ad), nothing has been sent to them yet, and we can't tell which ad it was: ask the team.
const NOT_PASSED = /^\[Message not passed on by WhatsApp/;
function needsAdPick(messages, picked, ads) {
  if (picked) return false; // the team already answered ("none" included)
  if (!Object.values(ads).some((a) => a && a.design)) return false; // no described ads to choose from
  const list = messages || [];
  if (list.some((m) => m.direction === "out")) return false;
  const firstIn = list.find((m) => m.direction === "in" && m.type !== "call");
  return Boolean(firstIn && (firstIn.type === "unsupported" || NOT_PASSED.test(String(firstIn.body || ""))) && !latestAd(list));
}

// What the bot is told about the client's ad.
function adPrompt(ad, info) {
  if (!ad) return "";
  if (ad.assumed) return `WhatsApp did not tell us which ad this client came from. Our CURRENT Facebook ad is "${ad.label}"${info && info.design ? ` and it shows: ${info.design}` : ""}. Assume the client came from it (use its design for the first reply and measurements), but if anything the client wrote or sent points to another product, follow the client.`;
  if (info && info.design) {
    return `This client came from our Facebook ad "${ad.label}". The team says this ad shows: ${info.design}. That is what the client wants (product, sizes, colours, design) unless they say they want something else or send a photo of another of our products (then that product is what they want): when they send measurements, give the estimate for it straight away and never ask which slab, size or colour.`;
  }
  return `This client came from our Facebook ad "${ad.label}", but the team hasn't told you yet what this ad's picture shows. For a first reply, thank them and ask for their measurements as usual (name the product only as the ad text does). If they have already sent measurements, don't ask the client which slab, size or colour: give the area and set needs_team so the team can tell you what the ad shows.`;
}

module.exports = { setCurrentAd, setAdImage, groupAds, adKey, adText, adFromBody, latestAd, getAds, noteAd, describeAd, deleteAd, adPrompt, pickedAds, pickAd, resolveAd, needsAdPick };
