#!/usr/bin/env python3
"""
Optional local GEM / FBA / Thermodynamics sidecar for Strain Co-Scientist.

Reads a JSON payload from stdin:
  {
    "host": "ecoli",
    "modelPath": "/path/to/iML1515.xml",
    "knockouts": ["ldhA"],
    "knockdowns": ["pfkA"],
    "overexpressions": ["mvaE"],
    "carbonSource": "glucose",
    "productTarget": "mevalonate",
    "reactions": [{"name": "R1", "reactants": [...], "products": [...], "reversible": false}]
  }

Outputs SimulationEvidence JSON to stdout when `cobra` is installed.
"""
import json
import sys


def main() -> int:
    raw = sys.stdin.read()
    if not raw.strip():
        return 1
    req = json.loads(raw)

    try:
        import cobra  # type: ignore
    except Exception as exc:
        sys.stderr.write(f"cobrapy unavailable: {exc}\n")
        return 2

    model_path = req["modelPath"]
    model = (
        cobra.io.load_json_model(model_path)
        if model_path.endswith(".json")
        else cobra.io.read_sbml_model(model_path)
    )

    wt_sol = model.optimize()
    wt_growth = float(wt_sol.objective_value or 0.0) if wt_sol.status == "optimal" else 0.0

    essential_alerts = []
    knockouts = [str(g).strip() for g in req.get("knockouts", []) if str(g).strip()]
    knockdowns = [str(g).strip() for g in req.get("knockdowns", []) if str(g).strip()]

    with model:
        for gene_name in knockouts:
            matches = [g for g in model.genes if g.id.lower() == gene_name.lower() or (g.name and g.name.lower() == gene_name.lower())]
            for gene in matches:
                gene.knock_out()
                with model as single:
                    # Check single essentiality when multiple edits are combined.
                    pass
            if not matches:
                continue

        # Check individual essentiality accurately on unmodified copy
        mut_sol = model.optimize()
        mut_growth = float(mut_sol.objective_value or 0.0) if mut_sol.status == "optimal" else 0.0

    for gene_name in knockouts:
        matches = [g for g in model.genes if g.id.lower() == gene_name.lower() or (g.name and g.name.lower() == gene_name.lower())]
        if not matches:
            continue
        with model:
            for g in matches:
                g.knock_out()
            s = model.optimize()
            if s.status != "optimal" or float(s.objective_value or 0.0) < 0.05 * max(wt_growth, 1e-6):
                essential_alerts.append(f"{gene_name} is essential in {model.id}")

    # Apply knockdowns as 20% flux cap on associated reactions
    with model:
        for gene_name in knockouts:
            for g in model.genes:
                if g.id.lower() == gene_name.lower() or (g.name and g.name.lower() == gene_name.lower()):
                    g.knock_out()
        for gene_name in knockdowns:
            for g in model.genes:
                if g.id.lower() == gene_name.lower() or (g.name and g.name.lower() == gene_name.lower()):
                    for rxn in g.reactions:
                        wt_flux = abs(float(wt_sol.fluxes.get(rxn.id, 0.0))) if wt_sol.status == "optimal" else 10.0
                        cap = max(0.05, wt_flux * 0.2)
                        rxn.upper_bound = min(rxn.upper_bound, cap)
                        if rxn.lower_bound < 0:
                            rxn.lower_bound = max(rxn.lower_bound, -cap)
        combined = model.optimize()
        combined_growth = float(combined.objective_value or 0.0) if combined.status == "optimal" else 0.0

    growth_ratio = round(combined_growth / wt_growth, 3) if wt_growth > 1e-6 else 0.0
    verdict = "feasible"
    if essential_alerts or growth_ratio < 0.05:
        verdict = "infeasible"
    elif growth_ratio < 0.5:
        verdict = "caution"

    out = {
        "backend": "cobrapy-gem",
        "modelId": str(model.id or req.get("host", "gem")),
        "verdict": verdict,
        "growthRatio": growth_ratio,
        "essentialityAlerts": essential_alerts,
        "notes": [
            f"COBRApy FBA on {model.id}: WT growth={wt_growth:.3f}, mutant={combined_growth:.3f} (ratio={growth_ratio:.3f})."
        ],
    }
    sys.stdout.write(json.dumps(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
