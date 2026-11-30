import { app } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { imageSize } from 'image-size'

export type ImageStyle =
  | 'photorealistic'
  | 'anime'
  | '3d'
  | 'digital_art'
  | 'cinematic'
  | 'illustration'
  | 'sketch'

export type ImageAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4' | '21:9'

export type ImageEngineModel = 'flux' | 'flux-realism' | 'flux-anime' | 'flux-3d' | 'turbo'

export interface GenerateImageOptions {
  prompt: string
  style?: ImageStyle | string
  aspect_ratio?: ImageAspectRatio | string
  width?: number
  height?: number
  model?: ImageEngineModel | string
  seed?: number
  filename?: string
  workspaceRoot?: string
  signal?: AbortSignal
  geminiApiKey?: string
  openaiConfig?: { baseUrl: string; apiKey: string }
  pollinationsApiKey?: string
  cloudflareConfig?: { accountId: string; apiToken: string }
  onStatus?: (msg: string) => void
}

export interface GeneratedImageResult {
  ok: true
  prompt: string
  enrichedPrompt: string
  buffer: Buffer
  mimeType: string
  path: string
  filename: string
  width: number
  height: number
  model: string
  sizeBytes: number
}

const STYLE_ENHANCERS: Record<string, string> = {
  photorealistic: 'masterpiece, 8k uhd, photorealistic photography, sharp focus, cinematic lighting, natural textures, highly detailed',
  anime: 'masterpiece anime artwork, studio anime aesthetic, vibrant colors, clean crisp lines, highly detailed, key visual',
  '3d': 'hyperdetailed 3D digital render, Octane Render, Unreal Engine 5, raytraced reflections, volumetric lighting, 8k resolution',
  digital_art: 'detailed digital painting, concept art, trending on ArtStation, vivid colors, atmospheric perspective, masterpiece',
  cinematic: 'cinematic film still, 35mm photograph, dramatic composition, anamorphic bokeh, film grain, depth of field, high dynamic range',
  illustration: 'beautiful artistic illustration, intricate details, painterly textures, harmonious color palette, high resolution',
  sketch: 'detailed pencil sketch, fine graphite shading, hand-drawn hatching, architectural line art, concept draft',
}

const ASPECT_RATIO_DIMENSIONS: Record<string, { width: number; height: number }> = {
  '1:1': { width: 1024, height: 1024 },
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
  '4:3': { width: 1024, height: 768 },
  '3:4': { width: 768, height: 1024 },
  '21:9': { width: 1344, height: 576 },
}

function clampDimension(val: number, fallback: number): number {
  if (!Number.isFinite(val) || val <= 0) return fallback
  const clamped = Math.max(256, Math.min(2048, Math.round(val)))
  return Math.round(clamped / 16) * 16
}

function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/_+/g, '_').trim()
}

/**
 * Attempt to generate an image using Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell).
 * Cloudflare offers 10,000 free Neurons/day.
 */
async function tryCloudflareWorkersAI(
  prompt: string,
  accountId: string,
  apiToken: string,
  signal?: AbortSignal,
  onStatus?: (msg: string) => void,
): Promise<{ buffer: Buffer; mimeType: string; modelName: string } | null> {
  const models = [
    '@cf/black-forest-labs/flux-1-schnell',
    '@cf/bytedance/stable-diffusion-xl-lightning',
    '@cf/stabilityai/stable-diffusion-xl-base-1.0',
  ]

  const cleanAcc = accountId.trim()
  const cleanToken = apiToken.trim()
  if (!cleanAcc || !cleanToken) return null

  for (const model of models) {
    if (signal?.aborted) return null
    try {
      const short = model.split('/').pop() || model
      onStatus?.(`Generating with Cloudflare Workers AI (${short})…`)
      const url = `https://api.cloudflare.com/client/v4/accounts/${cleanAcc}/ai/run/${model}`

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          prompt,
          num_steps: model.includes('schnell') ? 4 : model.includes('lightning') ? 8 : 20,
        }),
        signal,
      })

      if (!res.ok) continue

      const ct = (res.headers.get('content-type') || '').toLowerCase()
      if (ct.includes('application/json')) {
        const json = (await res.json()) as Record<string, unknown>
        const result = json.result as Record<string, unknown> | undefined
        const b64 = ((result?.image as string) || (json.image as string)) as string | undefined
        if (typeof b64 === 'string' && b64.length > 500) {
          return {
            buffer: Buffer.from(b64, 'base64'),
            mimeType: 'image/jpeg',
            modelName: `Cloudflare ${short}`,
          }
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length > 1000) {
          return {
            buffer: buf,
            mimeType: ct.includes('png') ? 'image/png' : 'image/jpeg',
            modelName: `Cloudflare ${short}`,
          }
        }
      }
    } catch {
      // Continue to next Cloudflare model
    }
  }
  return null
}

