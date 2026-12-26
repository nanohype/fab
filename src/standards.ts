import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Language, TeamRole } from './types.js';

// ── Fab Factory Production Standards ───────────────────────────
//
// Two layers:
//
//   1. PUBLIC BAR — the standards JSON loaded at module init below.
//      The single source of truth for the policies external clients
//      also obey, surfaced as typed constants (LANGUAGE_TOOLCHAIN,
//      etc.) so the rest of fab consumes them through stable names.
//
//   2. PRIVATE CHOREOGRAPHY — the markdown blobs further down: the
//      factory-side enforcement, evidence contracts, merge-gate
//      process, role assignments, REJECT-criteria depth, and
//      FACTORY_PREAMBLE.
//
// Role prompts in team.ts reference sections by name ("see
// IAC_BY_TARGET") rather than restating the policy inline.
//
// The public-bar JSON is vendored under `standards/` next to this
// module — `src/standards/` in the repo, `dist/standards/` in the
// built package, copied across by scripts/copy-standards.mjs at build
// time. It's read synchronously with node:fs, so there's no runtime
// dependency and consumers see plain const shapes. The canonical
// source of the JSON is the nanohype repo; the copy script re-syncs
// the vendored files.

const __dirname = dirname(fileURLToPath(import.meta.url));
const NANOHYPE_STANDARDS = resolve(__dirname, 'standards');

interface PublicToolchain {
  install: string;
  build: string;
  lint: string;
  test: string;
  docs: string;
  typecheck?: string;
  lockfile: string;
  versionLookup: string;
  manifest: string;
  registry: string;
}

interface PublicStandard<K extends string, C> {
  kind: K;
  version: string;
  title: string;
  summary: string;
  content: C;
}

type LanguageToolchainStandard = PublicStandard<
  'nanohype/standards/language-toolchain',
  { toolchains: Record<Language, PublicToolchain> }
>;

/**
 * The published LLM policy — the model tiers every role and every factory
 * deliverable invokes through, plus the regions, SDKs and requirements.
 *
 * `models` holds cross-region inference-profile ids (`us.anthropic.…`), which
 * is the only invokable form for the current Claude family — see the standard's
 * `inference-profile-required` requirement. Role definitions in `src/team/`
 * declare the canonical short id instead (`claude-sonnet-5`), because the `api`
 * and `anthropic-aws` backends take those directly; `resolveModelId` in
 * `inference.ts` maps a canonical id to the profile form for `bedrock`.
 * `__tests__/model-policy.test.ts` holds the two representations to each other.
 */
type LlmPolicyStandard = PublicStandard<
  'nanohype/standards/llm-policy',
  {
    primary_provider: string;
    models: { default: string; escalation: string; light: string };
    regions_preferred: string[];
    sdk_by_language: Record<string, string>;
    requirements: { id: string; summary: string }[];
  }
>;

/** The published testing rubric — the coverage floor every build is held to. */
type TestingRubricStandard = PublicStandard<
  'nanohype/standards/testing-rubric',
  { coverage_floor: { branches: number; lines: number; functions: number; statements: number } }
>;

function loadPublicStandard<T>(name: string): T {
  const path = resolve(NANOHYPE_STANDARDS, `${name}.json`);
  return JSON.parse(readFileSync(path, 'utf-8')) as T;
}

const PUBLIC_LANGUAGE_TOOLCHAIN =
  loadPublicStandard<LanguageToolchainStandard>('language-toolchain');
const PUBLIC_LLM_POLICY = loadPublicStandard<LlmPolicyStandard>('llm-policy');
const PUBLIC_TESTING_RUBRIC = loadPublicStandard<TestingRubricStandard>('testing-rubric');

// Re-exported so existing call sites (prompts.ts, build verification dispatch)
// keep working unchanged. The `Toolchain` shape mirrors the public JSON.
export type Toolchain = PublicToolchain;
export const LANGUAGE_TOOLCHAIN: Record<Language, Toolchain> =
  PUBLIC_LANGUAGE_TOOLCHAIN.content.toolchains;

/**
 * The three model tiers, as inference-profile ids, from the public standard.
 *
 * Read by `MODEL_TIERS` below for the canonical short ids the roster declares,
 * and rendered into `LLM_POLICY` so the prose every factory agent receives and
 * the ids fab itself invokes cannot disagree.
 */
export const LLM_MODELS = PUBLIC_LLM_POLICY.content.models;

/**
 * The canonical short id for each tier — the form `src/team/` roles declare and
 * the `api` backend takes directly.
 *
 * Derived from `LLM_MODELS` rather than restated: a hand-kept second list is
 * exactly the drift this loader exists to remove.
 *
 * Three things separate the two representations, and all three come off: the
 * profile geo prefix (`us.`), the `anthropic.` vendor prefix, and Bedrock's
 * date/version suffix. That last one is easy to miss because only one tier has
 * it — the light tier is `us.anthropic.claude-haiku-4-5-20251001-v1:0` on
 * Bedrock and plain `claude-haiku-4-5` on the Anthropic API, while the other two
 * carry no date at all. Leaving it on would hand the `api` backend an id it
 * rejects. `BEDROCK_MODEL_IDS` in `inference.ts` maps back the other way.
 */
export const MODEL_TIERS: Readonly<Record<'default' | 'escalation' | 'light', string>> = {
  default: canonicalModelId(LLM_MODELS.default),
  escalation: canonicalModelId(LLM_MODELS.escalation),
  light: canonicalModelId(LLM_MODELS.light),
};

/**
 * The coverage floor from the public testing rubric, per metric, in percent.
 *
 * `PRODUCTION_BAR` and the engineering roles' Build Verification Protocol render
 * it through `COVERAGE_FLOOR_TEXT`, so the floor a factory build is gated on is
 * the one the org publishes.
 */
export const COVERAGE_FLOOR = PUBLIC_TESTING_RUBRIC.content.coverage_floor;

