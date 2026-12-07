# Strain Co-Scientist — 深度改进开发计划

> 语言 / Language: **简体中文** | [English](./DEVELOPMENT_PLAN.md)

## 1. 概述与演进愿景

**Strain Co-Scientist** 将多智能体 Co-Scientist 架构适配到工业微生物菌株的理性设计中，并结合了完整的 DBTL（Design–Build–Test–Learn）实验闭环、作用域隔离的项目知识库与确定性 Elo 权重回放。

本开发计划规划了 **P0 → P1 → P2** 三个阶段的演进路径，目标是将本项目从“严谨的多智能体文本推演与记录工作台”升级为**“具备计算生物学硬核验证、知识可跨项目复利、直通湿实验构建的工业菌株研发平台”**。

| 阶段 | 周期定位 | 主题 | 核心目标 |
| :--- | :--- | :--- | :--- |
| **P0** | 立即落地 | 稳定性止血、推理断链打通、凭据安全与成本可观测 | 修复并发与初始化缺陷，打通休眠上下文管线，加密本地凭据，强化 LLM 传输与缓存，引入全链路 Token 统计与预算控制 |
| **P1** | 中期演进 | 知识复利、引文防幻觉与通用工具生态 | 自动前置引文与论点核验，构建三级实验室知识库与混合检索，通用化 MCP 与 ReAct 工具调用，迁移至 SQLite + FTS5 |
| **P2** | 长期壁垒 | 计算生物学内核与科学实验设计 | 引入 GEM/FBA/热力学 MDF 硬验证、动态代谢酶学库、真实菌株基因型谱系、DoE 批量实验优化与序列级分子构建包导出 |

---

## 2. 代码审阅基线问题汇总

通过对 `src/main/`、`src/shared/`、`src/renderer/` 与 `tests/` 的全面审阅，梳理出以下高优先级问题：

1. **已构建/已消耗算力的推理链路未接通**：
   - `Supervisor.parseGoal()` 每次运行都会调用 LLM 生成 `campaign.researchPlan`（包含 `focusAreas`、`derivedConstraints`、`evaluationRubric`），但主流程中没有任何 Prompt 读取该计划。
   - 科学家在界面编辑保存的 `pathway.reactions`（结构化反应物/产物/可逆性网络）未注入 `src/main/engine/prompts/index.ts` 的 `hostBlock()`。
   - `MetaReviewAgent` 产出的 `agentFeedback.ranking` 从未传递给 `RankingAgent`。
   - `observation` 与 `tournament` 审查模式已定义在提示词中，但 `Supervisor` 从未调度。
2. **并发竞态与重复实例化缺陷**：
   - `Engine.ts` 构造函数重复实例化了两次 `LiteratureLibrary`，导致 `KnowledgeRetrieval` 持有旧实例而 `Engine.literature` 指向新实例。
   - `Supervisor.selectMatchPairs()` 未将 `topDebates` 的参赛设计加入 `used` 集合，当头部设计同时也是较新设计时，同一批次会并发执行两场涉及同一设计的比赛，原地修改 `elo` / `wins` / `losses` 触发竞态覆写。
3. **基因组验证与构建建议的“首基因盲区”及宿主误导**：
   - `ReflectionAgent` 与 `Supervisor.augmentConstructs()` 仅检查/处理 `targets[0]`，多基因组合策略里其余靶点全部漏检。
   - 未连接 CodeXomics 时，`augmentConstructs()` 会硬编码写入 *E. coli* 专用的 `40 nt homology arms` 建议，对谷氨酸棒杆菌（通常需 500–1000 bp 同源臂）或毕赤酵母等底盘属于错误引导。
4. **安全与 LLM 基础设施短板**：
   - Provider `apiKey` 与 MCP `accessToken` 以明文形式存入 `settings.json`，未利用操作系统密钥链（Electron `safeStorage`）。
   - `OpenAICompatibleClient` 缺少 SSE 流式读取、429/5xx 指数退避重试；Anthropic 路径未启用 Prompt Caching；全链路未累计与展示 Token 消耗及预算上限。

---

## 3. P0 阶段 — 稳定性止血、推理断链打通与成本可观测（已完成）

