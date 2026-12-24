# StrainForge AI

English | [简体中文](README.zh-CN.md)

*AI Co-Scientist for Rational Strain Engineering*

A TypeScript **Electron desktop application** that implements the multi-agent
**Co-Scientist** architecture (Gottweis et al., *Nature* 2026), adapted from
biomedical hypothesis generation to the **rational engineering of industrial
microbial strains**. Give it a product target, a host, and constraints; a team
of specialized agents then generates, peer-reviews, debates, ranks, evolves, and
synthesizes concrete strain-design strategies — with a clean, professional
monitoring & management UI.

![StrainForge AI — Research monitor (advanced view)](docs/screenshots/01_dashboard.png)

---

## What it does

Given a strain-engineering goal (e.g. *"increase mevalonate titer in E. coli"*),
the system runs an asynchronous, self-improving loop that produces a ranked set
of **strain designs**, each with:

- concrete **interventions** (knockouts, overexpression, knockdowns, promoter/RBS
  tuning, heterologous pathways, transporter/cofactor engineering, dynamic
  regulation, enzyme engineering),
- a mechanistic rationale and predicted effect on titer/rate/yield,
- a **Design-Build-Test-Learn (DBTL)** experimental plan,
- construct/primer suggestions,
- risk and biosafety assessment,
- literature citations and an Elo-based quality ranking,
- and a synthesized **research overview** (engineering roadmap) for the scientist.

## Architecture — faithful to the paper, retargeted to strain engineering

Four components from the Co-Scientist paper:

1. **Natural-language I/O** — campaigns + an expert-in-the-loop surface.
2. **Asynchronous task framework** — a Supervisor manages a bounded-concurrency
   worker queue of agent tasks (`src/main/engine/TaskQueue.ts`,
   `src/main/engine/Supervisor.ts`).
3. **Specialized agents** (`src/main/engine/agents/`):
   - **Generation** — literature exploration, simulated scientific debate,
     assumption decomposition, research expansion.
   - **Reflection** — initial / full / deep-verification / observation /
     simulation / tournament reviews, with a biosafety gate.
   - **Ranking** — Elo tournament (init 1200) via pairwise scientific-debate
     matches (`src/main/engine/tournament/Elo.ts`).
   - **Proximity** — similarity graph + clustering for de-dup and match
     selection.
   - **Evolution** — six refinement strategies; always creates *new* designs
     that must re-earn their rank.
   - **Meta-review** — synthesizes recurring critique into per-agent feedback
     (improvement without backprop) and produces the final research overview.
4. **Persistent context memory** — portable project folders hold study snapshots
   and shared files. SQLite in the application data directory mirrors snapshots,
   indexes records for search, and stores chat history (`src/main/memory/Store.ts`).

The DBTL experiment loop is drawn from *Robin* (Ghareeb et al., *Nature* 2026),
and the scientist-in-the-loop "collaborator" framing from the biomedical AI
agents review (2024).

### Closing the loop — experimental-results feedback (DBTL "Learn")

The wet-lab path is **closed**, not just flagged. The scientist records an
`ExperimentalResult` (outcome + measured-vs-baseline value + observations)
against a whole design or one of its target hypotheses. The result flows back
through the engine within its recorded scope:

- **Authoritative evidence grade** — a design's results derive an evidence grade
  (`measured-confirmed > measured-partial > predicted-only > measured-refuted`)
  that is the top-level ranking key (`compareDesigns`): a design that *worked in
  the lab* always outranks one that merely argues well, while Elo still orders
  the unmeasured frontier. The Elo math is untouched, so the deterministic
  ladder replay is preserved — measured outcomes enter only as a pure function
  of persisted data.
- **Anchored reasoning** — measured results are injected into tournament match
  prompts with their target, controls and conditions. They drive a
  **calibration** review and **empirical refinement** in the same host and
  pathway. Whole-design outcomes drive the design evidence grade.
- **Prediction calibration** — each design commits to a structured
  `QuantPrediction`; a per-cycle `CalibrationProfile` (signed bias, MAE,
  Spearman, Brier, per-intervention-class bias) feeds back into agent prompts so
  the system measurably learns to predict better.
