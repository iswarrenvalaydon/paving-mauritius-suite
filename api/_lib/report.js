// The morning report: what the bot did, who paid, and which products clients took, grouped by type.
const { db, getSetting } = require("./common");

const rs = (n) => `Rs ${Math.round(Number(n) || 0).toLocaleString("en-MU")}`;
const mapOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

// Product family of a quotation line.
function family(desc) {
  const d = String(desc || "").toLowerCase();
  if (/evergreen/.test(d)) return "Evergreen";
  if (/kerb/.test(d)) return "Kerbs";
  if (/cobble|140\s*x\s*140/.test(d)) return "Cobbles";
  if (/slab|600\s*x\s*300|450\s*x\s*450|300\s*x\s*300/.test(d)) return "Slabs";
  if (/paver|200\s*x\s*100|brick/.test(d)) return "Pavers";
  return "Other";
}
const FAMILIES = ["Pavers", "Cobbles", "Slabs", "Evergreen", "Kerbs", "Other"];

function addItems(groups, quote) {
  for (const q of quote?.quotes || []) {
    for (const i of q.items || []) {
      const fam = family(i.desc);
      const key = String(i.desc || "").replace(/\s+/g, " ").trim().slice(0, 80) || fam;
      const g = (groups[fam] ||= {});
      const e = (g[key] ||= { qty: 0, amount: 0 });
      e.qty += Number(i.qty) || 0;
      e.amount += (Number(i.qty) || 0) * (Number(i.unit_price_incl_vat) || 0);
    }
  }
}

function groupLines(groups) {
  const out = [];
  for (const fam of FAMILIES) {
    const g = groups[fam];
    if (!g) continue;
    const rows = Object.entries(g);
    const qty = rows.reduce((s, [, e]) => s + e.qty, 0);
    const amount = rows.reduce((s, [, e]) => s + e.amount, 0);
    out.push(`${fam}: ${Math.round(qty).toLocaleString("en-MU")} pcs, ${rs(amount)}`);
    for (const [name, e] of rows.sort((a, b) => b[1].amount - a[1].amount).slice(0, 6)) out.push(`  - ${name}: ${Math.round(e.qty).toLocaleString("en-MU")} pcs, ${rs(e.amount)}`);
  }
  return out;
}

async function buildReport(hours = 24) {
  const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const [{ data: drafts }, { data: contacts }, quotesMap, paysMap] = await Promise.all([
    db().from("wa_drafts").select("wa_id,status,quote,decided_at,created_at").gte("created_at", new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString()).limit(2000),
    db().from("wa_contacts").select("wa_id,name,profile_name"),
    getSetting("quote_totals", {}), getSetting("payments", {}),
  ]);
  const quoteTotals = mapOf(quotesMap), pays = mapOf(paysMap);
  const nameOf = new Map((contacts || []).map((c) => [c.wa_id, c.name || c.profile_name || `+${c.wa_id}`]));
  const who = (id) => nameOf.get(id) || `+${id}`;
  const inPeriod = (d) => String(d.decided_at || d.created_at || "") >= since;

  // 1. What the bot did.
  const recent = (drafts || []).filter(inPeriod);
  const sent = recent.filter((d) => d.status === "sent");
  const auto = sent.filter((d) => d.quote?.auto).length;
  const waiting = (drafts || []).filter((d) => d.status === "pending");
  const { data: newest } = await db().from("wa_messages").select("wa_id").eq("direction", "in").gte("sent_at", since).limit(2000);
  const clients = new Set((newest || []).map((m) => m.wa_id)).size;

  // 2. Who paid.
  const paidLines = [];
  for (const [id, list] of Object.entries(pays)) {
    for (const p of Array.isArray(list) ? list : []) {
      if (String(p.at || "") < since) continue;
      const qt = quoteTotals[id];
      paidLines.push(`${who(id)} (+${id}): ${rs(p.amount)}${qt ? ` of ${rs(qt.total)} (${qt.ref})` : ""}`);
    }
  }
  const proofs = waiting.filter((d) => d.quote?.payment).map((d) => `${who(d.wa_id)} (+${d.wa_id}): ${rs(d.quote.payment.amount)}${d.quote.payment.bank ? ` ${d.quote.payment.bank}` : ""}, to check`);

  // 3. Products: quoted in the period, and what the paying clients took.
  const quotedGroups = {};
  for (const d of sent) if (d.quote?.quotes?.length) addItems(quotedGroups, d.quote);
  const payers = Object.entries(pays).filter(([, l]) => (Array.isArray(l) ? l : []).some((p) => String(p.at || "") >= since)).map(([id]) => id);
  const paidGroups = {};
  for (const id of payers) {
    const last = (drafts || []).filter((d) => d.wa_id === id && d.status === "sent" && d.quote?.quotes?.length).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
    if (last) addItems(paidGroups, last.quote);
  }

  // 4. Money, all clients.
  let quoted = 0, received = 0, due = 0, unpaid = 0, unpaidN = 0;
  for (const [id, q] of Object.entries(quoteTotals)) {
    const paid = (Array.isArray(pays[id]) ? pays[id] : []).reduce((s, p) => s + Number(p.amount || 0), 0);
    quoted += Number(q.total) || 0;
    received += paid;
    if (paid > 0) due += Math.max(0, (Number(q.total) || 0) - paid);
    else { unpaid += Number(q.total) || 0; unpaidN += 1; }
  }

  const label = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", timeZone: "Indian/Mauritius" }).format(new Date());
  const lines = [
    `Hey Paving report, ${label} (last ${hours} h)`,
    "",
    `Clients who wrote: ${clients}. Replies sent: ${sent.length} (${auto} by the bot alone, ${sent.length - auto} by you or Julien). Waiting for you: ${waiting.length}.`,
    "",
    "PAID",
    ...(paidLines.length ? paidLines : ["No payment confirmed in the Suite."]),
    ...(proofs.length ? ["Payment proofs waiting to be checked:", ...proofs] : []),
    "",
    "PRODUCTS THE PAYING CLIENTS TOOK",
    ...(groupLines(paidGroups).length ? groupLines(paidGroups) : ["None."]),
    "",
    "PRODUCTS QUOTED IN THE PERIOD",
    ...(groupLines(quotedGroups).length ? groupLines(quotedGroups) : ["No quotation sent."]),
    "",
    `Total received (all clients): ${rs(received)}. Balance due from clients who started paying: ${rs(due)}. Quoted, nothing paid yet: ${rs(unpaid)} (${unpaidN}).`,
  ];
  return { text: lines.join("\n"), summary: { clients, sent: sent.length, auto, waiting: waiting.length, paid: paidLines.length, proofs: proofs.length, received, due } };
}

module.exports = { buildReport, family };
