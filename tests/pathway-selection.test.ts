import { describe, expect, it } from 'vitest'
import { decideEngineeringPlan } from '../src/main/engine/EngineeringPlanning'
import { availablePathways, selectedPathway, type PathwayReaction } from '../src/shared/engineering'
import {
  analyzePathwayReactions,
  flipReactionDirection,
  mergeUniqueReactions,
  referenceReactionToPathwayReaction
} from '../src/shared/pathwayAnalysis'
import { ipcArguments } from '../src/shared/validation'
import { campaign } from './fixtures'

describe('manual pathway selection and topology analysis', () => {
  it('analyzes connected synthesis pathways while separating currency cofactors', () => {
    const reactions: PathwayReaction[] = [
      {
        name: 'R00238 · Acetyl-CoA C-acetyltransferase',
        reactants: ['Acetyl-CoA'],
        products: ['Acetoacetyl-CoA', 'CoA'],
        reversible: true,
        reactionId: 'R00238',
        ecNumbers: ['2.3.1.9']
      },
      {
        name: 'R01978 · HMG-CoA synthase',
        reactants: ['Acetoacetyl-CoA', 'Acetyl-CoA', 'Water'],
        products: ['(S)-3-Hydroxy-3-methylglutaryl-CoA', 'CoA'],
        reversible: false,
        reactionId: 'R01978',
        ecNumbers: ['2.3.3.10']
      },
      {
        name: 'R02061 · HMG-CoA reductase',
        reactants: ['(S)-3-Hydroxy-3-methylglutaryl-CoA', 'NADPH', 'H⁺'],
        products: ['(R)-Mevalonate', 'CoA', 'NADP⁺'],
        reversible: true,
        reactionId: 'R02061',
        ecNumbers: ['1.1.1.34']
      }
    ]

    const summary = analyzePathwayReactions(reactions)
    expect(summary.stepCount).toBe(3)
    expect(summary.entryMetabolites).toEqual(['Acetyl-CoA'])
    expect(summary.terminalMetabolites).toEqual(['(R)-Mevalonate'])
    expect(summary.intermediates).toEqual(['Acetoacetyl-CoA', '(S)-3-Hydroxy-3-methylglutaryl-CoA'])
    expect(summary.cofactors).toEqual(expect.arrayContaining(['CoA', 'Water', 'NADPH', 'H⁺', 'NADP⁺']))
    expect(summary.ecNumbers).toEqual(['2.3.1.9', '2.3.3.10', '1.1.1.34'])
    expect(summary.componentCount).toBe(1)
    expect(summary.disconnected).toBe(false)
    expect(summary.suggestedBasis).toBe('Acetyl-CoA → (R)-Mevalonate')
  })

  it('flags disconnected reaction islands even when they share currency cofactors like ATP', () => {
    const reactions: PathwayReaction[] = [
      { name: 'Step A', reactants: ['Glucose', 'ATP'], products: ['G6P', 'ADP'], reversible: false },
      { name: 'Step B', reactants: ['Mevalonate', 'ATP'], products: ['Mevalonate-5P', 'ADP'], reversible: false }
    ]

    const summary = analyzePathwayReactions(reactions)
    expect(summary.componentCount).toBe(2)
    expect(summary.disconnected).toBe(true)
  })

  it('flips reaction direction and deduplicates merged reactions from database references', () => {
    const base = referenceReactionToPathwayReaction({
      id: 'R02061',
      name: 'HMG-CoA reductase',
      definition: '(R)-Mevalonate + CoA + 2 NADP+ <=> HMG-CoA + 2 NADPH',
      equation: 'C00418 + C00010 + 2 C00006 <=> C00356 + 2 C00005',
      ecNumbers: ['1.1.1.34'],
      url: 'https://www.kegg.jp/entry/R02061',
      networkReaction: {
        name: 'R02061',
        reactants: ['(R)-Mevalonate', 'CoA', 'NADP⁺'],
        products: ['HMG-CoA', 'NADPH'],
        reversible: true
      }
    }, 'M00095')

    expect(base.name).toBe('R02061 · HMG-CoA reductase')
    expect(base.sourcePathwayId).toBe('M00095')

    const flipped = flipReactionDirection(base)
    expect(flipped.reactants).toEqual(['HMG-CoA', 'NADPH'])
    expect(flipped.products).toEqual(['(R)-Mevalonate', 'CoA', 'NADP⁺'])

    const merged = mergeUniqueReactions([flipped], [base, {
      name: 'Custom decarboxylase',
      reactants: ['Mevalonate-5PP'],
      products: ['IPP', 'CO2'],
      reversible: false
    }], 40)
    expect(merged.added).toBe(1)
    expect(merged.skippedDuplicates).toBe(1)
    expect(merged.reactions).toHaveLength(2)
  })

  it('atomically adds a detailed pathway with reactions and selects it, then supports editing it', () => {
    let idSeq = 1
    const nextId = () => `id${idSeq++}`
    const c = campaign('camp1')
    c.engineering = decideEngineeringPlan(c, { action: 'set-host', host: { preset: 'scerevisiae' } }, nextId)

    const reactions: PathwayReaction[] = [
      {
        name: 'R00238 · ERG10 thiolase',
        reactants: ['Acetyl-CoA'],
        products: ['Acetoacetyl-CoA', 'CoA'],
        reversible: true,
        reactionId: 'R00238',
        ecNumbers: ['2.3.1.9'],
        notes: 'Native ERG10 overexpression'
      }
    ]

    const addDecision = {
      action: 'add-pathway' as const,
      pathway: {
        title: 'MVA pathway (M00095)',
        summary: 'Acetyl-CoA to mevalonate via MVA module',
        evidence: 'reported-in-host' as const,
        limitations: 'High NADPH demand',
        steps: { count: 3, basis: 'Acetyl-CoA → (R)-Mevalonate' },
        citations: [{ title: 'KEGG M00095', url: 'https://www.kegg.jp/entry/M00095' }]
      },
      reactions,
      select: true
    }

    // Validate against the IPC boundary schema too.
    expect(() => ipcArguments.updateEngineeringPlan.parse([c.id, addDecision])).not.toThrow()

    c.engineering = decideEngineeringPlan(c, addDecision, nextId)
    const active = selectedPathway(c)
    expect(active).toBeDefined()
    expect(active?.title).toBe('MVA pathway (M00095)')
    expect(active?.reactions).toEqual(reactions)

    const updateDecision = {
      action: 'update-pathway' as const,
      optionId: active!.id,
      pathway: {
        ...addDecision.pathway,
        title: 'Optimized MVA pathway (M00095)',
        yield: { value: 12.5, unit: 'g/L', kind: 'reported' as const, basis: 'Shake-flask batch' }
      },
      reactions: [
        ...reactions,
        {
          name: 'R02061 · tHMG1',
          reactants: ['HMG-CoA', 'NADPH'],
          products: ['(R)-Mevalonate', 'NADP⁺'],
          reversible: true,
          reactionId: 'R02061',
          ecNumbers: ['1.1.1.34']
        }
      ]
    }
    expect(() => ipcArguments.updateEngineeringPlan.parse([c.id, updateDecision])).not.toThrow()

    c.engineering = decideEngineeringPlan(c, updateDecision, nextId)
    expect(availablePathways(c)).toHaveLength(1)
    expect(selectedPathway(c)?.title).toBe('Optimized MVA pathway (M00095)')
    expect(selectedPathway(c)?.yield?.value).toBe(12.5)
    expect(selectedPathway(c)?.reactions).toHaveLength(2)
  })
})
