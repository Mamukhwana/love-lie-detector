import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTracker as makeTracker, tracker } from '../dist/loader.js'
import { labels } from '../dist/blendshapes.js'

function sample() {
  return {
    width: 640, height: 480, blank: false,
    getContext() { return { fillRect: () => { this.blank = true } } }
  }
}
const createTracker = options => makeTracker({ sample, ...options })

function face() {
  return {
    faceLandmarks: [Array.from({ length: 478 }, (_, i) => ({ x: i / 478, y: .5 }))],
    faceBlendshapes: [{ categories: labels.map(categoryName => ({ categoryName, score: .25 })) }]
  }
}

function fakeModel(detect = frame => frame.blank ? null : face()) {
  return {
    closed: 0,
    detectForVideo(video, time) {
      return typeof video === 'string' ? [video, time] : detect(video, time)
    },
    close() { this.closed++ }
  }
}
function statuses(loader) {
  const log = []
  const unsubscribe = loader.subscribe(s => log.push(s))
  return { log, unsubscribe }
}

test('importing the loader does not request a device or start either library', () => {
  assert.equal(tracker.state, 'idle')
})

test('preparation waits for the model and shares one startup with overlapping callers', async () => {
  const gate = Promise.withResolvers()
  let loads = 0, backups = 0
  const loader = createTracker({
    supports: () => true,
    primary: progress => { loads++; progress('Preparing model'); return gate.promise },
    cpu: () => { backups++; return fakeModel() }
  })
  const { log, unsubscribe } = statuses(loader)
  const first = loader.prepare()
  assert.equal(first, loader.prepare())
  assert.equal(first, loader.retry())
  assert.equal(loader.state, 'loading')
  await Promise.resolve()
  assert.equal(log.at(-1).detail, 'Preparing model')
  assert.equal(loader.state, 'loading')
  gate.resolve(fakeModel())
  const handle = await first
  assert.equal(handle.usesGL, true)
  assert.deepEqual(handle.detectForVideo('frame', 37), ['frame', 37])
  assert.equal(handle, await loader.prepare())
  assert.equal(loads, 1)
  assert.equal(backups, 0)
  assert.deepEqual(log.map(s => s.state), ['idle', 'loading', 'loading', 'loading', 'ready'])
  assert.match(log.at(-1).engine, /MediaPipe 0\.10\.21/)
  unsubscribe()
  handle.close()
  assert.equal(loader.state, 'idle')
  assert.equal(log.at(-1).state, 'ready')
})

test('a browser without WebGL loads only LiteRT.js', async () => {
  let loads = 0
  const loader = createTracker({
    supports: () => false,
    primary: () => { loads++; return fakeModel() },
    cpu: fakeModel
  })
  const { log } = statuses(loader)
  assert.equal((await loader.prepare()).usesGL, false)
  assert.equal(loads, 0)
  assert.match(log.at(-1).engine, /LiteRT\.js 2\.6\.0/)
  assert.equal(loader.state, 'ready')
})

test('primary startup errors switch to CPU and never signal premature readiness', async () => {
  const loader = createTracker({
    supports: () => true,
    primary: async () => { throw Error('WebGL unavailable') },
    cpu: fakeModel
  })
  const { log } = statuses(loader)
  assert.equal((await loader.prepare()).usesGL, false)
  assert.deepEqual(log.map(s => s.state), ['idle', 'loading', 'loading', 'loading', 'ready'])
})

test('runtime fallback retires the old model once and deduplicates CPU requests', async () => {
  const original = fakeModel()
  let calls = 0
  const loader = createTracker({
    supports: () => true, primary: () => original,
    cpu: () => { calls++; return fakeModel() }
  })
  const before = await loader.prepare()
  const next = loader.fallback()
  assert.equal(loader.state, 'loading')
  assert.equal(next, loader.fallback())
  assert.equal((await next).usesGL, false)
  assert.throws(() => before.detectForVideo('sample', 3), /closed/)
  before.close()
  assert.equal(original.closed, 1)
  assert.equal(calls, 1)
  assert.equal(loader.state, 'ready')
})

test('a forced fallback during startup never exposes a stale primary', async () => {
  const gate = Promise.withResolvers()
  const original = fakeModel()
  const loader = createTracker({ supports: () => true, primary: () => gate.promise, cpu: fakeModel })
  const first = loader.prepare()
  await Promise.resolve()
  const fallback = loader.fallback()
  gate.resolve(original)
  assert.equal((await first).usesGL, false)
  assert.equal(await first, await fallback)
  assert.equal(original.closed, 1)
})

