import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { solveLP } from '../src/main/simulation/LpSolver'
import {
  clearSidecarPythonCache,
  discoverCandidatePythonCommands,
  getManagedSidecarVenvDir,
  getVenvPythonPath,
  resolveSidecarScriptPath,
  testGemSidecar
} from '../src/main/simulation/GemSidecar'
import { verifyDesignStoichiometry, verifyDesignWithFallback } from '../src/main/simulation/MetabolicVerifier'
import { lookupMetabolicReference, searchMetabolicDatabase } from '../src/main/reference/metabolicReference'
import { ReflectionAgent } from '../src/main/engine/agents/ReflectionAgent'
import type { EngineContext } from '../src/main/engine/context'
import { experimentBrief } from '../src/shared/workbench'
import { campaign, design, snapshot } from './fixtures'

afterEach(() => vi.unstubAllGlobals())

describe('P2.1 pure-TS LP solver, metabolic verifier, and dynamic KEGG/Rhea lookup', () => {
  it('solves bounded linear programs accurately and detects infeasibility', () => {
    // Maximize 3x + 2y subject to x + y <= 4, x <= 2, y <= 3, x,y >= 0 -> optimum at (2, 2) = 10
    const opt = solveLP({
      c: [3, 2],
      A: [[1, 1]],
      b: [4],
      sense: ['<='],
      lb: [0, 0],
      ub: [2, 3]
    })
    expect(opt.status).toBe('optimal')
    expect(opt.objective).toBeCloseTo(10, 5)
    expect(opt.x[0]).toBeCloseTo(2, 5)
    expect(opt.x[1]).toBeCloseTo(2, 5)

    // Infeasible bounds: x >= 5 and x <= 2
    const inf = solveLP({
      c: [1],
      A: [[1]],
      b: [5],
      sense: ['>='],
      lb: [0],
      ub: [2]
    })
    expect(inf.status).toBe('infeasible')
  })

  it('flags essential and synthetic-lethal knockouts as infeasible while allowing non-essential edits', () => {
    const c = campaign()
    c.host = { preset: 'ecoli' }
    c.productTarget = 'mevalonate'

    const viable = {
      ...design('viable'),
      interventions: [{ type: 'knockout' as const, targets: ['ldhA', 'ackA'], details: 'Remove fermentation byproducts' }]
    }
    const simViable = verifyDesignStoichiometry(c, viable)
    expect(simViable.backend).toBe('core-ts')
    expect(simViable.verdict).toBe('feasible')
    expect(simViable.growthRatio).toBeGreaterThan(0.8)
    expect(simViable.essentialityAlerts).toEqual([])
    expect(simViable.theoreticalYield?.maxYieldGPerG).toBeCloseTo(0.759, 2)

    const essentialKo = {
      ...design('lethal'),
      interventions: [{ type: 'knockout' as const, targets: ['pgk'], details: 'Delete phosphoglycerate kinase' }]
    }
    const simEssential = verifyDesignStoichiometry(c, essentialKo)
    expect(simEssential.verdict).toBe('infeasible')
    expect(simEssential.growthRatio).toBe(0)
    expect(simEssential.essentialityAlerts[0]).toContain('Essential gene knockout')

    const synthLethal = {
      ...design('sl'),
      interventions: [{ type: 'knockout' as const, targets: ['pfkA', 'pfkB'], details: 'Double PFK deletion' }]
    }
    const simSL = verifyDesignStoichiometry(c, synthLethal)
    expect(simSL.verdict).toBe('infeasible')
    expect(simSL.essentialityAlerts[0]).toContain('Synthetic lethal')
  })

  it('detects thermodynamic yield ceiling violations and computes pathway MDF & cofactor balance', () => {
    const c = campaign()
    c.host = { preset: 'ecoli' }
    c.productTarget = 'lactate'
    c.labContext = {
      metric: 'yield',
      baselineValue: 0.75,
      targetValue: 0.95,
      unit: 'g/g',
      carbonSource: 'glucose'
    }
    c.engineering = {
      hosts: [],
      selectedPathwayId: 'p1',
      pathways: [{
        id: 'p1',
        hostKey: '["ecoli","",""]',
        source: 'scientist',
        title: 'Homofermentative lactate',
        summary: 'Pyruvate to lactate',
        limitations: 'None',
        evidence: 'reported-in-host',
        citations: [{ title: 'Ref' }],
        reactions: [
          { name: 'LDH', reactants: ['Pyruvate', 'NADH'], products: ['Lactate', 'NAD+'], reversible: false }
        ]
      }]
    }

    const overOptimistic = {
      ...design('over'),
      quantPrediction: { metric: 'yield' as const, direction: 'increase' as const, relativeChange: 0.5 },
      interventions: [{ type: 'overexpression' as const, targets: ['ldhA'], details: 'Boost LDH' }]
    }
    const sim = verifyDesignStoichiometry(c, overOptimistic)
    // Max theoretical yield of lactate from glucose by electron balance is 1.0 g/g (24/12 * 90.08/180.16 = 1.000)
    // 0.75 * 1.5 = 1.125 > 1.000 -> exceeds thermodynamic ceiling!
    expect(sim.theoreticalYield?.exceedsThermodynamicLimit).toBe(true)
    expect(sim.verdict).toBe('infeasible')
    expect(sim.cofactorBalance?.summary).toContain('NADH')
    expect(typeof sim.mdfKjMol).toBe('number')
    expect(sim.mdfKjMol!).toBeGreaterThan(0)
  })

  it('falls back cleanly to core-ts when optional Python GEM sidecar is disabled or unavailable', async () => {
    const c = campaign()
    c.host = { preset: 'scerevisiae' }
    const d = {
      ...design('y1'),
      interventions: [{ type: 'knockout' as const, targets: ['ADH1'], details: 'Reduce ethanol' }]
    }
    const sim = await verifyDesignWithFallback(c, d, { enabled: true, pythonCommand: 'nonexistent-python-binary', modelPaths: { scerevisiae: '/no/such/model.xml' } })
    expect(sim.backend).toBe('core-ts')
    expect(sim.modelId).toBe('yeast-core-ts')
  })

  it('runs deterministic simulation inside ReflectionAgent and includes summary in experimentBrief', async () => {
    const c = campaign()
    c.host = { preset: 'ecoli' }
    const d = {
      ...design('sim1'),
      interventions: [{ type: 'knockout' as const, targets: ['ldhA'], details: 'Delete ldhA' }]
    }
    const complete = vi.fn(async () => ({
      text: JSON.stringify({ verdict: 'pass', scores: { safety: 9, plausibility: 8 }, narrative: 'Mechanistically sound.' }),
      model: 'test',
      usage: { inputTokens: 10, outputTokens: 10 }
    }))
    const ctx = {
      llm: { complete },
      store: { getResultsForDesign: () => [], getDesigns: () => [d], getResults: () => [] },
      deepResearch: { available: false },
      codexomics: { available: false },
      settings: { safety: { enforceBiosafety: true } },
      upsertDesign: vi.fn(),
      addReview: vi.fn(),
      log: vi.fn(),
      newId: () => 'rev1',
      knowledgeContext: vi.fn().mockResolvedValue(undefined),
      simulateDesign: async (camp: typeof c, target: typeof d) => verifyDesignStoichiometry(camp, target)
    } as unknown as EngineContext

    await new ReflectionAgent(ctx).review(c, d, 'simulation')
    expect(d.simulation?.backend).toBe('core-ts')
    const prompt = (complete.mock.calls[0] as unknown as [{ prompt: string }])[0].prompt
    expect(prompt).toContain('DETERMINISTIC METABOLIC & THERMODYNAMIC SIMULATION')
    expect(prompt).toContain('ecoli-core-ts')

    const snap = snapshot()
    snap.designs = [d]
    expect(experimentBrief(snap, [d])).toContain('Deterministic metabolic & thermodynamic verification')
  })

  it('supports dynamic KEGG pathways/reactions and free-text search', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('ENTRY       map00900\nNAME        Terpenoid backbone biosynthesis\n///'))
      .mockResolvedValueOnce(new Response('path:map00900\trn:R02061\n'))
      .mockResolvedValueOnce(new Response([
        'ENTRY       R02061                      Reaction',
        'NAME        HMG-CoA reductase',
        'DEFINITION  (R)-Mevalonate + CoA + 2 NADP+ <=> (S)-3-Hydroxy-3-methylglutaryl-CoA + 2 NADPH + 2 H+',
        'EQUATION    C00418 + C00010 + 2 C00006 <=> C00356 + 2 C00005 + 2 C00080',
        'ENZYME      1.1.1.34',
        '///'
      ].join('\n')))
    vi.stubGlobal('fetch', fetch)

    const dyn = await lookupMetabolicReference('map00900')
    expect(dyn).toMatchObject({
      kind: 'pathway',
      id: 'map00900',
      name: 'Terpenoid backbone biosynthesis'
    })
    if (dyn.kind !== 'enzyme') {
      expect(dyn.reactions[0].ecNumbers).toEqual(['1.1.1.34'])
      expect(dyn.reactions[0].networkReaction.reactants).toContain('(R)-Mevalonate')
    }

    const searchFetch = vi.fn()
      .mockResolvedValueOnce(new Response('path:map00900\tTerpenoid backbone biosynthesis\n'))
      .mockResolvedValueOnce(new Response('rn:R02061\t(R)-Mevalonate + CoA\n'))
      .mockResolvedValueOnce(new Response('ec:1.1.1.34\thydroxymethylglutaryl-CoA reductase\n'))
    vi.stubGlobal('fetch', searchFetch)
    const hits = await searchMetabolicDatabase('mevalonate')
    expect(hits.map((h) => h.id)).toEqual(['map00900', 'R02061', '1.1.1.34'])
  })

  it('resolves sidecar script in packaged Electron resourcesPath, probes sidecar, and preserves core-ts thermodynamics on sidecar hits', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'strain-sidecar-test-'))
    try {
      const resScripts = join(tmp, 'resources', 'scripts')
      await mkdir(resScripts, { recursive: true })
      const packagedScript = join(resScripts, 'metabolic_sidecar.py')
      await writeFile(packagedScript, '# stub', 'utf8')
      expect(resolveSidecarScriptPath(undefined, { resourcesPath: join(tmp, 'resources'), cwd: join(tmp, 'empty') }))
        .toBe(packagedScript)

      // Executable node script acting as a mock sidecar (probe + FBA response without thermodynamics)
      const mockScript = join(tmp, 'mock_sidecar.mjs')
      const modelFile = join(tmp, 'iML1515.xml')
      await writeFile(modelFile, '<sbml/>', 'utf8')
      await writeFile(
        mockScript,
        `import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.mode === 'probe') {
  console.log(JSON.stringify({
    ok: true,
    cobraVersion: '0.29.1',
    checkedModels: { ecoli: { path: req.modelPaths.ecoli, ok: true, detail: 'iML1515 (2712 rxns, 1516 genes)' } }
  }))
} else {
  console.log(JSON.stringify({
    backend: 'cobrapy-gem',
    modelId: 'iML1515',
    verdict: 'feasible',
    growthRatio: 0.92,
    essentialityAlerts: [],
    notes: ['COBRApy FBA on iML1515: WT=0.880, mut=0.810']
  }))
}`,
        'utf8'
      )

      const probe = await testGemSidecar({
        enabled: true,
        pythonCommand: process.execPath,
        sidecarScriptPath: mockScript,
        modelPaths: { ecoli: modelFile }
      })
      expect(probe.ok).toBe(true)
      expect(probe.cobraVersion).toBe('0.29.1')
      expect(probe.checkedModels?.ecoli?.ok).toBe(true)

      const c = campaign()
      c.host = { preset: 'ecoli' }
      c.productTarget = 'mevalonate'
      const d = {
        ...design('sidecar1'),
        interventions: [{ type: 'knockout' as const, targets: ['ldhA'], details: 'Delete ldhA' }]
      }
      const sim = await verifyDesignWithFallback(c, d, {
        enabled: true,
        pythonCommand: process.execPath,
        sidecarScriptPath: mockScript,
        modelPaths: { ecoli: modelFile }
      })
      expect(sim.backend).toBe('cobrapy-gem')
      expect(sim.modelId).toBe('iML1515')
      expect(sim.growthRatio).toBe(0.92)
      // Deterministic core-ts yield ceiling is merged in rather than dropped.
      expect(sim.theoreticalYield?.maxYieldGPerG).toBeCloseTo(0.759, 2)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('auto-discovers managed/conda Python environments and reports actionable missing-COBRApy diagnostics', async () => {
    clearSidecarPythonCache()
    const tmp = await mkdtemp(join(tmpdir(), 'strain-sidecar-discovery-'))
    try {
      const dataDir = join(tmp, 'data')
      const homeDir = join(tmp, 'home')
      const cwdDir = join(tmp, 'workspace')
      const managedPy = getVenvPythonPath(getManagedSidecarVenvDir(dataDir))
      const projectPy = getVenvPythonPath(join(cwdDir, '.venv'))
      const condaCobraPy = process.platform === 'win32'
        ? join(homeDir, 'miniconda3', 'envs', 'cobrapy-env', 'python.exe')
        : join(homeDir, 'miniconda3', 'envs', 'cobrapy-env', 'bin', 'python')
      const condaOtherPy = process.platform === 'win32'
        ? join(homeDir, 'miniconda3', 'envs', 'alpha-env', 'python.exe')
        : join(homeDir, 'miniconda3', 'envs', 'alpha-env', 'bin', 'python')

      for (const pyPath of [managedPy, projectPy, condaCobraPy, condaOtherPy]) {
        await mkdir(join(pyPath, '..'), { recursive: true })
        await writeFile(pyPath, '#!/bin/sh\n', 'utf8')
      }

      // Explicit custom command is never overridden by auto-discovery
      expect(
        discoverCandidatePythonCommands('/custom/bin/python3', { dataDirectory: dataDir, cwd: cwdDir, homeDir })
      ).toEqual(['/custom/bin/python3'])

      // Generic `python3` prioritizes managed venv > project .venv > generic > cobra-named conda env > other conda env
      const candidates = discoverCandidatePythonCommands('python3', {
        dataDirectory: dataDir,
        cwd: cwdDir,
        homeDir,
        env: {}
      })
      expect(candidates[0]).toBe(managedPy)
      expect(candidates[1]).toBe(projectPy)
      expect(candidates.indexOf(condaCobraPy)).toBeGreaterThan(-1)
      expect(candidates.indexOf(condaOtherPy)).toBeGreaterThan(candidates.indexOf(condaCobraPy))

      // Missing-COBRApy probe returns actionable metadata (pythonExecutable, pythonVersion, suggestedCommand)
      const missingScript = join(tmp, 'missing_cobra.mjs')
      await writeFile(
        missingScript,
        `import { readFileSync } from 'node:fs'
readFileSync(0, 'utf8')
console.log(JSON.stringify({
  ok: false,
  error: "COBRApy import failed: No module named 'cobra'",
  errorCode: 'MISSING_COBRA',
  pythonExecutable: '/opt/anaconda3/bin/python3',
  pythonVersion: '3.12.2'
}))`,
        'utf8'
      )
      const missingRes = await testGemSidecar(
        { enabled: true, pythonCommand: process.execPath, sidecarScriptPath: missingScript },
        { dataDirectory: dataDir, cwd: cwdDir, homeDir, env: {} }
      )
      expect(missingRes.ok).toBe(false)
      expect(missingRes.missingCobra).toBe(true)
      expect(missingRes.pythonExecutable).toBe('/opt/anaconda3/bin/python3')
      expect(missingRes.pythonVersion).toBe('3.12.2')
      expect(missingRes.suggestedCommand).toBe('/opt/anaconda3/bin/python3 -m pip install cobra')

      // Auto-discovery picks up executable managed venv Python when configured command is blank/generic
      if (process.platform !== 'win32') {
        const mockManagedScript = join(tmp, 'sidecar_ok.mjs')
        await writeFile(
          mockManagedScript,
          `import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.mode === 'probe') {
  console.log(JSON.stringify({
    ok: true,
    cobraVersion: '0.29.1',
    pythonExecutable: '${managedPy.replace(/\\/g, '\\\\')}',
    pythonVersion: '3.12.2',
    checkedModels: {}
  }))
} else {
  console.log(JSON.stringify({
    backend: 'cobrapy-gem',
    modelId: 'iML1515',
    verdict: 'feasible',
    growthRatio: 0.91,
    essentialityAlerts: [],
    notes: ['Managed venv FBA']
  }))
}`,
          'utf8'
        )
        await writeFile(managedPy, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, 'utf8')
        await chmod(managedPy, 0o755)

        const autoRes = await testGemSidecar(
          { enabled: false, sidecarScriptPath: mockManagedScript },
          { dataDirectory: dataDir, cwd: cwdDir, homeDir, env: {} }
        )
        expect(autoRes.ok).toBe(true)
        expect(autoRes.autoDetected).toBe(true)
        expect(autoRes.pythonCommand).toBe(managedPy)
        expect(autoRes.cobraVersion).toBe('0.29.1')
        expect(autoRes.pythonVersion).toBe('3.12.2')

        // Runtime simulation also picks up the managed venv transparently when pythonCommand is omitted
        const modelFile = join(tmp, 'iML1515.xml')
        await writeFile(modelFile, '<sbml/>', 'utf8')
        const c = campaign()
        c.host = { preset: 'ecoli' }
        const d = design('managed-sim')
        const sim = await verifyDesignWithFallback(
          c,
          d,
          { enabled: true, sidecarScriptPath: mockManagedScript, modelPaths: { ecoli: modelFile } },
          undefined,
          { dataDirectory: dataDir, cwd: cwdDir, homeDir, env: {} }
        )
        expect(sim.backend).toBe('cobrapy-gem')
        expect(sim.modelId).toBe('iML1515')
      }
    } finally {
      clearSidecarPythonCache()
      await rm(tmp, { recursive: true, force: true })
    }
  })
})
