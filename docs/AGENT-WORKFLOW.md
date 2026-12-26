# Agent workflow and skill routes

This repository owns the maintained tooling. Installed extensions, runtime
workspaces, source checkouts and private workflow backups have different roles.
Read the active checkout's instructions and check Git status before edits.
For an existing installation, preserve its runtime workspace, credentials,
receipts and unresolved-operation state when changing source entrypoints.

## Choose the task route

Use the [MCP operation index](../tools/modding/references/mcp-capabilities.md)
to select the owning workflow, check the exact inputs and distinguish read-only
tools from possible effects. The configured bridge exposes the actual session.
For a new adapter compare the offline registry with `tools/list` before using
a changed route. Resolve unknown, missing or altered tools before dependent work.

Use the matching installed skill when available. These names refer to workflow
skills, not extra authority or packages that must be installed to read this repo.
Without a matching skill, follow the linked maintained documentation and report
missing capabilities rather than inventing another implementation.

| Requested work | Skill | Maintained route |
| --- | --- | --- |
| Read Vortex profiles, mods, downloads, conflicts or dialogs | `vortex-nexus-api-audit` | Native curated MCP tools; bridge fallback; [adapter](../tools/modding/vortex-agent/README.md) |
| Inspect or advance a newly observed collection wizard | `vortex-collection-management` | [Background wizard](BACKGROUND-COLLECTION-WIZARD.md): fixed readiness and guarded Install Now/Done transitions; no OS input; preserve uncertain-operation receipts and the separate live acceptance gate |
| Install a reviewed staged private Cyberpunk collection on stock Vortex 2.11.0 or 2.12.0 | `vortex-collection-management` | [Private MCP workflow](BACKGROUND-COLLECTION-WIZARD.md#run-the-private-workflow-through-mcp): exact review and archive pins, native dialogs, same-session Done, reconciliation and independent deployment proof |
| Diagnose stalled collection progress | `vortex-collection-management` with `vortex-nexus-api-audit` | `diagnose_collection_install` shows native member failures, disabled required owners, front dialog and the next read. [Progress guide](BACKGROUND-COLLECTION-WIZARD.md#follow-installation-progress-without-polling) |
| Observe or answer the stock collection changelog | `vortex-collection-management` | [Download Update](BACKGROUND-COLLECTION-WIZARD.md#stock-download-update-prompt): read the event-bound prompt, then advance only that exact collection and target revision. Check the transfer and installation separately. |
| Answer a queued stock installation question | `vortex-mod-lifecycle` | [Native questions](NATIVE-DIALOGS.md): fresh front-dialog fingerprint, typed Cancel/Ignore/Update current profile, remember=false and independent control receipts; Cancel preserves any failed global operation |
| Read actual deployment targets, application version or updater state | `vortex-nexus-api-audit` | [Resident native preflight](NATIVE-PREFLIGHT.md); fixed read-only getters, context/map drift detection and explicit unavailable values; no lifecycle permit |
| Authorized host restart or retirement of a reconciled temporary helper | `vortex-mod-lifecycle` | [Native close procedure](AUTHORIZED-RESTART.md); exact main PID/generation, ordinary close of owned hidden windows, all-process exit and fresh readback; no force or generic shutdown endpoint |
| Prepare an installed mod update or cleanup | `vortex-nexus-api-audit` | [Lifecycle preflight](LIFECYCLE-PERFORMANCE.md): one bounded `read_mod_lifecycle` snapshot for exact installed IDs, all-profile usage, native requires matches and global archive references; metadata only |
| Compare installed old/candidate variants for a collection | `vortex-nexus-api-audit` | [Candidate assessment](INSTALLED-CANDIDATES.md): `assess_installed_candidates`, exact active context and installed IDs, native identity/specification checks and explicit uncertainty; no migration or effects permission |
| Find tracked archives for collection members | `vortex-nexus-api-audit`, then `vortex-mod-lifecycle` for effects | [Batch download lookup](COLLECTION-DOWNLOADS.md); exact Nexus pairs, compact candidates, no archive-integrity claim |
| Switch installed Nexus versions | `vortex-mod-lifecycle` | [Compare installed versions](NO-RESTART-WORKFLOW.md#switch-installed-cyberpunk-versions), review files, change flags and verify before a separate Deploy |
| Authorized download-only, enable or deploy | `vortex-mod-lifecycle` | Guarded adapter, stable request IDs, [reviewed plans](NO-RESTART-WORKFLOW.md) |
| Install 2–8 new tracked downloads | `vortex-mod-lifecycle` | [Review all ZIP and RAR5 sources](TRACKED-NEXUS-HELPER-REVIEW.md#install-several-new-tracked-downloads) with `read_tracked_nexus_batch_plan`. Apply the exact version 2 plan once. Activation is separate. |
| Install a new tracked Cyberpunk ZIP | `vortex-mod-lifecycle` | [Tracked ZIP installation](TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-zip) on stock 2.12.0. Use `read_tracked_nexus_zip_plan` then `install_tracked_nexus_zip` once. Reconcile before separate activation. |
| Install a new tracked Cyberpunk RAR5 | `vortex-mod-lifecycle` | [Tracked RAR5 installation](TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-rar5) on stock 2.12.0. Use `read_tracked_nexus_rar5_plan` then `install_tracked_nexus_rar5` once. Reconcile before separate activation. |
| Install a new own-local Cyberpunk ZIP | `vortex-mod-lifecycle` | [Stock local installation](STOCK-LOCAL-INSTALL.md): readiness, then `install_local_archive`; disabled install with exact pins, no replacement or automatic deploy |
| Check a reviewed plan against the running session | `vortex-mod-lifecycle` | [Live preflight](NO-RESTART-WORKFLOW.md) with `preflight_mod_plan` checks pinned context, request IDs and interlocks without creating a journal. Readiness does not reserve anything or prove deployment. |
| Coordinate downloads, new own ZIPs or installed-mod activation | `vortex-mod-lifecycle` | Use `run_mod_plan` or the session CLI with exact IDs. Install own ZIPs disabled before activation. Allow at most one optional final deploy. Reconcile before recovery. No replacement or general Nexus installation. |
| Inspect an interrupted reviewed plan | `vortex-mod-lifecycle` | `inspect_mod_plan` / `session.mjs plan-status` with the original full `planId` for history. A stopped version 2 batch supports [review of untouched steps](NO-RESTART-WORKFLOW.md#review-the-untouched-part-of-a-stopped-batch). No replay or interlock clearing. |
| Prepare a task-owned native install helper | `vortex-mod-lifecycle` | [Maintained code kit](NATIVE-HELPER-PREPARATION.md); offline preparation and code-contract verification before fresh binding/activation; completed helpers stay frozen |
| Prepare a zero-package native read capture | `vortex-mod-lifecycle` | [Pinned read-capture kit](READ-CAPTURE-PREPARATION.md) and [external disk baseline](READ-CAPTURE-BASELINE.md); held code and physical observations require separate fresh native bindings and execution |
| Compose the reviewed Vortex application source patches | `project-intake`, `verification-matrix` | [Exact source assembly](NATIVE-SOURCE-ASSEMBLY.md); fixed 26-file/133-patch graph, separate full compilation and native admission |
| Prepare internal renderer-to-main executor transport | `verification-matrix` | [Transport contract](NATIVE-EXECUTOR-TRANSPORT.md); source-owned admission and pending preparation only; no public install endpoint or START |
| Review internal copy/registration/adoption continuation | `verification-matrix` | [Continuation contract](NATIVE-EXECUTOR-CONTINUATION.md); private source owners and separate copy/register checks; followed by the [seven-stage completion](NATIVE-EXECUTOR-COMPLETION.md); installed acceptance remains separate |
| Review internal executor completion | `verification-matrix` | [Seven-stage completion](NATIVE-EXECUTOR-COMPLETION.md); exact frame, retained owners, terminal census/anchor and separate Main/renderer release; no public MCP endpoint or installed-host acceptance |
| Review cancellation before extraction starts | `verification-matrix` | [Prepared cancellation](NATIVE-EXECUTOR-CANCELLATION.md); worker closure, terminal v3, anchor readback and unregistered Main/Renderer release; uncertain operations remain held |
| Prepare another operation after known completion | `verification-matrix` | [Sequential handoff](NATIVE-EXECUTOR-SUCCESSOR.md); exact completed IDs, retained history and source-owned retirement; lost replies reconcile without installation replay |
| Build or review the captured SDK capsule | `verification-matrix` | [Capsule contract](NATIVE-SDK-CAPSULE.md); captured15 sources, reviewed compiler/artifact pins and private child bootstrap and prepared Main/build wiring; generation-specific Main build proof and retained non-Main proof are explicit; installed acceptance remains separate |
| Check native LevelDB transaction behavior | `dependency-gate`, `verification-matrix` | [Pinned optional fixture](NATIVE-LEVEL-PIVOT-TRANSACTIONS.md); existing reviewed inputs, fresh own databases only, no installed Vortex access or installation permit |
| Bind one own-local package to the supported reviewed family | `vortex-mod-lifecycle` | [Offline binder](OWN-LOCAL-BINDER.md); exact archive/source/build pins, new inert output and separate native admission |
| Check later uploads for a Cyberpunk collection | `nexus-research` | [Batch public metadata](../tools/modding/nexus-cli/README.md#scan-a-cyberpunk-collection-for-later-uploads) before targeted dependency checks. Treat partial results as unresolved. |
| Public Nexus search, metadata or requirements | `nexus-research` | [CLI wrapper](../tools/modding/nexus-cli/README.md); inspect JSON status/errors/pagination |
| Nexus upload preparation or authorized publication | `nexus-publication` | [Guarded publisher](../tools/modding/nexus-publish/README.md); offline by default |
| Release a collection revision | `nexus-collection-release`, `nexus-publication` | [Collection workflow](COLLECTION-RELEASES.md); owning collection's frozen plan and guard, early preflight, separate publication and post-release work. A completed installation grants no publication authority. |
| Investigate interacting Cyberpunk mods | `cyberpunk-mod-compatibility` | Establish active owners, affected event order, isolated comparisons and cumulative patch coverage. Check [conflict evidence](LIFECYCLE-PERFORMANCE.md) independently. |
| Verify a deployed Cyberpunk build or support report | `cyberpunk-runtime-qa` | Bind the installed owner and deployed bytes to one session. Keep compile, deployment and observed behavior separate. |
| Original game-mod implementation | `nexus-mod-workflow`, then the matching engine skill | Follow the owning mod project's source/provenance handoff; this tools repo is not mod source |
| Inspect or generate a pristine Cyberpunk API reference | `redengine-mod-development` | [Cache status](PRISTINE-API-CACHE.md); default read-only, independently established input pin required for explicit generation; no older-cache fallback |
| Build or restore the tools | `project-intake`, `verification-matrix` | [Restore](RESTORE.md), [configuration](CONFIGURATION.md), source/package pins and local checks |
| Dependency changes or a new tool | `dependency-gate` | Reuse verified inputs; review identity, lock impact and relevant local checks before installation |

For Cyberpunk implementation, the engine skill is `redengine-mod-development`.
Its installed-mod counterpart is `cyberpunk-mod-audit`. A project's clean-room
contract takes precedence over ordinary archive/source inspection; permission
to query metadata never authorizes restricted implementation sources.

## Preserve the requested boundary

- An audit or inspection stays read-only unless the user also requests repairs.
  Existing user delegation can authorize normal in-scope publication; explicit
  task limits, acceptance gates and artifact pins still control.
- Supported resident reads and managed operations reuse running Vortex. Do not
  restart the host, add a one-shot or manipulate its window for ordinary reads.
- General package installation remains unavailable. The scoped own-local route
  requires source admission, metadata/collision guards and staged payload proof.
  Do not add unrestricted dispatch or treat a different archive name alone as
  proof that Vortex cannot silently replace an existing mod.
- Start managed effects with fresh health/context/filesystem pins. A version
  label alone does not identify a loaded bundle. Host version, package SHA,
  client loading and model availability are separate observations.
- A lost response, attempt without completion or uncertain publication requires
  reconciliation of the original request/ledger. New IDs, another workspace or
  another client do not repair uncertainty. Never clear a marker just to retry.
- No game launch, credential export, profile switching, public message or upload
  is implied by tool availability. Never expose a bearer, account state or signed
  URL. Do not install dependencies merely to read documentation or lint a skill.

## Verify and hand off

After a verified release or completed task, follow [local cleanup](LOCAL-CLEANUP.md)
before reporting completion. Recycle only confirmed task scratch; keep source,
licenses and pinned fixtures at their required paths even when bytes are duplicated.

Use the repository's local tests for changed paths and broader affected contracts.
Keep modeled tests, source integrity, native host loading, deployment byte/owner/
hardlink proof and gameplay acceptance separate. A fulfilled callback or
`diskDeploymentVerified:false` cannot establish disk deployment.

When delegation is authorized, give writers exclusive files and provide the
selected skill, owning checkout, runtime identity, allowed effects and acceptance
boundary. Have another agent resolve realistic scenarios using the final skill;
review the outcome instead of treating an agent's approval as evidence.
Exclusive write ownership includes ignored evidence and native helper scripts.
Use separate writer directories or prefixes, freeze the exact helper before
execution, and retain its source hash with the result.

Keep current reports, source/compile/package proof, operation receipts and unique
rollback inputs. Cleanup needs exact targets and verified keepers/reconstruction
inputs; preserve history and unrelated work. Client/MCP reload, host restart and
source edits are distinct operations. Document an unavailable check honestly.