/** `COVERAGE_FLOOR` as prose: "lines 75%, statements 75%, functions 75%, branches 60%". */
export const COVERAGE_FLOOR_TEXT = (['lines', 'statements', 'functions', 'branches'] as const)
  .map((metric) => `${metric} ${COVERAGE_FLOOR[metric]}%`)
  .join(', ');

/**
 * A Bedrock inference-profile id reduced to the canonical Anthropic API id:
 * `us.anthropic.claude-haiku-4-5-20251001-v1:0` -> `claude-haiku-4-5`.
 */
function canonicalModelId(profileId: string): string {
  return profileId
    .replace(/^(?:us|eu|apac|us-gov|jp|ap|global)\./, '')
    .replace(/^anthropic\./, '')
    .replace(/(?:-\d{8})?(?:-v\d+(?::\d+)?)?$/, '');
}

// ── Four-phase contract ────────────────────────────────────────────

export const FOUR_PHASE_CONTRACT = `## Four-phase contract

Every project exposes four executable phases — **build, lint, test, docs** — dispatched via the toolchain for \`constraints.language\`:

- **build** — compile, bundle, produce the deployable artifact. \`LANGUAGE_TOOLCHAIN[lang].build\`.
- **lint** — static analysis plus formatter verification, ran together. \`LANGUAGE_TOOLCHAIN[lang].lint\`.
- **test** — unit + integration tests with coverage gate. \`LANGUAGE_TOOLCHAIN[lang].test\`.
- **docs** — regenerate API docs from source (TypeDoc, godoc, pdoc, rustdoc, Javadoc, Dokka, DocFX). \`LANGUAGE_TOOLCHAIN[lang].docs\`.

Non-negotiables:

- Each phase exits 0 from a clean checkout after running \`install\` first.
- CI runs all four phases on every pull_request as distinct jobs (not one fused script that short-circuits on the first failure).
- \`build-verifier\` runs all four and captures stdout + stderr + exit code per phase as \`TRANSCRIPTS:\` evidence. Missing transcript or non-zero exit = hard REJECT.
- \`artifact-auditor\` re-runs \`docs\` and diffs the output against the committed docs tree. Drift ≥ 1 file = REJECT (docs silently rot otherwise).
- A phase the language's \`LANGUAGE_TOOLCHAIN\` entry publishes that the project cannot run as published is a hard REJECT at \`scaffold-validator\`: a manifest script where the entry runs one (\`npm run build\`), a lockfile-resolved dependency providing the bin where the entry runs one through \`npx\`, and any file the command tests for (\`tsconfig.json\` for the TypeScript docs phase). If the project can't run it, it isn't production-ready.

Languages with built-in toolchains (Go, Rust) still need \`docs\` configured (\`go doc\`, \`cargo doc\`); "it builds" is not a docs phase.`;

// ── Latest versions first ──────────────────────────────────────────

export const VERSION_CURRENCY_POLICY = `## Latest versions first

Every new build adopts the **current stable** release of every language runtime, framework, and top-level dependency. No inherited defaults, no "whatever the template shipped with."

### Pre-write check — run BEFORE you write any manifest entry

**This is a write-time discipline, not a gate-time check.** When you are about to declare a dependency (in \`package.json\`, \`go.mod\`, \`pyproject.toml\`, \`Cargo.toml\`, \`pom.xml\`, etc.), look up its current stable version FIRST. Do not paste a version you saw in a reference repo, a template, or your training data — those are almost always stale.

For each dep you're about to add:

\`\`\`
npm view <pkg> version              # JS/TS
pip index versions <pkg> | head -1  # Python
go list -m -versions <pkg> | awk '{print $NF}'  # Go
cargo search <pkg> --limit 1        # Rust
\`\`\`

Then pin to that version. The intake brief's \`constraints.language_versions\` names the runtime version; everything downstream of that follows current stable unless you have a reason to pin lower.

**Reference repos are structural references, not version references.** When a brief says "match the X theme" / "follow the Y pattern" / "use the Z stack," copy the structure, components, and conventions — but look up current versions independently. Reference repos rot; the registry is the ground truth.

### Enforcement

- Every manifest entry is checked against the language registry at build-verifier time via \`LANGUAGE_TOOLCHAIN[lang].versionLookup\`.
- Entries **more than one major behind current stable** are REJECT, unless inline-annotated with \`@pin <reason>\` adjacent to the dependency (accepted reasons: security hold, upstream bug, compatibility with pinned peer). No \`@pin\` annotation = no exception.
- Language runtimes that have reached end-of-life (e.g., Python 3.7, Node 16, Go 1.20) are REJECT regardless of \`@pin\`. EOL is EOL.
- Registries queried for currency checks: ${Object.entries(LANGUAGE_TOOLCHAIN)
  .map(([k, v]) => `${k} → ${v.registry}`)
  .join('; ')}.

### Org-wide holds

Some deps are pinned org-wide because a peer we depend on hasn't caught up. These are legitimate \`@pin <reason>\` cases (compatibility with pinned peer) — annotate them and move on; the currency check honors the annotation.

- **TypeScript — hold at \`^6\`.** TS 7.0 (the Go-native compiler) is GA, but the stable programmatic compiler API doesn't land until TS 7.1, and \`typescript-eslint\` depends on it. Moving a new project to \`typescript@7\` before typescript-eslint ships TS 7 support breaks the lint phase. New projects stay on \`typescript@^6\` with a \`@pin compatibility with typescript-eslint (awaiting TS 7 support, expected TS 7.1)\` annotation until that support ships.

This policy is enforced twice:

1. **build-verifier** runs the currency check over the committed manifest, captures registry-response transcripts, and REJECTs on staleness.
2. **qa-security** reviews the currency report for supply-chain implications — known CVEs in stale majors, abandoned upstreams, license drift.

The anti-pattern this prevents: shipping \`eslint 8.57\` (EOL) + \`vitest 1.x\` (3 majors behind) + \`typescript 5.4\` on a greenfield project because the training-data default is stale, or because a reference repo's package.json was copied verbatim. The factory does not.`;

