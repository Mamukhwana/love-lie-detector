import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startupSummary } from '../dist/startup.js'

const origin = 'https://game.example'
const ready = 'Ready in 1.2 s'
const cache = 'Model and runtime loaded from browser cache'
function asset(path, bytes, extra = {}) {
  return {
    name: origin + path, responseEnd: 1030, responseStatus: 200,
    transferSize: bytes + 300, encodedBodySize: bytes, decodedBodySize: bytes * 2,
    ...extra
  }
}
const local = { transferSize: 0, deliveryType: 'cache' }
const model = asset('/vendor/v1/face_landmarker.task', 3500000)
const runtime = asset('/vendor/v1/wasm/vision_wasm_internal.wasm', 3700000)
function summary(...entries) {
  const requests = []
  const result = startupSummary({
    location: { origin },
    performance: {
      now: () => 1234,
      getEntriesByType(type) { requests.push(type); return entries }
    }
  })
  assert.deepEqual(requests, ['resource'])
  return result
}

test('shows total network transfer for the model and WASM, excluding other resources', () => {
  const unrelated = [
    asset('/vendor/v1/lite/index.js', 1000000),
    asset('/other/search.wasm', 1500000),
    asset('/static/portrait.webp?file=face.task', 2000000),
    { ...model, name: 'https://another.example/vendor/face.task' }
  ]
  assert.equal(summary(model, runtime, ...unrelated), ready + ' · About 7.2 MB transferred for the model and runtime')
})

test('recognises hashed assets and requires both files to confirm browser cache reuse', () => {
  const task = asset('/static/face-abc123.task?rev=123', 3600000, local)
  const wasm = asset('/static/lite-123def.wasm', 5100000, local)
  assert.equal(summary(task, wasm), ready + ' · ' + cache)
  assert.equal(summary(task), ready)
  assert.equal(summary(wasm), ready)
  assert.equal(summary(task, { ...wasm, name: 'https://other.example/static/x.wasm' }), ready)
})

test('counts each runtime download during fallback and ignores a confirmed local reread', () => {
  const second = asset('/vendor/lite/litert_wasm_compat_internal.wasm', 4500000)
  assert.equal(summary(model, runtime, { ...model, ...local }, second),
    ready + ' · About 11.7 MB transferred for the model and runtime')
})

test('does not infer cache reuse from ambiguous, reduced, revalidated or failed requests', () => {
  for (const ambiguous of [
    { deliveryType: undefined }, { deliveryType: '' }, { deliveryType: 'navigational-prefetch' },
    { responseEnd: 0 }, { workerStart: 130 }, { responseStatus: undefined }, { responseStatus: 0 },
    { responseStatus: 304 }, { responseStatus: 304, transferSize: 300 },
    { responseStatus: 404 }, { transferSize: 300 }, { transferSize: undefined },
    { decodedBodySize: 0 }, { encodedBodySize: 0 }, { encodedBodySize: undefined }
  ]) {
    assert.equal(summary({ ...model, ...local }, { ...runtime, ...local, ...ambiguous }), ready)
  }
})

test('restricted or missing performance APIs leave the ready dialog usable', () => {
  assert.equal(startupSummary({}), '')
  assert.equal(startupSummary({ get performance() { throw Error('disabled') } }), '')
  assert.equal(startupSummary({ performance: { now: () => 0 } }), '')
  assert.equal(startupSummary({ performance: { now: () => 35 } }), 'Ready in under 0.1 s')
  assert.equal(startupSummary({ performance: { now: () => 1234, getEntriesByType() { throw Error('disabled') } } }), ready)
  assert.equal(summary(), ready)
  assert.equal(summary({ name: 'not a URL' }), ready)
})
