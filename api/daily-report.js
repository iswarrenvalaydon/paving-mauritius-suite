// 07:30 in Mauritius (03:30 UTC, see vercel.json "crons"): the morning report to the owner and Julien.
const { getSetting, logEvent } = require("./_lib/common");
const { buildReport } = require("./_lib/report");
const { sendTeamMessage } = require("./_lib/referrals");

async function sendReport(hours = 24) {
  const { text, summary } = await buildReport(hours);
  const oneLine = text.split("\n").map((l) => l.trim()).filter(Boolean).join(" | ").slice(0, 1000);
  const label = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", timeZone: "Indian/Mauritius" }).format(new Date());
  const owner = String(await getSetting("owner_number", "23057396517"));
  const julien = String(await getSetting("sales_manager_number", "23058212040"));
  const sent = [];
  for (const to of [...new Set([owner, julien])]) {
    try { await sendTeamMessage(to, "report", [label, oneLine], { text, maxLen: 1000 }); sent.push(to); }
    catch (e) { await logEvent("daily_report_error", { to, message: String(e?.message || e).slice(0, 300) }); }
  }
  return { sent, summary };
}

module.exports = async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers?.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: "no" });
  try {
    const out = await sendReport();
    await logEvent("daily_report", out);
    return res.status(200).json({ ok: true, ...out });
  } catch (err) {
    await logEvent("daily_report_error", { message: String(err?.message || err).slice(0, 300) });
    return res.status(500).json({ error: "report failed" });
  }
};
module.exports.sendReport = sendReport;
