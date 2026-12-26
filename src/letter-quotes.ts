type Evidence = Record<string, string>

// A window can contain many speakers. Validate direct quotations against
// the body at the cited position, never the next reply or an embedded quote.
function quoteSources(evidence: Evidence): Map<string, string> {
  const sources = new Map<string, string>()
  for (const [id, excerpt] of Object.entries(evidence)) {
    if (!excerpt.split('\n', 1)[0].endsWith(' · 线索〔' + id + '〕')) {
      sources.set(id, excerpt) // Unstructured legacy export.
      continue
    }
    const messages = excerpt.split(/^〔(\d+:\d+)〕\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [^\n]*\n/gmu)
    for (let i = 1; i < messages.length; i += 2) {
      const key = messages[i]
      const body = messages[i + 1].split('\n> 引用（不属发言正文）', 1)[0]
      if (body.length > (sources.get(key)?.length ?? 0)) sources.set(key, body)
    }
  }
  return sources
}

// Keep the draft and its paragraph order. An unsupported quotation is
// removed with its attribution, not silently turned into an assertion.
export function filterLetterQuotes(markdown: string, evidence: Evidence) {
  const sources = quoteSources(evidence)
  const excerpts = [...sources.values()]
  let checked = 0, unmatched = 0, missingSource = 0, removedSentences = 0
  let start = 0, omit = false
  const kept: string[] = []
  function finish(end: number) {
    if (omit) removedSentences++
    else kept.push(markdown.slice(start, end))
    start = end
    omit = false
  }

  // Consume quoted punctuation before looking for sentence boundaries. The
  // source marker immediately after a quote is part of the same sentence.
  const tokens = /“([^”]+)”(?:[ \t]*〔(\d+:\d+)〕)?|[。！？!?；;]+|\.(?=\s|$)|\r?\n/gu
  for (const match of markdown.matchAll(tokens)) {
    const [token, words, key] = match
    const end = match.index + token.length
    if (words !== undefined) {
      checked++
      if (key ? !sources.get(key)?.includes(words) : !excerpts.some(excerpt => excerpt.includes(words))) {
        if (key && !sources.has(key)) missingSource++
        else unmatched++
        omit = true
      }
      if (/[。！？!?]$/u.test(words) && !/^[，、,。！？!?；;.…]/u.test(markdown[end] ?? '')) finish(end)
    } else if (token.endsWith('\n')) {
      // A line like “你写道：” may introduce a standalone block quote.
      if (/[:：][ \t]*(?:\r?\n[ \t]*)?$/u.test(markdown.slice(start, match.index)) &&
        /^[\s>]*“/u.test(markdown.slice(end)) && /[说写问道答回提]/u.test(markdown.slice(start, match.index))) continue
      finish(match.index)
      kept.push(token)
      start = end
    } else {
      finish(end)
    }
  }
  finish(markdown.length)
  let text = kept.join('').replace(/〔\d+:\d+〕/gu, '').trim()
  if (removedSentences) {
    text = text.replace(/^[ \t]*(?:[>#]+|\*{1,2}|[-_]|\d+[.)])[ \t]*$/gmu, '')
      .replace(/(?:\r?\n[ \t]*){3,}/gu, '\n\n').trim()
  }
  return { text, checked, missingSource, unmatched, removedSentences }
}

export function hasLetterBody(markdown: string) {
  return markdown.split(/\r?\n/u).some(line => {
    const text = line.trim()
    return !/^#{1,6}\s|^.{1,18}[：:]$|^(?:见字如面|你好|我|冬安)[！!。，,]?$|^二[〇零一二三四五六七八九十年月日]+$/u.test(text)
      && /[\p{L}\p{N}]/u.test(text)
  })
}
