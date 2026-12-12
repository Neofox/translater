import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encodePrefsCookie } from '../static/js/prefs.js'

const rules = {
  cookie: 'nt.preferences',
  version: 1,
  maxAge: 31536000,
  fields: ['source', 'target', 'mode', 'uiLang', 'recentSource', 'recentTarget'],
}

test('only preference fields enter the cookie, in contract order', () => {
  const prefs = { uiLang: 'ko', source: 'auto', target: 'fr', mode: 'casual', recentSource: null, recentTarget: 'fr' }
  const json = '{"version":1,"source":"auto","target":"fr","mode":"casual","uiLang":"ko","recentSource":null,"recentTarget":"fr"}'
  assert.equal(
    encodePrefsCookie({ ...prefs, input: 'private draft', context: 'private reply' }, rules, false),
    `nt.preferences=${encodeURIComponent(json)}; Path=/; Max-Age=31536000; SameSite=Lax`,
  )
  assert.equal(
    encodePrefsCookie(prefs, rules, true),
    `nt.preferences=${encodeURIComponent(json)}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`,
  )
})
