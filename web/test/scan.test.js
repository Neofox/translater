import assert from 'node:assert/strict'
import test from 'node:test'
import { chatText } from '../static/js/scan.js'

const line = (x0, y0, x1, text) => ({ x0, y0, x1, y1: y0 + 30, text })

test('chat text reads top to bottom across columns, separating changes of side', () => {
  const lines = [
    line(600, 88, 960, '  네!\n'),
    line(30, 48, 410, 'Are you free?\n'),
    line(30, 10, 180, 'Hello\n'),
    line(30, 123, 280, 'See you soon'),
  ]
  assert.equal(
    chatText({ lines, width: 1000 }),
    'Hello\nAre you free?\n\n네!\n\nSee you soon',
  )
})

test('fragments of one line are read left to right and a wide block stays intact', () => {
  const lines = [
    line(700, 10, 960, 'at six'),
    line(30, 12, 640, 'Meet at the station'),
    line(30, 48, 220, 'tonight.'),
    line(30, 82, 220, '  '),
  ]
  assert.equal(
    chatText({ lines, width: 1000 }),
    'Meet at the station at six\ntonight.',
  )
  assert.equal(chatText({ lines: [], width: 1000 }), '')
})
