// Manually entered reply context is tab-scoped. Quoting a translation
// and choosing a recipient are page-local and never written to storage.
const KEY = 'nt.context'
const $ = (selector) => document.querySelector(selector)
const id = (event, testid) =>
  event.target.closest?.(`[data-testid="${testid}"]`)

export function initContext(app, resized, relabel) {
  const box = $('#context-field').content.firstElementChild.cloneNode(true)
  const field = box.querySelector('textarea')
  const clear = box.querySelector('[data-testid="context-clear"]')
  const recipient = box.querySelector('select')
  const gloss = box.querySelector('.reply-gloss')
  const toggle = $('[data-testid="context-toggle"]')
  const dismiss = $('[data-testid="context-dismiss"]')
  const preview = $('[data-testid="context-preview"]')
  const source = $('[data-testid="input-textarea"]')
  const tones = [toggle.className, toggle.dataset.activeClass]
  let quoted = false

  function render() {
    const active = Boolean(field.value.trim() || recipient.value)
    const summary = [
      recipient.value && app.t(recipient.value),
      field.value.trim(),
    ]
      .filter(Boolean)
      .join(' · ')
    clear.hidden = !field.value && !recipient.value
    toggle.className = tones[+active]
    toggle.toggleAttribute('data-active', active)
    preview.hidden = dismiss.hidden = !active || box.isConnected
    preview.textContent = summary
    const label = active
      ? app.t('contextLabel') + ' · ' + summary
      : app.t('contextToggle')
    toggle.title = label
    toggle.setAttribute('aria-label', label)
    source.placeholder = app.t(quoted ? 'replyPlaceholder' : 'placeholder')
  }

  function open(on) {
    if (on === box.isConnected) return
    if (on) {
      relabel(box)
      $('.composer-field').prepend(box)
    } else box.remove()
    toggle.setAttribute('aria-expanded', on)
    render()
    resized()
  }

  function edited() {
    gloss.hidden = true
    gloss.textContent = ''
    if (!quoted) {
      try {
        sessionStorage.setItem(KEY, JSON.stringify(field.value))
      } catch {
        // Storage may be unavailable. Keep the draft in the field.
      }
    }
    if (!field.value.trim()) quoted = false
    app.settingsChanged()
  }

  app.context = () => field.value
  app.audience = () => recipient.value
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY))
    if (typeof saved === 'string') field.value = saved
  } catch {
    // Unreadable storage. Start empty.
  }
  if (field.value.trim()) open(true)
  render()
  recipient.addEventListener('change', () => app.settingsChanged())
  field.addEventListener('input', edited)

  document.addEventListener('click', (event) => {
    if (id(event, 'context-toggle')) open(!box.isConnected)
    else if (id(event, 'context-clear') || id(event, 'context-dismiss')) {
      const canReturn = quoted && !source.value.trim()
      recipient.value = ''
      field.value = ''
      if (quoted) open(false)
      edited()
      if (canReturn) app.conversation.returnToMessage()
      if (!box.isConnected) source.focus({ preventScroll: true })
    }
  })
  // Keyboard opening can follow focus by several viewport updates.
  let keyboard = Boolean($('[data-keyboard]'))
  source.addEventListener('focus', () => {
    if (keyboard) open(false)
  })
  document.addEventListener('nt-layout', () => {
    const visible = Boolean($('[data-keyboard]'))
    if (visible && !keyboard && document.activeElement === source) open(false)
    keyboard = visible
  })
  return {
    render,
    maxLength: field.maxLength,
    setAudience(value) {
      recipient.value = value
      render()
    },
    quote(text, translation) {
      quoted = true
      field.value = text
      gloss.textContent = translation
      gloss.hidden = false
      open(true)
      render()
    },
  }
}
