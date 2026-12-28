/** Message templates: "Hi {{firstName}}, saw {{company|your team}} is hiring". */
export const VARIABLES = ['firstName', 'lastName', 'title', 'company', 'industry', 'location', 'senderName'] as const
export const NOTE_LIMIT = 200
export const MESSAGE_LIMIT = 8000
const TOKEN = /\{\{\s*([a-zA-Z]+)\s*(?:\|([^}]*))?\}\}/g

export function render(body: string, vars: Record<string, string | undefined>): string {
  return body.replace(TOKEN, (_m, key: string, fallback?: string) => vars[key]?.trim() || fallback?.trim() || '')
}

export interface Issue { level: 'error' | 'warning'; text: string }

export function lint(body: string, type: 'invite' | 'message'): Issue[] {
  const out: Issue[] = []
  const known = new Set<string>(VARIABLES)
  // An invitation can go out without a note; a message can't be blank.
  if (!body.trim()) return type === 'invite' ? [] : [{ level: 'error', text: 'Write a message.' }]
  const used = [...body.matchAll(TOKEN)].map((m) => m[1]!)
  for (const v of new Set(used)) if (!known.has(v)) out.push({ level: 'error', text: `Unknown variable {{${v}}}.` })
  if (/\{\{|\}\}/.test(body.replace(TOKEN, ''))) out.push({ level: 'error', text: 'A {{variable}} is not closed properly.' })
  // Measured with typical values, because tokens and names differ in length.
  const typical = render(body, { firstName: 'Catherine', lastName: 'Montgomery', title: 'Head of Operations', company: 'Larkfield Group', industry: 'Manufacturing', location: 'Manchester, UK', senderName: 'Priya' })
  const limit = type === 'invite' ? NOTE_LIMIT : MESSAGE_LIMIT
  if (typical.length > limit) out.push({ level: 'error', text: `About ${typical.length} characters once filled in. The limit is ${limit}.` })
  else if (type === 'message' && typical.length > 600) out.push({ level: 'warning', text: 'Long for a first message. Shorter ones are easier to answer.' })
  if (!used.some((v) => v !== 'senderName')) out.push({ level: 'warning', text: 'Nothing here is personal to the lead.' })
  return out
}
