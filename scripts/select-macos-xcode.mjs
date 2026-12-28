import { readdirSync } from 'node:fs'

const xcode = readdirSync('/Applications')
  .filter(name => /^Xcode_26(?:\.\d+)+\.app$/.test(name))
  .sort((left, right) => left.localeCompare(right, 'en', { numeric: true }))
  .at(-1)

if (!xcode) throw Error('Xcode 26 unavailable')
console.log('DEVELOPER_DIR=/Applications/' + xcode + '/Contents/Developer')
