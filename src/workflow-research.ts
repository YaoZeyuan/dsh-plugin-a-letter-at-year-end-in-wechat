import { type IndexedMessage, messageWindow } from './workflow-index.js'
import { escapedLength } from './workflow-materials.js'

export const readInstruction = [
  '你负责为一封真实、克制、具体的岁末来信找材料。先读清这是哪段时间、哪个会话。只用本批实际日期，不评论整个年度的覆盖率。只做取材，不写信。',
  '一对一对话兼顾双方语气、日常动作、彼此要的东西和后来怎样了。群聊先从本人说的话看人，留意群友如何接话。把反复出现的公告、转贴和机器人模板放到一边，保留本人怎样回应质疑、改口或仍坚持。',
  '分开找长篇自述和极短的回答。尤其留意不经意的括号、玩笑、旧事、一个承诺或罕见的脆弱。也留意和第一印象相反的证据。相邻发言未必是回复，引用和转发另算。',
  '请提名有机会连成一条长期主线的原话，特别是当时的打算、反复在做的事、后来兑现或放下的念头。一次波动不能说明全年。每个入选场景独立成段，不为平淡的日子凑数。标明谁说了什么、谁回应、和前文的关系。摘录准确原话，逐句照抄发言头的〔来源号:行号〕，指出是否本人。选最值得重提的时刻并说为什么，有疑问写成问题。材料少可以少选。',
  '最后单列「回查词：词一｜词二」，从本人原话中选最多三个有辨识度的连续短语，供本机查找别的日期和后续。不要写正则或命令。不要摘录账号、密码、密钥。',
].join('\n')

export const researchInstruction = [
  '你负责为一封真实、克制、具体的岁末来信深入读一组原话。只做分析，不写信。按时间区分各独立窗口，兼顾本人和别人的语气。模型选的线索和程序另找到的片段都要看，允许推翻之前的理解。',
  '交一份中文备忘录。① 按月挑具体时刻、动作和变化。② 你看到一个怎样的人？从口头禅、习惯、矛盾或反例说起，不揣测内心。③ 材料充足时摘录20–30条有个人印记的逐字短句，注明日期、说话人、是否本人，原样带上〔来源号:行号〕。④ 选最多5个值得重提的时刻，说明为什么，特别看短答、后来怎样了和旁人的回应。3000字以内，宁缺毋滥。',
  '引用只帮助理解，不能当作发言人原话。多人群聊同时在谈不同事，不能凭相邻位置拼接对话。事实、你的读法和待确认的问题要分清。不要输出凭证。',
].join('\n')

export const mergeInstruction = '取舍完整场景，优先保留隔了几个月仍在做、仍关心的事和重要转折。保留日期、会话、原话、说话人、〔来源号:行号〕、前因、回应和后续，说明为什么值得重提。注意反例。舍去短暂波动，别逐条概括。只交选材备忘录。'

export const selectInstruction = [
  '请选出能直接用于岁末来信的材料。这个步骤只整理材料，正文会在下一步根据材料撰写。综合不同月份的备忘录，主动检查那些没被推荐的独立候选。先取舍出一到三条贯穿较长时段的主线，用合计6–10个彼此呼应的时刻支撑它们，证据少可更少。优先选择隔了几个月依然在行动、关心或改变的东西。舍去没有后续的短时波动，保留影响后来选择的转折。避免让高频话题挤掉日常小事。',
  '按主线分节，用 ## 加具体标题，每节讲清起初、后来和今天，有日期、会话和真实场景。看不到联系的时刻可以单独保留，不拼凑因果。列出本人和必要的对方原话，注明说话人，原样保留紧随每句的〔来源号:行号〕。写一两句为什么值得在信里重提，另提一个想追问的问题或能改变理解的反例。若有后续，别停在最初的判断。',
  '把观察放回具体句子，不下性格判词，不作心理诊断。不要写批次、资料完整性声明或工作报告。无法确认的问题可以另列在最后。引用仅限已有依据的逐字短句，禁止编造编号。使用简洁中文，段落间空一行。',
].join('\n')

