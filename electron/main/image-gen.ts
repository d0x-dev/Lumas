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
  // Clamp between 256 and 2048 and round to multiple of 16
  const clamped = Math.max(256, Math.min(2048, Math.round(val)))
  return Math.round(clamped / 16) * 16
}

function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/_+/g, '_').trim()
}

export async function generateImage(options: GenerateImageOptions): Promise<GeneratedImageResult> {
  const rawPrompt = options.prompt.trim()
  if (!rawPrompt) {
    throw new Error('A descriptive text prompt is required to generate an image.')
  }

  // 1. Resolve dimensions
  let targetWidth = 1024
  let targetHeight = 1024

  if (options.aspect_ratio && ASPECT_RATIO_DIMENSIONS[options.aspect_ratio]) {
    const dim = ASPECT_RATIO_DIMENSIONS[options.aspect_ratio]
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

  // 3. Fallback candidate models if primary fails
  const candidateModels: string[] = [selectedModel]
  if (selectedModel !== 'flux') candidateModels.push('flux')
  if (selectedModel !== 'turbo') candidateModels.push('turbo')

  const seed = typeof options.seed === 'number' && Number.isFinite(options.seed)
    ? Math.abs(Math.floor(options.seed))
    : Math.floor(Math.random() * 10000000)

  let lastError: Error | null = null
  let imageBuffer: Buffer | null = null
  let usedModel = selectedModel

  for (const modelToTry of candidateModels) {
    try {
      const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(enrichedPrompt)}?width=${targetWidth}&height=${targetHeight}&model=${modelToTry}&nologo=true&seed=${seed}`
      
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 45000)

      if (options.signal) {
        options.signal.addEventListener('abort', () => controller.abort(), { once: true })
      }

      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Lumas-Desktop/1.6.9 (Windows NT 10.0; Win64; x64)',
          Accept: 'image/jpeg,image/png,image/*;q=0.9',
        },
        signal: controller.signal,
      }).finally(() => {
        clearTimeout(timeoutId)
      })

      if (!res.ok) {
        throw new Error(`Image service returned HTTP ${res.status}: ${res.statusText}`)
      }

      const rawBytes = await res.arrayBuffer()
      const buf = Buffer.from(rawBytes)
      if (buf.length < 1000) {
        throw new Error('Image response too small or corrupted')
      }

      imageBuffer = buf
      usedModel = modelToTry
      break
    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error(String(err))
      if (options.signal?.aborted) {
        throw new Error('Image generation was cancelled.')
      }
      // Try next fallback model
    }
  }

  if (!imageBuffer) {
    throw new Error(
      `Failed to generate image after trying models (${candidateModels.join(', ')}): ${lastError?.message || 'Network timeout or service unavailable'}`,
    )
  }

  // 4. Verify image dimensions & format
  let actualWidth = targetWidth
  let actualHeight = targetHeight
  let mimeType = 'image/jpeg'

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

  // 5. Save to local disk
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