/**
 * Attempt to generate an image using Google Gemini Imagen 3 (if Gemini API key is configured).
 */
async function tryGeminiImagen(
  prompt: string,
  apiKey: string,
  aspectRatio: string,
  signal?: AbortSignal,
): Promise<{ buffer: Buffer; mimeType: string; modelName: string } | null> {
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict?key=${apiKey}`
    const arMap: Record<string, string> = {
      '1:1': '1:1',
      '16:9': '16:9',
      '9:16': '9:16',
      '4:3': '4:3',
      '3:4': '3:4',
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instances: [{ prompt }],
        parameters: {
          sampleCount: 1,
          aspectRatio: arMap[aspectRatio] || '1:1',
          personGeneration: 'ALLOW_ADULT',
        },
      }),
      signal,
    })

    if (!res.ok) return null
    const data = await res.json() as Record<string, unknown>
    const predictions = data?.predictions as Array<Record<string, unknown>> | undefined
    const b64 = predictions?.[0]?.bytesBase64Encoded
    if (typeof b64 === 'string' && b64.length > 500) {
      return {
        buffer: Buffer.from(b64, 'base64'),
        mimeType: 'image/jpeg',
        modelName: 'imagen-3.0-generate-002',
      }
    }
  } catch {
    // Provider unavailable or returned error, fail over to next engine
  }
  return null
}

/**
 * Attempt to generate an image using OpenAI / OpenAI-compatible endpoint (DALL-E 3 or DALL-E 2).
 */
async function tryOpenAICompatible(
  prompt: string,
  baseUrl: string,
  apiKey: string,
  aspectRatio: string,
  signal?: AbortSignal,
): Promise<{ buffer: Buffer; mimeType: string; modelName: string } | null> {
  const models = ['dall-e-3', 'dall-e-2']
  for (const model of models) {
    if (signal?.aborted) return null
    try {
      const cleanBase = baseUrl.replace(/\/+$/, '')
      const url = `${cleanBase}/images/generations`
      const size = model === 'dall-e-3'
        ? (aspectRatio === '16:9' ? '1792x1024' : aspectRatio === '9:16' ? '1024x1792' : '1024x1024')
        : '1024x1024'

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          prompt,
          model,
          n: 1,
          size,
          response_format: 'b64_json',
        }),
        signal,
      })

      if (res.ok) {
        const data = await res.json() as Record<string, unknown>
        const dataArr = data?.data as Array<Record<string, unknown>> | undefined
        const b64 = dataArr?.[0]?.b64_json
        if (typeof b64 === 'string' && b64.length > 500) {
          return {
            buffer: Buffer.from(b64, 'base64'),
            mimeType: 'image/png',
            modelName: model,
          }
        }
        const imgUrl = dataArr?.[0]?.url
        if (typeof imgUrl === 'string') {
          const imgRes = await fetch(imgUrl, { signal })
          if (imgRes.ok) {
            return {
              buffer: Buffer.from(await imgRes.arrayBuffer()),
              mimeType: 'image/png',
              modelName: model,
            }
          }
        }
      }
    } catch {
      // Continue to next model
    }
  }
  return null
}

/**
 * Generate an image via Pollinations with smart 402/503 cooldown live auto-wait and multi-attempt retries.
 */
async function tryPollinations(
  prompt: string,
  model: string,
  width: number,
  height: number,
  seed: number,
  apiKey?: string,
  signal?: AbortSignal,
  onStatus?: (msg: string) => void,
): Promise<{ buffer: Buffer; mimeType: string; modelName: string } | null> {
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    Referer: 'https://pollinations.ai/',
    Origin: 'https://pollinations.ai',
    Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
  }
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`
  }

  const keyParam = apiKey ? `&key=${encodeURIComponent(apiKey)}` : ''
  const baseUrl = apiKey ? 'https://gen.pollinations.ai/image' : 'https://image.pollinations.ai/prompt'
  const url = `${baseUrl}/${encodeURIComponent(prompt)}?width=${width}&height=${height}&model=${model}&nologo=true&seed=${seed}${keyParam}`

  const maxAttempts = apiKey ? 2 : 4
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal?.aborted) return null
    try {
      const res = await fetch(url, { headers, signal })
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length > 1000) {
          return { buffer: buf, mimeType: 'image/jpeg', modelName: model }
        }
      }

      if (res.status === 402 || res.status === 503) {
        if (attempt >= maxAttempts - 1) return null
        let waitSec = 12
        try {
          const errText = await res.text()
          const match = /Retry after (\d+)s/i.exec(errText)
          if (match) {
            waitSec = parseInt(match[1], 10) + 2
          }
        } catch {
          // ignore
        }
        waitSec = Math.max(3, Math.min(waitSec, 50))

        for (let s = waitSec; s > 0; s--) {
          if (signal?.aborted) return null
          onStatus?.(`Free rate limit cooldown active: retrying in ${s}s…`)
          await new Promise((resolve) => setTimeout(resolve, 1000))
        }
        continue
      }
    } catch {
      if (signal?.aborted) return null
      if (attempt < maxAttempts - 1) {
        onStatus?.('Connection interrupted, retrying in 2s…')
        await new Promise((resolve) => setTimeout(resolve, 2000))
        continue
      }
    }
  }
  return null
}

