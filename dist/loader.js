import { measure } from './round.js'

// Both engines run the bundled Face Landmarker v1 model. The MediaPipe
// adapter needs WebGL for video texture upload even with its CPU delegate.
const primaryName = 'MediaPipe 0.10.21'
const cpuName = 'LiteRT.js 2.6.0'

function supportsGL() {
  try {
    const probe = document.createElement('canvas')
    const gl = probe.getContext('webgl2') || probe.getContext('webgl')
    if (!gl) return false
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return true
  } catch {
    return false
  }
}

async function loadMediaPipe(progress) {
  const { FaceLandmarker, FilesetResolver } = await import('./vendor/vision_bundle.mjs')
  const files = await FilesetResolver.forVisionTasks(new URL('./vendor/wasm', import.meta.url).href)
  progress('Loading the face model…')
  return FaceLandmarker.createFromOptions(files, {
    baseOptions: {
      modelAssetPath: new URL('./vendor/face_landmarker.task', import.meta.url).href,
      delegate: 'CPU'
    },
    runningMode: 'VIDEO',
    numFaces: 1,
    outputFaceBlendshapes: true,
    minFaceDetectionConfidence: .55,
    minFacePresenceConfidence: .55,
    minTrackingConfidence: .5
  })
}

async function loadLiteRT() {
  const { cpuTracker } = await import('./cpu.js')
  return cpuTracker()
}

// Both WASM loaders temporarily use the same Emscripten globals. The vendors
// clear them after a successful load, but a failed load can leave them set.
async function loadEngine(load, progress) {
  const { Module, ModuleFactory } = globalThis
  try {
    return await load(progress)
  } catch (error) {
    globalThis.Module = Module
    globalThis.ModuleFactory = ModuleFactory
    throw error
  }
}

async function portraitCanvas() {
  const image = new Image()
  image.src = new URL('./assets/portrait.webp', import.meta.url).href
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 480
  const context = canvas.getContext('2d', { alpha: false })
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

async function checkedDetector(model, sample) {
  if (typeof model?.detectForVideo !== 'function') throw Error('Missing face detector')
  let last = 0
  function detect(frame, time = performance.now()) {
    // MediaPipe requires strictly increasing timestamps across the warm-up
    // frames and the camera, even if the browser rounds its clock.
    last = Math.max(last + 1, Math.floor(time))
    return model.detectForVideo(frame, last)
  }
  const frame = await sample()
  const result = await detect(frame, 1)
  const reading = measure(result, frame.width, frame.height)
  const shapes = result?.faceBlendshapes?.[0]?.categories
  if (reading?.points.length !== 478 || !reading.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))
      || shapes?.length !== 52 || !shapes.every(s => Number.isFinite(s.score))) {
    throw Error('Face tracking failed the sample check')
  }
  // Losing the subject resets MediaPipe's video tracking and smoothing.
  // Neither of these frames is exposed to live scoring.
  frame.getContext('2d').fillRect(0, 0, frame.width, frame.height)
  const blank = await detect(frame, 2)
  if (blank?.faceLandmarks?.length) throw Error('Face tracking did not reset')
  return detect
}

function dispose(model) {
  // A lost WebGL context can throw during cleanup. CPU startup can still run.
  try { model?.close() } catch {}
}

// No camera or microphone is requested here. The caller must still check
// for a live face on the selected camera before enabling a test.
export function createTracker({
  supports = supportsGL, primary = loadMediaPipe, cpu = loadLiteRT, sample = portraitCanvas
} = {}) {
  let status = Object.freeze({ state: 'idle', detail: 'Preparing face tracking…', engine: '' })
  const listeners = new Set()
  let pending = null, current = null, cpuOnly = false

  function update(state, detail, engine) {
    status = Object.freeze({ state, detail, engine })
    for (const callback of listeners) {
      try { callback(status) } catch (error) { console.error(error) }
    }
  }

  function prepare() {
    if (pending) return pending
    if (current) return Promise.resolve(current)
    const useGL = !cpuOnly && supports()
    // Save the shared promise before notifying subscribers. A second button
    // or invitation can join the same preparation without reloading WASM.
    pending = Promise.resolve().then(async () => {
      let model, detect, engine = primaryName
      try {
        if (useGL && !cpuOnly) {
          try {
            model = await loadEngine(primary, detail => update('loading', detail, primaryName))
            if (!cpuOnly) {
              update('loading', 'Testing face tracking on the sample portrait…', engine)
              detect = await checkedDetector(model, sample)
            }
          } catch {
            // WebGL may pass the probe and then fail on the first frame.
          }
        }
        if (!detect || cpuOnly) {
          dispose(model)
          model = null
          engine = cpuName
          if (useGL) update('loading', 'Switching to CPU tracking…', engine)
          model = await loadEngine(cpu)
          update('loading', 'Testing face tracking on the sample portrait…', engine)
          detect = await checkedDetector(model, sample)
        }
      } catch (error) {
        dispose(model)
        pending = null
        update('error', 'Face tracking could not load. Check your connection and retry.', engine)
        throw error
      }

      const handle = {
        usesGL: engine === primaryName,
        detectForVideo(video, time) {
          if (current !== handle) throw Error('Tracker closed')
          return detect(video, time)
        },
        close() {
          if (current !== handle) return
          current = null
          dispose(model)
          update('idle', 'Preparing face tracking…', '')
        }
      }
      current = handle
      pending = null
      update('ready', 'Face tracker ready', engine)
      return handle
    })
    if (useGL) update('loading', 'Loading MediaPipe…', primaryName)
    else update('loading', 'Loading the CPU face tracker…', cpuName)
    return pending
  }

  return {
    get state() { return status.state },
    subscribe(callback) {
      listeners.add(callback)
      callback(status)
      return () => listeners.delete(callback)
    },
    prepare,
    retry: prepare,
    fallback() {
      cpuOnly = true
      if (current?.usesGL) current.close()
      return prepare()
    }
  }
}

export const tracker = createTracker()