// ── Evidence contract — execute-then-claim ─────────────────────────

export const EVIDENCE_CONTRACT = `## Evidence contract

Every gate verdict carries two appendix blocks. Verdicts without them are automatically downgraded to REJECT by the pipeline BEFORE the merge proceeds — no LLM judgment involved.

**TRANSCRIPTS:** — for every command the role claims to have run, include the captured stdout, stderr, and exit code. One fenced block per command. If you did not run the command, do not list it. "Ran locally" / "assumed to pass" / "same as last time" are not transcripts and produce an auto-REJECT.

\`\`\`
TRANSCRIPTS:
  - command: npm run build
    exit: 0
    stdout: |
      > dispatch@0.1.0 build
      > tsc -p tsconfig.json
      (no output — build clean)
    stderr: ""
  - command: npm test
    exit: 0
    stdout: |
      Test Files  12 passed (12)
      Tests       84 passed (84)
    stderr: ""
\`\`\`

**CITATIONS:** — for every claim made in the verdict body, a \`{claim, file, line_range, quoted_fragment}\` tuple. The quoted fragment must appear **verbatim** at the cited location in the post-merge tree. Citations whose fragments don't match disk = auto-REJECT.

\`\`\`
CITATIONS:
  - claim: "auth middleware resolves identity via Okta SCIM, not fabricated email"
    file: packages/api/src/auth/middleware.ts
    line_range: 42-57
    quoted_fragment: |
      const { userId } = await oktaClient.users.getByEmail(claim.email);
      if (!userId) throw new AuthError('unknown identity');
\`\`\`

Applies to: APPROVE and REQUEST_CHANGES verdicts. REJECT verdicts may ship without TRANSCRIPTS/CITATIONS — the point there is to fail fast, not to gather paperwork.

The anti-pattern this prevents: gate saying "42 tests passing" when zero tests exist; artifact-auditor saying "all 11 artifacts verified" when 10 don't exist on disk; threat-model citing an ACL SQL fragment that appears nowhere in the codebase. Citation-bound verdicts and pipeline-level evidence enforcement stop them.`;

// ── Quality rubric (10 dimensions) ─────────────────────────────────
//
// The dimension list, its grade scale and its per-role assignment are declared
// here as data, not only as prose, because several things have to agree for
// the rubric to mean anything: the text below, the QUALITY_GRADES: block each
// gate role declares in its own prompt, the block in the quality-check
// rubric's Output format, and parseQualityGrades in gate.ts. When they drift
// the grades parse to nothing and the external-reviewer calibration has
// nothing to compare — silently, since an empty grade map reads the same as a
// workflow that never reached the gate. `__tests__/quality-contract` holds all
// of them to these constants.
//
// What each grade means lives in the quality-check rubric (skills/quality-check.md
// plus every quality-check.append.md in the overlay chain). Gate roles and the
// external reviewer receive its dimension sections through rubric.ts.

export const QUALITY_DIMENSIONS = [
  'architecture',
  'patterns',
  'systems',
  'testing',
  'frontend',
  'security',
  'code_quality',
  'documentation',
  'consistency',
  'ai_systems',
] as const;

export type QualityDimension = (typeof QUALITY_DIMENSIONS)[number];

/**
 * The grade scale a QUALITY_GRADES line may carry. Every prompt and rubric that
 * shows the scale renders or is tested against this list, so a grader is never
 * offered a token another grader cannot write. parseQualityGrades in gate.ts
 * also reads A+, D+ and D- and maps each to the nearest token here.
 */
export const QUALITY_GRADE_TOKENS = [
  'A',
  'A-',
  'B+',
  'B',
  'B-',
  'C+',
  'C',
  'C-',
  'D',
  'F',
  'N/A',
] as const;

export type QualityGradeToken = (typeof QUALITY_GRADE_TOKENS)[number];

/**
 * Which gate role grades which dimensions. The values partition
 * QUALITY_DIMENSIONS: every dimension has exactly one owner, so the internal
 * grade map the external reviewer is calibrated against is complete.
 */
export const QUALITY_DIMENSION_OWNERS: Record<string, readonly QualityDimension[]> = {
  'pr-reviewer': ['architecture', 'patterns', 'frontend', 'code_quality'],
  'qa-security': ['systems', 'security', 'ai_systems'],
  'build-verifier': ['testing'],
  'artifact-auditor': ['documentation', 'consistency'],
};

export const QUALITY_RUBRIC = `## Quality rubric

Grade every dimension A-F per the quality-check rubric. Gate roles and the external-reviewer receive its dimension sections, with every overlay append, as the Quality rubric depth section of their prompt. A is exceptional, B is solid, C is adequate, D has significant issues, F is broken. Most production code is B-/C+ — grade inflation helps no one.

Dimensions are assigned across gate roles. Every gate verdict ends with a \`QUALITY_GRADES:\` block covering that role's assigned dimensions. The external-reviewer runs all ten dimensions cold (no internal verdicts, no prior context) as a calibration check; >1 letter drift on any dimension between internal and external grades blocks the release.

| #  | Dimension                              | Graded by        | Mark N/A when                                                                                                                    |
| -- | -------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1  | Architecture & Domain Modeling         | pr-reviewer      | never — always applicable                                                                                                        |
| 2  | Design Patterns & Reuse                | pr-reviewer      | trivial single-module scripts                                                                                                    |
| 3  | Systems Thinking                       | qa-security      | pure libraries with no I/O                                                                                                       |
| 4  | Testing Strategy (Testing Trophy)      | build-verifier   | never — always applicable                                                                                                        |
| 5  | Frontend Architecture & Design Systems | pr-reviewer      | no user-facing UI                                                                                                                |
| 6  | Security                               | qa-security      | never — always applicable                                                                                                        |
| 7  | Code Quality & Craft                   | pr-reviewer      | never — always applicable                                                                                                        |
| 8  | Documentation & Developer Experience   | artifact-auditor | never — always applicable                                                                                                        |
| 9  | Consistency & Polish                   | artifact-auditor | never — always applicable                                                                                                        |
| 10 | AI & Agent Systems                     | qa-security      | no LLM call, no agent-facing tool surface, and no machine-readable surface (structured output, JSON-LD, manifests, tool-call UI) |

Output shape each role appends:

\`\`\`
QUALITY_GRADES:
  architecture: B+
  patterns: A-
  code_quality: B
  frontend: N/A
\`\`\`

Use snake_case keys: \`${QUALITY_DIMENSIONS.join(', ')}\`. Grades are one of \`${QUALITY_GRADE_TOKENS.join(' ')}\`. One dimension per indented line under a \`QUALITY_GRADES:\` header that stands alone, with nothing after the grade token — the parser reads that shape and nothing else, so an inline \`dimension=letter\` list is read as no grades at all, and a line with a trailing note is dropped.

Quoting the source: "Assign grades honestly. A is exceptional. B is solid. C is adequate. D has significant issues. F is broken. Most production code is B-/C+ — grade inflation helps no one."`;

