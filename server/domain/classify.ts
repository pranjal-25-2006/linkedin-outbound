/** Rule-based reply triage. Every rule is visible and testable; the first matching group in priority order wins. */
export const INTENTS = ['interested', 'question', 'referral', 'not_now', 'not_interested', 'opt_out', 'out_of_office'] as const
export type Intent = (typeof INTENTS)[number]

const RULES: [Intent, RegExp[]][] = [
  ['opt_out', [/\b(unsubscribe|opt[- ]?out|remove me|take me off)\b/i, /\b(stop|do not|don'?t) (messag|contact|writ)/i]],
  ['out_of_office', [/\bout of (the )?office\b/i, /\bannual leave\b/i, /\b(parental|maternity|paternity) leave\b/i, /\blimited access to (messages|email)/i]],
  ['not_interested', [/\bnot (really |currently )?interested\b/i, /\bno,? thank/i, /\bnot (a|the right) (fit|priority for us)\b/i, /\bwe'?re (all )?(set|sorted)\b/i, /\bhappy with (our|what)\b/i]],
  ['referral', [/\b(better|right|best) person\b/i, /\b(speak|talk|reach out) (to|with) (my|our) (colleague|head|vp|director)\b/i, /\bnot (my|really my) area\b/i, /\bintroduce you\b/i]],
  ['not_now', [/\b(next|later (this|in the)) (quarter|year)\b/i, /\bnot (right )?now\b/i, /\bcircle back\b/i, /\b(bad|wrong) (time|timing)\b/i, /\bbudget('s| is)? (frozen|locked|set)\b/i, /\bin (a few|\d+|two|three|six) months\b/i]],
  ['interested', [/\b(let'?s|happy to|glad to|keen to|love to|open to)\b.*\b(chat|talk|call|see|hear|look|meet|connect)\b/i, /\bsend (me|over|through)\b/i, /\b(book|schedule|set up)\b.*\b(call|time|demo|meeting)\b/i, /\b(mon|tues|wednes|thurs|fri)day\b.*\b(work|free|good|suit)/i, /\bsounds (good|interesting|useful)\b/i, /\binterested\b/i, /\btell me more\b/i]],
  ['question', [/\?/]],
]

export function classify(text: string): Intent {
  const clean = text.replace(/[\u2018\u2019]/g, "'")
  for (const [intent, tests] of RULES) if (tests.some((t) => t.test(clean))) return intent
  return 'question' // unknown replies go to a person as something to answer
}
