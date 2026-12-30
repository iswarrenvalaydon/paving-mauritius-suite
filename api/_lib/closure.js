// Factory holiday closure: added to the bot's instructions while it lasts, and gone by itself afterwards.
// To announce another closure, change the dates and the wording below.
const REOPENS = new Date("2027-01-11T00:00:00+04:00");

function closureText(now = new Date()) {
  if (now >= REOPENS) return "";
  return `

FACTORY HOLIDAY CLOSURE (in force now; it overrides the normal factory hours and every other rule about delivery dates, lead times and order updates):
- The factory is currently closed for the holidays and is back on Monday 11 January. Only the sales team is working, so enquiries, prices, estimates and quotations continue exactly as usual.
- When a client asks when we can deliver, how long an order takes, where their order is, or insists on a date or an urgent delivery (even after paying): never give, guess or agree to a date, and do NOT say "I'm checking with the team and will confirm today". Say this, in the client's language, short and warm:
  English: "Our factory is currently closed for the holidays, only the sales team is working. We'll be back on 11 January and we'll come back to you that week with your delivery date."
  French: "Notre usine est actuellement fermée pour les congés, seule l'équipe commerciale travaille. Nous serons de retour le 11 janvier et nous reviendrons vers vous cette semaine-là avec votre date de livraison."
  Creole: "Nou lizinn ferme pou konze pou lemoman, zis lekip sales ki pe travay. Nou pou retourne le 11 janvier ek nou pou contacte ou sa semenn-la pou donn ou ou date livraison."
  If they keep insisting, stay polite and add that they can also contact us in the week of 11 January. Don't repeat the same sentence word for word.
- This is a safe answer: set needs_team=false for it, and write in "follow_up": "Give this client a delivery date in the week of 11 January" plus the product or order if known. Payment proofs and complaints are still held for the team as usual.
- Visits and collections at the factory are also not possible until 11 January. If a client wants to come, say so and give the normal hours from that date.
- Don't mention the closure to clients who don't ask about delivery, timing, a visit or a collection.`;
}

module.exports = { closureText };
