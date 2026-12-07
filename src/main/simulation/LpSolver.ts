/**
 * Pure-TypeScript two-phase Simplex linear programming solver.
 *
 * Zero external dependencies; solves bounded FBA (`S v = 0`, `lb <= v <= ub`)
 * and thermodynamic Max-min Driving Force (MDF) LPs deterministically in
 * milliseconds using Bland's anti-cycling rule.
 */

export type ConstraintSense = '<=' | '=' | '>='

export interface LinearProgram {
  /** Objective coefficients c in `maximize c^T x`. */
  c: number[]
  /** Constraint matrix A (rows x vars). */
  A: number[][]
  /** Right-hand side vector b. */
  b: number[]
  /** Constraint sense per row (`<=`, `=`, `>=`). */
  sense: ConstraintSense[]
  /** Lower bounds per variable (defaults to 0). Use `-Infinity` for free lower bound. */
  lb?: number[]
  /** Upper bounds per variable (defaults to +Infinity). */
  ub?: number[]
  /** Max pivot iterations before aborting. */
  maxIterations?: number
}

export interface LpSolution {
  status: 'optimal' | 'infeasible' | 'unbounded' | 'iteration-limit'
  objective: number
  x: number[]
}

const EPS = 1e-8

/**
 * Solve `maximize c^T x` subject to `A x (<= | = | >=) b` and `lb <= x <= ub`.
 */
