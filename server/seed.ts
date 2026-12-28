import { saveSetting, TABLES, type DB, type Row } from './db.ts'
import { Engine } from './engine.ts'
import { SimulatedChannel } from './channel.ts'
import { createCampaign, enroll, setCampaignStatus, type CampaignInput } from './campaigns.ts'
import { insertLead } from './leads.ts'
import { DEFAULT_RULES, scoreLead, seniorityOf } from './domain/score.ts'
import { render } from './domain/template.ts'
import { leadVars } from './engine.ts'
import { DAY, HOUR, isWeekend, startOfDay } from './domain/time.ts'
import { pick, rng } from './domain/rng.ts'

// Every person and company here is invented. Profile links use the reserved .example domain, so they can't point at anyone.
const FIRST = 'Amara,Tomasz,Leila,Henrik,Sofia,Dev,Marta,Callum,Noor,Isaac,Greta,Kofi,Elena,Ravi,Bridget,Mateo,Yuki,Farah,Oscar,Nadia,Piotr,Imogen,Samir,Clara,Jonas,Adaeze,Rhys,Lucia,Emre,Hannah,Kwame,Ingrid,Arjun,Beatriz,Declan,Mei,Stefan,Zainab,Hugo,Priyanka'.split(',')
const LAST = 'Okafor,Lindqvist,Marsh,Kowalski,Haddad,Pereira,Whitlock,Nakagawa,Brandt,Osei,Fairbairn,Costa,Rahimi,Devlin,Sorensen,Iyer,Castellan,Moreau,Tanner,Adeyemi,Voss,Kaur,Hollis,Petrov,Lund,Mbeki,Garland,Sato,Quinn,Bertolli,Farouk,Ashdown,Novak,Rao,Kilbride,Mensah,Thorne,Yilmaz,Carver,Doyle'.split(',')
const CO_A = 'Harrow,Copper,Fen,Larch,Tidewater,Granby,Millstone,Kestrel,Ashby,Brindle,Osprey,Redfern,Halyard,Quarry,Sable,Thornfield,Westmere,Calder,Pinnock,Dunmore,Elmgate,Foxley,Hartwell,Ironbridge,Juniper,Lockwell'.split(',')
const CO_B: Record<string, string[]> = {
  Logistics: ['Freight', 'Haulage', 'Logistics', 'Distribution'], Manufacturing: ['Components', 'Works', 'Fabrication', 'Packaging'],
  Wholesale: ['Wholesale', 'Trade Supply', 'Merchants'], 'Food and drink': ['Foods', 'Provisions', 'Drinks'], Retail: ['Stores', 'Home', 'Outfitters'], Software: ['Systems', 'Software'],
}
const TITLES = ['Chief Operating Officer', 'VP Operations', 'VP Supply Chain', 'Operations Director', 'Head of Logistics', 'Warehouse Director', 'Head of Supply Chain', 'Warehouse Manager', 'Logistics Manager', 'Managing Director', 'Finance Director', 'Inventory Planner', 'Operations Manager', 'Head of Procurement']
const CITIES = ['Manchester, UK', 'Rotterdam, NL', 'Leeds, UK', 'Hamburg, DE', 'Chicago, US', 'Dublin, IE', 'Lyon, FR', 'Atlanta, US', 'Toronto, CA', 'Gdansk, PL', 'Birmingham, UK', 'Dallas, US']
const SIZES = [35, 60, 110, 140, 180, 240, 320, 450, 600, 850, 1200, 1700, 2600, 5200]

const SENDERS = [
  { name: 'Priya Venn', title: 'Founder', daily: 12, weekly: 50, start: 8, end: 17 },
  { name: 'Marcus Hale', title: 'Account executive', daily: 15, weekly: 60, start: 8, end: 17 },
  { name: 'Ana Duarte', title: 'Account executive', daily: 15, weekly: 60, start: 9, end: 18 },
  { name: 'Joel Akande', title: 'Sales development', daily: 14, weekly: 60, start: 8, end: 17, warmup: 24 },
]

type Plan = CampaignInput & { industries: string[]; perWeek: number; start: number; pause?: number; finish?: number }
const inviteStep = (a: string, b?: string) => ({ type: 'invite' as const, wait_days: 1, variants: [a, b].filter((x): x is string => x !== undefined).map((body) => ({ body })) })
const msg = (wait_days: number, a: string, b?: string) => ({ type: 'message' as const, wait_days, variants: [a, b].filter((x): x is string => !!x).map((body) => ({ body })) })
const visit = { type: 'visit' as const, wait_days: 0, variants: [] }

