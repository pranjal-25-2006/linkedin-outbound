/** Fit score, 0 to 100, from four visible rules whose weights an admin can change. */
export interface ScoreRules {
  weights: { seniority: number; industry: number; size: number; role: number }
  industries: string[]
  sizeMin: number
  sizeMax: number
  roleWords: string[]
}
export const DEFAULT_RULES: ScoreRules = {
  weights: { seniority: 35, industry: 25, size: 25, role: 15 },
  industries: ['Logistics', 'Manufacturing', 'Wholesale'],
  sizeMin: 100,
  sizeMax: 2000,
  roleWords: ['operations', 'supply', 'logistics', 'warehouse'],
}
export interface Scorable { seniority: string; industry: string; company_size: number; title: string }
const SENIORITY: Record<string, number> = { 'C-level': 1, VP: 0.95, Director: 0.8, Head: 0.8, Manager: 0.45, Other: 0.15 }

export function scoreLead(lead: Scorable, rules: ScoreRules) {
  const w = rules.weights
  const total = w.seniority + w.industry + w.size + w.role || 1
  const inRange = lead.company_size >= rules.sizeMin && lead.company_size <= rules.sizeMax
  const near = lead.company_size >= rules.sizeMin / 2 && lead.company_size <= rules.sizeMax * 2
  const title = lead.title.toLowerCase()
  const parts = [
    { rule: 'Seniority', got: w.seniority * (SENIORITY[lead.seniority] ?? 0.15), max: w.seniority, why: lead.seniority },
    { rule: 'Industry', got: rules.industries.includes(lead.industry) ? w.industry : 0, max: w.industry, why: lead.industry },
    { rule: 'Company size', got: inRange ? w.size : near ? w.size / 2 : 0, max: w.size, why: `${lead.company_size.toLocaleString('en-US')} people` },
    { rule: 'Role', got: rules.roleWords.some((r) => title.includes(r.toLowerCase())) ? w.role : 0, max: w.role, why: lead.title },
  ].map((p) => ({ ...p, got: Math.round((p.got / total) * 100), max: Math.round((p.max / total) * 100) }))
  return { score: Math.min(100, parts.reduce((a, p) => a + p.got, 0)), parts }
}

export function seniorityOf(title: string): string {
  if (/\b(chief|ceo|coo|cto|cfo|cro|founder|president|managing director)\b/i.test(title) && !/vice president/i.test(title)) return 'C-level'
  if (/\b(vp|vice president|svp|evp)\b/i.test(title)) return 'VP'
  if (/\bdirector\b/i.test(title)) return 'Director'
  if (/\bhead\b/i.test(title)) return 'Head'
  if (/\b(manager|lead)\b/i.test(title)) return 'Manager'
  return 'Other'
}
