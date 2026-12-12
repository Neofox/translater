import type { Page } from '@playwright/test'
import {
  test,
  expect,
  openApp,
  source,
  fillSource,
  waitForDone,
  sentence,
  copyButton,
} from './helpers'

async function holdTranslation(page: Page) {
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(
    '**/translate',
    async (route) => {
      await held
      await route.continue()
    },
    { times: 1 },
  )
  return release
}

test.beforeEach(async ({ page }) => openApp(page))

test('Reply remains reachable under a long reading on a short phone @context @engine', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 550 })
  await fillSource(
    page,
    '[fx:learn-reading] 오늘 도와줘서 고마워요. 다시 한 번 감사합니다 여러분',
  )
  await waitForDone(page)
  const reply = page.getByTestId('reply-button')
  await expect(reply).toBeInViewport({ ratio: 1, timeout: 2000 })
  await page.getByTestId('translation-result').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await expect(reply).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 1500, height: 880 })
  await expect(
    page.locator('.translation-tools').getByTestId('reply-button'),
  ).toBeVisible()
  await page.setViewportSize({ width: 320, height: 550 })
  await expect(
    page.getByTestId('output-toolbar').getByTestId('reply-button'),
  ).toBeVisible()
  await reply.click()
  await expect(source(page)).toBeFocused()
  await expect(copyButton(page)).toBeInViewport({ ratio: 1 })
})

test('reply carries the incoming text once without persisting it or translating an empty draft @context', async ({
  page,
}) => {
  const incoming =
    '[fx:learn-reading] 오늘 도와줘서 고마워요. 다시 한 번 감사합니다 여러분'
  const requests: URLSearchParams[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/translate'))
      requests.push(new URLSearchParams(r.postData()!))
  })
  await fillSource(page, incoming)
  await waitForDone(page)
  const reply = page.getByTestId('reply-button')
  await expect(reply).toHaveText('Reply in Korean')
  await reply.click()
  await expect(source(page)).toBeFocused()
  await expect(source(page)).toHaveValue('')
  await expect(page.getByTestId('context-textarea')).toHaveValue(incoming)
  expect(
    await page.evaluate(() => sessionStorage.getItem('nt.context')),
  ).toBeFalsy()
  await page.getByTestId('audience').selectOption('manager')
  await page.getByTestId('context-toggle').click()
  await expect(page.getByTestId('context-preview')).toBeVisible()
  await fillSource(page, 'That works')
  await waitForDone(page)
  expect(requests).toHaveLength(2)
  expect(Object.fromEntries(requests[1]!)).toMatchObject({
    text: 'That works',
    context: incoming,
    target: 'ko',
    intent: 'sentence',
    audience: 'manager',
  })
  await page.getByTestId('clear-input').click()
  await expect(page.getByTestId('context-preview')).toBeVisible()
  await page.getByTestId('context-dismiss').click()
  await expect(page.getByTestId('context-preview')).toBeHidden()
})

test('switches short input to sentence and invalidates stale actions @word', async ({
  page,
}) => {
  await fillSource(page, '[fx:word] thanks')
  await waitForDone(page)
  const release = await holdTranslation(page)
  const request = page.waitForRequest('**/translate')
  await page.getByTestId('switch-intent').click()
  expect(new URLSearchParams((await request).postData()!).get('intent')).toBe(
    'sentence',
  )
  await expect(copyButton(page)).toBeDisabled()
  release()
  await waitForDone(page)
  await expect(page.getByTestId('switch-intent')).toHaveText('Dictionary')
  await expect(page.getByTestId('alternative-label').first()).toHaveText(
    'More familiar',
  )
  await expect(page.locator('#explanation-formality')).toContainText(
    'How it sounds',
  )
  await page.getByTestId('switch-intent').click()
  await waitForDone(page)
  await expect(page.getByTestId('word-details-trigger')).toBeVisible()
})

test('cancelling a blank reply restores the reading locally @context', async ({
  page,
}) => {
  const input =
    '[fx:learn-reading] 오늘 도와줘서 고마워요. 다시 한 번 감사합니다 여러분'
  let requests = 0
  page.on('request', (r) => {
    if (r.url().endsWith('/translate')) requests++
  })
  await fillSource(page, input)
  await waitForDone(page)
  await page.getByTestId('reply-button').click()
  await page.getByTestId('context-clear').click()
  await expect(source(page)).toHaveValue(input)
  await expect(page.getByTestId('main-translation')).toHaveText(
    'Thanks for helping me today.',
  )
  await expect(page.getByTestId('source-grammar')).toHaveCount(2)
  await expect(copyButton(page)).toBeEnabled()
  expect(requests).toBe(1)
})

test('polish rewrites the original in its own language and can return to translation @core', async ({
  page,
}) => {
  await fillSource(page, sentence('plain'))
  await waitForDone(page)
  const polish = page.getByTestId('polish')
  const request = page.waitForRequest('**/translate')
  await polish.click()
  expect(
    Object.fromEntries(new URLSearchParams((await request).postData()!)),
  ).toMatchObject({ source: 'en', target: 'en', intent: 'sentence' })
  await waitForDone(page)
  await expect(page.getByTestId('compare')).toBeVisible()
  const back = page.waitForRequest('**/translate')
  await polish.click()
  expect(new URLSearchParams((await back).postData()!).get('target')).toBe('ko')
})

test('Korean reading can be polished in Korean and compared against the incoming text @core @engine', async ({
  page,
}) => {
  const input =
    '[fx:learn-reading] 오늘 도와줘서 고마워요. 정말 감사합니다 여러분'
  await fillSource(page, input)
  await waitForDone(page)
  const request = page.waitForRequest('**/translate')
  await page.getByTestId('polish').click()
  expect(
    Object.fromEntries(new URLSearchParams((await request).postData()!)),
  ).toMatchObject({
    text: input,
    source: 'ko',
    target: 'ko',
    intent: 'sentence',
  })
  await waitForDone(page)
  await expect(page.getByTestId('compare').locator('[data-before]')).toHaveText(
    input,
  )
})

test('successful adjustment exposes a local comparison with the first result @refine', async ({
  page,
}) => {
  await fillSource(page, sentence('plain'))
  await waitForDone(page)
  const adjust = page.getByTestId('adjust-button')
  const collapsed = await adjust.isVisible()
  if (collapsed) await adjust.click()
  const release = await holdTranslation(page)
  await page.getByTestId('refine-chip-softer').click()
  try {
    if (collapsed)
      await expect(adjust).toHaveAttribute('aria-expanded', 'false', {
        timeout: 1500,
      })
  } finally {
    release()
  }
  await waitForDone(page)
  if (await adjust.isVisible())
    await expect(adjust).toHaveAttribute('aria-expanded', 'false')
  const compare = page.getByTestId('compare')
  await expect(compare.locator('[data-before]')).toHaveText(
    '오늘 어떻게 지내요?',
  )
  await expect(compare.locator('[data-after] mark')).toHaveText('세')
  await source(page).fill('Another sentence for testing')
  await expect(compare).toBeHidden()
})