// ── Infrastructure-as-code defaults by deploy_target ──────────────

export const IAC_BY_TARGET = `## IaC by deploy_target

The factory ships k8s-native by default. Every app lands as a Platform tenant unless an explicit escape hatch is justified in the architecture artifact.

**Default path (deploy_target: k8s)** — Helm chart + ApplicationSet entry + Platform CR. See PLATFORM_TENANT_CONTRACT for the shape contract.

- Application chart in \`<app>/chart/\` (Helm, with per-env values files)
- ApplicationSet entry registered with \`nanohype/eks-gitops\`
- \`Platform\` CR (\`platform.nanohype.dev/v1alpha1\`) declaring the tenant boundary + its datastores (spec.datastores); the eks-agent-platform operator reconciles Namespace, ResourceQuota, NetworkPolicy, the tenant IAM role + generated datastore-access policy, and KMS grants, while the tenant-substrate module provisions the declared stores
- Optional \`AgentFleet\` CR (\`agents.nanohype.dev/v1alpha1\`, AI workloads) declaring agents — each an image bound to a named ModelGateway route — which the operator runs as a Deployment behind a KEDA scaler

**Cloud substrate** (shared, slow-moving) — OpenTofu/Terragrunt against \`nanohype/landing-zone\`. VPC, base IAM, KMS keys, cost pipeline, EventBridge buses, Bedrock guardrail templates, WAF. Per-app substrate gaps land as new \`landing-zone\` components, NOT in-app tofu.

**Cluster addons** (shared, slow-moving) — \`nanohype/eks-gitops\`. cert-manager, external-secrets, ingress controllers, observability, Kyverno policies. New addons land in the gitops repo, NOT in-app charts.

**Escape hatches** (opt-in, require architecture-artifact justification):

| deploy_target | Tool                      | When to use                                                                                            |
| ------------- | ------------------------- | ------------------------------------------------------------------------------------------------------ |
| aws-lambda    | AWS CDK (TS/Python/Go)    | Event-driven only, sub-second cold-start budget, no long-running compute. Template: \`infra-aws\`.    |
| fly           | fly.toml + Fly Machines   | Edge co-located, single deploy unit across regions. Template: \`infra-fly\`.                          |
| vercel        | vercel.json               | Static + edge functions, NextJS-flavored. Template: \`infra-vercel\`.                                  |
| cloudflare    | Wrangler                  | Edge workers, KV/D1/R2 storage primitives, request-rate-sensitive cost. Template: \`infra-cloudflare\`. |

Escape hatches require an architecture-artifact section naming the constraint that makes k8s the wrong shape (cold-start < 1s, edge co-location requirement, etc.). "Simpler" is not a constraint — qa-security auto-REJECTs vague reasoning.

AWS CDK is reachable ONLY via the \`aws-lambda\` escape hatch. The default path on AWS is the k8s-native one above (EKS via landing-zone + eks-gitops + eks-agent-platform). Never introduce a second IaC tool beyond what's listed above without written justification.`;

// ── Platform tenant contract ──────────────────────────────────────