> 状态：**已完成** — 已通过 `npm run check` 全量验证（`typecheck` + 22 个测试文件共 180 项测试 + `electron-vite build`）。

### P0.1 核心正确性与并发安全
- [x] **消除重复实例化**：清理 `src/main/engine/Engine.ts` 中重复构造 `LiteratureLibrary` 的代码，确保 `Engine.literature` 与 `KnowledgeRetrieval` 共享同一实例。
- [x] **消除同轮并发写 Elo 竞态**：修复 `Supervisor.selectMatchPairs()`（`src/main/engine/Supervisor.ts`），将 `topDebates` 参与者全部纳入 `used` 集合，确保单个设计在同一 `TaskQueue` 批次中至多参与一场比赛；并在存在未交手对手时优先避免重复对阵。

### P0.2 打通休眠推理与上下文管线
- [x] **接入 `campaign.researchPlan`**：在 `src/main/engine/prompts/index.ts` 的 `goalContext()` 中结构化注入 `restatedGoal`、`focusAreas`、`derivedConstraints` 与 `evaluationRubric`。
- [x] **接入 `pathway.reactions` 反应网络**：在 `hostBlock()` 中将科学家维护的通路反应计量式（反应物 `<=>` / `=>` 产物）直接提供给所有 Agent。
- [x] **接入 `metaFeedback.ranking`**：将 `MetaReview` 给出的排序改进反馈从 `Supervisor` 透传至 `RankingAgent.match()` 与 `matchPrompt()`。
- [x] **激活全部 Co-Scientist 审查模式**：在 `Supervisor.planCycle()` 中轮换调度 `deep-verification`、`simulation`、`observation`、`tournament` 四类深度审查。

### P0.3 全靶点基因组核验与诚实的构建建议
- [x] **多靶点基因组核验**：升级 `ReflectionAgent.ts`，在 `full` / `deep-verification` 审查时提取 `design.interventions` 中的全部去重基因靶点（单次最多 6 个）并发调用 `codexomics.checkGene()`，汇总形成完整的 `geneEvidence`。
- [x] **全靶点引物设计与去伪存真**：升级 `Supervisor.ts`，仅在 `ctx.codexomics.available` 为真时调度 `augmentConstructs`，并为全部去重靶点（最多 6 个）批量获取引物；离线时不再伪造硬编码的 40 nt *E. coli* 模板建议。

### P0.4 凭据加密存储（Electron `safeStorage`）
- [x] 新增 `src/main/memory/SecretStore.ts`，封装 Electron `safeStorage`（macOS Keychain / Windows DPAPI / Linux libsecret），采用版本化密文格式 `enc:v1:<base64>`。
- [x] 在持久化 `settings.json` 前自动加密所有 Provider 的 `apiKey`（含默认 Key 及命名 `profiles`）以及 MCP `accessToken`，加载时自动透明解密。
- [x] 完全兼容旧版明文 `settings.json`（首次加载自动兼容，下次保存自动升级加密），并在无系统密钥链环境（如离线单元测试）下安全降级。

### P0.5 LLM 传输可靠性、Prompt Caching 与 Token 成本可观测
- [x] **Anthropic Prompt Caching**：在 `AnthropicClient.ts` 中将 `system` 以带 `cache_control: { type: 'ephemeral' }` 的结构化块发送，并在 `LLMUsage` 中采集 `cacheReadTokens` 与 `cacheCreationTokens`。
- [x] **OpenAI-Compatible 流式与重试增强**：
  - 对瞬态 HTTP `429` / `502` / `503` / `504` 增加带抖动的有界指数退避重试（尊重 `Retry-After` 响应头与 `AbortSignal` 取消信号）。
  - 支持 SSE（`text/event-stream`）流式响应解析与 usage 采集，同时无缝兼容标准 JSON 响应。
  - 将特定模型兼容逻辑抽离为独立能力辅助函数，避免硬编码散落。
