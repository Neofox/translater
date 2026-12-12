// Web Audio player for the /speech PCM stream.
//
// Hand-written: /speech answers audio/L16 but sends LITTLE-endian PCM16
// (RFC 2586 L16 is big-endian), so no generic L16 decoder applies; the rest
// is scheduling buffers on the browser's audio clock.

/** About 175 s at 24 kHz mono; scheduling and the replay cache share it. */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024

// Waveform-similarity overlap-add for 0.8× practice. Copy at the original
// sample rate to preserve pitch. Advance 24 ms of input per 30 ms of
// output, aligning each join to a nearby matching waveform before fading
// across 10 ms. Anchor both ends so a final consonant isn't cropped.
function stretch(input, output, rate) {
  const step = Math.round(rate * 0.03)
  const fade = Math.round(rate * 0.01)
  const radius = Math.round(rate * 0.006)
  const stride = Math.max(1, Math.floor(rate / 6000))
  output.set(input.subarray(0, step + fade))
  for (let at = step; at + fade < output.length; at += step) {
    const count = Math.min(step + fade, output.length - at)
    const last = input.length - count
    let start = last
    if (at + count < output.length) {
      const desired = Math.round(at * 0.8)
      let best = Infinity
      // Score only a subset of samples, then blend at full resolution.
      for (let p = desired - radius; p <= Math.min(last, desired + radius); p++) {
        let error = 0
        for (let i = 0; i < fade && error < best; i += stride) {
          const delta = output[at + i] - input[p + i]
          error += delta * delta
        }
        if (error < best) {
          best = error
          start = p
        }
      }
    }
    for (let i = 0; i < fade; i++)
      output[at + i] += (input[start + i] - output[at + i]) * (i / fade)
    output.set(input.subarray(start + fade, start + count), at + fade)
  }
}

/** Signed 16-bit little-endian mono PCM, scheduled on the audio clock. */
export class PcmPlayer {
  constructor(context, { slow = false } = {}) {
    this.context = context
    this.frames = slow ? [] : null
    this.sources = new Set()
    this.pendingByte = undefined
    this.sampleRate = undefined
    this.bytes = 0
    this.samples = 0
    this.nextTime = 0
    this.ended = false
    this.stopped = false
    this.finished = new Promise((resolve) => {
      this.resolveFinished = resolve
    })
  }

  /** Call directly in the gesture, before awaiting network work. */
  resume() {
    return this.context.resume()
  }

  /** Schedule `audio`; true when it produced audible samples. */
  append(audio, sampleRate) {
    if (this.stopped || this.ended) throw new Error('Playback ended')
    if (
      !Number.isInteger(sampleRate) ||
      sampleRate < 8000 ||
      sampleRate > 96000 ||
      (this.sampleRate !== undefined && this.sampleRate !== sampleRate)
    )
      throw new Error('Unsupported PCM sample rate')
    this.sampleRate = sampleRate
    this.bytes += audio.byteLength
    if (this.bytes > MAX_AUDIO_BYTES) throw new Error('Audio exceeds playback limit')
    const hasPending = this.pendingByte !== undefined
    const count = Math.floor((audio.length + (hasPending ? 1 : 0)) / 2)
    if (!count) {
      if (audio.length) this.pendingByte = audio[0]
      return false
    }
    const buffer = this.frames ? null : this.context.createBuffer(1, count, sampleRate)
    const output = buffer ? buffer.getChannelData(0) : new Float32Array(count)
    let offset = 0
    for (let index = 0; index < count; index++) {
      const low = index === 0 && hasPending ? this.pendingByte : audio[offset++]
      const high = audio[offset++]
      const unsigned = low | (high << 8)
      output[index] = (unsigned >= 32768 ? unsigned - 65536 : unsigned) / 32768
    }
    this.pendingByte = offset < audio.length ? audio[offset] : undefined
    this.samples += count
    if (this.frames) {
      this.frames.push(output)
      return false
    }
    this.schedule(buffer)
    return true
  }

  schedule(buffer) {
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.context.destination)
    this.sources.add(source)
    source.onended = () => {
      source.disconnect()
      this.sources.delete(source)
      this.maybeFinish()
    }
    const startTime = Math.max(this.context.currentTime + 0.02, this.nextTime)
    this.nextTime = startTime + buffer.duration
    source.start(startTime)
  }

  /** No more input: resolves once the last scheduled source has ended. */
  endInput() {
    if (this.stopped || this.ended) return this.finished
    if (this.pendingByte !== undefined || !this.samples) throw new Error('Incomplete PCM audio')
    // Stretch only a complete utterance, independent of network boundaries.
    if (this.frames) {
      const input = new Float32Array(this.samples)
      let offset = 0
      for (const frame of this.frames) {
        input.set(frame, offset)
        offset += frame.length
      }
      this.frames = null
      const short = input.length < this.sampleRate * 0.04
      const buffer = this.context.createBuffer(1, short ? this.samples : Math.round(this.samples / 0.8), this.sampleRate)
      if (short) buffer.getChannelData(0).set(input)
      else stretch(input, buffer.getChannelData(0), this.sampleRate)
      this.schedule(buffer)
    }
    this.ended = true
    this.maybeFinish()
    return this.finished
  }

  stop() {
    if (this.stopped) return
    this.stopped = true
    this.frames = null
    for (const source of this.sources) {
      source.onended = null
      try {
        source.stop()
      } catch {
        /* Already stopped by the browser. */
      }
      source.disconnect()
    }
    this.sources.clear()
    void this.context.close().catch(() => {})
    this.resolveFinished()
  }

  maybeFinish() {
    if (this.ended && this.sources.size === 0) this.resolveFinished()
  }
}
