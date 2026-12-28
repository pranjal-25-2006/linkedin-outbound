import { insertMany, saveSetting, WORKSPACE, type DB, type Row } from './db.ts'
import { leadVars, World } from './world.ts'
import { SimulatedChannel } from './channel.ts'
import { createCampaign, type CampaignInput } from './campaigns.ts'
import { LEAD_COLS } from './leads.ts'
import { DEFAULT_RULES, scoreLead, seniorityOf } from './domain/score.ts'
import { render } from './domain/template.ts'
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

/** Plays twelve weeks of outreach through the real rules, in memory, so every number in the app comes from an event. */
export function buildDemo(end: number, seed = 11) {
  const r = rng(seed), channel = new SimulatedChannel(seed), w = new World(channel)
  const start = startOfDay(end - 85 * DAY), today = startOfDay(end)
  SENDERS.forEach((s, i) => w.senders.set(i + 1, { id: i + 1, name: s.name, title: s.title, status: 'active', daily_invites: s.daily, weekly_invites: s.weekly, daily_messages: 40, hour_start: s.start, hour_end: s.end, warmup_from: s.warmup ? end - s.warmup * DAY : null }))

  // A company is one record: the same industry, size and city for everyone who works there.
  const companies = Object.entries(CO_B).flatMap(([industry, ends]) => CO_A.flatMap((a) => ends.map((b) => ({ company: `${a} ${b}`, industry, company_size: pick(r, SIZES), location: pick(r, CITIES) }))))
  const quota: Record<string, number> = { Logistics: 270, Retail: 90, Wholesale: 345, 'Food and drink': 170, Manufacturing: 340, Software: 45 }
  const pool: Record<string, number[]> = {}, names = new Set<string>()
  for (const [industry, n] of Object.entries(quota)) {
    const cos = companies.filter((c) => c.industry === industry)
    pool[industry] = []
    while (pool[industry]!.length < n) {
      const first_name = pick(r, FIRST), last_name = pick(r, LAST), key = `${first_name}-${last_name}`.toLowerCase()
      if (names.has(key)) continue
      names.add(key)
      const title = pick(r, TITLES), id = names.size
      const l = { ...pick(r, cos), id, first_name, last_name, title, seniority: seniorityOf(title), profile_url: `https://linkedin.example/in/${key}` }
      w.leads.set(id, { ...l, score: scoreLead(l, DEFAULT_RULES).score, source: r() < 0.7 ? 'Prospect list' : 'CSV import', stage: 'new', stage_at: start, created_at: start, deal_value: 0, suppressed: false })
      pool[industry]!.push(id)
    }
  }

  const campaigns: Row[] = [], steps: Row[] = [], variants: Row[] = [], links: Row[] = []
  const add = (i: number, count: number, at: number) => {
    const p = PLANS[i]!, from = p.industries.map((x) => pool[x]!).sort((a, b) => b.length - a.length)[0]!
    for (const lead_id of from.splice(0, count)) {
      const id = w.enrollments.size + 1
      w.enrollments.set(id, { id, campaign_id: i + 1, lead_id, sender_id: p.sender_ids[id % p.sender_ids.length], state: 'active', position: 0, due_at: at + p.steps[0]!.wait_days * DAY, created_at: at, last_step_id: null, last_variant_id: null, has_reply: false })
    }
  }
  let last = start
  for (let day = start; day < today; day += DAY) {
    const ago = Math.round((today - day) / DAY)
    PLANS.forEach((p, i) => {
      if (ago === p.start) {
        const own = p.steps.map((s, position) => {
          const step = { id: steps.length + 1, campaign_id: i + 1, position, type: s.type, wait_days: s.wait_days, variants: [] as Row[] }
          steps.push(step)
          s.variants.forEach((v, j) => { const x = { id: variants.length + 1, step_id: step.id, label: 'AB'[j], body: v.body, archived: false }; variants.push(x); step.variants.push(x) })
          return step
        })
        w.campaigns.set(i + 1, { id: i + 1, status: 'active', steps: own })
        campaigns.push({ id: i + 1, name: p.name, goal: p.goal, created_at: day, started_at: day })
        p.sender_ids.forEach((sender_id) => links.push({ campaign_id: i + 1, sender_id }))
      }
      const c = w.campaigns.get(i + 1)
      if (ago === p.pause) c!.status = 'paused'
      if (ago === p.finish) {
        c!.status = 'completed'
        for (const e of w.enrollments.values()) if (e.campaign_id === i + 1 && (e.state === 'active' || e.state === 'waiting')) e.state = 'stopped'
      }
      if (c?.status !== 'active') return
      if ((p.start - ago) % 7 === 0) add(i, p.perWeek, day)
      if (ago === 4) add(i, 110, day) // a fresh batch, so the demo opens with work still queued
    })
    const now = day + 20 * HOUR
    w.run(last, now)
    last = now
    if (!isWeekend(day)) teamDay(w, now, ago, r)
  }
  w.run(last, end)
  return { w, channel, campaigns: campaigns.map((c) => ({ ...c, status: w.campaigns.get(c.id)!.status })), steps, variants, links }
}