const PLANS: Plan[] = [
  {
    name: 'Multi-site warehouse leaders', goal: 'Book a 20-minute stock count review', sender_ids: [1, 2, 3], industries: ['Logistics', 'Retail'], perWeek: 32, start: 84, finish: 16,
    steps: [visit,
      inviteStep('Hi {{firstName}}, I work with teams running stock across several sites. Would be good to connect.', 'Hi {{firstName}}, saw how many sites {{company}} runs. I work on stock accuracy across warehouses and would like to connect.'),
      msg(1, 'Thanks for connecting, {{firstName}}. When {{company}} counts stock across sites, do the numbers usually agree with the system?'),
      msg(4, 'Most teams we meet lose a day a month to recounts. We cut that to about an hour. Worth a short look for {{company}}?'),
      msg(7, 'Last note from me, {{firstName}}. If recounts become a priority, I am easy to find here. All the best.')],
  },
  {
    name: 'Wholesale stock accuracy', goal: 'Start a two-week trial on one site', sender_ids: [2, 3, 4], industries: ['Wholesale'], perWeek: 36, start: 63,
    steps: [visit,
      inviteStep('Hi {{firstName}}, I speak to a lot of {{industry}} teams about picking errors. {{company}} came up and I would like to connect.'),
      msg(1, 'Good to connect, {{firstName}}. I am {{senderName}}, and we make stock planning software. I wrote up what we have learned about picking errors in wholesale, including the three causes we see most often and what fixing each one tends to involve. I would be glad to share it with you if that would be of any interest at the moment.', 'Good to connect, {{firstName}}. What causes most picking errors at {{company}}: labels, layout or late stock updates?'),
      msg(5, 'One idea for {{company}}: trial it on a single site for two weeks and compare error rates. Shall I send the outline?')],
  },
  {
    name: 'Food and drink distributors', goal: 'Expiry-date planning demo', sender_ids: [1, 4], industries: ['Food and drink'], perWeek: 24, start: 42, pause: 7,
    steps: [inviteStep('Hi {{firstName}}, I am looking at how distributors plan around expiry dates and would value your view.', ''),
      msg(1, 'Thanks {{firstName}}. How does {{company}} decide what to move first when dates get short?'),
      msg(5, 'We built a view that ranks stock by expiry and demand together. Would ten minutes on it be useful?')],
  },
  {
    name: 'Manufacturing operations leads', goal: 'Book a planning call', sender_ids: [1, 2, 3, 4], industries: ['Manufacturing'], perWeek: 46, start: 35,
    steps: [visit, { type: 'like', wait_days: 1, variants: [] },
      inviteStep('Hi {{firstName}}, I follow what {{company}} is doing in {{industry}} and work on parts planning. Would like to connect.', 'Hi {{firstName}}, connecting with people who own parts planning. Hope that is all right.'),
      msg(1, 'Thanks for connecting, {{firstName}}. Which causes {{company}} more trouble right now: parts arriving late, or too much stock sitting?'),
      msg(4, 'Teams your size often find 10 to 15 percent of parts have not moved in a year. Would it help to see how to spot them?')],
  },
]
const DRAFT: CampaignInput = {
  name: 'Trade show follow-up', goal: 'Turn stand visitors into calls', sender_ids: [1, 3],
  steps: [inviteStep('Hi {{firstName}}, good to meet you at the show. Let\'s stay in touch.'), msg(1, 'Hi {{firstName}}, you mentioned stock counts at {{company}}. Is that still on your list this quarter?')],
}
const REPLIES = [
  ['Offer two times', 'interested', 'Great to hear, {{firstName}}. Would Tuesday at 10:00 or Thursday at 14:00 suit you for 20 minutes?'],
  ['Answer and offer a call', 'question', 'Good question, {{firstName}}. It depends a little on how {{company}} is set up. Can I walk you through it on a short call this week?'],
  ['Ask for the introduction', 'referral', 'Thanks {{firstName}}, that would help. Would you mind introducing us here?'],
  ['Agree to come back later', 'not_now', 'Understood, {{firstName}}. I will get back in touch next quarter. Good luck with it.'],
  ['Close politely', 'not_interested', 'No problem at all, {{firstName}}. Thanks for telling me.'],
]

/** The latest weekday afternoon, so the demo always opens mid-shift. */
export function demoNow(real: number) {
  let t = startOfDay(real) + 14 * HOUR
  while (t > real || isWeekend(t)) t -= DAY
  return t
}