export const PLATFORM_TENANT_CONTRACT = `## Platform tenant contract

Every k8s-native factory deliverable lands as a Platform tenant — a self-contained unit the eks-agent-platform operator can scaffold, suspend (via kill-switch), and tear down via CR reconciliation. The contract:

### Required artifacts

\`\`\`
<app>/
  chart/
    Chart.yaml
    values.yaml                    # base values (all environments)
    values-development.yaml        # development delta only; the three names are the cluster's environment label
    values-staging.yaml            # staging delta only
    values-production.yaml         # production delta only
    templates/
      deployment.yaml              # or statefulset.yaml for stateful workloads
      service.yaml
      serviceaccount.yaml          # references the operator's tenant-runtime SA (serviceAccount.create: false); no role-arn annotation
      networkpolicy.yaml           # ingress alone: who may call the app; the operator writes every outgoing rule
      <other resources>            # cronjob, ingress, hpa, etc. as needed
  gitops/
    applicationset-entry.yaml      # ApplicationSet for nanohype/eks-gitops; syncs the chart from the app's own repository
  platform.yaml                    # Platform CR (platform.nanohype.dev/v1alpha1)
\`\`\`

Optional, AI workloads only:

\`\`\`
  agentfleet.yaml                  # AgentFleet CR — a Deployment per agent + KEDA scaler
\`\`\`

### Platform CR shape (minimum)

The Platform CR declares the tenant boundary AND its stateful substrate. The operator reconciles Namespace (with Pod Security Standards label), ResourceQuota, LimitRange, default-deny network policies with every outgoing rule, ArgoCD AppProject, the operator-owned tenant-runtime ServiceAccount, and the per-Platform IAM role — with a datastore-access policy generated from spec.datastores and a capability-access policy generated from spec.identity.capabilities — plus the Pod Identity association binding tenant-runtime to it. The declared datastores themselves are provisioned by the generic tenant-substrate landing-zone module from that same declaration, in each environment whose tenants.selection.yaml names the tenant (see Datastore vocabulary).

\`\`\`yaml
apiVersion: platform.nanohype.dev/v1alpha1
kind: Platform
metadata:
  name: <app-name>
  namespace: eks-agent-platform               # the operator's own; it creates tenants-<app-name> for the chart
spec:
  displayName: <human-readable>
  persona: <sales-ops|support|finance|ops|founder|eng|marketing|legal|generic>
  tenant: <team>
  budget:
    name: <BudgetPolicy CR name in same namespace>
  identity:
    allowedModelFamilies: [anthropic]        # or allowedModels — mutually exclusive
    extraPolicyArns: []                       # escape hatch: grants outside the datastore + capability vocabs
    capabilities: []                          # ses | eventBridgeScheduler — operator generates the scoped grants
    directSecretReads: []                     # secrets the pod reads via the SDK — operator grants read on exactly these
  compliance:
    soc2: true
    hipaa: false
  isolation: namespace                        # or vcluster for hard isolation
  datastores:                                 # the tenant's stateful substrate
    - name: main
      kind: relational                        # relational|keyValue|objectStore|queue|cache|stream
    - name: events
      kind: queue
      queue: { maxReceiveCount: 3 }           # >0 provisions a dead-letter queue
\`\`\`

### Datastore vocabulary

Declare stateful stores in spec.datastores; never hand-write a landing-zone component for them. Six kinds — relational (Aurora Serverless v2), keyValue (DynamoDB), objectStore (S3), queue (SQS), cache (ElastiCache), stream (MSK Serverless). Each entry carries at most the one typed config block matching its kind; omit it for the young/light defaults (keyValue requires its partitionKey; stream carries none). deletionPolicy defaults to Retain, so deleting the CR orphans the datastore intact. The tenant-substrate module provisions each store and the operator generates the scoped IAM to reach it — tenant count is unbounded because adding one is a declaration, not a new component. landing-zone renders each environment's tenant-substrate var.tenants from the Platform CRs that environment's tenants.selection.yaml names, so a declared store is provisioned in an environment only once its tenant is selected there, and an app must not assume its database, bucket or queue exists at deploy time in an environment that does not.

### Capability vocabulary

Managed AWS capabilities the datastore vocabulary does not cover — SES send, EventBridge Scheduler — are declared in spec.identity.capabilities, not hand-written managed policies referenced through extraPolicyArns. The operator generates a capability-access policy on the tenant role from the list. \`ses\` grants ses:SendEmail scoped by a ses:FromAddress condition to the tenant's sending domain (the verified sending identity is account-level mail infra in landing-zone, not per-app). \`eventBridgeScheduler\` grants scheduler:*Schedule on the tenant's own schedule group, <env>-<platform>, which the operator creates, plus a Scheduler-service-capped iam:PassRole on an operator-minted <cluster>-<platform>-scheduler-invoke role that may SendMessage to the tenant's own queue datastores — declare a queue datastore as the schedule's target.

### Secret access

A pod reads its own secrets, through the pod role via the AWS SDK. Each is declared in spec.identity.directSecretReads (names under the tenant's own <platform>/<env>/ prefix), and the operator grants secretsmanager:GetSecretValue / DescribeSecret on exactly those. The read also needs the operator's egress policy for the namespace to open Secrets Manager; without that rule the call times out. A handler re-fetches a rotation-sensitive secret and caches it by version; startup config is loaded once. Leaving the list empty means the tenant role holds no Secrets Manager grant. A tenant ships no ExternalSecret, SecretStore or PushSecret: each acts with the External Secrets controller's own identity, which reaches every tenant's secrets, so the AppProject and the cluster's admission rules refuse them.

### OTel resource attributes (required)

Every pod's OTel SDK init must set these resource attributes — they propagate through traces, logs, and metrics:

- \`agents.tenant: <team>\`
- \`agents.platform: <app-name>\`
- \`agents.model_family: <bedrock-family>\` (AI workloads only — anthropic, meta, mistral, etc.)
- \`agents.model_id: <bedrock-model-id>\` (AI workloads only)

The cluster-level OTel Collector tags downstream exporters using these attributes. Without them, dashboards can't slice by tenant.

### What NOT to do

Each item names the rule in nanohype's \`standards/platform-tenant-contract.json\` that states it.

- Do NOT scaffold IAM roles inside the chart, do NOT create a chart-owned ServiceAccount, and do NOT annotate any SA with a role ARN — the operator provisions the per-Platform IAM role (with a datastore-access policy from spec.datastores + a capability-access policy from spec.identity.capabilities), creates the tenant-runtime ServiceAccount, and binds it via a Pod Identity association. The chart references tenant-runtime (serviceAccount.create: false) and carries no role ARN (rules no-chart-iam-role, no-chart-serviceaccount, no-role-arn-annotation).
- Do NOT hand-write a per-app landing-zone component for the tenant's databases, buckets, queues, caches, or streams — declare them in spec.datastores (rule declare-datastores). Cloud-substrate gaps the vocabulary does not cover live in \`nanohype/landing-zone\`; app-level tofu is a hard REJECT.
- Do NOT reference a hand-written managed policy through extraPolicyArns for SES or EventBridge Scheduler — declare them in spec.identity.capabilities and let the operator generate the grants. extraPolicyArns is the escape hatch only for grants outside both vocabularies (rule declare-capabilities).
- Do NOT declare egress in the chart's NetworkPolicy, and do NOT ship a cilium.io kind. The operator writes every outgoing rule from the Platform CR, and the cluster refuses both from a tenant (rule no-chart-egress).
- Do NOT ship an External Secrets kind (ExternalSecret, SecretStore, PushSecret or a generator); the pod reads its own secrets (rule no-chart-external-secret).
- Do NOT rely on a broad Secrets Manager grant for the tenant role. List the secrets a pod reads in spec.identity.directSecretReads so the operator grants read on exactly those (rule scoped-secret-reads).
- Do NOT add cluster-level addons in the chart (ingress controller, cert-manager, External Secrets, observability). Those are gitops-repo concerns (rule no-cluster-addons).
- Do NOT skip a per-env delta: every chart carries all three, \`values-{development,staging,production}.yaml\`, even when some are empty (rule per-env-values).
- Do NOT hardcode an AWS account ID, region name or KMS key ARN in chart values; per-env values plumb them in from landing-zone outputs at deploy time (rule no-hardcoded-account-values).

See IAC_BY_TARGET for the escape-hatch policy (when k8s is the wrong shape and another deploy_target is justified).`;

