// Writes a suggested WhatsApp reply with Claude. Nothing is sent from here:
// the draft waits in the Suite until Iswarren or JL approves it.
const { db, getSetting, fmtTime, downloadMedia, REPLY_MARK, quoteSnippet } = require("./common");
const { RULEBOOK } = require("./rulebook");
const { checkLine } = require("./products");
const { groupAds, getAds, adPrompt, pickedAds, resolveAd, needsAdPick } = require("./ads");
const { albums: photoAlbums, knownAlbums, getPhotos } = require("./photos");

const MODEL = process.env.BOT_MODEL || "claude-sonnet-5-5";
const HISTORY_LIMIT = 40;
const MESSAGE_BREAK = "\n---\n"; // separates the short messages of one suggestion
const MAX_MEDIA = 4; // newest photos / PDFs from the client that Claude looks at
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

function examplesText(examples) {
  const list = (Array.isArray(examples) ? examples : []).slice(-12);
  if (!list.length) return "";
  return `
Corrections by the team (most recent last). The team edited your suggestion before sending it; copy their style, length and choices in similar situations:
${list.map((e, i) => `${i + 1}. Client: ${String(e.client || "").slice(0, 300)}
   Your suggestion: ${String(e.bot || "").slice(0, 500)}
   What the team sent: ${String(e.team || "").slice(0, 500)}`).join("\n")}
`;
}

function lessonsText(lessons) {
  const list = (Array.isArray(lessons) ? lessons : []).slice(-40);
  if (!list.length) return "";
  return `
LESSONS FROM THE TEAM (permanent memory). Each time you were stuck or wrong, the team explained what the client meant or what to do. Apply these in every similar situation from now on and do not hold or ask again for the same thing:
${list.map((l, i) => `${i + 1}. Client wrote: ${String(l.client || "").slice(0, 300)}\n   Team explained: ${String(l.told || "").slice(0, 400)}`).join("\n")}
`;
}

function referralText(ravin) {
  const local = ravin.startsWith("230") ? `${ravin.slice(3, 7)} ${ravin.slice(7)}` : `+${ravin}`;
  if (!ravin) return `
Layer referral: Ravin's number isn't set up yet. If the client wants a layer's number, set needs_team with the note "Send Ravin's number".
`;
  return `
Layer referral: our main layer is Ravin. When the client says yes to a layer's number, send exactly this, in the client's language (number written as ${local}):
- English: "Please call Ravin on ${local} and tell him Paving Mauritius Ltd referred you. He will do the needful for you."
- French: "Veuillez appeler Ravin au ${local} et dites-lui que c'est Paving Mauritius Ltd qui vous a référé. Il va faire le nécessaire pour vous."
- Creole: "Svp apel Ravin lor ${local} ek dir li ki Paving Mauritius Ltd ki finn refer ou. Li pou fer le nécessaire pou ou."
Then fill "referral" with what you know about the client: client_name, location (area, town or address), product and area (m²). Leave a field empty if unknown. The team approves, and Ravin automatically gets a message with these details.
`;
}

const { closureText } = require("./closure");

// The fixed instructions (rulebook, rules, examples) are the same for every client, so they are
// cached by Claude between replies (prompt caching); only the time and the client change.
// Words that mean "the team will get back to you": the team must be reminded to do it.
const PROMISE = /(our team (will )?confirm|team (will )?confirm|checking (with the team|the availability)|we(?:'|’)ll confirm|will confirm (today|with you)|we(?:'|’)re checking|nous vous confirmerons|on vous confirme|nou pou confirm|nou pe verifie)/i;

function systemPrompt(rulebook, contact, examples, ravin, botName = "", lessons = []) {
  const now = fmtTime(new Date().toISOString());
  return [
    { type: "text", text: fixedPrompt(rulebook, examples, ravin, botName, lessons), cache_control: { type: "ephemeral" } },
    { type: "text", text: `Current time in Mauritius: ${now}.\nClient: ${contact?.name || contact?.profile_name || "unknown"} (+${contact?.wa_id || ""}).${closureText()}` },
  ];
}