- **Asynchronous re-opening** — results recorded weeks later on a terminated
  campaign can drive a results-informed round when the scientist re-opens it
  (`reopenCampaign`). The cycle budget bounds automatic processing.

See `src/main/engine/learn/Calibration.ts` and the `Experiments` view.

### Tech stack

- Electron + electron-vite, TypeScript end-to-end.
- React 18 + Zustand (renderer); custom CSS design system (no UI framework).
- `@anthropic-ai/sdk` (default LLM) with a tiered model strategy:
  **Opus 4.8** (`claude-opus-4-8`) for Generation/Reflection/Meta-review,
  **Sonnet 4.6** (`claude-sonnet-4-6`) for Ranking/Proximity/Evolution.
  All per-agent models are configurable in Settings. An OpenAI-compatible
  adapter is also included.
- `@modelcontextprotocol/sdk` Streamable HTTP client for grounding and local MCP server for external agents.
- `d3-force` for the proximity map; all other charts are hand-rolled SVG.

## Grounding via MCP (optional)

In **Settings → Grounding**, connect either or both servers (with a
*Test connection* button):

- **deep-research** (`/api/mcp`, streamable-http) — literature grounding for the
  Generation, Reflection, and Evolution agents.
- **CodeXomics** (`http://localhost:3002`) — gene existence/sequence checks,
  BLAST/UniProt/AlphaFold/pathway context, and primer/construct design.

When a server is unreachable, the corresponding agent step degrades gracefully
(the design is annotated rather than failing).

### Expose StrainForge AI to other agents

In **Settings → MCP Servers**, enable **Expose StrainForge AI as an MCP
Server** and save. The app starts a Streamable HTTP endpoint at
`http://127.0.0.1:3927/mcp` while it is running. It listens only on loopback and
requires a generated Bearer token on every request. The settings page shows the
live status and a copyable client configuration, for example:

```json
{
  "mcpServers": {
    "strainforge-ai": {
      "type": "http",
      "url": "http://127.0.0.1:3927/mcp",
      "headers": { "Authorization": "Bearer <access-token>" }
    }
  }
}
```

Read-only mode is the default and exposes `strain_list_projects`,
`strain_get_study`, `strain_search_workspace`, and `strain_list_literature`.
Enabling **Allow research mutations and model-backed work** additionally exposes
`strain_create_study`, `strain_control_study`, `strain_continue_study`,
`strain_record_experiment_result`, and `strain_run_design_simulation`. Starting
or continuing research uses the configured model providers and may incur API
costs. Regenerating the token and saving revokes existing sessions. API keys and tokens are saved only with a secure OS credential store. Without
one, new credentials are available for the current session only. Existing encrypted
credentials are kept if the credential store is locked. If an older release stored
credentials without secure encryption, rotate them and save the new values with
a secure credential store enabled.

### Metabolic database lookup

Open **Metabolic pathways → Metabolic database lookup** to retrieve representative
KEGG reactions for glycolysis (`map00010`) and the citrate cycle (`map00020`).
The table shows reaction IDs, equations and EC numbers alongside an interactive
network. Enter a reaction ID from either network to inspect it on its own, or
enter an EC number from the table to retrieve its accepted name and catalytic
activity from ExPASy ENZYME.

