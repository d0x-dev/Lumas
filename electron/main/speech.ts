import { app } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { VoiceAudio } from '../../src/shared/contracts'

const resourceDir = () => {
  const c1 = join(process.resourcesPath || '', 'voice')
  if (existsSync(c1)) return c1
  const c2 = join(process.cwd(), 'build', 'voice')
  if (existsSync(c2)) return c2
  const c3 = join(app?.getAppPath() || '', '..', 'voice')
  if (existsSync(c3)) return c3
  return c1
}

async function runAudioTool(binary: string, args: string[], input: Buffer | string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(join(resourceDir(), binary), args, {
      cwd: resourceDir(), windowsHide: true, signal, timeout: 90_000, maxBuffer: 24 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout.trim())
      if (signal.aborted) return reject(new Error('Voice stopped.'))
      if (typeof err.code === 'number' && (err.code >>> 0) === 0xc0000135) {
        return reject(new Error('A Windows voice component is missing. Reinstall Lumas to restore it.'))
      }
      reject(new Error(stderr.trim().slice(-450) || `The voice processor stopped (code ${err.code ?? err.signal ?? 'unknown'}).`))
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

class SpeechService {
  private call = new AbortController()
  private response = new AbortController()

  interrupt() {
    this.response.abort()
    this.response = new AbortController()
  }
  stop() {
    this.interrupt()
    this.call.abort()
    this.call = new AbortController()
  }
  async transcribe(pcm: Uint8Array, language: string) {
    const header = Buffer.alloc(44)
    header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8)
    header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22)
    header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28)
    header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40)
    return runAudioTool('whisper-cli.exe', ['-m', 'ggml-small-q5_1.bin', '-nt', '-np', '-of', 'transcript', '-l', language, '-f', '-'],
      Buffer.concat([header, pcm]), this.call.signal)
  }
  async synthesize(text: string): Promise<VoiceAudio> {
    return JSON.parse(await runAudioTool('voice-audio.exe', [], text, this.response.signal)) as VoiceAudio
  }

}
export const speechService = new SpeechService()