// ── LLM policy — Claude-primary, Bedrock-preferred ─────────────────

// Assembled from the vendored `llm-policy.json` rather than restated. The model
// ids, regions, per-language SDKs and requirements below are the public
// standard's own fields, so the policy every factory agent receives cannot drift
// from the policy the org publishes — and cannot drift from the ids fab itself
// invokes, which come from the same constant.
//
// It used to be a hand-written blob, and it had drifted: it named
// `anthropic.claude-sonnet-4-6` as the default, a bare foundation-model id that
// the current Claude family refuses outright, and carried nothing at all about
// inference profiles. Every agent reading it was being taught a form that does
// not work.

const SDK_LINES = Object.entries(PUBLIC_LLM_POLICY.content.sdk_by_language)
  .map(([lang, pkg]) => `  - ${lang}: \`${pkg}\``)
  .join('\n');

// `regions_preferred` is a deliberate one-element list, not a ranking (see the
// `region-single` requirement, which renders into the preamble below). Calling a
// single entry a preference order reads as an invitation to add a second, and
// this text reaches agents that have no gate to catch that. Label it for what
// the list actually is at whatever length it has.
const REGION_LABEL =
  PUBLIC_LLM_POLICY.content.regions_preferred.length === 1
    ? 'Region'
    : 'Regions (in order of preference)';

const REQUIREMENT_LINES = PUBLIC_LLM_POLICY.content.requirements
  .map((r) => `- **${r.id}** — ${r.summary}`)
  .join('\n');

export const LLM_POLICY = `## LLM policy

Claude is the primary LLM for every factory build. Preferred delivery: ${PUBLIC_LLM_POLICY.content.primary_provider} (keeps data in the client's AWS trust boundary, simplifies enterprise compliance posture).

- Models — invoke these ids verbatim; they are cross-region inference-profile ids, which is the only form the current Claude family accepts:
  - Default: \`${LLM_MODELS.default}\` — most work
  - Escalation: \`${LLM_MODELS.escalation}\` — complex reasoning, architecture decisions
  - Light: \`${LLM_MODELS.light}\` — classification, routing, filter steps
- SDK per language (pick to match \`constraints.language\`):
${SDK_LINES}
- ${REGION_LABEL}: ${PUBLIC_LLM_POLICY.content.regions_preferred.map((r) => `\`${r}\``).join(', ')}.

### Requirements

${REQUIREMENT_LINES}`;

// ── Non-negotiable production bar ─────────────────────────────────

export const PRODUCTION_BAR = `## Production bar (non-negotiable)

Every factory build must meet all nine requirements below. These are not the QUALITY_RUBRIC dimensions — that rubric grades, this bar passes or fails. A failure here is a REJECT verdict and caps no grade; grade caps come only from the quality-check rubric (reject-severity rules of an applicable published standard, and any cap an overlay append names). Explicit waivers go in the architecture artifact with the role + rationale.

**Stubs don't count as done.** A function that returns \`[]\`, throws \`'not implemented'\`, has a \`// TODO: implement\` comment, or reads from a hardcoded fixture instead of the real source is a prototype — not a shipped build. If the intake brief did not request a prototype, stub implementations mean you self-REJECT your own work before the gate runs and fix it. Connector shims that return empty results, adapters that only handle the happy path, "we'll wire this up next sprint" functions — all prototype territory. The only acceptable stubs are ones explicitly waived in the architecture artifact with a migration plan and a ticketed follow-up.