const ref = (m: IndexedMessage) => m.source + ':' + m.line
const citation = /〔(\d{1,9}:\d{1,12})〕/gu
const keywords = /^.*?回查词[：:](.+)$/gmu
const template = /^(?:\[(?:群公告|合并转发|链接|系统消息|小程序|图片|语音|视频|自定义表情)\]|https?:\/\/)|执行思路|当前生效警告|违规事实|判决结果|被裁定者/u
const experience = /当年|小时候|以前|那年|记得|第一次|那时候|没想到|现在想|后来|其实|原本|总算|害怕|舍不得|担心|我错|怪我|我家|我爸|我妈|我想|才发现|我以为|不敢|当时|终于|我也|我会|原来/u

function snippet(text: string, max: number) {
  if (text.length <= max) return text
  const part = text.slice(0, max).replace(/[\uD800-\uDBFF]$/u, '')
  return part.length === text.length ? part : part + '…'
}

function describe(m: IndexedMessage, max: number) {
  return '〔' + ref(m) + '〕' + m.date + ' ' + m.time + ' ' + m.sender +
    (m.own ? '（本人）' : '') + '\n' + snippet(m.text, max) +
    (m.quote ? '\n> 引用（不属发言正文）' + snippet(m.quote, Math.min(180, max)) : '')
}

// Keep the focus even when a long forward or a small model makes ±9 too large.
function windowText(messages: IndexedMessage[], i: number, room: number) {
  const anchor = messages[i]
  for (const [radius, width] of [[9, 750], [9, 220], [4, 180], [1, 160], [0, 100], [0, 40]]) {
    const passage = messageWindow(messages, i, radius).map(m => describe(m, m === anchor ? width * 2 : width)).join('\n')
    const result = anchor.file + ' · 线索〔' + ref(anchor) + '〕\n' + passage
    if (escapedLength(result) <= room) return result
  }
  return ''
}

type Month = { own: number; count: number; long: number; candidates: number[][] }
export const queryHeader = '回查不同时间的线索，特别找本人自述、对方的反应、前后变化和反例。分清引文、实际回应与无关插话。'
export interface Inquiry { focus: string; excerpts: string[] }
export interface ResearchPlan {
  jobs: Inquiry[]
  reserves: number[]
  anchors: number[]
  byId: Map<string, number>
  months: number
}

function interleave(groups: number[][], count: number) {
  const found = new Set<number>()
  for (let k = 0; found.size < count && groups.some(g => k < g.length); k++) {
    for (const group of groups) {
      if (k < group.length) found.add(group[k])
      if (found.size === count) break
    }
  }
  return [...found]
}

