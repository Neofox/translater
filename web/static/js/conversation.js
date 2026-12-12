// Reply, short-input intent and same-language editing all use the existing
// composer and stream. Comparing two completed strings is entirely local.
import { detectIntent, fallbackTargetFor, isShortInput } from './composer.js'

const segmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null
const split = (text) =>
  segmenter
    ? Array.from(segmenter.segment(text), (part) => part.segment)
    : Array.from(text)

// Trim matching edges first. Use a bounded longest common subsequence for
// disjoint edits, falling back to one changed range for large rewrites.
export function changes(before, after) {
  const a = split(before),
    b = split(after)
  let start = 0,
    end = 0
  const n = Math.min(a.length, b.length)
  while (start < n && a[start] === b[start]) start++
  while (start + end < n && a.at(-1 - end) === b.at(-1 - end)) end++
  const rows = a.length - start - end,
    cols = b.length - start - end
  const oldMarks = new Uint8Array(a.length).fill(1, start, start + rows)
  const newMarks = new Uint8Array(b.length).fill(1, start, start + cols)
  if (rows && cols && rows * cols <= 200000) {
    const stride = cols + 1
    const lengths = new Uint16Array((rows + 1) * stride)
    for (let i = 1; i <= rows; i++) {
      for (let j = 1; j <= cols; j++) {
        const k = i * stride + j
        lengths[k] =
          a[start + i - 1] === b[start + j - 1]
            ? lengths[k - stride - 1] + 1
            : Math.max(lengths[k - 1], lengths[k - stride])
      }
    }
    let i = rows,
      j = cols
    while (i && j) {
      const k = i * stride + j
      if (a[start + i - 1] === b[start + j - 1]) {
        oldMarks[start + --i] = 0
        newMarks[start + --j] = 0
      } else if (lengths[k - stride] > lengths[k - 1]) i--
      else j--
    }
  }
  function runs(chars, marks) {
    const pieces = []
    for (let i = 0; i < chars.length;) {
      let j = i + 1
      while (j < chars.length && marks[i] === marks[j]) j++
      pieces.push({
        text: chars.slice(i, j).join(''),
        changed: Boolean(marks[i]),
      })
      i = j
    }
    return pieces
  }
  return [runs(a, oldMarks), runs(b, newMarks)]
}