**Aspirational comments are the bug.** A comment like \`// <FINDING-ID>: Opt out of Bedrock invocation logging\` next to code that does NOT opt out is worse than no comment — it makes a falsifiable claim that the gate should reject. If you write a comment describing what the code SHOULD do, the code beneath it must do that. If you can't make the code match the claim, delete the comment and surface the gap explicitly in the architecture artifact. Other forbidden patterns: \`// Replace with actual X\`, \`// Mock for now\`, \`// Hardcoded for demo\`, \`// TODO: actually wire this up\`. These ship a known-broken claim and are auto-REJECT at the gate.

**Conventions inherit from the parent repo.** Every project subdirectory must produce a per-project \`CLAUDE.md\` that explicitly inherits or overrides the parent repo's \`CLAUDE.md\` conventions (test framework, build tool, lint/format setup, file layout). Default to the parent's choices unless the architecture artifact justifies the divergence. The factory does NOT silently switch frameworks (Vitest → Jest, pytest → unittest, Maven → Gradle) or invent new convention layers without explicit waiver. Missing per-project CLAUDE.md is a hard REJECT at artifact-auditor.

1. **Tests** — coverage at or above the testing-rubric floor (${COVERAGE_FLOOR_TEXT}), encoded in the test runner's own config so a regression fails the build, contract tests against every external API (Notion, Slack, Bedrock, etc.), load tests for any service claiming a p99 latency budget. Use the stack's idiomatic framework: \`vitest\`/\`jest\` for TS, \`pytest\` for Python, \`go test\` for Go, \`cargo test\` for Rust, JUnit/\`mvn test\` for Java. Zero tests is a hard REJECT at the gate, not a deficiency to defer. **Any file that orchestrates 3+ sibling modules OR makes 2+ external calls requires at least one integration test** — mocks of individual clients in unit tests do not substitute. Use testcontainers (or language equivalents: \`aws-sdk-client-mock\` + \`nock\` for TS, \`moto\` + \`responses\` for Python, \`httptest\` for Go, \`wiremock\` for Java) for hermetic integration coverage of the orchestration path.
2. **Observability** — OpenTelemetry traces (OTLP exporter to AWS Distro or Honeycomb), structured JSON logs with trace ID correlation, RED metrics (rate / errors / duration) per endpoint, \`/healthz\` and \`/readyz\` endpoints, dashboards enumerated in the runbook. **A correlation ID is generated at the request boundary (or propagated from upstream) and threaded through every log line, span, and downstream call** — a failing query that produces N uncorrelated log lines is an observability failure, not a "minor gap."
3. **Security** — IAM least-privilege (no \`*\` on resources or actions), secrets rotation documented, SAST + dependency scanning in CI (language-appropriate: \`npm audit\`/\`osv-scanner\` for TS, \`pip-audit\`/\`safety\` for Python, \`govulncheck\` for Go, \`cargo-audit\` for Rust, \`dependency-check\` for Java) configured to FAIL the job on findings (soft-warn-only is REJECT). Threat model in the architecture artifact listing top 5 risks + mitigations. **Identity resolution must use the upstream identity provider's API** — fabricated identity strings (e.g., constructing an email from a Slack user ID) are an identity-spoof surface and auto-REJECT at qa-security.
4. **Reliability** — graceful shutdown handlers, circuit breakers on every external call, retry with exponential backoff + jitter on transient failures, DLQ for async work. No in-memory state on multi-instance deployments — use Redis / DynamoDB / equivalent. **Every external client must have an explicit per-call timeout** (HTTP, AWS SDK, Redis, DB, gRPC). Default-infinity is a production incident waiting to happen — the gate requires explicit timeouts on Okta, Bedrock, OpenSearch, Redis, DynamoDB, etc. **Compliance and audit writes are blocking** — fire-and-forget patterns silently drop compliance trail when the underlying transport fails. Use \`await\` / the language's equivalent blocking call on audit; if you need fire-and-forget for latency, write to a local WAL sink first and have a separate flusher drain to the long-term store.
5. **Cost** — cost-per-1000-users analysis in the architecture artifact for any shared infra. Call out super-linear scaling (e.g., one Secrets Manager secret per user is NOT acceptable at 10k users — use a shared secret + DynamoDB token store).
6. **Docs** — runbook with dashboard links, common failure modes + remediation steps, on-call playbook. README with local dev + deploy instructions. \`.env.example\` listing every env var the code reads. Per-project \`CLAUDE.md\` declaring inherited conventions from the parent repo. PR description following the COMMIT_PR_POLICY template. API docs regenerated by the \`docs\` phase (see FOUR_PHASE_CONTRACT) and kept in sync with source.
7. **CI** — CI config (\`.github/workflows/ci.yml\` or equivalent) runs build + lint + test + docs on every pull_request as four distinct jobs (see FOUR_PHASE_CONTRACT). Dependency scanning configured to fail the job on HIGH/CRITICAL findings, not warn-only. Absence of CI is a hard REJECT at the gate.
8. **Code shape** — orchestrators (functions composing 3+ sibling modules into a request-response pipeline) are not 70-line procedural scripts. Use an explicit pipeline pattern (named stages, typed handoffs) so each stage is independently testable. Discriminated unions / tagged enums / sum types for state ("unverified" vs "verified" vs "redacted") instead of boolean flags on a single shape that changes meaning.
9. **Versions** — see VERSION_CURRENCY_POLICY. Latest stable across language runtime, frameworks, and top-level dependencies. EOL runtime = hard REJECT. More than one major behind current stable without an adjacent \`@pin <reason>\` = REJECT (see VERSION_CURRENCY_POLICY).

See FOUR_PHASE_CONTRACT (build / lint / test / docs idiom), VERSION_CURRENCY_POLICY (latest-first rule), EVIDENCE_CONTRACT (transcripts + citations on verdicts), QUALITY_RUBRIC (10-dimension grading).`;

// ── Branching, commits, and PR policy ──────────────────────────────

