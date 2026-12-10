import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { downloadGemModel } from '../src/main/simulation/GemModelDownload'
import { GEM_MODELS } from '../src/shared/gemModels'
import { ipcArguments } from '../src/shared/validation'

const modelContents = vi.hoisted(() => '<sbml><model id="test"/></sbml>')
let dataDirectory: string

vi.mock('../src/shared/gemModels', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/gemModels')>()
  const { createHash } = await import('node:crypto')
  return {
    ...actual,
    GEM_MODELS: {
      ...actual.GEM_MODELS,
      ecoli: {
        ...actual.GEM_MODELS.ecoli,
        sizeBytes: Buffer.byteLength(modelContents),
        sha256: createHash('sha256').update(modelContents).digest('hex')
      }
    }
  }
})

beforeEach(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'gem-model-test-'))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(dataDirectory, { recursive: true, force: true })
})

describe('reference GEM downloads', () => {
  it('accepts only catalog host IDs at the IPC boundary', () => {
    for (const host of Object.keys(GEM_MODELS)) {
      expect(ipcArguments.downloadSimulationModel.parse([host])).toEqual([host])
    }
    for (const value of ['custom', 'agnostic', 'https://example.com/model.xml', '../model.xml']) {
      expect(ipcArguments.downloadSimulationModel.safeParse([value]).success).toBe(false)
    }
    expect(ipcArguments.downloadSimulationModel.safeParse(['ecoli', '/tmp/model.xml']).success).toBe(false)
  })

  it('stores a verified file, reuses the local copy, and repairs a corrupt copy', async () => {
    const fetchModel = vi.fn(async () => new Response(modelContents))
    vi.stubGlobal('fetch', fetchModel)
    const path = await downloadGemModel(dataDirectory, 'ecoli')
    expect(basename(path)).toBe('iML1515.xml')
    expect(await readFile(path, 'utf8')).toBe(modelContents)
    expect(fetchModel).toHaveBeenCalledWith(GEM_MODELS.ecoli.downloadUrl, expect.objectContaining({ redirect: 'error' }))

    await expect(downloadGemModel(dataDirectory, 'ecoli')).resolves.toBe(path)
    expect(fetchModel).toHaveBeenCalledTimes(1)

    await writeFile(path, 'x'.repeat(modelContents.length))
    await expect(downloadGemModel(dataDirectory, 'ecoli')).resolves.toBe(path)
    expect(fetchModel).toHaveBeenCalledTimes(2)
    expect(await readFile(path, 'utf8')).toBe(modelContents)
    expect(await readdir(dirname(path))).toEqual(['iML1515.xml'])
  })

  it.each([
    [503, '', 'HTTP 503'],
    [200, 'partial', 'incomplete'],
    [200, `${modelContents}extra`, 'exceeds its expected size'],
    [200, modelContents.replace('test', 'fake'), 'checksum']
  ])('rejects an invalid download (HTTP %s, %s) and allows retry', async (status, body, error) => {
    const fetchModel = vi.fn()
      .mockResolvedValueOnce(new Response(body, { status }))
      .mockResolvedValueOnce(new Response(modelContents))
    vi.stubGlobal('fetch', fetchModel)

    await expect(downloadGemModel(dataDirectory, 'ecoli')).rejects.toThrow(error)
    expect(await readdir(dataDirectory)).toEqual([])
    const path = await downloadGemModel(dataDirectory, 'ecoli')
    expect(await readFile(path, 'utf8')).toBe(modelContents)
  })
})