/** Clears the workspace (users stay) and plays twelve weeks through the real engine, so every number in the app comes from events. */
export function seedDemo(db: DB, end: number, seed = 11) {
  const r = rng(seed)
  db.tx(() => {
    for (const t of TABLES) db.run(`DELETE FROM ${t}`)
    const start = startOfDay(end - 85 * DAY)
    saveSetting(db, 'clock', start)
    saveSetting(db, 'demo', true)
    saveSetting(db, 'score_rules', DEFAULT_RULES)
    SENDERS.forEach((s, i) => db.run('INSERT INTO senders(id,name,title,daily_invites,weekly_invites,daily_messages,hour_start,hour_end,warmup_from) VALUES(?,?,?,?,?,40,?,?,?)', i + 1, s.name, s.title, s.daily, s.weekly, s.start, s.end, s.warmup ? end - s.warmup * DAY : null))
    REPLIES.forEach((x) => db.run('INSERT INTO saved_replies(name,intent,body) VALUES(?,?,?)', ...(x as [string, string, string])))

    // A company is one record: the same industry, size and city for everyone who works there.
    const companies = Object.entries(CO_B).flatMap(([industry, ends]) => CO_A.flatMap((a) => ends.map((b) => ({ company: `${a} ${b}`, industry, company_size: pick(r, SIZES), location: pick(r, CITIES) }))))
    const quota: Record<string, number> = { Logistics: 270, Retail: 90, Wholesale: 345, 'Food and drink': 170, Manufacturing: 340, Software: 45 }
    const pool: Record<string, number[]> = {}
    const names = new Set<string>()
    for (const [industry, n] of Object.entries(quota)) {
      const cos = companies.filter((c) => c.industry === industry)
      pool[industry] = []
      while (pool[industry]!.length < n) {
        const first_name = pick(r, FIRST), last_name = pick(r, LAST), key = `${first_name}-${last_name}`.toLowerCase()
        if (names.has(key)) continue
        names.add(key)
        const title = pick(r, TITLES)
        const l = { ...pick(r, cos), first_name, last_name, title, seniority: seniorityOf(title), profile_url: `https://linkedin.example/in/${key}` }
        pool[industry]!.push(insertLead(db, { ...l, score: scoreLead(l, DEFAULT_RULES).score }, r() < 0.7 ? 'Prospect list' : 'CSV import', start))
      }
    }

    const engine = new Engine(db, new SimulatedChannel(db, seed))
    const ids: number[] = []
    for (let day = start; day < startOfDay(end); day += DAY) {
      const now = day + 20 * HOUR
      const ago = Math.round((startOfDay(end) - day) / DAY)
      PLANS.forEach((p, i) => {
        if (ago === p.start) ids[i] = createCampaign(db, p, day)
        const running = ago <= p.start && ago > (p.pause ?? p.finish ?? 0)
        if (running && (p.start - ago) % 7 === 0) {
          const from = p.industries.map((x) => pool[x]!).sort((a, b) => b.length - a.length)[0]!
          enroll(db, ids[i]!, from.splice(0, p.perWeek), day)
        }
        // A fresh batch, so the demo opens with work still queued.
        if (ago === 4 && running && i !== 2) enroll(db, ids[i]!, pool[p.industries[0]!]!.splice(0, 110), day)
        if (ago === p.start) setCampaignStatus(db, ids[i]!, 'active', day)
        if (ago === p.pause) setCampaignStatus(db, ids[i]!, 'paused', day)
        if (ago === p.finish) setCampaignStatus(db, ids[i]!, 'completed', day)
      })
      engine.tick(now)
      if (!isWeekend(day)) teamDay(db, engine, now, ago, r)
    }
    engine.tick(end)
    createCampaign(db, DRAFT, end - 2 * DAY)
    db.run('DELETE FROM audit')
  })
}

/** What the invented sales team did that day: answered, booked, proposed, closed. The last few days are left for whoever opens the demo. */
function teamDay(db: DB, engine: Engine, now: number, ago: number, r: () => number) {
  const at = now - HOUR
  for (const c of db.all(`SELECT v.*, l.stage, l.suppressed FROM conversations v JOIN leads l ON l.id=v.lead_id WHERE v.state='open' AND v.last_at<?`, now - 10 * HOUR)) {
    const warm = ['interested', 'question', 'referral'].includes(c.intent)
    if (ago <= 5) continue
    const answered = db.get(`SELECT 1 FROM events WHERE lead_id=? AND type='manual'`, c.lead_id)
    if (warm && !c.suppressed && answered && c.stage === 'replied') {
      engine.setStage(c.lead_id, 'meeting', at, 1000 * Math.round(6 + r() * 30))
      db.run(`UPDATE conversations SET state='done', unread=0 WHERE lead_id=?`, c.lead_id)
    } else if (!c.suppressed && c.stage === 'replied' && (warm || (c.intent === 'not_now' && r() < 0.6))) {
      const lead = db.get('SELECT * FROM leads WHERE id=?', c.lead_id) as Row
      const saved = db.get('SELECT body FROM saved_replies WHERE intent=?', c.intent)!
      engine.reply(c.lead_id, render(saved.body, leadVars(lead)), at)
    } else db.run(`UPDATE conversations SET state='done', unread=0 WHERE lead_id=?`, c.lead_id)
  }
  for (const l of db.all(`SELECT * FROM leads WHERE stage IN ('meeting','proposal') AND stage_at<?`, now - 5 * DAY)) {
    const x = r()
    if (l.stage === 'meeting' && x < 0.16) engine.setStage(l.id, x < 0.11 ? 'proposal' : 'lost', at)
    else if (l.stage === 'proposal' && x < 0.14) engine.setStage(l.id, x < 0.08 ? 'won' : 'lost', at)
  }
}