- [x] **全链路 Token 统计、预算熔断与监控 UI**：
  - 在 `CampaignSnapshot` 中新增 `usage: UsageTotals`（含 `inputTokens`、`outputTokens`、`cacheReadTokens`、`cacheCreationTokens`、`calls` 及 `byAgent` 分角色统计，旧快照自动兼容回填），在 `EngineContext` 每次 LLM 调用完成后实时累计并通过 `usage-updated` 事件推送至前端。
  - 在 `ComputeBudget` 中新增可选的 `maxTotalTokens` 预算上限（向后兼容），超出预算时 Supervisor 自动安全收束。
  - 在研究监控台（`Dashboard.tsx`）中新增 Token 消耗与缓存命中统计展示，并同步完善中英文 i18n 文案。

### P0 验收标准
- `npm run check`（`typecheck` + `vitest` + `electron-vite build`）全部通过，零错误。
- 新增与更新自动化测试，完整覆盖：
  - 赛事配对无单轮重叠与 `LiteratureLibrary` 单例一致性；
  - `researchPlan`、`pathway.reactions`、`metaFeedback.ranking` 注入及 `observation`/`tournament` 审查调度；
  - 多靶点 CodeXomics 校验与离线不伪造引物；
  - `safeStorage` 加密往返与旧版明文配置迁移；
  - OpenAI-compatible 重试与 SSE 流式解析、Anthropic 缓存标记与 Token 统计/预算熔断。

---

## 4. P1 阶段 — 知识复利、引文防幻觉与通用工具生态（已完成）

> 状态：**已完成** — 已通过 `npm run check` 全量验证（`typecheck` + 26 个测试文件共 194 项测试 + `electron-vite build`）。

### P1.1 自动化引文核验与论点蕴含检查（Claim-Evidence Grounding）
- [x] 将自动化引文核验（`src/main/reference/citationVerifier.ts`）前置接入 `ReflectionAgent`（`full` / `deep-verification`）：自动对照本地项目文献库、Crossref（DOI 与标题检索）及 Europe PMC 核查每条 `design.citations`（输出 `verified` / `metadata-mismatch` / `unverified` / `contradicted` 状态并写入评审上下文）。
- [x] 在 `DesignsExplorer` 与导出的 `experimentBrief` 中显式呈现引文核验徽章与解析 DOI。

### P1.2 三级知识作用域与混合检索（Hybrid RAG）
- [x] 扩展知识库为三级结构：**项目/通路级（Project/Pathway）→ 跨项目底盘级（Chassis/Host）→ 实验室全局级（Lab Global）**，在 `KnowledgeEntries.tsx` 中支持一键将已验证的项目经验沉淀为底盘或实验室先验（`promoteKnowledgeEntry`）。
- [x] 升级 `KnowledgeRetrieval`，采用 **严格 BM25 + 生物基因/酶同义词展开（`src/shared/bioSynonyms.ts`）+ TF-IDF 余弦相似度（RRF 倒数排名融合）** 的混合检索策略，显著提升异名靶点召回率。
- [x] 强化 `evidenceGraph.ts` 的生物实体归一化，并将证据图谱中的邻接实测结果（`evidenceSummaryForDesign`）反向注入 `ReflectionAgent` 与 `EvolutionAgent` 推理上下文。

### P1.3 通用 MCP 注册中心与受控 Agent Tool-Use
- [x] 将 `McpManager` 扩展为**通用 MCP Server Registry**（`settings.mcp.servers`），同时支持 `stdio` 本地进程与 `streamable-http` 远程服务、凭据加密、动态工具发现及分角色/分工具白名单策略。
- [x] 实现有界多步 Tool-Use（ReAct）引擎（`src/main/engine/ToolLoop.ts`）并接入 `GenerationAgent`、`ReflectionAgent` 与 `EvolutionAgent`（未配置扩展工具时零额外 LLM 开销）。

### P1.4 存储引擎迁移至 SQLite（WAL + FTS5）与便携 `.scs` 归档包
- [x] 在 `Store` 内落地嵌入式 SQLite（`node:sqlite` WAL + FTS5）引擎（`src/main/memory/SqliteStorage.ts`），支持旧版 `snapshot.json` 自动无损迁移与跨项目 FTS5 BM25 全文检索（`searchGlobalKnowledge`）。
- [x] 新增便携式 `.scs` 项目归档导出与校验导入（`src/main/memory/ProjectArchive.ts`），自动重映射嵌套记录 ID，并在 `Campaigns.tsx` 提供导入/导出入口。