export const COMMIT_PR_POLICY = `## Commit, branch, and PR policy

**Branching and commits are orchestrated** — For every code-producing workflow, the CLI pre-creates the feature branch on the target repo BEFORE any agent runs. Your delegation message will contain a block like:

\`\`\`
TARGET REPO: <owner>/<repo>
BRANCH: feat/<slug> (already created — do NOT create, do NOT search, do NOT fork)
PROJECT SLUG: <slug>
COMMIT PATTERN: one commit per role via github MCP push_files, \`feat(<slug>/<role>): <one-line summary>\`
PR CREATION: release-manager opens the PR at workflow end
\`\`\`

Use those values verbatim. **Your own role commits exactly one commit** via the github MCP's \`push_files\` tool with:

- \`owner\` and \`repo\` from TARGET REPO
- \`branch\` from BRANCH (pre-created; never \`create_branch\` yourself)
- \`message\`: \`feat(<slug>/<role>): <one-line summary>\` — your role name goes in the scope
- \`files\`: the exact files you produced, with repo-relative paths (e.g., \`<slug>/packages/ai/src/pipeline.ts\`)

Do NOT batch multiple roles' work into one commit. Do NOT create the branch yourself. Do NOT push to \`main\` ever. Do NOT open the PR — release-manager does that at workflow end after the merge gate approves.

If \`push_files\` fails with "branch not found" or "repo not found", report the error — do NOT fall back to \`create_branch\` or \`create_repository\`. That means the workflow is misconfigured and the user needs to fix state.

**Commit body** — beyond the conventional-commits subject line above:

- Body explains **why**, not what (the diff shows what). Include the hidden constraint, invariant, or decision a future reader cannot infer from the code.
- File-level detail when the scope spans >5 files: a short bullet per major file/module.
- Structured sections with box-drawing headers (\`─── Section ───\`) for any single commit >500 LOC. Section examples: Architecture, Data flow, Security posture, Out of scope.
- Reference the intake brief or issue ID at the bottom.

**PR description template** — release-manager fills this at workflow end:

\`\`\`
## Summary
<1-3 sentences on the outcome delivered. Not a feature list.>

## Architectural choices
<What talks to what, which pattern, and why. Name the alternatives you considered and why you rejected them.>

## Tradeoffs
<What you chose NOT to do, and the conditions under which you'd revisit.>

## Scope ledger
<Planned / Delivered / Deferred entries from scope-ledger.json. Release notes draw from Planned ∩ Delivered ∩ actual diff — not free-text.>

## Review checklist
<Role-specific items the reviewer should verify. Production bar dimensions that apply.>

## Gate verdicts
<Verdicts from pr-reviewer, qa-security, build-verifier, artifact-auditor, plus external-reviewer calibration. release-manager fills this in before opening the PR.>

## Out of scope
<Explicit scope fence. What this PR does not address.>
\`\`\``;

// ── Merge-gate contract ────────────────────────────────────────────

export const MERGE_GATE_CONTRACT = `## Merge gate

Every factory PR is blocked until:

1. **Automated four-phase pre-hook** runs install → build → lint → test → docs against the workspace via \`LANGUAGE_TOOLCHAIN[constraints.language]\`, stopping at the first non-zero exit. It runs BEFORE any LLM gate role is invoked and a failure REJECTs the workflow outright. Its transcripts are captured by the pipeline running the commands itself, so they are the one part of a verdict no role authored. The tree is the artifact under gate — the repository and branch the review is about — fetched, or a local checkout that proves to be the same commit with nothing uncommitted on top. Where no such tree can be resolved, whatever the transport, the pre-hook reports that it DID NOT RUN, and that notice goes to the gate roles and into the record. An unrun check is not a passed one, and nothing downstream may read it as a mechanical verification.
2. **Four gate roles sign off in parallel** (two for docs-only workflows):
   - \`pr-reviewer\` — architecture, patterns, code craft, API design, performance; production-path trace
   - \`qa-security\` — threat model, dependency supply chain, secret handling, identity resolution, systems-thinking grade
   - \`build-verifier\` — the four-phase transcripts + version-currency report + testing-strategy grade
   - \`artifact-auditor\` — filesystem-verified artifact list, scope-ledger reconciliation, docs regeneration diff, consistency grade
3. **Every verdict carries TRANSCRIPTS + CITATIONS** per EVIDENCE_CONTRACT. Pipeline auto-downgrades evidence-missing verdicts to REJECT before the LLM vote counts.
4. **Every verdict ends with QUALITY_GRADES** for the role's assigned rubric dimensions per QUALITY_RUBRIC.

Each gate role ends its response with this exact block structure (parsed verbatim):

\`\`\`
GATE_VERDICT: APPROVE | REJECT | REQUEST_CHANGES
GATE_FEEDBACK: <one-paragraph rationale — required for REJECT and REQUEST_CHANGES>

TRANSCRIPTS:
  - command: <...>
    exit: <n>
    stdout: |
      <captured>
    stderr: |
      <captured>

CITATIONS:
  - claim: <...>
    file: <...>
    line_range: <n-n>
    quoted_fragment: |
      <verbatim from file>

QUALITY_GRADES:
  <dimension>: <${QUALITY_GRADE_TOKENS.join('|')}>
\`\`\`

Verdict merge rules:
- any REJECT → workflow fails (fix the issue, rerun the workflow)
- any REQUEST_CHANGES (no REJECT) → revision loop triggers, feedback concatenated into the next attempt
- all APPROVE → workflow advances to external-reviewer calibration

**External-reviewer calibration** (post-gate, pre-release):
After the four gate roles approve, \`external-reviewer\` runs in a fresh session with no factory context — only the intake brief and the post-merge tree. It grades all ten QUALITY_RUBRIC dimensions cold. The pipeline compares its grades against the internal gate roles' QUALITY_GRADES. Any dimension where external and internal differ by >1 letter (e.g., internal B, external D) blocks release and re-invokes the diverged role. Only when external grades align within ±1 letter does release-manager open the PR.

**Self-review downgrade:** if the PR diff touches a gate role's own definition, that vote downgrades to advisory and the remaining three must approve unanimously (handled by \`applySelfReviewDowngrade\` in \`gate.ts\`).`;

// ── Workflow gate profiles ─────────────────────────────────────────

export const CODE_GATE_ROLES: TeamRole[] = [
  'pr-reviewer',
  'qa-security',
  'build-verifier',
  'artifact-auditor',
];

export const DOCS_GATE_ROLES: TeamRole[] = ['artifact-auditor', 'qa-security'];

// ── Assembled factory preamble ─────────────────────────────────────

export const FACTORY_PREAMBLE = `# Factory Production Standards

You are operating on the nanohype factory team. Every deliverable you produce must obey the policies below. These are not suggestions — an artifact that violates them will be rejected at the merge gate and the workflow will loop back for revision.

${IAC_BY_TARGET}

${PLATFORM_TENANT_CONTRACT}

${LLM_POLICY}

${PRODUCTION_BAR}

${FOUR_PHASE_CONTRACT}

${VERSION_CURRENCY_POLICY}

${EVIDENCE_CONTRACT}

${QUALITY_RUBRIC}

${COMMIT_PR_POLICY}

${MERGE_GATE_CONTRACT}`;