export function solveLP(lp: LinearProgram): LpSolution {
  const nVars = lp.c.length
  const nRows = lp.A.length
  const maxIter = lp.maxIterations ?? 2000

  if (nVars === 0) {
    return { status: 'optimal', objective: 0, x: [] }
  }

  // Transform variables so all decision variables have lower bound >= 0:
  // - If lb[j] is finite: x_j = lb[j] + y_j, y_j >= 0, optional y_j <= ub[j] - lb[j].
  // - If lb[j] is -Infinity: split x_j = x_j^+ - x_j^- (with optional x_j <= ub[j] constraint).
  interface ColMap {
    kind: 'shifted' | 'split'
    shift: number
    posCol: number
    negCol: number
  }
  const colMaps: ColMap[] = []
  const cStd: number[] = []
  const extraRows: { coeffs: Map<number, number>; rhs: number; sense: ConstraintSense }[] = []

  for (let j = 0; j < nVars; j++) {
    const lb = lp.lb?.[j] ?? 0
    const ub = lp.ub?.[j] ?? Infinity
    if (Number.isFinite(lb) && Number.isFinite(ub) && lb > ub + EPS) {
      return { status: 'infeasible', objective: NaN, x: [] }
    }
    if (Number.isFinite(lb)) {
      const col = cStd.length
      cStd.push(lp.c[j])
      colMaps.push({ kind: 'shifted', shift: lb, posCol: col, negCol: -1 })
      if (Number.isFinite(ub)) {
        const span = Math.max(0, ub - lb)
        extraRows.push({ coeffs: new Map([[col, 1]]), rhs: span, sense: '<=' })
      }
    } else {
      const posCol = cStd.length
      const negCol = posCol + 1
      cStd.push(lp.c[j], -lp.c[j])
      colMaps.push({ kind: 'split', shift: 0, posCol, negCol })
      if (Number.isFinite(ub)) {
        extraRows.push({
          coeffs: new Map([[posCol, 1], [negCol, -1]]),
          rhs: ub,
          sense: '<='
        })
      }
    }
  }

  const totalVarsBeforeSlack = cStd.length
  interface StdRow {
    coeffs: number[]
    rhs: number
    sense: ConstraintSense
  }
  const stdRows: StdRow[] = []

  // Convert original rows with variable shifts.
  for (let i = 0; i < nRows; i++) {
    let rhs = lp.b[i]
    const coeffs = new Array<number>(totalVarsBeforeSlack).fill(0)
    for (let j = 0; j < nVars; j++) {
      const a = lp.A[i]?.[j] ?? 0
      if (a === 0) continue
      const map = colMaps[j]
      if (map.kind === 'shifted') {
        coeffs[map.posCol] += a
        rhs -= a * map.shift
      } else {
        coeffs[map.posCol] += a
        coeffs[map.negCol] -= a
      }
    }
    let sense = lp.sense[i]
    if (rhs < 0) {
      rhs = -rhs
      for (let k = 0; k < coeffs.length; k++) coeffs[k] = -coeffs[k]
      if (sense === '<=') sense = '>='
      else if (sense === '>=') sense = '<='
    }
    stdRows.push({ coeffs, rhs, sense })
  }

  // Append upper-bound rows.
  for (const er of extraRows) {
    let rhs = er.rhs
    const coeffs = new Array<number>(totalVarsBeforeSlack).fill(0)
    for (const [col, val] of er.coeffs) coeffs[col] = val
    let sense = er.sense
    if (rhs < 0) {
      rhs = -rhs
      for (let k = 0; k < coeffs.length; k++) coeffs[k] = -coeffs[k]
      sense = '>='
    }
    stdRows.push({ coeffs, rhs, sense })
  }

  const m = stdRows.length
  if (m === 0) {
    // Unconstrained non-negative variables
    const x = new Array<number>(nVars).fill(0)
    for (let j = 0; j < nVars; j++) {
      if (lp.c[j] > EPS && (lp.ub?.[j] ?? Infinity) === Infinity) {
        return { status: 'unbounded', objective: Infinity, x: [] }
      }
      x[j] = lp.lb?.[j] ?? 0
    }
    return { status: 'optimal', objective: x.reduce((s, v, j) => s + v * lp.c[j], 0), x }
  }

  // Add slack/surplus and artificial columns.
  let colCount = totalVarsBeforeSlack
  const slackCols: number[] = []
  const artificialCols: number[] = []
  const rowSlackOrSurplus = new Array<number>(m).fill(-1)
  const rowArtificial = new Array<number>(m).fill(-1)

  for (let i = 0; i < m; i++) {
    if (stdRows[i].sense === '<=') {
      rowSlackOrSurplus[i] = colCount
      slackCols.push(colCount++)
    } else if (stdRows[i].sense === '>=') {
      rowSlackOrSurplus[i] = colCount
      slackCols.push(colCount++)
      rowArtificial[i] = colCount
      artificialCols.push(colCount++)
    } else {
      rowArtificial[i] = colCount
      artificialCols.push(colCount++)
    }
  }

  // Build tableau: m rows + 1 objective row, colCount + 1 (RHS) columns.
  const rhsCol = colCount
  const tableau: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(colCount + 1).fill(0))
  const basis = new Array<number>(m).fill(-1)

  for (let i = 0; i < m; i++) {
    for (let j = 0; j < totalVarsBeforeSlack; j++) {
      tableau[i][j] = stdRows[i].coeffs[j]
    }
    if (stdRows[i].sense === '<=') {
      const sCol = rowSlackOrSurplus[i]
      tableau[i][sCol] = 1
      basis[i] = sCol
    } else if (stdRows[i].sense === '>=') {
      const sCol = rowSlackOrSurplus[i]
      const aCol = rowArtificial[i]
      tableau[i][sCol] = -1
      tableau[i][aCol] = 1
      basis[i] = aCol
    } else {
      const aCol = rowArtificial[i]
      tableau[i][aCol] = 1
      basis[i] = aCol
    }
    tableau[i][rhsCol] = stdRows[i].rhs
  }

  const artificialSet = new Set(artificialCols)
  const pivot = (pRow: number, pCol: number) => {
    const inv = 1 / tableau[pRow][pCol]
    const prow = tableau[pRow]
    for (let j = 0; j <= rhsCol; j++) prow[j] *= inv
    for (let i = 0; i <= m; i++) {
      if (i === pRow) continue
      const factor = tableau[i][pCol]
      if (Math.abs(factor) <= 1e-12) continue
      const row = tableau[i]
      for (let j = 0; j <= rhsCol; j++) {
        row[j] -= factor * prow[j]
      }
      row[pCol] = 0
    }
    basis[pRow] = pCol
  }

  const runSimplex = (activeLimitCol: number, iterBudget: number): { status: 'optimal' | 'unbounded' | 'iteration-limit'; used: number } => {
    let iter = 0
    while (iter < iterBudget) {
      // Bland's rule: first column with negative reduced cost in objective row.
      let enter = -1
      for (let j = 0; j < activeLimitCol; j++) {
        if (tableau[m][j] < -EPS) {
          enter = j
          break
        }
      }
      if (enter === -1) return { status: 'optimal', used: iter }

      let leave = -1
      let minRatio = Infinity
      for (let i = 0; i < m; i++) {
        const a = tableau[i][enter]
        if (a > EPS) {
          const ratio = Math.max(0, tableau[i][rhsCol]) / a
          if (ratio < minRatio - 1e-11 || (Math.abs(ratio - minRatio) <= 1e-11 && basis[i] < basis[leave])) {
            minRatio = ratio
            leave = i
          }
        }
      }
      if (leave === -1) return { status: 'unbounded', used: iter }
      pivot(leave, enter)
      iter++
    }
    return { status: 'iteration-limit', used: iter }
  }

  let totalIter = 0
  // Phase I: minimize sum of artificial variables (maximize -sum(artificial))
  if (artificialCols.length > 0) {
    for (const aCol of artificialCols) tableau[m][aCol] = 1
    for (let i = 0; i < m; i++) {
      if (artificialSet.has(basis[i])) {
        for (let j = 0; j <= rhsCol; j++) tableau[m][j] -= tableau[i][j]
      }
    }
    const phase1 = runSimplex(colCount, maxIter)
    totalIter += phase1.used
    if (phase1.status === 'iteration-limit') {
      return { status: 'iteration-limit', objective: NaN, x: [] }
    }
    if (tableau[m][rhsCol] < -1e-6) {
      return { status: 'infeasible', objective: NaN, x: [] }
    }
    // Pivot out any remaining zero-valued artificial variable from the basis.
    for (let i = 0; i < m; i++) {
      if (artificialSet.has(basis[i])) {
        let swapped = false
        for (let j = 0; j < totalVarsBeforeSlack + slackCols.length; j++) {
          if (!artificialSet.has(j) && Math.abs(tableau[i][j]) > EPS) {
            pivot(i, j)
            swapped = true
            break
          }
        }
        if (!swapped) {
          // Redundant equality row; keep harmlessly at 0.
        }
      }
    }
  }

  // Phase II: restore original objective row (only non-artificial columns).
  tableau[m].fill(0)
  for (let j = 0; j < totalVarsBeforeSlack; j++) {
    tableau[m][j] = -cStd[j]
  }
  for (let i = 0; i < m; i++) {
    const bCol = basis[i]
    const coeff = tableau[m][bCol]
    if (Math.abs(coeff) > EPS) {
      for (let j = 0; j <= rhsCol; j++) {
        tableau[m][j] -= coeff * tableau[i][j]
      }
      tableau[m][bCol] = 0
    }
  }

  // Exclude artificial columns by setting their reduced costs high or limiting loop to non-artificials.
  for (const aCol of artificialCols) tableau[m][aCol] = 0
  // Move non-artificial check into a clean loop over colCount while keeping artificials blocked.
  let iter2 = 0
  while (iter2 < maxIter - totalIter) {
    let enter = -1
    for (let j = 0; j < colCount; j++) {
      if (!artificialSet.has(j) && tableau[m][j] < -EPS) {
        enter = j
        break
      }
    }
    if (enter === -1) {
      const z = new Array<number>(totalVarsBeforeSlack).fill(0)
      for (let i = 0; i < m; i++) {
        if (basis[i] < totalVarsBeforeSlack) z[basis[i]] = Math.max(0, tableau[i][rhsCol])
      }
      const x = new Array<number>(nVars).fill(0)
      for (let j = 0; j < nVars; j++) {
        const map = colMaps[j]
        x[j] = map.kind === 'shifted'
          ? map.shift + z[map.posCol]
          : z[map.posCol] - z[map.negCol]
      }
      const objective = x.reduce((sum, val, j) => sum + val * lp.c[j], 0)
      return { status: 'optimal', objective, x }
    }
    let leave = -1
    let minRatio = Infinity
    for (let i = 0; i < m; i++) {
      const a = tableau[i][enter]
      if (a > EPS) {
        const ratio = Math.max(0, tableau[i][rhsCol]) / a
        if (ratio < minRatio - 1e-11 || (Math.abs(ratio - minRatio) <= 1e-11 && basis[i] < basis[leave])) {
          minRatio = ratio
          leave = i
        }
      }
    }
    if (leave === -1) return { status: 'unbounded', objective: Infinity, x: [] }
    pivot(leave, enter)
    iter2++
  }

  return { status: 'iteration-limit', objective: NaN, x: [] }
}