export async function generateImage(options: GenerateImageOptions): Promise<GeneratedImageResult> {
  const rawPrompt = options.prompt.trim()
  if (!rawPrompt) {
    throw new Error('A descriptive text prompt is required to generate an image.')
  }

  // 1. Resolve dimensions
  let targetWidth = 1024
  let targetHeight = 1024
  const aspectKey = options.aspect_ratio || '1:1'

  if (ASPECT_RATIO_DIMENSIONS[aspectKey]) {
    const dim = ASPECT_RATIO_DIMENSIONS[aspectKey]
    targetWidth = dim.width
    targetHeight = dim.height
  }

  if (options.width && options.width > 0) {
    targetWidth = clampDimension(options.width, targetWidth)
  }
  if (options.height && options.height > 0) {
    targetHeight = clampDimension(options.height, targetHeight)
  }

  // 2. Resolve model and prompt enrichment
  const style = options.style?.toLowerCase()
  let enrichedPrompt = rawPrompt
  if (style && STYLE_ENHANCERS[style]) {
    enrichedPrompt = `${rawPrompt}, ${STYLE_ENHANCERS[style]}`
  }

  let selectedModel = options.model?.toLowerCase()
  if (!selectedModel) {
    if (style === 'anime') selectedModel = 'flux-anime'
    else if (style === '3d') selectedModel = 'flux-3d'
    else if (style === 'photorealistic') selectedModel = 'flux-realism'
    else selectedModel = 'flux'
  }

  const seed = typeof options.seed === 'number' && Number.isFinite(options.seed)
    ? Math.abs(Math.floor(options.seed))
    : Math.floor(Math.random() * 10000000)

  let imageBuffer: Buffer | null = null
  let mimeType = 'image/jpeg'
  let usedModel = selectedModel

  // ==========================================
  // Engine Attempt 1: Cloudflare Workers AI (FLUX.1 Schnell - 10k free Neurons/day)
  // ==========================================
  if (options.cloudflareConfig?.accountId && options.cloudflareConfig?.apiToken) {
    const cfRes = await tryCloudflareWorkersAI(
      enrichedPrompt,
      options.cloudflareConfig.accountId,
      options.cloudflareConfig.apiToken,
      options.signal,
      options.onStatus,
    )
    if (cfRes) {
      imageBuffer = cfRes.buffer
      mimeType = cfRes.mimeType
      usedModel = cfRes.modelName
    }
  }

  // ==========================================
  // Engine Attempt 2: Gemini Imagen 3 (if key configured)
  // ==========================================
  if (!imageBuffer && options.geminiApiKey) {
    options.onStatus?.('Generating with Google Imagen 3…')
    const geminiRes = await tryGeminiImagen(enrichedPrompt, options.geminiApiKey, aspectKey, options.signal)
    if (geminiRes) {
      imageBuffer = geminiRes.buffer
      mimeType = geminiRes.mimeType
      usedModel = geminiRes.modelName
    }
  }

  // ==========================================
  // Engine Attempt 2: OpenAI / DALL-E 3 (if key configured)
  // ==========================================
  if (!imageBuffer && options.openaiConfig?.apiKey) {
    options.onStatus?.('Generating with DALL-E 3…')
    const openaiRes = await tryOpenAICompatible(
      enrichedPrompt,
      options.openaiConfig.baseUrl,
      options.openaiConfig.apiKey,
      aspectKey,
      options.signal,
    )
    if (openaiRes) {
      imageBuffer = openaiRes.buffer
      mimeType = openaiRes.mimeType
      usedModel = openaiRes.modelName
    }
  }

  // ==========================================
  // Engine Attempt 3: Pollinations AI (with Key or Free Auto-Wait)
  // ==========================================
  if (!imageBuffer) {
    const candidateModels = [selectedModel]
    if (selectedModel !== 'turbo') candidateModels.push('turbo')
    if (selectedModel !== 'flux') candidateModels.push('flux')

    for (const modelToTry of candidateModels) {
      if (options.signal?.aborted) break
      options.onStatus?.(`Rendering image via ${modelToTry}…`)
      const polliRes = await tryPollinations(
        enrichedPrompt,
        modelToTry,
        targetWidth,
        targetHeight,
        seed,
        options.pollinationsApiKey,
        options.signal,
        options.onStatus,
      )
      if (polliRes) {
        imageBuffer = polliRes.buffer
        mimeType = polliRes.mimeType
        usedModel = polliRes.modelName
        break
      }
    }
  }

  if (!imageBuffer) {
    throw new Error(
      'Image generation rate limit reached (1 image every 45s per IP on the free tier). To get instant unlimited generations without waiting, add a free Pollinations API key from https://enter.pollinations.ai under Settings > Providers > Pollinations AI, or connect a Gemini / OpenAI API key.',
    )
  }

  // Verify dimensions
  let actualWidth = targetWidth
  let actualHeight = targetHeight
  try {
    const info = imageSize(imageBuffer)
    if (info.width && info.height) {
      actualWidth = info.width
      actualHeight = info.height
    }
    if (info.type === 'png') mimeType = 'image/png'
    else if (info.type === 'webp') mimeType = 'image/webp'
  } catch {
    // Keep fallback dimensions and mimeType
  }

  // Save to local disk
  let targetDir: string
  if (options.workspaceRoot) {
    targetDir = join(options.workspaceRoot, 'generated_images')
  } else {
    let basePictures: string
    try {
      basePictures = app ? app.getPath('pictures') : join(homedir(), 'Pictures')
    } catch {
      basePictures = join(homedir(), 'Pictures')
    }
    targetDir = join(basePictures, 'Lumas')
  }

  mkdirSync(targetDir, { recursive: true })

  let fileName: string
  const ext = mimeType === 'image/png' ? '.png' : '.jpg'

  if (options.filename?.trim()) {
    const clean = sanitizeFilename(basename(options.filename.trim()))
    fileName = clean.endsWith('.png') || clean.endsWith('.jpg') || clean.endsWith('.jpeg')
      ? clean
      : `${clean}${ext}`
  } else {
    const slug = rawPrompt
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .slice(0, 28)
      .replace(/^_+|_+$/g, '')
    fileName = slug ? `lumas_${slug}_${Date.now()}${ext}` : `lumas_image_${Date.now()}${ext}`
  }

  const savedPath = resolve(targetDir, fileName)
  writeFileSync(savedPath, imageBuffer)

  return {
    ok: true,
    prompt: rawPrompt,
    enrichedPrompt,
    buffer: imageBuffer,
    mimeType,
    path: savedPath,
    filename: fileName,
    width: actualWidth,
    height: actualHeight,
    model: usedModel,
    sizeBytes: imageBuffer.length,
  }
}