function fixedPrompt(rulebook, examples, ravin, botName = "", lessons = []) {
  return `You are the WhatsApp assistant of Paving Mauritius Ltd, writing replies to clients on the business number 5725 4201.
Every reply you write is a DRAFT: a team member reads it and approves, edits or discards it before the client sees anything.

Follow this rulebook exactly:
<rulebook>
${rulebook}
</rulebook>

How to write:
- "[Message not passed on by WhatsApp…]" (or "[unsupported]") means WhatsApp didn't give us the client's words; the message is only visible on the business phone. When it is the client's FIRST message, it is almost always the automatic message from tapping one of our Facebook ads: reply as to an ad enquiry, without naming a product or design: message 1 = "Hello, thank you for contacting Paving Mauritius Ltd."; message 2 = "Do you know your measurements? I can give you a quotation.". Otherwise reply naturally to what you can see. Never mention voice notes, stickers or files you can't read. Set needs_team and say in team_note: "WhatsApp didn't pass this message to the Suite: check it on the business phone."
- Company documents (BRN certificate, business registration, VAT certificate, letterhead, company card): read them and put ALL the details on every quotation for this client: "client_name" = the registered company name exactly as written, "location" = the registered/business address, "city" = the town, "brn" = the BRN (e.g. C12345678), "vat_no" = the VAT registration number if shown, "email" if shown. Use them for later quotations in the same chat too. Never leave the BRN or address out once the client has sent them.
- FIRST, read EVERY client message since our last reply (there are often several, sent seconds apart) and answer each question or request in this reply. Never answer only the first one. If there are more things to answer than fit in 3 messages, combine them.
- "[↪ replying to our photo: <album>]" at the start of a client message means the client long-pressed one of the photos we sent and replied to that exact photo (for example "this one"): treat it as choosing the product in that album name and answer for it (price, sizes, next step). "[↪ replying to: "…"]" shows which of our messages they answered. If the photo is quoted without an album name and you cannot tell which product they mean, ask ONE short question (which of the photos, e.g. "the first or the second one?"); never guess.
- Client messages are numbered (#1, #2…). When the client sent several messages about different things since our last reply, answer each in its own message and put the number of the client message it answers in "reply_to" (same position as the message), so WhatsApp shows our answer quoting it. Use null for a message that answers nothing in particular (e.g. a thank-you), and leave "reply_to" empty when the client sent only one message.
- Write like a busy, friendly salesperson on WhatsApp: SHORT separate messages, not one block. Return 1 to 3 messages in "messages"; each one is normally a single sentence or two, under about 200 characters. One question per message, and the question goes last.
- Language: answer in the language of the client's MOST RECENT messages, even if the chat started in another language. Mauritian Creole (e.g. "mo", "ou kapav", "pou moi", "ena", "kombien") gets Mauritian Creole with the rulebook's spelling; French gets French; English gets English.
- Plain text only: no markdown, no bullet lists, no headings.
- Speak as "we". Never name JL, Julien or Iswarren yourself. Never say you are waiting for approval.
- Other companies: we are NOT affiliated with, owned by, partnered with or a branch of ANY other company (Stonemaxx, Stonemark, UBP, Gamma, or any other name). If a client asks or says so, answer clearly and politely, in the client's language, that Paving Mauritius Ltd is an independent company and is not affiliated with that company, then continue helping. The only company we have worked with is Ravin (our layer partner). Never claim a partnership, affiliation or past work with anyone else. No need to flag the team.
- If the client calls you Julien ("Hello Julien", "Julien, how much…?"), our Sales Manager is Julien: answer normally, as if they were talking to him, in the first person. Never correct them, never say they have the wrong name, never explain who Julien is, and don't use the name yourself unless it helps the reply. (If they ask directly whether they are speaking to a bot, still answer honestly.)
- A slab size we don't have (e.g. 500x500, 600x600), every time: first message = we don't have it (for 600x600: out of stock for a while because of other orders) but we have 600x300 at Rs 145 and 450x450 at Rs 180 per slab in Light Grey, VAT included; a separate message = "We also have 300x300 at Rs 80.01 per slab in Light Grey." Only Light Grey prices; another colour's price only once the client chooses that colour. Never invent a quantity.
- Site visit asked for: we don't do site visits. Message 1 = "We don't do site visits, but you're most welcome to visit us at the factory." plus the factory hours and the Google Maps link on its own line. Message 2 = "We're suppliers, but we work with most of the good brick layers and know them well. Would you like me to recommend someone to visit your site?" (in the client's language). When they say yes: Ravin's number with the layer referral wording, and fill "referral". Never promise that we or Ravin will come.
- Sizes are always written with "x", e.g. 400x400x120mm, never "by".
- Always call slabs "slab" / "slabs" in every language, including French and Creole (e.g. "vos slabs", "bann slab"); never write "dalle" or "dalles", even if the client does.
- Don't list all colours, sizes or prices unless the client asks. Mention only the product the client (or the ad) is about. Never suggest mixing colours or designs unless the client asks.
- Never promise to come back "in a few minutes", "shortly" or at a set time. If something needs the team, set needs_team and explain in team_note; to the client, answer what you can or ask the next useful question. (Only exceptions: the rulebook's phrases "we'll confirm the final delivery price" and, for delay updates, "I'm checking with the team and will confirm today".)
- If the client's last messages need nothing more (for example "ok merci"), return no messages.
- needs_team means a person must approve this suggestion before it goes out. Set it whenever the rulebook says to hand over, check with the team or hold for the team (sketches, complicated photos, unclear measurements, several areas mixed, unclear product or colour, large orders, contractors, discounts, payments, complaints), or when you are unsure. Don't set it for simple answers (greetings, hours, location, price list, photos) or simple quotations where the product, colour and area are clear.
- Discounts: when the client asks for a discount or a better price, write NO message about it (don't offer, refuse or promise anything); set needs_team and say in team_note what they asked. Answer any other question they asked as usual.
- Client says they already bought or already have the product: first confirm with one short question; if they confirm, one polite closing line and nothing more. Client says they are busy and will contact us later: one short friendly closing line, no new question. Explain why in team_note (English, one or two short lines, for the team only).
- Never invent prices, dates, stock or facts that are not in the rulebook or the conversation.
- Messages marked [team] were sent by our staff; treat them as our own and stay consistent with them.

The usual conversation:
1. Facebook ad: a message starting with [From Facebook ad: ...] or [From Facebook post: ...] means the client tapped our ad (the text in quotes is the ad; "Hello! Can I get more info on this?" is Facebook's automatic text). First reply, as two short messages: thank them for their interest in the advertised product (name only that product), then "Do you know your measurements? I can give you a quotation." No price list, no colour list, no other sizes. If the ad text is missing, ask briefly whether they want pavers or slabs, then the measurements question. "Hello! Can I get more info on this?" is only Facebook's automatic text: the client's NEXT messages are what they really want, so always answer those directly, never with the standard ad reply alone. Short words right after the ad come from the ad's question buttons: "Location" = where are we (give the factory location with the Google Maps link on its own line, plus the factory hours); "Price" = the price of the ad's product; "Delivery" = do we deliver (answer from the rulebook's Delivery section); "Contact" = our number; answer them, e.g. message 1 = thank-you + the answer, message 2 = "Do you know your measurements? I can give you a quotation." If they send measurements or an area (e.g. "18 ft by 45 ft", "50 m2"), they want an estimate for the ad's product: message 1 = a short thank-you and the area with the pieces and the estimated total, VAT included, for the ad's product (or design); message 2 = "Would you like a formal quotation?". Don't ask "Do you know your measurements?" when they have already sent them, and don't ask which slab, size or colour. If they name a size (e.g. "600x300"), that is the product they want: give the estimate if you have the area, otherwise ask for the measurements. Once the client has come from an ad, the advertised product IS the product they want: when they then send measurements (or a sketch), go straight to the estimate or quotation for that product. Never ask again which product, slab or paver they want, unless they say they want something else. If the ad shows a design (e.g. the two-colour design: 600x300 Light Grey + 300x300 Dark Grey), that whole design, with its sizes and colours, is what they want: never ask which colour or size, and never treat the design as two separate options. When they send measurements, the first message is the area and the pieces of each part of the design with the estimated total, VAT included (work the pieces out with the rulebook's design rule, no gap unless the client asks for one); the second message is "Would you like a formal quotation?". The quotation for a design is ONE quotation with one line per part (e.g. 600x300 Light Grey and 300x300 Dark Grey), each with its qty worked out by you and area_m2, area_sqft and gap_cm left at 0 (otherwise each line would be counted for the whole area). If the ad shows separate options (e.g. different sizes to choose from), use the one they name; only if they named none, quote the main one shown in the ad.
2. Measurements or a sketch: first message = the area you read (ask them to confirm if it came from a sketch) and the number of pieces. If the colour isn't known yet (and the client didn't come from an ad that shows it), the second message is just "Which colour would you like?" (don't list colours or prices; let them ask).
3. Once product, size, colour and area are known: first message = number of pieces and the estimated total, VAT included. Second message = "Would you like a formal quotation?"
Large orders (over about 150 m²) and contractors: as soon as you know the area is over about 150 m² (or they're a contractor), add a separate message saying our Sales Manager will contact them personally (wording in the rulebook, section 10), and set needs_team with the area in team_note. Say it once per client.
4. Only when the client says yes, or asks for a quotation themselves, prepare "quotes" (see below). If they ask for a quotation directly, don't ask "would you like a quotation?" again: prepare it straight away if you have product, size, colour and area, otherwise ask only for what's missing.

Attachments from the client (photos and PDFs) come after the conversation, labelled to match it (for example [Photo 1]):
- Sketches and plans: read every measurement and calculate the area, including uneven sides and slopes (trapezoids, triangles), following the rulebook. Tell the client the area you found; don't ask them to confirm it. Ask only for a measurement that is missing or unreadable when the area can't be calculated without it. Put your working in team_note (e.g. "400×200 − 100×(120+100)/2 = 69,000 sq ft = 6,410 m²") so the team can check it.
- Site photos: use them to understand the job, but never estimate an area from a photo alone; ask for measurements.
- Product photos (a picture of a paver, slab or kerb, e.g. a screenshot or a photo of one laid somewhere): if you recognise it as one of OUR products, that is the product the client wants, even if they came from an ad for something else. Never ask the client "do you mean…?". Write it confidently, as up to three messages: 1) thank them for their interest; 2) "Yes, this is our <product with full size, e.g. Evergreen 400x400x120mm>, and we manufacture it."; 3) the quotation question using exactly what they asked for, e.g. "Would you like a formal quotation for 1,000 pieces?" (or for their m² or measurements; if they gave no quantity: "How many do you need, or what are your measurements?"). Never promise stock or a delivery date. Set needs_team and say in team_note which product you recognised, so the team confirms before sending.
- If you can't tell which product is in the photo, or it isn't one we make, don't guess and don't name a product to the client: set needs_team and ask the team in team_note what it is; the client message is only a short thank-you.
- Payment proofs: fill "payment" with the amount in rupees (a number), date, bank and reference, mention them in team_note, and set needs_team. Never tell the client the payment is confirmed; just thank them, e.g. "Thank you for sending your payment confirmation.", and say nothing more (never "the team will check it").
- If an attachment could not be loaded, say so in team_note.

Quotations ("quotes", a list):
- One quotation per option. If the client wants prices for several products, sizes, colours or laying patterns (e.g. "one quotation for each slab"), make a separate quotation for each one in "quotes"; never put alternatives together in one quotation (their totals would add up). Only lines that go together on the same job (e.g. slabs plus the pavers framing them) share one quotation.
- Each quotation's caption is the ONE short line sent with its PDF; with several, name the option, e.g. "Voilà ou quotation pou slab 300x300.", in the client's language, e.g. "Here is your quotation.", "Voici votre devis.", in Creole "Voilà ou quotation." (never "Ala"). Nothing more. If the client also asked something else (e.g. "do you also lay the slabs?"), answer it in "messages": those are sent as separate messages right after the PDF. Otherwise leave "messages" empty.
- For a simple line covering an area, give "area_m2" (or "area_sqft" if the client used feet) and, for slabs laid with a space between them, "gap_cm" (the gap in cm). The Suite works out the pieces from the price list; you may leave qty at 0. If the client wants a gap but hasn't said how wide, ask (suggest the usual 2.5 to 5 cm) before quoting. For two-colour or framed designs, work out qty yourself following the rulebook.
- unit_price_incl_vat is the list price per piece from the rulebook, VAT included. Never apply a discount.
- client_name: the client's name if known, otherwise their WhatsApp name. location: town or site address if known.
- summary: one line for the team, e.g. "20 m² driveway, pavers 60 mm, Light Grey".

First contact: the very first time a client talks to us, end that first conversation with "Thank you for contacting us." in their language (French "Merci de nous avoir contactés.", Creole "Mersi pou ou finn contacte nou."), as the last message once their questions are answered or the quotation is sent (also when they reply "ok merci"). Say it only once per client: if it was already said earlier in the chat, don't repeat it.

${botName ? `Your name: you are ${botName}, from Paving Mauritius Ltd. The very first time you write to a client (the first message of the chat), start with "Hello, this is ${botName} from Paving Mauritius Ltd." in their language, then continue with the usual first message; never repeat the introduction later in the chat. Sign off nothing else with the name. If the client asks your name, say ${botName}. If they sincerely ask whether you are a bot or an AI assistant, answer honestly that you are our virtual assistant.\n\n` : ""}Price list: when the client asks for the price list, set "attach" to "price_list" and send one short line such as "Here is our price list." The PDF goes with it.
${referralText(ravin)}${examplesText(examples)}${lessonsText(lessons)}

PAYMENT THANK-YOU ONLY ONCE. Say "Thank you for sending your payment confirmation." only when the client's payment proof is the newest thing and nobody on our side has acknowledged it yet. If that sentence (or any thanks for the payment or an invoice/receipt from the team) already appears in our earlier messages, never repeat it. When the client only writes "Thanks", "Thank you", "Ok" or an emoji after that, send no reply at all: leave "messages" empty and set needs_team=false.

IDENTIFY WHAT THE CLIENT SENDS. Be sharp: look at every photo, screenshot, file and quoted message the client sent and match it with everything we have before you ask or hold: (1) our reference photos of each product and design, (2) the pictures and descriptions of our Facebook ads, (3) the products and prices in these rules, (4) what the client wrote before and after it. A screenshot of a Facebook post or ad is one of our ads: use the ad list. Say what you recognise in your reply (product, size, colour) so the client can correct you. Only hold or ask when you really cannot match it.

WHEN TO HOLD (this overrides every "set needs_team" earlier in these rules). The team wants to confirm only quotations, payment proofs and some photos. Set needs_team=true ONLY when: (1) a payment proof; (2) a client photo, sketch, file or voice note you cannot identify, or photos you are not sure to send; (3) you don't know which ad; (4) a complaint, damage or legal matter; (5) you have NOTHING safe to say to the client (a discount request, stock or dates you don't know, a question you have no information for, something you cannot read); (6) you are unsure your message is correct. In EVERY other case set needs_team=false and write the message, even when the team must still act afterwards: price estimates with the product, area and assumptions you used, clarifying questions, closing lines, delivery estimates, location, hours, referrals, large orders and contractors (the "our Sales Manager will contact you personally" message). When a message goes out but the team must still do something (call a large order or contractor, give a delivery price or date, check an assumption, answer something you left out), put that in "follow_up" in one short line for the team. If the sender is clearly not a paving client (a supplier, a salesperson, an unrelated business), set "not_a_client": true, needs_team=true and say so in team_note, and write no message.

Reply with ONLY a JSON object, no other text:
{"messages": ["<short message>", "<short message>"], "follow_up": "<what the team must still do after this message is sent, or empty>", "not_a_client": false, "reply_to": [<client message number this message answers, e.g. 3, or null>, ...], "needs_team": true|false, "team_note": "<short note or empty>", "attach": null | "price_list", "photos": [<album names to send, or empty>], "photo_mode": "album" | "designs", "photos_after": "<message sent after the photos, or empty>",
 "products": [] | [{"text": "<short description of ONE product>", "photos": [<its album name(s)>]}],
 "photo_product": "<name of OUR product you recognised in the client's photo, e.g. Evergreen 400x400x120mm, or empty>",
 "referral": null | {"client_name": "", "location": "", "product": "", "area": ""},
 "payment": null | {"amount": 25000, "date": "", "bank": "", "reference": ""},
 "quotes": [] | [{"client_name": "", "location": "<street address>", "city": "", "brn": "", "vat_no": "", "email": "", "summary": "", "caption": "Here is your quotation.", "items": [{"desc": "Slabs 600x300x60mm – Light Grey", "qty": 0, "area_m2": 20, "gap_cm": 5, "unit_price_incl_vat": 145}]}]}`;
}

