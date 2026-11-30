const { accessSync } = require('node:fs')
const { join } = require('node:path')

module.exports = function checkVoiceRuntime({ appOutDir, electronPlatformName }) {
  if (electronPlatformName !== 'win32') return
  const voice = join(appOutDir, 'resources', 'voice')
  // Ensure voice runtime binaries and VC++ dependencies are present
  for (const file of ['whisper-cli.exe', 'voice-audio.exe', 'whisper.dll', 'ggml-small-q5_1.bin', 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'vcomp140.dll']) {
    accessSync(join(voice, file))
  }
}