test('failed startup blocks readiness and retry can initialise a fresh model', async () => {
  let attempts = 0
  const loader = createTracker({
    supports: () => false,
    cpu: () => {
      if (++attempts === 1) throw Error('offline')
      return fakeModel()
    }
  })
  await assert.rejects(loader.prepare(), /offline/)
  assert.equal(loader.state, 'error')
  const next = loader.retry()
  assert.equal(loader.state, 'loading')
  await next
  assert.equal(loader.state, 'ready')
  assert.equal(attempts, 2)
})

test('unusable primary and failed backup release resources once, then allow retry', async () => {
  const incomplete = fakeModel()
  delete incomplete.detectForVideo
  let first = true
  const loader = createTracker({
    supports: () => true,
    primary: () => {
      if (!first) return fakeModel()
      first = false
      return incomplete
    },
    cpu: () => { throw Error('not available') }
  })
  await assert.rejects(loader.prepare(), /not available/)
  assert.equal(incomplete.closed, 1)
  assert.equal(loader.state, 'error')
  assert.equal((await loader.retry()).usesGL, true)
})

test('readiness waits for portrait detection and a blank frame before the camera', async () => {
  const portrait = Promise.withResolvers(), blank = Promise.withResolvers()
  const started = Promise.withResolvers(), clearing = Promise.withResolvers()
  const times = []
  const loader = createTracker({
    supports: () => true,
    primary: () => fakeModel((frame, time) => {
      times.push(time)
      if (frame.blank) { clearing.resolve(); return blank.promise }
      started.resolve()
      return portrait.promise
    })
  })
  const { log } = statuses(loader)
  const preparing = loader.prepare()
  await started.promise
  assert.equal(loader.state, 'loading')
  assert.match(log.at(-1).detail, /sample portrait/)
  portrait.resolve(face())
  await clearing.promise
  assert.equal(loader.state, 'loading')
  blank.resolve({ faceLandmarks: [] })
  const model = await preparing
  assert.equal(loader.state, 'ready')
  const [, first] = model.detectForVideo('live', 0)
  const [, second] = model.detectForVideo('live', 0)
  assert.ok(times[0] < times[1] && times[1] < first && first < second)
})

test('an invalid portrait result is discarded and the CPU must pass the same check', async () => {
  for (const invalidate of [
    f => f.faceLandmarks[0].pop(),
    f => { f.faceLandmarks[0][5].x = NaN },
    f => f.faceBlendshapes[0].categories.pop(),
    f => { f.faceBlendshapes[0].categories.find(c => c.categoryName === 'eyeBlinkLeft').categoryName = 'other' },
    f => { f.faceBlendshapes[0].categories[0].score = NaN }
  ]) {
    const result = face()
    invalidate(result)
    const bad = fakeModel(frame => frame.blank ? null : result)
    const checked = []
    const loader = createTracker({
      supports: () => true, primary: () => bad,
      cpu: () => fakeModel(frame => { checked.push(frame.blank); return frame.blank ? null : face() })
    })
    const { log } = statuses(loader)
    assert.equal((await loader.prepare()).usesGL, false)
    assert.deepEqual(checked, [false, true])
    assert.equal(bad.closed, 1)
    assert.deepEqual(log.filter(s => s.state === 'ready').map(s => s.engine), ['LiteRT.js 2.6.0'])
  }
})

test('a stuck face or a failed first inference cannot start a test, and retry is clean', async () => {
  const primary = fakeModel(() => { throw Error('Unable to upload texture') })
  const stale = fakeModel(face)
  let attempt = 0
  const loader = createTracker({
    supports: () => true,
    primary: () => primary,
    cpu: () => ++attempt === 1 ? stale : fakeModel()
  })
  await assert.rejects(loader.prepare(), /did not reset/)
  assert.equal(primary.closed, 1)
  assert.equal(stale.closed, 1)
  assert.equal(loader.state, 'error')
  assert.equal((await loader.fallback()).usesGL, false)
  assert.equal(loader.state, 'ready')
})

test('a failed MediaPipe WASM factory is cleared before LiteRT starts', async () => {
  const loader = createTracker({
    supports: () => true,
    primary: () => {
      globalThis.Module = { broken: true }
      globalThis.ModuleFactory = () => { throw Error('stale WASM') }
      throw Error('WASM failed')
    },
    cpu: () => {
      assert.equal(globalThis.Module, undefined)
      assert.equal(globalThis.ModuleFactory, undefined)
      return fakeModel()
    }
  })
  assert.equal((await loader.prepare()).usesGL, false)
})
