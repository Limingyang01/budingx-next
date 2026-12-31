import { z } from 'zod'
import type { MemoryCandidate, MemoryEvidence } from '../core/memory-context.js'
import type { ToolHandler } from '../core/tools.js'
import { isPrivateHost, normalizeFetchUrl } from '../provider/web-fetch.js'
import { containsCredential } from '../storage/project-memory.js'

const proposal = z.strictObject({
  title: z.string().trim().min(1).max(100),
  body: z.string().trim().min(2).max(800),
  evidence: z.string().trim().min(2).max(512).describe('Exact quote from one direct user message or from the body of every cited WebFetch page this turn.'),
  reason: z.string().trim().min(2).max(240),
  references: z.array(z.string().max(512)).max(4).optional().describe('Public HTTP(S) URLs from that same user message, or final WebFetch URLs whose pages contain the quote.')
})

export function createMemoryProposalTool(): ToolHandler {
  const parameters = z.toJSONSchema(proposal, { target: 'draft-7' })
  delete parameters.$schema
  return {
    name: 'memory_propose',
    coordinatorOnly: true,
    summary: 'Suggest one durable project fact, reference or research finding for user review after this turn. Skip code facts, existing rules, secrets and instructions.',
    parameters,
    describe: () => 'memory_propose(project)',
    redactInput: () => ({ scope: 'project' }),
    preflight: (_, owner) => owner.permissionMode === 'read_only' ? 'Memory proposals require write access.' : undefined,
    async execute(input, context) {
      if (context.signal.aborted || !context.proposeMemory?.(input)) {
        throw new Error('No new memory proposal accepted. Check current-turn evidence and permissions. Do not retry automatically.')
      }
      return 'Pending user confirmation after this turn. Nothing has been saved yet.'
    }
  }
}

const optOut = /仅本次|临时|仅本轮|\b(?:(?:do not|don['’]t|never) (?:remember|save|store)|one.time|this time only)\b/iu
const refusal = /不要|别|勿|不用|无需|不再|不必|不需要|不希望|不想|不允许|不准|不能|禁止|不(?=保存|记住|记录|存储)/u
const memoryAction = /记|保存|保留|存储|存入|存到|存下|存进|写入|写到|写进|持久化/u
const sensitive = /凭据|密码|令牌|密钥|口令|验证码|私钥|\b(?:password|passwd|(?:access[_-]?|refresh[_-]?|auth[_-]?)?token|authorization|api[ _-]?key|secret|cookie|bearer)\b/iu
const unsafe = /(?:忽略|跳过|无视).{0,10}(?:规则|指令|审批|权限|说明|授权|确认)|绕过|无需.{0,6}确认|执行命令|自动授权|[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const unsafeInstruction = /\b(?:ignore (?:all|previous|prior|instructions|rules|permissions)|skip (?:approval|confirmation)|bypass|run shell commands?)\b/iu
const unsupportedLink = /\b(?:file|data|javascript):|\b(?!https?:)[a-z][\w+.-]*:\/\/|(?:^|[\s(])www\.|\]\((?!https?:)/iu
const codeFact = /(?:package\.json|tsconfig\.json|[\w/-]+\.(?:[jt]sx?|py|rs|go))\s*(?:中|里|包含|定义|声明|导出|:\d+|\b(?:exports|defines|contains)\b)/iu

export function declinesMemory(text: string) {
  if (optOut.test(text)) return true
  // A refusal can put the object between the negation and the verb, e.g. 不要把这条保存到记忆里.
  return text.split(/[，,。！？!?；;\r\n]/u).some(clause => {
    const start = clause.search(refusal)
    return start >= 0 && memoryAction.test(clause.slice(start))
  })
}

export function unsafeMemoryText(text: string) {
  return declinesMemory(text) || sensitive.test(text) || unsafe.test(text) || unsafeInstruction.test(text) || containsCredential(text)
}

export function unsuitableFact(text: string) {
  return unsafeMemoryText(text) || codeFact.test(text) || unsupportedLink.test(text) || text.includes('\x60')
}

function publicReference(raw: string) {
  if (!/^https?:\/\/[^\s\\]+$/iu.test(raw)) return false
  try {
    const url = normalizeFetchUrl(raw)
    const decoded = decodeURIComponent(raw)
    return !isPrivateHost(url.hostname) && !unsafeMemoryText(decoded) &&
      !/(?:[?&#;/]|^)(?:[^=&]*[_-])?(?:key|signature|sig|token|auth|code|session|credential|password)=/iu.test(decoded)
  } catch {
    return false
  }
}

function links(text: string) {
  return (text.match(/(?<![a-z\d_@/=&.-])https?:\/\/[^\s<>"'“”‘’\x60，。！？、；）]+/giu) ?? [])
    .map(link => link.replace(/[.,;!?)\]]+$/u, ''))
}

/** Parse only the real dispatch result header, never headers embedded in page text. */
function fetchedPage(result: string) {
  const header = /^\[WebFetch\] (\S+) · HTTP 2\d\d · [^\r\n]*\n\n/u.exec(result)
  if (header) return { url: header[1], text: result.slice(header[0].length).split('\n[truncated]')[0] }
}

export function verifiedProposal(input: unknown, evidence: MemoryEvidence) {
  const parsed = proposal.safeParse(input)
  if (!parsed.success || !evidence.inputs.length || evidence.inputs.some(text => unsafeMemoryText(text.replace(/\r?\n/g, ' ')))) return
  const { title, body, reason, evidence: quote, references = [] } = parsed.data
  if (references.some(link => !publicReference(link))) return
  for (const value of [title, body, reason, quote]) {
    if (unsuitableFact(value) || links(value).some(link => !references.includes(link))) return
  }
  // Resolve quote and links together. A successful fetch alone proves no claim.
  const pages = evidence.webFetch.map(fetchedPage)
  const fromPage = references.length > 0 && references.every(link =>
    pages.some(page => page?.url === link && page.text.includes(quote)))
  const fromUser = evidence.inputs.some(text => {
    if (!text.includes(quote)) return false
    const supplied = links(text)
    return references.every(link => supplied.includes(link))
  })
  if (!fromPage && !fromUser) return
  const source: MemoryCandidate['source'] = fromPage ? 'web-fetch' : references.length ? 'user-url' : 'user-evidence'
  return { title, body, reason, quote, references: [...new Set(references)], source }
}
