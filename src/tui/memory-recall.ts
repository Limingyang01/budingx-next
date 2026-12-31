import { lstatSync, readdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { loadSnapshot, maxIndex } from '../storage/memory-files.js'
import { checkDirectory } from '../storage/memory-io.js'
import { isValidDailyDate } from '../storage/memory-scope.js'
import { active, containsCredential, type MemoryEntry, type ProjectMemory } from '../storage/project-memory.js'

/** Look only in this project's own most recent dated directories, skipping
 * links, future dates and the two days already in the ordinary snapshot. */
export function olderLogs(today: ProjectMemory, yesterday: string) {
  const directory = dirname(dirname(today.path))
  checkDirectory(directory)
  if (!lstatSync(directory, { throwIfNoEntry: false })) return []
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name < yesterday && isValidDailyDate(entry.name))
    .map(entry => entry.name).sort().reverse().slice(0, 30)
}

function matches(entry: MemoryEntry, terms: string[]) {
  const content = [entry.title, entry.body, ...(entry.tags ?? []), ...(entry.references ?? [])].join(' ').toLowerCase()
  return terms.filter(term => content.includes(term)).length
}

// For a directed lookup, a different ticket, acronym or part number is not
// interchangeable even if it shares every descriptive word with the query.
export function lookupRelevance(query: string, terms: string[]) {
  if (terms.length < 2 || !/[?？]\s*$/u.test(query)) return
  const question = query.slice(0, 1024).toLowerCase()
  const identifiers = [...query.slice(0, 1024).matchAll(/\b(?:[A-Z]{3,}|[A-Za-z]+[-_]?\d+)\b/g)]
    .map(match => match[0].toLowerCase())
  return (entry: MemoryEntry, hits: number) => {
    if (!hits) return 0
    const title = entry.title.toLowerCase()
    if (identifiers.length) {
      const words = new Set([title, entry.body, ...(entry.tags ?? [])].join(' ').toLowerCase().match(/[a-z0-9_-]+/g))
      if (!identifiers.some(id => words.has(id))) return 0
    }
    if (title.length >= 3 && question.includes(title)) return terms.length + 1
    return hits >= 2 ? hits : 0
  }
}

export function ranked(entries: MemoryEntry[], terms: string[]) {
  return entries.map(entry => ({ entry, matches: matches(entry, terms) }))
    .sort((a, b) => b.matches - a.matches || Number(b.entry.author === 'user') - Number(a.entry.author === 'user'))
}

/** Supplement the startup index with matching catalog excerpts only. No
 * topic bodies are opened. The same active-state and integrity checks apply. */
export function recallPreviews(store: ProjectMemory, terms: string[], now: string) {
  checkDirectory(dirname(store.path))
  const stat = lstatSync(store.path, { throwIfNoEntry: false })
  if (!stat || stat.size > maxIndex) return []
  return loadSnapshot(store.path, store.scopeName, notes => {
    const entries = notes.map(note => note.entry).filter(entry =>
      active(entry, now) &&
      entry.source !== 'daily-handoff' && entry.source !== 'session-handoff' &&
      !containsCredential(entry.title + '\n' + entry.body))
    return ranked(entries, terms).filter(match => match.matches >= Math.min(2, terms.length)).slice(0, 3)
  }, undefined, 0)
}