export function initConversation(app, composer, prefs, stream, ta) {
  const byId = (id) => document.querySelector(`[data-testid="${id}"]`)
  const reply = byId('reply-button')
  const tools = reply.parentElement
  const dock = byId('output-toolbar')
  // Follow the result container's toolbar breakpoint. Keep one action as
  // the pane changes size, including split windows and fold postures.
  new ResizeObserver(() => {
    const inDock = getComputedStyle(dock).getPropertyValue('--dock-reply')
    if (inDock && reply.parentElement !== dock) dock.append(reply)
    if (!inDock && reply.parentElement !== tools) tools.prepend(reply)
  }).observe(dock.closest('.output-panel'))
  const polish = byId('polish')
  const intent = byId('switch-intent')
  const compare = byId('compare')
  const names = new Map()
  let override = null,
    previousPair = null,
    message = null,
    compared = null
  let text = ta.value.trim()
  const ready = () =>
    Boolean(
      app.live?.done &&
      app.live.main &&
      !app.pending &&
      !app.live.error &&
      app.live.key === app.currentKey(),
    )
  const polishing = () => app.prefs.source === app.prefs.target
  const sourceLang = (live) =>
    live.source === 'auto'
      ? live.sourceLang === 'other'
        ? null
        : live.sourceLang
      : live.source
  const pair = () => [app.prefs.source, app.prefs.target]
  app.intent = () =>
    detectIntent(ta.value, {
      replying: Boolean(app.context().trim() || app.audience() || previousPair),
      override,
    })

  function edited() {
    const next = ta.value.trim()
    if (next === text) return
    text = next
    override = null
    if (next) message = null
    if (!next && previousPair) {
      prefs.pair(...previousPair)
      previousPair = null
    }
  }

  function settingsChanged() {
    if (!polishing()) previousPair = null
    if (
      message &&
      (app.prefs.uiLang !== message.uiLang ||
        app.prefs.mode !== message.live.mode ||
        app.prefs.source !== 'auto' ||
        app.prefs.target !== sourceLang(message.live))
    )
      message = null
  }

  // A clean cancellation can restore the original result without making a
  // request. Any new draft supersedes that snapshot.
  reply.addEventListener('click', () => {
    if (!ready() || reply.hidden) return
    const live = app.live
    const previous = {
      live,
      uiLang: app.prefs.uiLang,
      audience: app.audience(),
      pair: pair(),
      override,
      details: [...document.querySelector('#result-details').childNodes],
      rows: [...document.querySelector('#learning-sentence').childNodes],
      word: [...document.querySelector('#word-meta').childNodes],
    }
    composer.clearInput()
    message = previous
    prefs.pair('auto', sourceLang(live))
    app.contextUI.quote(live.text, live.main)
    composer.focus()
  })

  function returnToMessage() {
    const old = message
    if (!old || ta.value.trim()) return
    message = null
    prefs.pair(...old.pair)
    app.contextUI.setAudience(old.audience)
    composer.replaceText(old.live.input, false)
    composer.clearTimer()
    override = old.override
    if (app.currentKey() !== old.live.key) return
    app.live = old.live
    stream.start(old.live)
    document.querySelector('#learning-sentence').replaceChildren(...old.rows)
    document.querySelector('#word-meta').replaceChildren(...old.word)
    stream.restore(old.live, old.details)
    prefs.syncDetected()
  }

  intent.addEventListener('click', () => {
    if (!ready() || intent.hidden) return
    override = app.live.intent === 'word' ? 'sentence' : 'word'
    app.refine.reset()
    app.run()
  })
  polish.addEventListener('click', () => {
    if (!ready() || polish.hidden) return
    app.refine.reset()
    override = null
    if (polishing()) {
      prefs.pair(
        ...(previousPair ?? ['auto', fallbackTargetFor(app.prefs.source)]),
      )
      previousPair = null
    } else {
      previousPair = pair()
      const from = sourceLang(app.live)
      prefs.pair(from, from)
    }
    app.run()
  })

  function comparison(live) {
    if (compared === live) return
    compared = live
    const before =
      live && (app.refine.original() || (polishing() ? live.text : ''))
    compare.hidden = !before || before === live.main
    const fields = compare.querySelectorAll('dd')
    for (const field of fields) field.replaceChildren()
    if (compare.hidden) return
    compare.open = Math.max(before.length, live.main.length) <= 160
    const parts = changes(before, live.main)
    fields.forEach((field, i) => {
      field.lang = live.target
      for (const part of parts[i]) {
        const node = document.createElement(part.changed ? 'mark' : 'span')
        node.textContent = part.text
        field.append(node)
      }
    })
  }

  function sync() {
    const live = app.live,
      current = ready()
    comparison(current ? live : null)
    for (const button of [reply, polish, intent]) button.disabled = !current
    // Reserve the action row before the first alternative streams in.
    if (!current && !(app.streaming() && live?.mainReady)) {
      if (!live || live.error || app.streaming())
        for (const button of [reply, polish, intent]) button.hidden = true
      return
    }
    const from = sourceLang(live)
    const canReply =
      from &&
      from !== live.target &&
      live.target === app.prefs.uiLang &&
      !app.context().trim() &&
      live.text.length <= app.contextUI.maxLength &&
      !app.refinements().length
    reply.hidden = !canReply
    if (canReply) {
      const locale = app.prefs.uiLang
      if (!names.has(locale))
        names.set(locale, new Intl.DisplayNames([locale], { type: 'language' }))
      const language = names.get(locale).of(from)
      reply.querySelector('span').textContent = app
        .t('replyIn')
        .replace('{language}', language)
    }
    polish.hidden = !from
    polish.querySelector('span').textContent = app.t(
      polishing() ? 'backToTranslation' : 'polishBadge',
    )
    intent.hidden = !isShortInput(live.text)
    intent.querySelector('span').textContent = app.t(
      live.intent === 'word' ? 'asSentence' : 'intentWord',
    )
  }
  return { sync, edited, settingsChanged, returnToMessage }
}
