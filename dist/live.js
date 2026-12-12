import {startRelay} from './relay.js'
import {readSignal, writeSignal} from './exchange.js'

const cannotConnect = 'Live video could not connect. Try a different Wi-Fi or mobile network.'
const gone = 'This invitation has ended or the report was submitted.'
const sessionId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  n => n.toString(16).padStart(2, '0')).join('')

function release(stream) {
  for (const track of stream?.getTracks() || []) {
    track.onended = null
    track.stop()
  }
}

function cameraMessage(error) {
  if (['NotAllowedError', 'SecurityError'].includes(error.name))
    return 'Allow camera access in your browser to go live.'
  if (error.name === 'NotReadableError') return 'Camera busy. Close other camera apps and try again.'
  if (error.name === 'NotFoundError') return 'No camera found on this device.'
  return 'The camera did not start. Open this page directly in your browser and try again.'
}

// Wait for one complete SDP per side. If a network blocks STUN, publish
// the available local candidates rather than waiting for the full ICE timeout.
function gather(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      pc.onicegatheringstatechange = null
      resolve()
    }
    const timer = setTimeout(done, 1800)
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete' || pc.signalingState === 'closed') done()
    }
  })
}

// Called only from a user gesture. The host publishes one video transceiver.
// The viewer has no capture path, media senders or microphone request.
export function startLive({link, role, video, onState}, signals = {readSignal, writeSignal}) {
  const host = role === 'host'
  let stopped = false, camera, peer, timer, lastMessage
  let local = null, sentAt = 0, id = '', connected = false, lostAt = null
  let connectingAt = null, retries = 0, failedReads = 0, reconnectAt = null
  let pendingWrite, relay=null, relayReady=false, attempted=false

  function endRelay(){
    relay?.stop()
    relay=null;relayReady=false
  }
  function backup(){
    if(stopped||attempted||connected||!id)return
    attempted=true
    state('waiting','Trying an encrypted video relay…')
    const session=id
    relay=(signals.startRelay||startRelay)({link,role,id,video,stream:camera,
      onFrame(){
        if(stopped||session!==id||connected)return
        relayReady=true
        state('connected',host?'Sharing live video via relay. Audio is off.':'Live video via relay.')
      },
      onError(){
        if(stopped||session!==id||connected)return
        const wasReady=relayReady
        endRelay()
        if(wasReady)finish('ended','Live video ended. You can reconnect.')
        else state('waiting','Trying a direct connection…')
      }
    })
  }

  function state(name, detail) {
    if (lastMessage === detail) return
    lastMessage = detail
    onState({state:name, detail})
  }

  function closePeer() {
    endRelay();attempted=false
    const pc = peer
    peer = null
    if (pc) {
      pc.ontrack = pc.onconnectionstatechange = pc.oniceconnectionstatechange = null
      pc.close()
      pc.onicegatheringstatechange?.()
    }
    if (!host) {
      release(video.srcObject)
      video.srcObject = null
    }
    connected = false
    connectingAt = lostAt = null
  }

  function finish(name, message, notify = true) {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    globalThis.removeEventListener?.('pagehide', stop)
    closePeer()
    release(camera)
    video.srcObject = null
    // Never leave the camera open while waiting on the network.
    if (notify && id) {
      const bye = () => signals.writeSignal(link, {type:'stop', id}).catch(() => {})
      if (pendingWrite) pendingWrite.then(bye, bye)
      else bye()
    }
    state(name, message)
  }
  function stop() { finish('ended', 'Live video stopped.') }

  function display(stream) {
    video.autoplay = true
    video.playsInline = true
    video.muted = true
    video.srcObject = stream
    video.play().catch(() => {
      if (!stopped && video.srcObject === stream)
        finish('error', 'Video playback was blocked. Tap to start live video again.')
    })
  }

  function openPeer() {
    closePeer()
    const pc = peer = new RTCPeerConnection({iceServers:[{urls:'stun:stun.cloudflare.com:3478'}]})
    const changed = () => {
      if (peer !== pc || stopped) return
      const status = pc.connectionState || pc.iceConnectionState
      if (status === 'connected' || status === 'completed') {
        connected = true
        endRelay();attempted=false
        connectingAt = lostAt = reconnectAt = null
        retries = 0
        state('connected', host ? 'Sharing live video. Audio is off.' : 'Live video connected.')
      } else if (['failed', 'disconnected', 'closed'].includes(status)) {
        connected = false
        if(relayReady)return
        lostAt ??= Date.now()
        state('waiting', 'Reconnecting live video…')
      }
    }
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = changed
    if (host) {
      pc.addTransceiver(camera.getVideoTracks()[0], {direction:'sendonly', streams:[camera]})
    } else {
      pc.ontrack = ({track}) => {
        if (stopped || pc !== peer || track.kind !== 'video') { track.stop(); return }
        display(new MediaStream([track]))
      }
    }
    return pc
  }

  async function describe(type, signal) {
    const pc = openPeer()
    id = signal?.id || sessionId()
    if (signal) {
      // Accept a single, strictly one-way video offer.
      if (!validVideo(signal, 'sendonly')) throw Error('Invalid host description')
      await pc.setRemoteDescription({type:'offer', sdp:signal.sdp})
      if (stopped) return
      for (const transceiver of pc.getTransceivers()) transceiver.direction = 'recvonly'
    }
    const description = host ? await pc.createOffer() : await pc.createAnswer()
    if (stopped) return
    await pc.setLocalDescription(description)
    await gather(pc)
    if (stopped) return
    local = {type, id, sdp:pc.localDescription.sdp}
    sentAt = null
    if (!host && !connected) connectingAt = Date.now()
    if (!connected) state('waiting', host ? 'Waiting for your guest to join…' : 'Connecting to the host…')
  }

  function validVideo(signal, direction) {
    return signal.sdp.match(/^m=/gm)?.length === 1 && /^m=video /m.test(signal.sdp)
      && signal.sdp.split(/\r?\n/).includes('a=' + direction)
  }

  async function receive(remote) {
    if (stopped) return
    if (remote?.type === 'stop' && remote.id === id) {
      finish('ended', host ? 'Your guest left live video.' : 'The host stopped sharing.', false)
      return
    }
    if (host && remote?.type === 'answer' && remote.id === id && !peer.remoteDescription) {
      if (!validVideo(remote, 'recvonly')) throw Error('Invalid guest description')
      connectingAt = Date.now()
      state('waiting', 'Connecting to your guest…')
      await peer.setRemoteDescription({type:'answer', sdp:remote.sdp})
    } else if (!host && remote?.type === 'offer' && remote.id !== id) {
      await describe('answer', remote)
    }
    if (stopped || connected || relayReady) return
    // Offer and answer are in place. Fall back to encrypted, low-bandwidth
    // frames over the same HTTPS origin when UDP connectivity is blocked.
    if (connectingAt !== null && Date.now()-connectingAt>=1800) backup()

    // The host alone starts a new negotiation to avoid competing offers.
    const now = Date.now()
    if(relay)return
    if (host) {
      if (reconnectAt !== null && now - reconnectAt > 30000) return finish('error', cannotConnect)
      if ((lostAt !== null && now - lostAt > 6500) ||
          (connectingAt !== null && now - connectingAt > 16000)) {
        if (retries++ >= 1) return finish('error', cannotConnect)
        reconnectAt = now
        state('waiting', 'Reconnecting live video…')
        await describe('offer')
      }
    } else if ((lostAt !== null && now - lostAt > 35000) ||
               (connectingAt !== null && now - connectingAt > 35000)) {
      finish('error', cannotConnect)
    }
  }

  async function tick() {
    try {
      await receive(await signals.readSignal(link))
      if (stopped) return
      // The encrypted channel expires after two minutes. Keep the current
      // description available for a late joiner or a reconnecting device.
      if (local && (sentAt === null || Date.now() - sentAt >= 55000)) {
        pendingWrite = signals.writeSignal(link, local)
        try { await pendingWrite } finally { pendingWrite = null }
        sentAt = Date.now()
      }
      failedReads = 0
    } catch (error) {
      if (stopped) return
      if (error.status === 404) return finish('ended', gone, false)
      if (error.status !== 503 || ++failedReads >= 3) return finish('error', cannotConnect)
      if (!connected&&!relayReady) state('waiting', 'Reconnecting live video…')
    }
    if (!stopped) timer = setTimeout(tick, connected||relayReady ? 5000 : 1250)
  }

  async function begin() {
    if (!globalThis.RTCPeerConnection || !['host', 'guest'].includes(role))
      return finish('error', 'Live video is unavailable in this browser.')
    globalThis.addEventListener?.('pagehide', stop)
    if (host) {
      state('starting', 'Starting your camera…')
      let stream
      try {
        stream = await navigator.mediaDevices.getUserMedia({audio:false, video:{
          facingMode:{ideal:'user'}, width:{ideal:640}, height:{ideal:480}, frameRate:{ideal:20, max:24}
        }})
      } catch (error) { return finish('error', cameraMessage(error)) }
      if (stopped) return release(stream)
      camera = stream
      const track = camera.getVideoTracks()[0]
      if (!track || track.readyState === 'ended') return finish('error', 'No live camera found.')
      track.onended = () => finish('error', 'Camera disconnected. Start live video again.')
      display(camera)
      await describe('offer')
    } else {
      state('waiting', 'Waiting for the host to go live…')
    }
    if (!stopped) await tick()
  }

  begin().catch(() => finish('error', cannotConnect))
  return {stop}
}