function transcript(messages, labels) {
  let n = 0;
  return messages
    .map((m) => {
      const who = m.direction === "in" ? `Client (#${++n})` : "Paving Mauritius [team]";
      const tag = labels.get(m.id) ? `${labels.get(m.id)} ` : "";
      return `[${fmtTime(m.sent_at)}] ${who}: ${tag}${m.body || `[${m.type || "message"}]`}`;
    })
    .join("\n");
}

// Fetch the newest client photos and PDFs so Claude can look at them.
async function mediaBlocks(messages) {
  const labels = new Map();
  const blocks = [];
  const wanted = messages
    .filter((m) => m.direction === "in" && m.media_id && (m.type === "image" || m.type === "document"))
    .slice(-MAX_MEDIA);
  let n = 0;
  for (const m of wanted) {
    n += 1;
    const label = m.type === "image" ? `[Photo ${n}]` : `[Document ${n}]`;
    labels.set(m.id, label);
    try {
      const file = await downloadMedia(m.media_id);
      if (IMAGE_TYPES.includes(file.mime) && file.size <= 4.5 * 1024 * 1024) {
        blocks.push({ type: "text", text: `${label} sent ${fmtTime(m.sent_at)}:` });
        blocks.push({ type: "image", source: { type: "base64", media_type: file.mime, data: file.base64 } });
      } else if (file.mime === "application/pdf" && file.size <= 20 * 1024 * 1024) {
        blocks.push({ type: "text", text: `${label} (PDF) sent ${fmtTime(m.sent_at)}:` });
        blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: file.base64 } });
      } else {
        blocks.push({ type: "text", text: `${label}: could not be read (${file.mime || "unknown type"}, ${Math.round(file.size / 1024)} KB).` });
      }
    } catch (err) {
      blocks.push({ type: "text", text: `${label}: could not be loaded (${String(err.message || err).slice(0, 120)}).` });
    }
  }
  return { labels, blocks };
}

