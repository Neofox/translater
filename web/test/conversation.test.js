import assert from 'node:assert/strict'
import test from 'node:test'
import { changes } from '../static/js/conversation.js'

function changedText(original, revised) {
  const sides = changes(original, revised)
  for (const [index, expected] of [original, revised].entries()) {
    assert.equal(sides[index].map((p) => p.text).join(''), expected)
  }
  return sides.map((side) => side.filter((p) => p.changed).map((p) => p.text))
}

test('comparison identifies separate insertions and deletions', () => {
  assert.deepEqual(changedText('지금 오시나요?', '지금 와요?'), [
    ['오시나'],
    ['와'],
  ])
  assert.deepEqual(changedText('A nice day!', 'A really nice day.'), [
    ['!'],
    ['really ', '.'],
  ])
  assert.deepEqual(changedText('hello', 'hello'), [[], []])
})

test('a comparison never separates an emoji or a combining mark from its base', () => {
  assert.deepEqual(changedText('👋🏻 cafe\u0301', '👋🏽 cafe'), [
    ['👋🏻', 'e\u0301'],
    ['👋🏽', 'e'],
  ])
})

test('long rewrites preserve shared edges while bounding the diff', () => {
  const old = '가'.repeat(4000)
  const revised = '나'.repeat(15000)
  assert.deepEqual(changedText('(' + old + ')', '(' + revised + ')'), [
    [old],
    [revised],
  ])
})
