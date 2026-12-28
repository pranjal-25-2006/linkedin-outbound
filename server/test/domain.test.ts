import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classify } from '../domain/classify.ts'
import { lint, render } from '../domain/template.ts'
import { mapHeaders, parseCsv, toCsv } from '../domain/csv.ts'
import { DEFAULT_RULES, scoreLead, seniorityOf } from '../domain/score.ts'
import { abVerdict, pValue } from '../domain/stats.ts'

test('replies are sorted by intent', () => {
  const cases: [string, string][] = [
    ['Sounds interesting. Can you send over a couple of times?', 'interested'],
    ['Thursday at 11 works for me.', 'interested'],
    ['Thanks but not interested', 'not_interested'],
    ['We’re all set, thanks', 'not_interested'],
    ['Not right now, try me next quarter.', 'not_now'],
    ['Please stop messaging me', 'opt_out'],
    ['I am out of the office until Monday', 'out_of_office'],
    ['I am not the best person for this, I can introduce you', 'referral'],
    ['What does it cost?', 'question'],
    ['hm', 'question'],
    ['Interested, but please remove me from the newsletter', 'opt_out'],
  ]
  for (const [text, want] of cases) assert.equal(classify(text), want, text)
})

test('templates fill variables, use fallbacks and report mistakes', () => {
  assert.equal(render('Hi {{firstName}} at {{ company | your team }}', { firstName: 'Ana', company: '' }), 'Hi Ana at your team')
  assert.equal(render('{{firstName}}', { firstName: '$& $1' }), '$& $1')
  assert.deepEqual(lint('', 'invite'), [])
  assert.equal(lint('', 'message')[0]!.level, 'error')
  assert.match(lint('Hi {{fristName}}', 'message')[0]!.text, /Unknown variable/)
  assert.match(lint('Hi {{firstName}', 'message')[0]!.text, /not closed/)
  assert.match(lint(`{{firstName}} ${'x'.repeat(200)}`, 'invite')[0]!.text, /limit is 200/)
})

test('CSV handles quotes, line breaks, CRLF and a BOM', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n"x, ""y""","line\nbreak"\r\n\r\n'), [['a', 'b'], ['x, "y"', 'line\nbreak']])
  assert.deepEqual(mapHeaders(['Full Name', 'LinkedIn URL', 'Job_Title']), { name: 0, profile_url: 1, title: 2 })
  assert.equal(toCsv([['=1+1', 'a,b', -3]]), `'=1+1,"a,b",-3`)
})

test('fit score adds up and reads seniority from titles', () => {
  const best = scoreLead({ seniority: 'C-level', industry: 'Logistics', company_size: 500, title: 'Chief Operating Officer, operations' }, DEFAULT_RULES)
  assert.equal(best.score, 100)
  assert.equal(best.parts.reduce((a, p) => a + p.got, 0), best.score)
  assert.equal(seniorityOf('Vice President, Sales'), 'VP')
  assert.equal(seniorityOf('Managing Director'), 'C-level')
  assert.equal(seniorityOf('Inventory Planner'), 'Other')
})

test('A/B verdict waits for data and only names a real winner', () => {
  // 30/100 against 45/100: z = 2.19, p = 0.0285
  assert.ok(Math.abs(pValue(30, 100, 45, 100) - 0.0285) < 0.0005)
  assert.equal(abVerdict([{ label: 'A', sent: 20, hits: 1 }, { label: 'B', sent: 20, hits: 15 }]).kind, 'too_early')
  assert.equal(abVerdict([{ label: 'A', sent: 100, hits: 30 }, { label: 'B', sent: 100, hits: 32 }]).kind, 'no_difference')
  assert.equal(abVerdict([{ label: 'A', sent: 100, hits: 30 }, { label: 'B', sent: 100, hits: 45 }]).winner, 'B')
})