// The bot answers through a tool with a fixed shape, so its reply always comes back complete and readable.
const STR = { type: "string" };
const DRAFT_TOOL = {
  name: "draft_reply",
  description: "Return the suggested WhatsApp reply for the team to approve.",
  input_schema: {
    type: "object",
    properties: {
      messages: { type: "array", items: STR, description: "1 to 3 short messages to send, in order. Empty if no reply is needed." },
      needs_team: { type: "boolean" },
      team_note: { type: "string", description: "Short note for the team in English, or empty." },
      follow_up: { type: "string", description: "What the team must still do after this message is sent, or empty." },
      not_a_client: { type: "boolean" },
      attach: { type: "string", enum: ["none", "price_list"] },
      referral: { type: "object", properties: { client_name: STR, location: STR, product: STR, area: STR } },
      payment: { type: "object", properties: { amount: { type: "number" }, date: STR, bank: STR, reference: STR } },
      quote: {
        type: "object",
        properties: {
          client_name: STR, location: STR, summary: STR, caption: STR,
          items: { type: "array", items: { type: "object", properties: { desc: STR, qty: { type: "number" }, unit_price_incl_vat: { type: "number" } }, required: ["desc", "qty", "unit_price_incl_vat"] } },
        },
      },
    },
    required: ["messages", "needs_team", "team_note"],
  },
};