/** What the invented sales team did that day: answered, booked, proposed, closed. The last few days are left for whoever opens the demo. */
function teamDay(w: World, now: number, ago: number, r: () => number) {
  const at = now - HOUR
  if (ago > 5) for (const c of w.conversations.values()) {
    if (c.state !== 'open' || c.last_at >= now - 10 * HOUR) continue
    const lead = w.leads.get(c.lead_id)!, warm = ['interested', 'question', 'referral'].includes(c.intent)
    const answered = w.events.some((e) => e.type === 'manual' && e.lead_id === c.lead_id)
    const done = () => Object.assign(c, { state: 'done', unread: false })
    if (lead.suppressed || lead.stage !== 'replied') done()
    else if (warm && answered) { w.setStage(c.lead_id, 'meeting', at, 1000 * Math.round(6 + r() * 30)); done() }
    else if (warm || (c.intent === 'not_now' && r() < 0.6)) w.reply(c.lead_id, render(REPLIES.find((x) => x[1] === c.intent)![2]!, leadVars(lead)), at)
    else done()
  }
  for (const l of w.leads.values()) {
    if ((l.stage !== 'meeting' && l.stage !== 'proposal') || l.stage_at >= now - 5 * DAY) continue
    const x = r()
    if (l.stage === 'meeting' && x < 0.16) w.setStage(l.id, x < 0.11 ? 'proposal' : 'lost', at)
    else if (l.stage === 'proposal' && x < 0.14) w.setStage(l.id, x < 0.08 ? 'won' : 'lost', at)
  }
}

/** Replaces the workspace with the demo. Accounts and sessions stay. */
export async function seedDemo(root: DB, end: number, seed = 11) {
  const { w, channel, campaigns, steps, variants, links } = buildDemo(end, seed)
  await root.tx(async (db) => {
    await db.run(`TRUNCATE ${WORKSPACE.join(', ')} RESTART IDENTITY`)
    const put = async (table: string, cols: string[], rows: Row[]) => {
      await insertMany(db, table, ['id', ...cols], rows)
      await db.run(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT MAX(id) FROM ${table}))`)
    }
    await put('senders', ['name', 'title', 'status', 'daily_invites', 'weekly_invites', 'daily_messages', 'hour_start', 'hour_end', 'warmup_from'], [...w.senders.values()])
    await put('leads', [...LEAD_COLS, 'stage', 'deal_value', 'suppressed'], [...w.leads.values()])
    await put('campaigns', ['name', 'goal', 'status', 'created_at', 'started_at'], campaigns)
    await insertMany(db, 'campaign_senders', ['campaign_id', 'sender_id'], links)
    await put('steps', ['campaign_id', 'position', 'type', 'wait_days'], steps)
    await put('variants', ['step_id', 'label', 'body', 'archived'], variants)
    await put('enrollments', ['campaign_id', 'lead_id', 'sender_id', 'state', 'position', 'due_at', 'created_at', 'last_step_id', 'last_variant_id', 'has_reply'], [...w.enrollments.values()])
    await insertMany(db, 'events', ['at', 'type', 'lead_id', 'enrollment_id', 'campaign_id', 'sender_id', 'step_id', 'variant_id'], w.events)
    await insertMany(db, 'messages', ['lead_id', 'direction', 'author', 'body', 'at'], w.messages)
    await insertMany(db, 'conversations', ['lead_id', 'enrollment_id', 'first_intent', 'intent', 'state', 'unread', 'last_at'], [...w.conversations.values()])
    await insertMany(db, 'sim_queue', ['at', 'kind', 'enrollment_id', 'body'], channel.queue.map((q) => ({ ...q, enrollment_id: q.enrollmentId })))
    await insertMany(db, 'saved_replies', ['name', 'intent', 'body'], REPLIES.map(([name, intent, body]) => ({ name, intent, body })))
    await createCampaign(db, DRAFT, end - 2 * DAY)
    const tag = (name: string, where: string) => db.run(`UPDATE leads SET tags=array_append(tags, ?) WHERE ${where}`, name)
    await tag('Key account', `company_size>=1200 AND score>=80`)
    await tag('Trade show', `id % 17 = 3`)
    await tag('Referred', `id IN (SELECT lead_id FROM conversations WHERE first_intent='referral')`)
    // Event numbers start again, so webhooks carry on from the new end.
    await db.run('UPDATE webhooks SET cursor=(SELECT COALESCE(MAX(id),0) FROM events)')
    await saveSetting(db, 'clock', end)
    await saveSetting(db, 'demo', true)
    await saveSetting(db, 'score_rules', DEFAULT_RULES)
  })
}