Lookup is read-only and available independently of project and host selection.
It requires an internet connection. KEGG's REST API is available for academic
use by academic users under its [API terms](https://www.kegg.jp/kegg/rest/).

## Running

Use Node.js 22.16.0 or newer for development and tests.
On Macs, the Electron 45 desktop runtime requires macOS 13 (Ventura) or later.

```bash
npm install
npm run dev          # launch the desktop app (electron-vite dev)
npm run build        # production bundles into ./out
npm run dist         # package an installer (electron-builder)
npm run typecheck    # tsc for main, renderer, and tests
npm test             # offline regression tests (no API key required)
npm run check        # typecheck + tests + production build
```

Upgrading from Strain Co-Scientist? See [application profile recovery](docs/profile-recovery.md) if the renamed app cannot locate your projects or conversations, or reports conflicting profiles.

### Reliability and development checks

Campaigns interrupted by an application restart are restored as **paused**;
queued and running tasks are marked cancelled. Resume starts a fresh worker only
after the previous worker has finished. Pause, stop, deletion, and application
shutdown cancel in-flight LLM requests and wait for workers before completing.
MCP HTTP requests have a 30-second deadline. OpenAI-compatible LLM requests
have a 120-second deadline, extended to 300 seconds for requests with an output
budget of at least 8,000 tokens. A failed seed cycle stops with an error.

Writes are serialized and use private temporary files plus atomic rename.
Failed snapshot writes remain pending for a later retry; settings take effect
only after they are saved successfully. Input validation and trusted-frame
checks protect the IPC boundary, and the renderer runs in Electron's sandbox.

### Project storage and recovery

Each new project has a `project.json` manifest, a `studies/<folder>/study.json`
file per study, and shared resources such as `knowledge/` and `literature/`.
Keep project folders separate. The application checks for overlaps when opening
and creating projects and checks for nested manifests before recursive deletion.

- **Unlink** saves pending studies before removing the project from the list.
  Use **Open existing folder** to reconnect it. If a folder moved during a
  session, open its new location and retry any pending saves.
- **Delete study** preserves the parent project and its shared resources.
  Editing an older standalone project's metadata or deleting a study from it
  upgrades its folder in place to the manifest layout.
- **Import** creates an independent project from a `.scs` study archive.
  The copy includes the study's saved plan, knowledge, and bibliography.
  Sibling studies, local attachments, and conversations stay outside the archive.
  For disaster recovery of the entire managed project, use **Complete project backup (.scsb)** and **Restore project backup**. See [backup scope and recovery instructions](docs/PROJECT_BACKUP.md).
- **Share project (.sfproj)** and **Import shared project** transfer a user-reviewed project scope into an independent local copy. Optional files and conversations require explicit selection; this format is not encrypted and does not replace a complete backup. See [offline sharing and scope](docs/PROJECT_SHARING.md).
- **Team Workspace (development only)** provides an explicit loopback service connection, scoped member/project visibility, reviewed immutable revision publication and independent local imports. See [desktop workflow and limits](docs/TEAM_WORKSPACE_DESKTOP.md) and [deployment boundaries, assurance tests and threat model](docs/TEAM_COLLABORATION_ASSURANCE.md). This is not a production or live-sync service.

### Chat recovery

Chat history lives in the application data directory. When SQLite is unavailable,
the app writes JSON files under `chat/`. On the next startup with SQLite available,
the app imports these files in one transaction. Existing SQLite messages take
precedence when IDs match. After a successful import, the original directory
is retained as `chat-recovered-<id>/`. Treat these backups as private conversation
history. Deleting an imported conversation leaves the backup unchanged.

If recovery fails, the original JSON files remain in place for a later retry.
The conversation display loads recent messages, while branching uses the full
saved history up to the selected message.

### Automated checks

The regression suite covers persistence failures, lifecycle races, renderer
snapshot/event synchronization, invalid model output, tournament draws and
replay, experimental-result disputes, calibration, and MCP reconfiguration.
GitHub Actions runs `npm run check` on pushes and pull requests. These checks use
mock providers and temporary data directories; they do not validate scientific
claims or replace a live integration test with your configured LLM/MCP servers.

Before running a campaign, open **Settings → Providers**, select a provider,
enter its credentials and enable it. **Refresh models** reads the account's
catalog using the current key and Base URL. Shortlist catalog IDs for the model
pickers, or enter a model ID directly. Use **Add API key** to keep separate
credentials, endpoints, and model lists for the same provider. Choose the API
key configuration when assigning a model to a tier or research step.
OpenAI-compatible connections also have a per-key completion timeout setting.

In **Settings → Research engine → Research steps**, check the active provider and
model for each step. Save provider/model options for a step, choose one to
activate, or select the tier default. **Model defaults** controls the high and
fast tiers and shared request parameters. **Save changes** applies the settings.
Connection tests and model discovery work with the draft.

For **Zhongkeyu**, use a token from its dashboard. The preset uses
`https://zhongkeyu.com/v1`. Select a chat model ID available to your token.
Its default completion timeout is 300 seconds.
See the [Zhongkeyu API documentation](https://zhongkeyu.com/docs).

---

## Using StrainForge AI

The default workspace follows a wet-lab decision process: **define the problem → select a host and pathway (once per project) → research the literature →
compare strategies → choose an experimental batch → record results → refine**.
Engine telemetry remains available under **Research details**.

Open **Project assets → Knowledge base** to search the selected project's saved
literature, candidate designs with their reviews, experimental results, and
research roadmaps. Search by title, author, DOI, record ID, or words inside a
record — design mechanisms, risks and cited sources, experimental observations,
review narratives, roadmap summaries and critique patterns — and filter by
record type. Each result shows the passage that matched and opens the
corresponding source record, including older roadmaps. The list displays design
evidence grades, excluded experiment results, and AI-generated syntheses.

Choose **All projects & shared lab** to browse the latest records or search
across projects. Choose **Review** to browse reviews separately. Use **Show more
records** to continue beyond the first page. In either scope, selecting the
knowledge entry record type lets you filter by status and sharing tier. The
cross-project index searches literature metadata. Select the current project
to search inside its attachments. When SQLite is unavailable, cross-project
search scans the same six record types in memory and gives title matches more
weight than body matches. Relevance order can differ from SQLite.

[MiniSearch](https://github.com/lucaong/minisearch) builds the index locally from
the project's records. Existing project records are searchable offline without a
separate service. Literature is indexed by title, author, year, and DOI, and the
content of attached PDF, XML, and text files is searched as well: a record whose
full text matches is listed with the file name and the highlighted passages, and
opens the original record for its attachments. Full text is extracted once per
attachment, cached in the project folder, and indexed in the main process, so
searching never re-parses files; attachments without a text layer, such as
scanned PDFs, are reported and skipped.

The **Knowledge entries** tab keeps what the project has learned as short,
source-linked statements — for example "promoter X does not express in chassis
Y" — rather than only as raw records. Create an entry with a type (finding,
negative result, constraint, or lesson), the host and conditions it holds for,
and the designs, experimental results, literature, or roadmaps it rests on; each
source opens its record. When a later batch contradicts an entry, mark it
refuted or retired with the reason, which keeps the history visible instead of
deleting it. Entries are searched with the other records in the **Search** tab
and open in the entries list. They are stored with the project and removed with
it.

The research loop uses this knowledge rather than only storing it. Before
generating, reviewing, or refining a design, the engine retrieves the active
entries and attached-literature passages that match the design's gene targets
and the research goal — every term of a query must match, and queries run from
the most specific (a target with the product) to the broadest (product, pathway,
host), so a recorded negative result about one gene is found even in a large
goal. Matches are added to the prompt as priors with their scope and sources,
with instructions to build on or explicitly challenge them and never to treat
them as measurements of the design at hand; refuted and retired entries are not
injected. The Activity log shows, beside each generation, review, and evolution
event, how many entries and passages grounded the task.

An entry can be scoped to a **host** and a **project pathway**, with conditions
recorded as free text. Retrieval checks the selected host and pathway before
using a scoped entry. Entries with a pathway apply only while the project has
that same pathway selected. Entries with an empty pathway apply across routes.
Calibration proposals inherit the host and pathway from their source design
when recorded. The review editor lets the scientist adjust either field.

Calibration reviews also propose entries themselves. After interpreting a
design's recorded results, the review may distil up to three conclusions, which
appear under **Proposed by agents** in the Knowledge entries tab and as a count on
that tab. Choose **Review and save** to open the editor prefilled with the
statement, type, scope, notes, and the design and results it cites — edit it if
needed, then save it as an entry — or dismiss it. A proposal is neither searched
nor injected into prompts until it is confirmed. Existing entries and pending
proposals suppress repeated statements when their scope covers the source design.

### 1. Define a research project

Open **Research projects → New project**. The three-step brief asks for:

1. **Research goal** — product or phenotype, primary improvement and a
   natural-language production problem.
2. **Experimental reference** — measurement, baseline and success target in a
   shared unit, reference strain, carbon source, culture format, medium,
   conditions, available assays and previous attempts. Unknown values can remain
   blank; the system does not invent a measured baseline.
3. **Lab constraints** — available engineering tools, excluded interventions,
   screening/build constraints and practical preferences. Choose focused,
   balanced or extended research; detailed budgets and comparison weights are
   under advanced settings.

**Save study** opens the study's **Research workbench**. A study does not choose
a host or a pathway of its own: it shares the plan of its project, which is
chosen once in **Host selection** and **Synthesis pathways** (see [Project
engineering plan](#project-engineering-plan)). From **Research
workbench**, use **Edit** beside the experimental reference to add or revise structured context,
including on older projects. Pause running research before editing it. Changes
apply to future research; old design predictions and recorded batch values keep
their original context.

### 2. Select the host and compare pathways

The host and the pathway belong to the project. Open **Host selection** and
**Synthesis pathways** in the project section of the sidebar, or choose
**Choose host and pathway** on **Project info**. Decide them once: every study
of the project uses that plan, including sub-studies and studies added later.

Use **Host selection** to choose a chassis and enter the strain background.
Enter your own host or request model suggestions with rationale, limitations and
supplied references. Existing projects open with their saved host.

In **Synthesis pathways**, add routes manually or request suggestions for the
selected host. Compare estimated days to first experimental validation,
yield, and reaction count within a stated start and end boundary. Time to
validation is a planning estimate. Production rate is an experimental metric.
The comparison highlights best available values where units, estimate types and
assumptions match. Use the hypothesis filter to explore unvalidated routes and
inspect the cited evidence for reported routes.

Select a route to focus the next analysis. Switching host or route starts or
resumes research for that selection with its own cycle budget, for each study of
the project. Earlier designs and their evidence remain available under **All
project designs** and in the experiment history. Projects without a pathway
selection can still run open-ended research.

### 3. Research the selected host and pathway

After confirming both selections, choose **Open literature research** on the
pathways screen or **Literature research** in the workflow. Review the selected
pathway’s citations and use the editable search terms, which start with the
product target, host and pathway. Search results and imported documents go into
the same project library.

Record the step as complete or defer it and proceed to candidate designs.
The project remembers that decision per pathway, so you can return to previous
selections and their research status.

### 4. Analyze targets and shortlist designs

Use **Settings** to configure a model provider and optional research
connections. **Start research** generates target hypotheses for the current
selection. **Metabolic targets** supports search, evidence and category filters,
and side-by-side design comparison. The categories cover NADH/NADPH balance,
cofactor regeneration (including NAD, NADP, CoA, SAM and FAD), rate-limiting
steps, precursor supply, competing flux, and organelle or compartment
engineering. Each structured target has a hypothesis, a readout and a
limitation. You can also add a target hypothesis when contributing a design
from **Scientist input**.

**Shortlist for lab** selects eligible candidates (reviewed proposals or expert
contributions) for experimental planning.
Draft, reviewing and rejected proposals cannot bypass review by being
shortlisted. A shortlist is a scientist's planning decision, not protocol approval.

Open a design from the workbench, strategies, experiment queue, roadmap or map:

- **Strategy & mechanism** — proposed changes, target hypotheses, readouts,
  uncertainties, and evidence for each target. Choose **Record target feedback**
  to open the result form for that hypothesis.
- **Evidence & reviews** — active and excluded results, conflicting conclusions,
  supplied references with relevance notes, review narratives and evidence.
- **Plan & record results** — proposed DBTL steps, construct suggestions and
  direct result entry. Model-generated sequences are labelled as suggestions.

Under **Evidence & reviews**, **Related designs & evidence** uses a local
[N3.js](https://github.com/rdfjs/N3.js) graph to find parent and derived designs,
shared source URLs, and matching target names within the project. Open a design
or expand its experimental records to inspect the original scope, conditions
and status. Matching names require identity review. Design and result updates
refresh the graph from the project snapshot.

A citation is a reference to inspect, not proof of validation. Elo is an AI
comparison score, not a success probability. Evidence labels summarize recorded
conclusions; inspect controls, replicates and culture conditions before drawing
scientific conclusions.

### 5. Plan a batch and record results

In **Experiments & results**, the **Batch queue** shows shortlisted designs in the
current plan. Designs awaiting a whole-design result appear first. The queue
counts active whole-design records and target-specific observations separately.

Choose **Record result** on a candidate, or select a tested design from any plan.
Record the batch, tested strain, actual control strain, assay and sampling point.
Enter the measured and control values in the same unit, then add replicates,
conditions and your interpretation. Qualitative observations and failed builds
can omit both values. Drafts stay available for the same design and entry point
while the app window is open.

Open **Result notebook** to search by batch, strain, assay or observation. Use
**Needs review** to find quantitative records with missing context or opposing
active conclusions about the same design and target. Select two records and
choose **Compare batches** to review their controls and conditions side by side.
Each percentage uses that record's own control. A zero control is retained and
its relative change is undefined. Expand **Details** to exclude a record from
evidence or restore it.

A result can address the whole design or an individual target hypothesis.
Whole-design results update the evidence grade and, for comparable phenotypes,
prediction calibration. Target feedback updates the evidence for the named
hypothesis. A combined-strain result alone cannot establish the contribution of
each edit. Resume or re-open research with the same host and pathway to bring
the observed outcomes and conditions into reviews and empirical refinement.

### 6. Take the plan to the bench

Export a **Markdown experiment brief** for the shortlist, a single design or a
comparison. It includes the research reference, constraints, proposed changes,
mechanism, predictions, DBTL plan, evidence gaps, reviews, result history and
supplied reference notes. Missing information is labelled rather than filled in
with a generated protocol.

The CSV export in **Result notebook** contains the records matching the current
filters. Clear the filters for the full project history, including excluded
records. Each row includes its record ID, design and scope, batch, tested and
control strains, measurements, method, sampling point and observations.

Use **Scientist input** to refine the goal, contribute a design or provide an
expert review. The **Engineering roadmap** synthesizes the research; **Research
monitor**, **AI comparisons**, **Strategy map** and **Activity log** expose the
underlying computational details when needed.

### Project literature library

Open **Project assets → Project literature** at any time. The project picker
switches between project libraries.
Search **PubMed Central** and **Crossref** by keyword, title, or DOI. Add
individual search results, or use **Search and collect automatically** to add
or update up to 30 records by default. The **Auto-collect limit** can be set to
10, 30, 50, or 100 per run. Automatic collection also tries to download
available open-access full text from PubMed Central as PDF or XML.

Add records manually, paste full text, or import local PDF, TXT, and XML files.
PDF import reads embedded metadata and looks for a DOI on the first page. A DOI
match can fill in the title, first author, and publication year from Crossref.
Files with no readable title are saved with their filename as the title, which
you can edit. Imported files and downloaded copies are stored locally with
their project.

Open **Citation review** within the literature module to compare one citation
against Crossref. Up to eight configured model workers contribute weighted
judgments. This sends bibliographic fields to the selected model providers
and leaves the project's saved records available for manual editing.

### Study tree

In **Project info → Compare saved configurations**, select a reference study
to compare host and pathway labels already saved on studies in the same project.
Because both are chosen for the project, the labels saved on its studies
normally match. Unspecified values are not marked as different. The view does
not edit records or show earlier versions.

The studies of a project form a tree. A follow-up — another round, a scale-up —
is filed as a **sub-study** of the study it builds on, and the sidebar and the
**Project info** table list it under that study, with **Based on …** beneath its
name. **New sub-study** in a study's row of the table opens the study form
prefilled with that study's brief. Leave **Build on that study** checked to cite
its roadmap, best designs and recorded results in the new goal; uncheck it to
leave those out. Either way the sub-study works on the project's host and
pathway. To research another host or route, start another project.

Use **Move…** to hang a study under a different study or back at the top
level. A study can only build on a study of the same project, and cannot be
moved under itself or one of its own sub-studies. Deleting a study keeps its
sub-studies: each moves up one level, to the study the deleted one built on.
The assistant lists a project's studies in the same tree, and a follow-up it
starts from a study is filed under that study.

### Project engineering plan

The host, the synthesis pathway and the literature research done on each pathway
belong to the project. A study describes what is researched; which chassis and
route it runs in is the project's decision. **Project info** shows the current
choice under **Engineering plan**, with **Choose host and pathway** when nothing
has been chosen yet.

Changing the plan applies to every study of the project at once. Each study
drops the goal it had parsed for the previous selection and reads it again on
its next run; the studies themselves are not re-dated, so the study tree keeps
its order. Designs and recorded results keep the selection they were made
under. The plan cannot be edited while a study of the project is running: pause
it and wait for it to finish pausing first.

The plan is saved with the project in `project.json`, and a copy is kept in
each study file, so a `.scs` archive of a study carries the plan. Experimental
reference conditions, lab constraints and preferences stay with each study.

Projects saved before the plan moved up to the project keep what was decided.
The study updated most recently with a host selected provides the project's
selection, and every host and pathway the other studies listed stays as a
candidate, so the choice can be revised. The plan is written into the project
folder with the next save.

### Project strains and plasmids

Open **Project assets → Strains & plasmids** in the sidebar, or **Strains &
plasmids** on the Project info page. Each project keeps two lists of its own:
the strains available to it — lab stocks, vendor strains, and the strains that
came out of its studies — and its plasmids. A strain records its host,
genotype, the plasmids it carries and notes; a plasmid records its backbone,
selection marker, origin of replication and insert, and its table shows the
strains that carry it.

Each record cites its **source**. **From a study in this project** credits a
study of the same project, optionally the design whose changes it realises or,
for a strain, the strain recorded in that study's lineage; picking one fills in
the fields left empty. **Custom — not from research** takes a free-text origin,
such as a lab stock, a culture collection or a repository. The lists are saved
as `strains.json` and `plasmids.json` in the project folder and removed with
the project. Deleting a study keeps the records that cite it, marked **Study
deleted**; they remain editable as long as the citation is left unchanged. The
assistant's project summary lists the project's strains and plasmids with their
sources.

## Interface language

Choose **Settings → Appearance → Interface language** to switch between English
and Simplified Chinese. The change applies immediately and is saved on the device.
On first launch, the app uses the first supported system language and defaults to
English when none match. Project data, model responses, external messages and
export contents keep their original language.

To add a language, create a catalog in [`src/renderer/src/i18n`](src/renderer/src/i18n)
with the same message keys and interpolation parameters as the English catalog.
Register its BCP 47 language tag, native name and writing direction in `locale.ts`.
Use a plural message with an `other` form and the applicable
`Intl.PluralRules` categories when wording changes with a count.
Run `npm run check` to verify the catalogs and build.

## Repository layout

```
src/
  shared/        domain types, host presets, IPC contract (main <-> renderer)
  main/
    engine/      Supervisor, TaskQueue, agents/, tournament/, prompts/
    llm/         provider-agnostic client (Anthropic + OpenAI-compatible)
    mcp/         external MCP clients and the local Strain MCP server
    memory/      persistent context-memory store
    ipc/         typed ipcMain handlers
  preload/       contextBridge typed `window.api`
  renderer/      React UI (views/, components/, store/, styles/)
```

## Notes & scope

"Full functionality" here means the **complete architecture is operational
end-to-end** — all seven roles, the async queue, the Elo tournament, persistent
memory, MCP grounding, and the full monitoring UI — adapted for strain
engineering. Prompts are faithful adaptations of the paper's strategies rather
than a line-for-line reproduction of every supplementary-note prompt. The agents
require an Anthropic key; live literature/genomic grounding additionally requires
the user's deep-research and CodeXomics servers.
