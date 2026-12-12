// Sparse OCR can return an entire column before its neighbour. Group
// fragments on the same baseline, then separate left/right turns without
// inventing speakers or adding labels to the text sent for translation.
export function chatText({ lines, width }) {
  const rows = []
  for (const line of lines.sort((a, b) => a.y0 - b.y0)) {
    if (!line.text.trim()) continue
    const last = rows.at(-1)
    const middle = (line.y0 + line.y1) / 2
    if (last && middle < last[0].y1) last.push(line)
    else rows.push([line])
  }
  let previous = 0
  return rows
    .map((row) => {
      row.sort((a, b) => a.x0 - b.x0)
      const center = (row[0].x0 + row.at(-1).x1) / (2 * width)
      const side = center < 0.42 ? -1 : center > 0.58 ? 1 : 0
      const change = side * previous < 0
      previous = side
      return (
        (change ? '\n' : '') + row.map((line) => line.text.trim()).join(' ')
      )
    })
    .join('\n')
}

export function initScan(app, composer) {
  const source = document.querySelector('[data-testid="input-textarea"]')
  const picker = document.getElementById('scan-file')
  const dialog = document.getElementById('scan-dialog')
  const preview = dialog.querySelector('textarea')
  const status = dialog.querySelector('[role=status]')
  const confirm = dialog.querySelector('[data-testid="scan-confirm"]')
  const max = Number(dialog.dataset.max)
  let worker
  let draft
  let resume = false

  function stop() {
    worker?.terminate()
    worker = null
  }

  function reset() {
    stop()
    if (resume && source.value === draft) composer.schedule()
    resume = false
    draft = null
    preview.value = ''
    preview.hidden = true
    confirm.disabled = true
    status.textContent = ''
  }

  function review() {
    const length = preview.value.trim().length
    const stale = source.value !== draft
    confirm.disabled = stale || !length || length > max
    status.textContent = app
      .t(
        stale
          ? 'scanChanged'
          : length > max
            ? 'inputTooLongHint'
            : 'scanReview',
      )
      .replace('{max}', max)
      .replace('{count}', length)
  }

  function place() {
    const viewport = window.visualViewport
    if (!dialog.open || !viewport) return
    dialog.style.setProperty('--scan-height', viewport.height + 'px')
    dialog.style.setProperty('--scan-top', viewport.offsetTop + 'px')
  }

  function scan(file) {
    if (dialog.open) return
    draft = source.value
    resume = composer.clearTimer()
    status.textContent = app.t('scanLoading')
    confirm.textContent = app.t(draft ? 'scanReplace' : 'scanConfirm')
    dialog.showModal()
    place()
    function finish(data) {
      stop()
      if (!dialog.open) return
      const text = data && chatText(data)
      if (!text) {
        status.textContent = app.t(data ? 'scanEmpty' : 'scanError')
        return
      }
      preview.value = text
      preview.hidden = false
      review()
    }
    try {
      if (!picker.accept.split(',').includes(file.type)) return finish(null)
      const job = new Worker(dialog.dataset.worker)
      worker = job
      job.onmessage = ({ data }) => {
        if (worker === job) finish(data)
      }
      job.onerror = () => {
        if (worker === job) finish(null)
      }
      job.postMessage({ file, assets: { ...dialog.dataset } })
    } catch {
      finish(null)
    }
  }

  document
    .querySelector('[data-testid="scan-image"]')
    .addEventListener('click', () => {
      draft = source.value
      picker.click()
    })
  picker.addEventListener('change', () => {
    const file = picker.files[0]
    picker.value = ''
    // The native picker can return after editing has already resumed.
    if (source.value !== draft) return reset()
    if (file) scan(file)
  })
  picker.addEventListener('cancel', reset)
  source.addEventListener('paste', (event) => {
    const file = Array.from(event.clipboardData?.files ?? []).find((f) =>
      f.type.startsWith('image/'),
    )
    if (!file) return
    event.preventDefault()
    scan(file)
  })
  preview.addEventListener('input', review)
  // Keep global composer shortcuts out of the editor. Escape still performs
  // the native dialog cancellation and restores the previous focus.
  dialog.addEventListener('keydown', (event) => event.stopPropagation())
  dialog.addEventListener('close', () => {
    if (!dialog.open) reset()
  })
  dialog
    .querySelector('[data-testid="scan-cancel"]')
    .addEventListener('click', () => dialog.close())
  confirm.addEventListener('click', () => {
    review()
    if (confirm.disabled || !dialog.open) return
    const text = preview.value
    dialog.close()
    resume = false
    reset()
    composer.replaceText(text, true)
    composer.focus()
  })
  window.visualViewport?.addEventListener('resize', place)
  window.visualViewport?.addEventListener('scroll', place)
  window.addEventListener('pagehide', () => {
    resume = false
    dialog.close()
    reset()
  })
  return scan
}
