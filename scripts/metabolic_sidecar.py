#!/usr/bin/env python3
"""
Optional local GEM / FBA / Thermodynamics sidecar for Strain Co-Scientist.

Supports two JSON payload modes on stdin:
1. Probe mode (Settings -> Test sidecar):
   {
     "mode": "probe",
     "modelPaths": { "ecoli": "/path/to/iML1515.xml" }
   }
2. Simulation mode (default):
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

Outputs JSON to stdout when `cobra` is installed.
"""
import json
import os
import platform
import sys


def load_model(cobra, model_path: str):
    if model_path.lower().endswith(".json"):
        return cobra.io.load_json_model(model_path)
    return cobra.io.read_sbml_model(model_path)


def run_probe(req: dict) -> int:
    python_executable = sys.executable
    python_version = platform.python_version()
    try:
        import cobra  # type: ignore
    except Exception as exc:
        is_missing_cobra = isinstance(exc, ModuleNotFoundError) and (
            getattr(exc, "name", None) == "cobra" or "cobra" in str(exc).lower()
        )
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "error": f"COBRApy import failed: {exc}",
                    "errorCode": "MISSING_COBRA" if is_missing_cobra else "IMPORT_ERROR",
                    "pythonExecutable": python_executable,
                    "pythonVersion": python_version,
                }
            )
        )
        return 0

    model_paths = req.get("modelPaths") or {}
    checked_models = {}
    if isinstance(model_paths, dict):
        for host, raw_path in model_paths.items():
            path = str(raw_path or "").strip()
            if not path:
                continue
            if not os.path.isfile(path):
                checked_models[str(host)] = {
                    "path": path,
                    "ok": False,
                    "detail": "File not found",
                }
                continue
            try:
                model = load_model(cobra, path)
                checked_models[str(host)] = {
                    "path": path,
                    "ok": True,
                    "detail": f"{model.id or os.path.basename(path)} ({len(model.reactions)} rxns, {len(model.genes)} genes)",
                }
            except Exception as exc:
                checked_models[str(host)] = {
                    "path": path,
                    "ok": False,
                    "detail": f"Failed to load model: {exc}",
                }

    sys.stdout.write(
        json.dumps(
            {
                "ok": True,
                "cobraVersion": str(getattr(cobra, "__version__", "unknown")),
                "pythonExecutable": python_executable,
                "pythonVersion": python_version,
                "checkedModels": checked_models,
            }
        )
    )
    return 0


def main() -> int:
    raw = sys.stdin.read()
    if not raw.strip():
        return 1
    req = json.loads(raw)

    if req.get("mode") == "probe":
        return run_probe(req)

    try:
        import cobra  # type: ignore
    except Exception as exc:
        sys.stderr.write(f"cobrapy unavailable: {exc}\n")
        return 2

    model_path = req["modelPath"]
    model = load_model(cobra, model_path)

    wt_sol = model.optimize()
    wt_growth = float(wt_sol.objective_value or 0.0) if wt_sol.status == "optimal" else 0.0

    essential_alerts = []
    knockouts = [str(g).strip() for g in req.get("knockouts", []) if str(g).strip()]
    knockdowns = [str(g).strip() for g in req.get("knockdowns", []) if str(g).strip()]

    # Check individual essentiality accurately on unmodified model
    for gene_name in knockouts:
        matches = [
            g
            for g in model.genes
            if g.id.lower() == gene_name.lower() or (g.name and g.name.lower() == gene_name.lower())
        ]
        if not matches:
            continue
        with model:
            for g in matches:
                g.knock_out()
            s = model.optimize()
            if s.status != "optimal" or float(s.objective_value or 0.0) < 0.05 * max(wt_growth, 1e-6):
                essential_alerts.append(f"{gene_name} is essential in {model.id}")

    # Apply combined knockouts and knockdowns (20% flux cap on associated reactions)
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