// Model-suggested literal searches stay in the same source. They can never
// name a file, execute code, or see a rejected range. The independent pass
// still runs when the first reader returned no usable labels.
export function planResearch(messages: IndexedMessage[], notes: string[], room: number, signal: AbortSignal): ResearchPlan {
  const byId = new Map<string, number>()
  messages.forEach((m, i) => byId.set(ref(m), i))
  const nominated = new Set<number>()
  const terms = new Map<number, Set<string>>()
  for (const note of notes) {
    const ids = Array.from(note.matchAll(citation), match => byId.get(match[1])).filter(i => i !== undefined)
    for (const index of ids) nominated.add(index)
    for (const match of note.matchAll(keywords)) {
      for (const word of match[1].split(/[|｜，,、]/u).map(s => s.trim())) {
        if (word.length < 2 || word.length > 24) continue
        const hit = ids.find(i => messages[i].own && messages[i].text.includes(word))
        if (hit === undefined) continue
        const source = messages[hit].source
        const set = terms.get(source) ?? new Set<string>()
        if (set.size < 48) set.add(word)
        terms.set(source, set)
      }
    }
  }

  const tracks = new Map<string, Map<string, number>>()
  const months = new Map<string, Month>()
  const targets = new Set<string>()
  for (const i of nominated) {
    const m = messages[i]
    if (m.text.length >= 3) targets.add(m.source + ':' + (m.sender + '：' + m.text.split('\n')[0]).slice(0, 100))
  }
  for (const [i, m] of messages.entries()) {
    if (!(i % 512)) signal.throwIfAborted()
    const yearMonth = m.date.slice(0, 7)
    const key = m.source + ':' + yearMonth
    let stats = months.get(key)
    if (!stats) {
      stats = { own: 0, count: 0, long: 0, candidates: [[], [], [], [], [], []] }
      months.set(key, stats)
    }
    stats.count++
    if (m.own) stats.own++
    const text = m.text
    if (!text || template.test(text)) continue
    const lists = stats.candidates
    if (m.own && text.length >= 120) stats.long++
    const reply = m.quote.split('\n')[0].slice(0, 100)
    if (m.quote && targets.has(m.source + ':' + reply)) lists[0].push(i)
    if (m.own) {
      let related = false
      for (const word of terms.get(m.source) ?? []) {
        if (!text.includes(word)) continue
        const key = m.source + ':' + word
        const track = tracks.get(key) ?? new Map<string, number>()
        if (!track.has(yearMonth) || nominated.has(i)) track.set(yearMonth, i)
        tracks.set(key, track)
        related = true
      }
      if (related) lists[0].push(i)
    }
    if (nominated.has(i)) lists[1].push(i)
    else if (m.own) {
      if (experience.test(text)) lists[2].push(i)
      if (text.length <= 32 && m.quote) lists[3].push(i)
      if (text.length >= 60) lists[4].push(i)
      lists[5].push(i)
    }
  }

  const reserves: number[] = []
  const anchors: number[] = []
  const jobs: Inquiry[] = []
  // Large conversations get more reading slots, with a first look for every
  // active month. Short files share a request and retain their own headers.
  const total = [...months.values()].reduce((n, m) => n + Math.sqrt(m.own), 0) || 1
  let used = 0
  let current: Inquiry | undefined
  const focus = queryHeader
  for (const [, stats] of months) {
    signal.throwIfAborted()
    const cap = Math.min(24, Math.max(2, Math.ceil(240 * Math.sqrt(stats.own) / total)))
    const lists = stats.candidates.map(list => {
      if (list.length <= 2) return list
      const spread = Math.min(cap * 2, list.length)
      return Array.from({ length: spread }, (_, i) => list[Math.round(i * (list.length - 1) / (spread - 1))])
    })
    const ids = interleave(lists, cap * 3)
    const chosen: number[] = []
    for (const i of ids) {
      const m = messages[i]
      if (chosen.some(j => m.segment === messages[j].segment && Math.abs(i - j) <= 8)) continue
      chosen.push(i)
      if (chosen.length >= cap) break
    }
    const fresh = ids.find(i => !nominated.has(i) && messages[i].own)
    if (fresh !== undefined) reserves.push(fresh)
    if (!chosen.length) continue
    for (const i of chosen) {
      const label = messages[i].date.slice(0, 7) + ' 同会话该月有 ' + stats.count + ' 条消息，本人 ' + stats.own +
        ' 条，其中可读长发言（120字起）' + stats.long + ' 条。\n'
      const passage = windowText(messages, i, room - escapedLength(label) - 8)
      if (!passage) continue
      anchors.push(i)
      const excerpt = label + passage
      const cost = escapedLength(excerpt) + 5
      if (!current || used + cost > room) {
        current = { focus, excerpts: [] }
        jobs.push(current)
        used = 0
      }
      current.excerpts.push(excerpt)
      used += cost
    }
    // Keep a substantial conversation-month together as a distinct assignment.
    if (stats.own >= 100) current = undefined
  }
  const yearly = crossMonthJobs(messages, tracks, anchors, room)
  return { jobs: [...yearly, ...jobs], reserves, anchors: [...new Set([...anchors, ...nominated])], byId, months: months.size }
}

// Smaller optional inputs must leave space for all surrounding JSON and for
// the final invitation. No chat text is passed through the diagnostic journal.
export function independentCandidates(messages: IndexedMessage[], indices: number[], room: number) {
  const result: string[] = []
  for (const i of indices) {
    const m = messages[i]
    const excerpt = m.file + '\n' + describe(m, 250)
    const cost = escapedLength(excerpt) + 5
    if (cost > room) continue
    result.push(excerpt)
    room -= cost
  }
  return result
}