---

## 5. P2 阶段 — 计算生物学硬核验证与实验科学化

### P2.1 混合神经-符号代谢验证引擎（GEM / FBA / 热力学 MDF）（PR-A 已完成）
- [x] 构建双层确定性验证引擎（`src/main/simulation/`）：零依赖纯 TS 两阶段单纯形 LP 求解器（`LpSolver.ts`）、覆盖 6 大内建底盘的中心碳代谢化学计量模型库（`CoreModels.ts`）、集成 FBA 生长比/必需基因/合成致死/电子守恒产率上限/热力学 MDF 瓶颈定位的校验器（`MetabolicVerifier.ts`），以及可选的本地 Python COBRApy/GEM Sidecar 适配器（`GemSidecar.ts` + `scripts/metabolic_sidecar.py`）。
- [x] 将确定性仿真结果接入 `ReflectionAgent`（`full` / `deep-verification` / `simulation`）、`designToText()`、`DesignsExplorer.tsx`（支持单方案即时仿真）及 `experimentBrief` 导出报告。
- [x] 升级 `src/main/reference/metabolicReference.ts` 与 `MetabolicReference.tsx`，支持动态 KEGG 通路（`mapXXXXX`）/反应（`RXXXXX`）/EC 号查询、关键词目录检索（`searchMetabolicDatabase`）及一键导入至当前候选通路反应网络。

### P2.2 覆盖率驱动搜索、帕累托前沿与不确定度排序（PR-A 已完成）
- [x] 实现 MAP-Elites 质量-多样性覆盖网格（`src/main/engine/CoverageGrid.ts`），联合代谢机制类别 × 改造复杂度与 `researchPlan.focusAreas` 缺口动态引导 `Supervisor` 与 `GenerationAgent` 探索。
- [x] 实现不确定度感知的 OpenSkill $(\mu, \sigma)$ 评分回放与同轮不相交的信息增益赛程配对（`src/main/engine/tournament/Rating.ts`），完整保留原有确定性 Elo 权重回放。
- [x] 实现多目标帕累托前沿与正交湿实验批次组合推荐（`src/shared/pareto.ts`），并在 `DesignsExplorer.tsx` 提供一键批量列入清单能力。
- [x] 升级 `ProximityAgent` 为生物实体归一化 + 余弦混合相似度，并在 `RankingAgent.ts` 与 `TournamentConfigEditor.tsx` 中新增可选的三阶段分离上下文多智能体对抗辩论（`debateStyle = 'multi-agent'`）。

### P2.3 真实菌株基因型谱系、批量实验导入与 DoE 自动设计（PR-B 已完成）
- [x] 引入 `StrainInstance` 持久化模型（`Store`、`ProjectArchive`、`Engine`、IPC 及 `Supervisor.empiricalPriors` 经验注入）与 `src/shared/strainLineage.ts`，记录真实湿实验亲本→子代增量基因型树并自动分解单基因边际效应及协同/拮抗上位性交互。
- [x] 实现 CSV/TSV 批量发酵与孔板测定数据解析器（`src/shared/batchImport.ts`），支持对照配对的 Welch 双尾 t 检验、`mean ± SD`、碳收率与比生产速率自动汇总，并在 `LineageDoePanel.tsx` 提供导入预览。
- [x] 实现 **DoE 自动试验矩阵生成器**（`src/shared/doe.ts`：单因子拆解验证、Plackett-Burman 正交筛选、启动子 × RBS 组合网格）及防公式注入的 96 孔板布局 CSV 导出。

### P2.4 直通实验台的序列与构建包导出（Design → Build）（PR-B 已完成）
- [x] 实现按底盘宿主差异化的分子构建规划引擎（`src/shared/buildPack.ts`）：基于真实 FASTA 位点扫描 SpCas9 `NGG` sgRNA、按宿主同源臂规范截取真实同源臂并设计验证引物（未提供真实序列时严格标记 `sequenceRequired` 而绝不伪造碱基），在 `DesignsExplorer.tsx` 支持一键导出 **GenBank (`.gb`)**、**SBOL3 (`.sbol.json`)**、**FASTA** 及 **引物订购表 CSV**。
