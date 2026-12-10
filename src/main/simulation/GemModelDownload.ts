import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GEM_MODELS, type DownloadableGemHost } from '@shared/gemModels'

const DOWNLOAD_TIMEOUT_MS = 90_000

function sha256(contents: Buffer): string {
  return createHash('sha256').update(contents).digest('hex')
}

async function readModelResponse(response: Response, expectedBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('The server returned an empty model response.')
  const contents = Buffer.alloc(expectedBytes)
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (received + value.length > contents.length) {
      await reader.cancel()
      throw new Error('The downloaded model exceeds its expected size.')
    }
    contents.set(value, received)
    received += value.length
  }
  if (received !== expectedBytes) throw new Error('The downloaded model is incomplete.')
  return contents
}

export async function downloadGemModel(dataDirectory: string, host: DownloadableGemHost): Promise<string> {
  const model = GEM_MODELS[host]
  // Keep paths to previously selected versions valid when a catalog entry is updated.
  const directory = join(dataDirectory, 'gem-models', model.sha256.slice(0, 12))
  const path = join(directory, model.filename)
  try {
    const cached = await stat(path)
    if (cached.isFile() && cached.size === model.sizeBytes && sha256(await readFile(path)) === model.sha256) {
      return path
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }

  const response = await fetch(model.downloadUrl, {
    redirect: 'error',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`The model server returned HTTP ${response.status}.`)
  }
  const contents = await readModelResponse(response, model.sizeBytes)
  if (sha256(contents) !== model.sha256) throw new Error('The downloaded model failed its checksum verification.')

  await mkdir(directory, { recursive: true })
  const temporary = await mkdtemp(join(directory, '.download-'))
  try {
    const temporaryPath = join(temporary, model.filename)
    await writeFile(temporaryPath, contents)
    await rename(temporaryPath, path)
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
  return path
}