export function researchEvidence(messages: IndexedMessage[], plan: ResearchPlan, notes: string[], room: number) {
  const evidence: Record<string, string> = {}
  const indices = new Set<number>()
  for (const note of notes) for (const [, id] of note.matchAll(citation)) {
    const i = plan.byId.get(id)
    if (i !== undefined) indices.add(i)
  }
  // When a reader omits citations, still show independent original messages.
  if (!indices.size) for (const i of [...plan.reserves, ...plan.anchors].slice(0, 20)) indices.add(i)
  let left = indices.size
  for (const i of indices) {
    const id = ref(messages[i])
    const space = Math.max(0, Math.floor(room / left--) - id.length - 12)
    const passage = windowText(messages, i, space)
    if (passage) {
      evidence[id] = passage
      room -= escapedLength(passage) + id.length + 12
    }
  }
  return evidence
}

// Compare separated dates in one request. A matching phrase proposes a
// question, never proof that two mentions refer to the same event.
export const yearFocus = '跨月对读：先问一年里反复坚持的是什么，再看同一件事后来如何变化。'
export const yearInstruction = [
  '你负责从全年跨度判断哪些事值得精读。逐组对照前、中、后期的原话，先看相隔最远的两次，再找中间的行动、对方的回应和反例。相同用词未必在说同一件事。跨会话的相邻句绝不能当作对话。',
  '选出一到三条有根据的长期关注或坚持。每条给具体的早期原话、后来做了什么、延续和变化在哪里、为什么有必要写给本人。每处注明日期、说话人和原有的〔来源号:行号〕。对偶然的情绪不做长期推断。没有呼应就说证据不足，不必凑足条数。只交材料。',
].join('\n')

function crossMonthJobs(messages: IndexedMessage[], tracks: Map<string, Map<string, number>>,
  anchors: number[], room: number): Inquiry[] {
  const jobs: Inquiry[] = []
  if (room < 360) return jobs
  const rank = (ids: number[]) => {
    const months = ids.map(i => messages[i].date.slice(0, 7))
    return new Set(months).size
  }
  const seen = new Set<string>()
  let used = 0
  function pair(ids: number[], named: boolean) {
    if (ids.length < 2) return
    const sorted = ids.toSorted((a, b) => messages[a].date.localeCompare(messages[b].date))
    const distinct = new Map(sorted.map(i => [messages[i].date.slice(0, 7), i]))
    const count = distinct.size
    if (count < 2) return
    const values = [...distinct.values()]
    const positions = count === 2 ? values : [values[0], values[Math.floor(count / 2)], values[count - 1]]
    const signature = positions.join(',')
    if (seen.has(signature)) return
    seen.add(signature)
    const limit = Math.floor((room - 70) / positions.length)
    const parts = positions.map(i => windowText(messages, i, limit))
    if (!parts.every(Boolean)) return
    const excerpt = (named ? '同一线索的不同日期，核实是否有关：' : '独立选取的几个不同月份，寻找联系，也允许毫无关联：') +
      '\n' + parts.join('\n\n')
    const cost = escapedLength(excerpt) + 5
    if (cost > room) return
    if (!jobs.length || used + cost > room) {
      jobs.push({ focus: yearFocus, excerpts: [] })
      used = 0
    }
    jobs.at(-1)!.excerpts.push(excerpt)
    anchors.push(...positions)
    used += cost
  }
  // Alongside explicit searches, compare the quieter months even when
  // different words were used for the same habit or promise.
  const lanes = new Map<number, Map<string, number[]>>()
  for (const i of anchors) {
    const m = messages[i]
    if (!m.own) continue
    const lane = lanes.get(m.source) ?? new Map<string, number[]>()
    const month = m.date.slice(0, 7)
    const bucket = lane.get(month) ?? []
    bucket.push(i)
    lane.set(month, bucket)
    lanes.set(m.source, lane)
  }
  const recurring = [...tracks.values()].filter(t => t.size >= 2)
    .map(t => [...t.values()]).sort((a, b) => rank(b) - rank(a))
  for (const series of recurring.slice(0, 36)) pair(series, true)
  for (const lane of [...lanes.values()].filter(l => l.size >= 2).sort((a, b) => b.size - a.size).slice(0, 12)) {
    for (let i = 0; i < 2; i++) pair([...lane.values()].map(list => list[i % list.length]), false)
  }
  return jobs
}
