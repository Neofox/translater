import {
  expect,
  openApp,
  sentence,
  setUiLang,
  source,
  test,
  userText,
  waitForDone,
} from './helpers'
import type { Page } from '@playwright/test'

// Draw synthetic chat bubbles locally. Exercise the bundled OCR engine in
// both browsers with the exact same input as a clipboard screenshot.
async function pasteChat(page: Page) {
  await source(page).focus()
  return source(page).evaluate(async (editor) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1000
    canvas.height = 420
    const pen = canvas.getContext('2d')!
    pen.fillStyle = 'white'
    pen.fillRect(0, 0, 1000, 420)
    pen.font = '44px Arial, sans-serif'
    for (const [i, line] of [
      'Hello world',
      '안녕하세요',
      'See you soon',
    ].entries()) {
      const x = i === 1 ? 580 : 40
      const y = i * 130 + 30
      pen.fillStyle = i === 1 ? '#e0eeff' : '#f2f2f2'
      pen.beginPath()
      pen.roundRect(x, y, 380, 100, 18)
      pen.fill()
      pen.fillStyle = '#111'
      pen.fillText(line, x + 24, y + 66)
    }
    const png = await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b!)),
    )
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([png], 'chat.png', { type: 'image/png' }))
    clipboardData.setData('text/plain', 'Clipboard fallback must stay private')
    return !editor.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
}

test('image paste reads English and Korean locally in speaker order, and only submits approved text @core @engine', async ({
  page,
  fake,
}) => {
  const requests: string[] = []
  page.on('request', (req) =>
    requests.push(req.method() + ' ' + new URL(req.url()).pathname),
  )
  await openApp(page)
  expect(requests.filter((url) => url.includes('/ocr/'))).toEqual([])
  requests.length = 0
  expect(await pasteChat(page)).toBe(true)
  const preview = page.getByTestId('scan-text')
  await expect(preview).toHaveValue(
    /Hello world\n\n안\s*녕\s*하\s*세\s*요\n\nSee you soon/i,
    { timeout: 30000 },
  )
  await expect(source(page)).toHaveValue('')
  await preview.click()
  await expect(preview).toBeFocused({ timeout: 2000 })
  await preview.press('Control+Enter')
  const confirm = page.getByTestId('scan-confirm')
  await preview.fill('x'.repeat(4001))
  await expect(confirm).toBeDisabled()
  await preview.fill(' ')
  await expect(confirm).toBeDisabled()
  const approved = sentence('plain')
  await preview.fill(approved)
  expect(
    requests.filter((url) => url.startsWith('POST ') && url !== 'POST /warm'),
  ).toEqual([])
  expect(await fake.requests()).toBe(0)
  await confirm.click()
  await expect(source(page)).toHaveValue(approved)
  await expect(source(page)).toBeFocused()
  await waitForDone(page)
  const bodies = await fake.bodies()
  expect(bodies).toHaveLength(1)
  expect(userText(bodies[0]!)).toContain(approved)
  expect(userText(bodies[0]!)).not.toContain('Hello world')
  await expect(preview).toHaveValue('')
})

test('Paste button sends clipboard images through local review @core @engine', async ({
  page,
  fake,
}) => {
  await openApp(page)
  await page.evaluate(() => {
    const image = new Blob(['invalid'], { type: 'image/png' })
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        read: async () => [
          { types: ['image/png'], getType: async () => image },
        ],
        readText: async () => 'Do not send this fallback',
      },
    })
  })
  await page.getByTestId('paste-input').click()
  await expect(page.getByRole('dialog')).toBeVisible({ timeout: 2500 })
  await expect(source(page)).toHaveValue('')
  expect(await fake.requests()).toBe(0)
})

test('Escape during recognition leaves the draft intact and no late preview @core @engine', async ({
  page,
  fake,
}) => {
  await openApp(page)
  const draft = sentence('plain')
  await source(page).fill(draft)
  await waitForDone(page)
  await pasteChat(page)
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(source(page)).toHaveValue(draft)
  await expect(source(page)).toBeFocused()
  expect(await fake.requests()).toBe(1)
})

test('invalid image selected from the file picker reports a local error in Korean @core @engine', async ({
  page,
  fake,
}) => {
  await openApp(page)
  await setUiLang(page, 'ko')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('scan-image').click()
  await (
    await picker
  ).setFiles({
    name: 'broken.png',
    mimeType: 'image/png',
    buffer: Buffer.from('invalid data'),
  })
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('status')).toContainText('이미지')
  await expect(dialog.getByTestId('scan-confirm')).toBeDisabled()
  await dialog.getByRole('button', { name: '취소' }).click()
  await expect(dialog).toBeHidden()
  expect(await fake.requests()).toBe(0)
})

test('a late file choice preserves newer typing and its scheduled translation @core @engine', async ({
  page,
  fake,
}) => {
  await openApp(page)
  const input = sentence('plain')
  const file = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 900
    canvas.height = 160
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#151520'
    ctx.fillRect(0, 0, 900, 160)
    ctx.fillStyle = 'white'
    ctx.font = '50px Arial, sans-serif'
    ctx.fillText('Private conversation', 32, 100)
    return canvas.toDataURL().split(',')[1]!
  })
  const upload = {
    name: 'chat.png',
    mimeType: 'image/png',
    buffer: Buffer.from(file, 'base64'),
  }
  const select = async () => {
    const picker = page.waitForEvent('filechooser')
    await page.getByTestId('scan-image').click()
    return picker
  }

  const first = await select()
  await source(page).fill(input)
  await first.setFiles(upload)
  await expect(source(page)).toHaveValue(input)
  await expect(page.getByRole('dialog')).toBeHidden()
  await waitForDone(page)
  await (await select()).setFiles(upload)
  const preview = page.getByTestId('scan-text')
  await expect(preview).toHaveValue(/Private conversation/i, { timeout: 15000 })
  await page.getByTestId('scan-cancel').click()
  await expect(preview).toHaveValue('')
  await expect(source(page)).toHaveValue(input)
  expect(await fake.requests()).toBe(1)
})
