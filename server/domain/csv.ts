/** RFC 4180 CSV parsing: quoted fields, escaped quotes, line breaks inside quotes, CRLF, BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"' && cell === '') quoted = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some((x) => x.trim())) rows.push(row)
      row = []
    } else cell += c
  }
  row.push(cell)
  if (row.some((x) => x.trim())) rows.push(row)
  return rows
}

/** Quotes where needed, and defuses cells a spreadsheet would run as a formula. */
export const toCsv = (rows: (string | number)[][]) =>
  rows.map((r) => r.map((v) => {
    let s = String(v)
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }).join(',')).join('\n')

const ALIASES: Record<string, string[]> = {
  first_name: ['first name', 'firstname', 'given name'],
  last_name: ['last name', 'lastname', 'surname', 'family name'],
  name: ['name', 'full name', 'contact'],
  title: ['title', 'job title', 'position', 'role', 'headline'],
  company: ['company', 'company name', 'organization', 'organisation', 'account'],
  industry: ['industry', 'sector'],
  company_size: ['company size', 'employees', 'headcount', 'size', '# employees'],
  location: ['location', 'city', 'country', 'region'],
  profile_url: ['profile url', 'linkedin', 'linkedin url', 'profile', 'url', 'linkedin profile', 'person linkedin url'],
}
export function mapHeaders(headers: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  headers.forEach((h, i) => {
    const key = h.trim().toLowerCase().replace(/[_-]+/g, ' ')
    for (const [field, names] of Object.entries(ALIASES)) if (names.includes(key) && !(field in out)) out[field] = i
  })
  return out
}
