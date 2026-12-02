import assert from 'node:assert/strict'
import test from 'node:test'
import { validateNewsBrief } from '../../../scripts/team/support/live-news-brief.mjs'

const sample = '# Field Desk Brief\n## Transit\ntransit-source.txt: BX-3147, December 12, 14:20, 23-minute service\n## Market\nmarket-source.txt: BX-6821, December 16, Hall N7, 284 admissions'

test('news acceptance verifies facts and citations inside the corresponding desk section', () => {
  validateNewsBrief(sample)
  for (const [first, second] of [['December 12', 'December 16'], ['transit-source.txt', 'market-source.txt'], ['BX-3147', 'BX-6821']]) {
    const swapped = sample.replace(first, 'TEMP').replace(second, first).replace('TEMP', second)
    assert.throws(() => validateNewsBrief(swapped), `${first} and ${second} were attributed to the wrong desks`)
  }
})
