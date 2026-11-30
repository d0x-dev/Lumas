// The call creates a 16 kHz context. Keep a short pre-roll so that detecting
// speech never clips the first consonant of an utterance.
class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.reset()
    this.floor = 0.002
  }
  reset() {
    this.frames = []
    this.active = false
    this.onset = 0
    this.quiet = 0
  }
  process(inputs) {
    const samples = inputs[0]?.[0]
    if (!samples?.length) return true
    const duration = samples.length / sampleRate
    let sum = 0
    for (const sample of samples) sum += sample * sample
    const level = Math.sqrt(sum / samples.length)
    const voiced = level > Math.max(0.007, this.floor * 3)
    if (!voiced && !this.active) this.floor = 0.98 * this.floor + 0.02 * level
    this.frames.push(samples.slice())
    if (!this.active) {
      if (this.frames.length * duration > 0.35) this.frames.shift()
      this.onset = voiced ? this.onset + duration : 0
      if (this.onset < 0.095) return true
      this.active = true
      this.port.postMessage('start')
    }
    this.quiet = voiced ? 0 : this.quiet + duration
    if (this.quiet >= 0.7 || this.frames.length * duration >= 30) {
      const pcm = new Int16Array(this.frames.length * samples.length)
      let i = 0
      for (const frame of this.frames) {
        for (const value of frame) pcm[i++] = Math.round(Math.max(-1, Math.min(1, value)) * 32767)
      }
      this.port.postMessage(pcm.buffer, [pcm.buffer])
      this.reset()
    }
    return true
  }
}
registerProcessor('voice-capture', VoiceCapture)
