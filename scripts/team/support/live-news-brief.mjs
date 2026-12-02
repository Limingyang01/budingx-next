import assert from 'node:assert/strict'

const facts = {
  transit: [/\bBX-3147\b/, /\btransit-source\.txt\b/, /\b(?:Dec(?:ember)?\.?\s+12|2026-12-12)\b/i, /\b(?:14:20|2:20\s*p\.?m\.?)\b/i, /\b23[- ]minute/i],
  market: [/\bBX-6821\b/, /\bmarket-source\.txt\b/, /\b(?:Dec(?:ember)?\.?\s+16|2026-12-16)\b/i, /\b284\b/, /\bHall\s+N7\b/i]
}

export function validateNewsBrief(answer) {
  const headings = [...answer.matchAll(/^##[ \t]+([^\r\n]+)/gm)]
  assert.equal(headings.length, 2, 'expected two desk sections')
  for (const [desk, patterns] of Object.entries(facts)) {
    const index = headings.findIndex((heading) => new RegExp(`^${desk}\\b`, 'i').test(heading[1]))
    assert.notEqual(index, -1, `missing ${desk} section`)
    const section = answer.slice(headings[index].index, headings[index + 1]?.index)
    for (const pattern of patterns) assert.match(section, pattern, `${desk} section missing ${pattern}`)
    const otherDesk = desk === 'transit' ? 'market' : 'transit'
    for (const pattern of facts[otherDesk]) assert.doesNotMatch(section, pattern, `${desk} contains ${otherDesk} evidence`)
  }
}
