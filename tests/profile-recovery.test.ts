import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chooseProfileDirectory, PROFILE_NAMES, requestedProfile } from '../src/main/util/profile'

describe('application profile discovery', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'strainforge-profile-test-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  function profile(name: string, data?: string): string {
    const directory = join(root, name)
    mkdirSync(join(directory, 'data'), { recursive: true })
    if (data !== undefined) writeFileSync(join(directory, 'data', 'fixture.json'), data)
    return directory
  }

  it('does not create anything for a fresh installation or cache-only folder', () => {
    const fresh = join(root, 'strainforge-ai')
    mkdirSync(join(root, 'Strain Co-Scientist', 'Cache'), { recursive: true })
    expect(chooseProfileDirectory(root, fresh)).toBe(fresh)
    expect(readdirSync(root)).toEqual(['Strain Co-Scientist'])
    expect(readdirSync(join(root, 'Strain Co-Scientist'))).toEqual(['Cache'])
  })

  it.each(PROFILE_NAMES)('keeps the unique existing %s profile intact across launches', (name) => {
    const existing = profile(name, 'fixture')
    for (const launchedAs of PROFILE_NAMES) {
      expect(chooseProfileDirectory(root, join(root, launchedAs))).toBe(existing)
    }
    expect(readdirSync(root)).toEqual([name])
    expect(readFileSync(join(existing, 'data', 'fixture.json'), 'utf8')).toBe('fixture')
  })

  it('blocks even partially created conflicting profiles; explicit selection never merges', () => {
    const old = profile('strain-co-scientist', 'old')
    const partial = profile('StrainForge AI')
    expect(() => chooseProfileDirectory(root, partial)).toThrow('More than one application data profile exists')
    expect(() => chooseProfileDirectory(root, old)).toThrow('More than one application data profile exists')
    expect(chooseProfileDirectory(root, partial, old)).toBe(old)
    expect(chooseProfileDirectory(root, partial, partial)).toBe(partial)
    expect(() => chooseProfileDirectory(root, partial, join(root, 'Strain Co-Scientist'))).toThrow('not an existing')
    expect(() => chooseProfileDirectory(root, partial, join(root, 'unrecognized'))).toThrow('not an existing')
    expect(readFileSync(join(old, 'data', 'fixture.json'), 'utf8')).toBe('old')
    expect(readdirSync(join(partial, 'data'))).toEqual([])
  })

  it('does not open or redirect a custom isolated user-data directory', () => {
    profile('Strain Co-Scientist', 'old')
    profile('StrainForge AI', 'new')
    const custom = join(root, 'isolated')
    expect(chooseProfileDirectory(root, custom)).toBe(custom)
    expect(() => chooseProfileDirectory(root, custom, join(root, 'Strain Co-Scientist'))).toThrow('cannot be combined')
  })

  it('fails closed if a known directory or data root is a file', () => {
    writeFileSync(join(root, 'strain-co-scientist'), 'not a directory')
    expect(() => chooseProfileDirectory(root, join(root, 'strainforge-ai'))).toThrow('Cannot inspect profile directory')
    rmSync(join(root, 'strain-co-scientist'))
    mkdirSync(join(root, 'strain-co-scientist'))
    writeFileSync(join(root, 'strain-co-scientist', 'data'), 'not a directory')
    expect(() => chooseProfileDirectory(root, join(root, 'strainforge-ai'))).toThrow('Cannot inspect profile directory')
  })

  it('refuses to follow a linked profile or linked data directory', () => {
    const target = profile('other', 'do not follow')
    const path = join(root, 'strain-co-scientist')
    symlinkSync(target, path, 'junction')
    expect(() => chooseProfileDirectory(root, join(root, 'strainforge-ai'))).toThrow('Cannot inspect profile directory')
    rmSync(path)
    mkdirSync(path)
    symlinkSync(join(target, 'data'), join(path, 'data'), 'junction')
    expect(() => chooseProfileDirectory(root, join(root, 'strainforge-ai'))).toThrow('Cannot inspect profile directory')
    expect(readFileSync(join(target, 'data', 'fixture.json'), 'utf8')).toBe('do not follow')
  })

  it('only accepts a single absolute explicit selection', () => {
    const absolute = join(root, 'Strain Co-Scientist')
    expect(requestedProfile(['electron', 'app'])).toBeUndefined()
    expect(requestedProfile(['electron', 'app', '--strainforge-profile=' + absolute])).toBe(absolute)
    expect(() => requestedProfile(['--strainforge-profile'])).toThrow('exactly one')
    expect(() => requestedProfile(['--strainforge-profile=relative'])).toThrow('absolute')
    expect(() => requestedProfile(['--strainforge-profile=' + absolute, '--strainforge-profile=' + absolute])).toThrow('exactly one')
  })
})
