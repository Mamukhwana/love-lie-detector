function transferSummary(entries, origin) {
  const types = new Set()
  let bytes = 0
  for (const entry of entries) {
    const url = new URL(entry.name)
    const asset = url.pathname.match(/\/(?:vendor|static)\/.*\.(task|wasm)$/)
    if (url.origin !== origin || !asset) continue

    const { responseStatus, transferSize, encodedBodySize, decodedBodySize } = entry
    if (!(entry.responseEnd > 0) || entry.workerStart > 0 ||
        (responseStatus !== undefined && responseStatus !== 200) ||
        ![transferSize, encodedBodySize, decodedBodySize].every(Number.isSafeInteger) ||
        encodedBodySize <= 0 || decodedBodySize <= 0) return ''

    // Zero alone can mean restricted metrics. Require explicit confirmation
    // for each local hit. Revalidation can report only a small header cost.
    if (transferSize === 0) {
      if (entry.deliveryType !== 'cache' || responseStatus !== 200) return ''
    } else if (transferSize < encodedBodySize) return ''

    types.add(asset[1])
    bytes += transferSize
  }
  if (types.size !== 2) return ''
  if (bytes === 0) return 'Model and runtime loaded from browser cache'
  const size = bytes >= 1e6 ? (bytes / 1e6).toFixed(1) + ' MB'
    : bytes >= 1e3 ? Math.round(bytes / 1e3) + ' kB' : bytes + ' bytes'
  return 'About ' + size + ' transferred for the model and runtime'
}

// Take one local snapshot at the first ready event. The clock starts at
// page navigation, so it includes initial downloads and the portrait test.
export function startupSummary(environment = globalThis) {
  let time = ''
  try {
    const clock = environment.performance
    const ms = clock.now()
    if (!Number.isFinite(ms) || ms <= 0) return ''
    time = 'Ready in ' + (ms < 100 ? 'under 0.1' : (ms / 1000).toFixed(1)) + ' s'
    const transfer = transferSummary(clock.getEntriesByType('resource'), environment.location.origin)
    return transfer ? time + ' · ' + transfer : time
  } catch {
    return time
  }
}
