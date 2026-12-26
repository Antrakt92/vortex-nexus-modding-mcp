# Tool routing

Read the [repository rules](../../AGENTS.md) and [agent workflow](../../docs/AGENT-WORKFLOW.md).
Tool availability does not authorize publication, installation or other effects.
Command paths below are relative to this directory.

| Work | Entry point | Boundary |
| --- | --- | --- |
| Cyberpunk update scan | [Batch metadata](nexus-cli/README.md#scan-a-cyberpunk-collection-for-later-uploads) `nexus-cli/check_updates.py` | Offline plan by default. Later uploads need separate dependency and branch checks. |
| Public Nexus metadata | [CLI wrapper](nexus-cli/README.md) `nexus-cli/nexusmods.ps1` | Check status, errors and pagination. Partial JSON results may exit 0. |
| Find an MCP operation and skill | [Capability guide](references/mcp-capabilities.md) and `node mcp-capabilities.mjs --show NAME` | Offline lookup. Check loaded tools and exact readiness separately. |
| Running Vortex inspection | `inspect_session` or `node vortex-agent/session.mjs inspect` | Curated authenticated reads without a restart. |
| Reviewed private collection | [Workflow CLI](../../docs/COLLECTION-RELEASES.md#register-and-resume-by-workflow-id) `vortex-agent/collection-workflow.mjs` | Compare plans with `--changes`, inspect interruptions with `--status` and append `--report` for timing. Only apply an authorized plan. |
| Inherit a local ZIP ordering rule | [Review and apply one after rule](../../docs/STOCK-LOCAL-INSTALL.md#inherit-one-ordering-rule) | Stock 2.12.0 only. Requires the prior winner still deployed and an installed, disabled replacement. No activation or deployment. |
| Live plan checks | `preflight_mod_plan` | Checks context, request IDs and interlocks without creating a journal or reserving IDs. |
| [Reviewed plans](../../docs/NO-RESTART-WORKFLOW.md) | `run_mod_plan` or `node vortex-agent/session.mjs plan FILE` | Validates offline by default. For authorized execution set `apply` to `true` or append `--apply`. Keep stable request IDs and verify receipts. |
| Interrupted plan | `inspect_mod_plan` or `node vortex-agent/session.mjs plan-status FULL_PLAN_ID` | Use the original full plan ID. Existing journals provide historical evidence only. Never replay or resume them. |
| Nexus downloads | `download_nexus` | Pin the exact file and context. Downloads do not install. |
| [Multiple existing Nexus downloads](../../docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-several-new-tracked-downloads) | `read_tracked_nexus_batch_plan`, `preflight_mod_plan`, `run_mod_plan` | New Cyberpunk ZIP or RAR5 mods on stock 2.12.0. Review 2–8 together. Install disabled. Inspect interrupted plans by their original ID. |
| [Switch installed Nexus versions](../../docs/NO-RESTART-WORKFLOW.md#switch-installed-cyberpunk-versions) | `read_installed_switch_plan`, `preflight_mod_plan`, `run_mod_plan` | On stock 2.12.0, review 1–10 Cyberpunk pairs and verify the separate disk proof. Preserve both guards. Deploy separately. Reconcile interruptions by original ID. |
| [Existing Nexus download](../../docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-zip) | `read_tracked_nexus_zip_plan` then `install_tracked_nexus_zip` | New Cyberpunk ZIP on stock 2.12.0. Pin the download, context and review. Install disabled, reconcile before activation. |
| [Existing Nexus RAR5](../../docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-rar5) | `read_tracked_nexus_rar5_plan` then `install_tracked_nexus_rar5` | New Cyberpunk owner on stock 2.12.0. Review one complete archive, install disabled once and reconcile before activation. |
| [New own-local Cyberpunk ZIP](../../docs/STOCK-LOCAL-INSTALL.md) | `read_local_install_readiness` then `install_local_archive` | Pin the archive and context. Install disabled without replacement or automatic deploy. General `install_download` remains refused. |
| [Cyberpunk collection wizard](../../docs/BACKGROUND-COLLECTION-WIZARD.md) | `diagnose_collection_install` for progress, `run_collection_wizard` for Install Now and Done | The wizard validates offline by default. Apply only with authorization. Preserve both original request IDs and verify deployment separately. |
| Nexus release preparation or upload | `nexus-publish/publish.py` | Offline by default. Publication requires authorization and a persistent uncertainty ledger. |

For [restoration](../../docs/RESTORE.md) or an existing installation, check the
actual wrapper target and loaded extension separately from the source checkout.
Follow [configuration](../../docs/CONFIGURATION.md) for `NEXUS_WORKSPACE` and
`NEXUS_RUNTIME_WORKSPACE`. Check the latter before adapter builds, collection
workflows and reuse review. Preserve the existing runtime workspace and its receipts. Credentials remain in local Windows stores.
Source recovery requires no personal agent home or game directory.

Native host, local package, deployment disk and gameplay checks establish
different facts. Promise resolution or a unit test is not a gameplay result.
Never add generic dispatch or bypass an uncertain-operation interlock.