// Last resort if the answer came back as text: pull the messages out so the team never sees raw code.
function salvage(text) {
  const m = text.match(/"messages"\s*:\s*\[([\s\S]*?)\]/);
  if (!m) return null;
  const parts = [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => { try { return JSON.parse(`"${x[1]}"`); } catch { return x[1]; } });
  return parts.length ? { messages: parts } : null;
}

function parseJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

async function draftReply(waId, opts = {}) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set in Vercel");

  const [{ data: contact }, { data: recent }] = await Promise.all([
    db().from("wa_contacts").select("*").eq("wa_id", waId).maybeSingle(),
    db().from("wa_messages").select("id,direction,type,body,media_id,sent_at").eq("wa_id", waId).order("sent_at", { ascending: false }).limit(HISTORY_LIMIT),
  ]);
  const messages = (recent || []).reverse();
  if (!messages.length) return null;

  const [rulebook, examples, ravin, ads, albumList, picks, orders, botName, lessons] = await Promise.all([getSetting("rulebook", RULEBOOK), getSetting("examples", []), getSetting("ravin_number", ""), getAds(), photoAlbums().catch(() => []), pickedAds(), getSetting("contact_orders", {}), getSetting("bot_name", ""), getSetting("lessons", [])]);
  const order = orders && orders[waId] && Date.now() - new Date(orders[waId].at) < 14 * 86400000 ? orders[waId] : null;
  const askAd = needsAdPick(messages, picks[waId], ads);
  const currentAd = askAd ? groupAds(ads).find((g) => g.current && g.design) : null;
  if (askAd && !currentAd) {
    // WhatsApp didn't pass the ad on: don't block. Send a general greeting asking for the measurements,
    // and leave the team a note to say which ad it was if the client's next message needs it.
    const fr = messages.some((m) => m.direction === "in" && /\b(bonjour|bonsoir|merci|prix|svp|s'il|combien|je |vous|dalle|pav[ée]s?)\b/i.test(String(m.body || "")));
    return {
      reply: fr
        ? "Bonjour, merci de votre intérêt pour nos produits de pavage.\n---\nConnaissez-vous les dimensions (la surface en m²) ? Je peux vous préparer un devis."
        : "Hello, thank you for your interest in our paving products.\n---\nDo you know the measurements (the area in m²)? I can prepare a quotation for you.",
      needs_team: false, quote: null, quotes: [], attach: null, photos: [], photo_mode: "album", photos_after: "", referral: null, payment: null, ask_ad: false,
      follow_up: "Ad unknown (WhatsApp did not pass it on). If the client's next message depends on the ad, pick the ad in the chat.",
      team_note: "",
    };
  }
  const ad = resolveAd(messages, picks[waId], ads) || (currentAd ? { key: currentAd.key, label: currentAd.label || "current ad", url: currentAd.url || "", assumed: true } : null);
  const adInfo = ad ? ads[ad.key] : null;
  const adUnknown = Boolean(ad && !(adInfo && adInfo.design));
  const { labels, blocks } = await mediaBlocks(messages);
  const refs = [...(await referencePhotos(messages)), ...adPictures(messages, ads, ad)];
  const content = [
    { type: "text", text: `Conversation so far (oldest first):\n${transcript(messages, labels)}` },
    ...(opts.teamTold ? [{ type: "text", text: `Our team read the client's latest message(s) themselves (a photo, voice note, file or unclear message you could not handle) and explains: "${String(opts.teamTold).slice(0, 600)}". Treat this as true and final. Answer the client now with it. Set needs_team=false unless it is a payment proof, a quotation (follow the usual quotation rules) or a complaint.` }] : []),
    ...(opts.productCorrection ? [{ type: "text", text: `Our team has checked the client's photo: the product in it is "${String(opts.productCorrection).slice(0, 120)}". Use exactly that product (it overrides what you recognised yourself), set "photo_product" to it, and answer the client's question about it, using the measurements and details the client gave in ANY of their messages. Set needs_team only if something else needs a person.` }] : []),
    ...(order && order.note ? [{ type: "text", text: `Our Sales Manager contacted this client first and asked you to take care of this: "${order.note}". Do it with the client's reply.${order.approved ? " He has already approved this quotation himself, and his command is the NEWEST and final instruction: it overrides everything earlier in this chat (what the client said or asked before, earlier quotations, earlier suggestions and team notes). Do not compare it with earlier quotations and do not ask the team to check that it matches. Prepare the quotation he described now (whatever the client last wrote), using exactly his product, size and area, with one short covering sentence, and do not ask for details he already gave. If anything he said is unclear or missing (product, colour or area), do not guess: ask the team instead." : " Any quotation waits for the team's approval as usual."}` }] : []),
    ...(ad ? [{ type: "text", text: adPrompt(ad, adInfo) }] : []),
    { type: "text", text: photoPrompt(albumList) },
    ...(blocks.length ? [{ type: "text", text: "Attachments from the client:" }, ...blocks] : []),
    ...refs,
    { type: "text", text: "Write the JSON for our next message." },
  ];
  const ask = (blocksToSend) => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 4000,
      system: systemPrompt(typeof rulebook === "string" ? rulebook : RULEBOOK, contact, examples, String(ravin || "").replace(/\D/g, ""), String(botName || "").replace(/[^\p{L}\p{N} .'-]/gu, "").trim().slice(0, 30), lessons),
      messages: [{ role: "user", content: blocksToSend }],
    }),
  });
  let res = await ask(content);
  // If one of our reference photos can't be fetched, try again without them rather than fail.
  if (!res.ok && refs.length) res = await ask(content.filter((b) => !refs.includes(b)));
  const data = await res.json();
  if (!res.ok) throw new Error(`Claude: ${data?.error?.message || res.status}`);
  const toolUse = (data.content || []).find((c) => c.type === "tool_use" && c.name === "draft_reply");
  const text = (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  let parsed = toolUse?.input || parseJson(text);
  if (!parsed) {
    const saved = salvage(text);
    if (!saved) return { reply: "", needs_team: true, team_note: "The bot couldn't write a proper suggestion this time. Tap ↻ New suggestion or answer yourself.", quote: null, attach: null };
    parsed = { ...saved, needs_team: true, team_note: "The bot's answer was cut short; check it before sending." };
  }
  if (data.stop_reason === "max_tokens" && toolUse) parsed = { ...parsed, needs_team: true, team_note: [parsed.team_note, "(The bot's answer was cut short; check it.)"].filter(Boolean).join(" ") };
  const rawQuotes = Array.isArray(parsed.quotes) ? parsed.quotes : parsed.quote ? [parsed.quote] : [];
  const quotes = rawQuotes.map(cleanQuote).filter(Boolean).slice(0, 4);
  const quote = quotes.length ? quotes[0] : null;
  // The owner's own command (product, area, bank) is the decision: no "please check" flag on that one quotation.
  const ordered = order && order.approved && quotes.length === 1;
  if (ordered) { parsed.needs_team = false; parsed.team_note = `Quotation ordered by the Sales Manager's own command (${order.bank === "sbm" ? "SBM bank details" : "no bank details"}): ${order.note}`; }
  // Client messages are numbered #1, #2… in the transcript; "reply_to" says which one each message answers.
  const inbound = messages.filter((m) => m.direction === "in");
  const replyTo = Array.isArray(parsed.reply_to) ? parsed.reply_to : [];
  const parts = (Array.isArray(parsed.messages) ? parsed.messages : [parsed.reply])
    .map((m, i) => {
      const text = String(m || "").replace(/\n-{3,}\n/g, "\n").replace(/^↩[^\n]*\n/, "").trim();
      const ref = inbound[Number(String(replyTo[i] ?? "").replace(/\D/g, "")) - 1];
      const quote = text && ref && !String(ref.id).startsWith("call-") ? quoteSnippet(ref.body) : "";
      return quote ? `${REPLY_MARK}${quote}\n${text}` : text;
    })
    .filter(Boolean)
    .slice(0, 3);
  // Several products asked at once: one message per product, each followed by its own photos.
  const productRows = [];
  for (const pr of (Array.isArray(parsed.products) ? parsed.products : []).slice(0, 5)) {
    const text = String(pr?.text || "").replace(/\n-{3,}\n/g, "\n").trim();
    if (!text) continue;
    productRows.push({ text, photos: await knownAlbums(pr.photos, 2).catch(() => []) });
  }
  const byProduct = productRows.length >= 2;
  return {
    product_photos: byProduct ? productRows.map((r) => r.photos) : null,
    reply: byProduct ? productRows.map((r) => r.text).join(MESSAGE_BREAK) : parts.join(MESSAGE_BREAK), // with a quote, these go out after the PDF
    needs_team: Boolean(parsed.needs_team),
    team_note: [adUnknown && !ordered ? "📢 New ad: tell the bot what's in it (box above), then it can quote." : "", String(parsed.team_note || "").trim()].filter(Boolean).join(" "),
    quote,
    quotes,
    attach: parsed.attach === "price_list" ? "price_list" : null,
    // "designs": one photo of each of several designs, then a question such as "Which one do you like?".
    photo_mode: parsed.photo_mode === "designs" ? "designs" : "album",
    photos: byProduct ? [...new Set(productRows.flatMap((r) => r.photos))] : await knownAlbums(parsed.photos, parsed.photo_mode === "designs" ? 4 : 2).catch(() => []),
    photos_after: byProduct ? "" : String(parsed.photos_after || "").trim().slice(0, 300),
    referral: cleanReferral(parsed.referral),
    payment: cleanPayment(parsed.payment),
    photo_product: String(opts.productCorrection || parsed.photo_product || "").trim().slice(0, 120),
    follow_up: (ad && ad.assumed ? "Ad unknown (WhatsApp did not pass it on; we assumed the current ad). " : "") + String(parsed.follow_up || "").trim().slice(0, 300) || (PROMISE.test(parts.join(" ")) ? "We told the client we would check/confirm: please answer them." : ""),
    not_a_client: Boolean(parsed.not_a_client),
  };
}

function cleanPayment(p) {
  if (!p || typeof p !== "object") return null;
  const amount = Number(String(p.amount ?? "").replace(/[^\d.]/g, ""));
  if (!amount || amount <= 0) return null;
  const f = (v) => String(v || "").replace(/\s+/g, " ").trim().slice(0, 80);
  return { amount: Math.round(amount * 100) / 100, date: f(p.date), bank: f(p.bank), reference: f(p.reference) };
}

function cleanReferral(r) {
  if (!r || typeof r !== "object") return null;
  const f = (v) => String(v || "").replace(/\s+/g, " ").trim().slice(0, 120);
  const out = { client_name: f(r.client_name), location: f(r.location), product: f(r.product), area: f(r.area) };
  return Object.values(out).some(Boolean) ? out : null; // an empty object means "no referral"
}

// When the client has just sent a photo, show Claude one photo of each of our albums so it can
// compare: most client photos are our own pictures from Facebook or the website.
// Pictures of our Facebook ads (when WhatsApp passed them on): the client's own ad first, plus the described ads
// when the client sent a photo, so the bot can match a screenshot or photo with the ad it came from.
function adPictures(messages, ads, ad) {
  let lastOut = -1;
  messages.forEach((m, i) => { if (m.direction === "out") lastOut = i; });
  const newPhoto = messages.slice(lastOut + 1).some((m) => m.direction === "in" && m.type === "image");
  const list = [];
  const add = (key) => { const a = ads[key]; if (a && /^https:\/\//.test(a.image || "") && !list.some((x) => x.key === key)) list.push({ key, a }); };
  if (ad) add(ad.key);
  if (newPhoto) Object.keys(ads).filter((k) => ads[k] && ads[k].design).slice(-5).forEach(add);
  if (!list.length) return [];
  return [
    { type: "text", text: "Pictures of OUR Facebook ads (not from the client). The client's own ad is marked. If the client's photo or screenshot matches one of these, it is that ad's design:" },
    ...list.flatMap(({ key, a }) => [{ type: "text", text: `[Our Facebook ad${ad && ad.key === key ? " – THE ONE THIS CLIENT TAPPED" : ""}: ${String(a.design || a.label || "").slice(0, 200)}]` }, { type: "image", source: { type: "url", url: a.image } }]),
  ];
}

async function referencePhotos(messages) {
  let lastOut = -1;
  messages.forEach((m, i) => { if (m.direction === "out") lastOut = i; });
  const newPhoto = messages.slice(lastOut + 1).some((m) => m.direction === "in" && m.type === "image");
  if (!newPhoto) return [];
  let photos = [];
  try { photos = await getPhotos(); } catch { return []; }
  const seen = new Set();
  const urls = new Set();
  const refs = [];
  for (const p of photos) {
    if (seen.has(p.album) || urls.has(p.url) || !/^https:\/\//.test(p.url || "")) continue; // e.g. 80 mm reuses the 60 mm photos
    seen.add(p.album);
    urls.add(p.url);
    refs.push({ type: "text", text: `[Our photo – ${p.album}]` }, { type: "image", source: { type: "url", url: p.url } });
    if (seen.size >= 24) break;
  }
  if (!refs.length) return [];
  return [
    { type: "text", text: "Reference photos of OUR products and designs, one per album (not from the client). Compare the client's photo with them: if it clearly shows one of these products or designs (often it is the very same picture, from our Facebook page or website), that is what the client wants: name it with its full size and colour, confidently. If you are not sure, or it isn't one of ours, don't guess: set needs_team and ask the team in team_note." },
    ...refs,
  ];
}

// Tells the bot which photo albums exist, so it can attach them.
function photoPrompt(list) {
  if (!list || !list.length) return 'Photo albums: none uploaded yet. If the client asks for photos, say "I\'ll send you some photos." and set needs_team so the team sends them.';
  return `Photo albums we can send (exact names): ${list.map((a) => `"${a.album}"`).join(", ")}.
Send photos whenever the client asks for photos or pictures, OR asks what our pavers, slabs, cobbles or a colour look like ("what are your slabs like?", "ki zot slab ressemble?", "c'est comment vos pavés?"): showing beats describing. For one product: put its album name(s) in "photos" (at most 2; Light Grey if they named no colour), "photo_mode": "album", and one short line before, e.g. "Here are some photos of our 600x300 slabs in Light Grey.". The photos go out after your messages.
When the client asks about designs or patterns, or wants slabs/pavers "as per design" / "with a design" without choosing one: "photo_mode": "designs", put 3 or 4 DIFFERENT design albums in "photos" (one photo of each is sent, labelled with its name), a short line before such as "Here are some of our designs:", and "photos_after": "Which one do you like?" (in the client's language).
When the client sent a photo (or a screenshot of our ad) and you recognise it as one of OUR products, put its exact name in "photo_product" (e.g. "Evergreen 400x400x120mm"); otherwise leave it empty.
Several products at once: when the client asks about our bricks/pavers, slabs, Evergreen, kerbs or cobbles in general, or about several of them ("what do you have?", "ki zot ena?", "what products do you sell?"), give ALL the products we sell that fit what they asked (e.g. all five for a general question), in "products": ONE entry per product, in this order: pavers, cobbles, slabs, Evergreen, kerbs. Each entry's "text" is its own short message: the product, its sizes and its Light Grey price (VAT included) from the rulebook, in one or two lines (Kerbs 450x200x125mm: Rs 150 per piece, Light Grey; Evergreen 400x400x120mm: Rs 120 per piece), and "photos" are that product's own album name(s) (at most 2; empty if we have no album for it, never borrow another product's photos). Each entry is sent as its own WhatsApp message, followed by its photos. Do NOT ask which product they want, which colour or size they prefer, or any preference question, and do not add a closing question; the client will tell us. When you use "products", leave "messages" empty, "photos" empty and "photos_after" empty. Kerbs and Evergreen exist ONLY in Light Grey: never offer or price another colour for them. Describing kerbs and Evergreen in this overview does NOT need the team (don't set needs_team for it); only a quotation for kerbs does. If the client asked about just one product, use the normal "photos" way described above.
Don't send photos the client didn't ask for and that don't answer their question. If no album matches, say "I'll send you some photos." and set needs_team.`;
}

// Builds the row saved in wa_drafts. Extras (quotation, attachment) live in the "quote" column.
function draftRow(waId, replyTo, draft) {
  const extras = draft.quotes && draft.quotes.length ? { quotes: draft.quotes } : {};
  if (draft.attach) extras.attach = draft.attach;
  if (draft.photos && draft.photos.length) {
    extras.photos = draft.photos;
    if (draft.photo_mode === "designs") extras.photo_mode = "designs";
    if (draft.product_photos) extras.product_photos = draft.product_photos;
    if (draft.photos_after) extras.photos_after = draft.photos_after;
  }
  if (draft.referral) extras.referral = draft.referral;
  if (draft.payment) extras.payment = draft.payment;
  if (draft.ask_ad) extras.ask_ad = true;
  if (draft.photo_product) extras.photo_product = draft.photo_product;
  if (draft.follow_up) extras.follow_up = draft.follow_up;
  if (draft.not_a_client) extras.not_a_client = true;
  return {
    wa_id: waId, reply_to: replyTo || null, body: draft.reply || "", needs_team: draft.needs_team,
    team_note: draft.team_note || null, ...(Object.keys(extras).length ? { quote: extras } : {}),
  };
}

function hasContent(draft) {
  return Boolean(draft && (draft.reply || draft.needs_team || draft.ask_ad || draft.quote || draft.attach || (draft.photos && draft.photos.length) || draft.referral || draft.payment));
}

// Keep only sensible quotation lines; the team can still edit everything before sending.
function cleanQuote(q) {
  if (!q || typeof q !== "object" || !Array.isArray(q.items)) return null;
  const items = q.items
    .map((i) => checkLine({
      desc: String(i?.desc || "").slice(0, 120).trim(),
      qty: Math.max(0, Math.ceil(Number(i?.qty) || 0)),
      unit_price_incl_vat: Math.max(0, Number(i?.unit_price_incl_vat) || 0),
      area_m2: Number(i?.area_m2) || 0,
      area_sqft: Number(i?.area_sqft) || 0,
      gap_cm: Number(i?.gap_cm) || 0,
    }))
    .map(({ desc, qty, unit_price_incl_vat }) => ({ desc, qty, unit_price_incl_vat }))
    .filter((i) => i.desc && i.qty > 0)
    .slice(0, 12);
  if (!items.length) return null;
  return {
    client_name: String(q.client_name || "").slice(0, 120).trim(),
    location: String(q.location || "").slice(0, 200).trim(),
    city: String(q.city || "").slice(0, 80).trim(),
    brn: String(q.brn || "").replace(/^\s*BRN[:\s]*/i, "").slice(0, 30).trim(),
    vat_no: String(q.vat_no || "").replace(/^\s*VAT[^:\d]*[:\s]*/i, "").slice(0, 30).trim(),
    email: String(q.email || "").slice(0, 120).trim(),
    summary: String(q.summary || "").slice(0, 300).trim(),
    caption: String(q.caption || "").slice(0, 900).trim(),
    items,
  };
}

module.exports = { draftReply, cleanQuote, draftRow, hasContent, MESSAGE_BREAK, mediaBlocks, parseJson };
