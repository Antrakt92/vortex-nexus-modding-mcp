# Vortex MCP operations by task

Generated from [the reviewed registry](mcp-capabilities.json). Run commands from `tools/modding`.

- `node mcp-capabilities.mjs --skill SKILL` lists operations for one workflow.
- `node mcp-capabilities.mjs --show NAME` returns one card with exact input, annotations and any output schema.
- `node mcp-capabilities.mjs` checks source registrations and this guide offline. Use `--live` only in the configured workspace with running Vortex. It initializes the bridge and lists tools. It never submits a plan.
- For changes review the source, loaded schemas, host restrictions and affected scenarios. Edit the registry, then run `--write-guide` and repeat both checks. Do not refresh pins on an unexplained difference.

76 operations. 49 carry the read-only hint. The other 27 can have effects, including commands that default to validation.
Skill names route work and grant no permission. Use [the workflow](../../../docs/AGENT-WORKFLOW.md) and [tool guide](../AGENT-TOOLS.md) for cross-skill tasks. A listed tool still requires the correct running adapter, active profile, live readiness and user scope. The generic install_download route is disabled. A missing output schema promises no particular response shape.

## Session and host

`vortex-nexus-api-audit` · [Procedure](../../../tools/modding/vortex-agent/README.md)

| Tool | Mode | Task | Before calling | Verify | If blocked or uncertain |
| --- | --- | --- | --- | --- | --- |
| `health` | Read | Identify host and profile | Start a live inspection here | Check renderer, adapter, paths and complete filesystem IDs. The target version is historical and installSupported covers only the disabled generic route | Stop on context drift or missing IDs before any effect |
| `read_native_preflight` | Read | Inspect native targets, updater, staging tag and loaded extensions | Use the active host | Inspect availability of each section. No shutdown, source admission or installation proof | Hold affected gates on unavailable sections |
| `read_native_host_activity` | Read | Check tracked tools and deployment activity | Bind the active profile | A quiet session can still have changes queued. Check pendingDeployment separately | Hold on busy or unknown activity |
| `read_deployment_automation` | Read | Check global auto-apply and pending deployment | Use the active Cyberpunk profile | Separate enabled, pendingDeployment and idle. An idle host may have pending changes | Verify again after activity settles |
| `inspect_session` | Read | Read the bounded session | Add diagnostics for recorded conflicts and collection observations | Check status, per-read errors, caps and stable context. The combined result is not atomic | Retain valid sections of a partial response and mark gaps |
| `list_profiles` | Read | Locate the active profile | Narrow by game when possible | Profile modCount includes disabled or stale entries. Count installed records independently | Reconcile profile changes before continuing |
| `list_mods` | Read | Sample installed mod metadata | Use filters for a scoped lookup | Default 100, maximum 500. Check installed and enabled independently | For completeness use inspect_session or read_inventory_page |
| `list_downloads` | Read | Sample download metadata | Select the intended game and states | Default 100, maximum 500. Check identityVerified and identityAmbiguous | Resolve unknown identities independently before reuse |
| `read_inventory_page` | Read | Traverse installed records or downloads | Start at zero without generationSHA256. Continue with the returned generation | Advance by actual rows, stop at total, default 500, optional 2000 when supported. After shrink omit pageSize | Discard the traversal on duplicates, drift, gaps or cap |
| `list_external_changes` | Read | Identify pending external edits | Check the current session | Reports recorded external changes only. It cannot resolve them | Preserve unexpected edits and identify owners |
| `list_dialogs` | Read | Identify pending prompts | Check the front question before choosing its reader | A summary cannot authorize a response | Use the dedicated reader for the exact prompt |

## Owners and conflicts

`vortex-nexus-api-audit` · [Procedure](../../../docs/LIFECYCLE-PERFORMANCE.md)

| Tool | Mode | Task | Before calling | Verify | If blocked or uncertain |
| --- | --- | --- | --- | --- | --- |
| `read_mod_lifecycle` | Read | Trace owners, profiles, requirements and archive references | Use 1–20 exact installed IDs | Join archiveId to the tracked download. Metadata alone does not establish deployed bytes | Hold ambiguous references and compare disk evidence |
| `read_mod_record_fingerprints` | Read | Compare record fields and rule order | Pin 1–20 IDs and an independent baseline | Distinguish a permutation from a changed rule or field | Review changed fingerprints, never accept a new baseline automatically |
| `list_mod_rules` | Read | Read one owner's stored rules | Use the exact installed mod ID | Check references, direction and enabled endpoints | Resolve stale or ambiguous targets |
| `find_mod_dependents` | Read | Locate incoming dependencies | Inspect the correct game and target | Review reported requires relationships separately from archive use | Check all profiles and native matching before retirement |
| `list_file_conflicts` | Read | Inspect overlapping staged paths | Choose a narrow authorized scope | A bounded file collision does not identify the effective winner | Compare manifest, hardlinks and actual resources |
| `list_known_mod_conflicts` | Read | Inspect recorded conflict rules | Select the intended game | Distinguish ID hints and explicit targets. This does not recalculate file conflicts | Confirm both targets and the active profile |
| `list_unsolved_conflicts` | Read | Read the shared unresolved conflict snapshot | Use the active profile | An empty list cannot prove a fresh recalculation | Hold stale pairs or limits. Never trigger a refresh during review |

## Collection evidence

`vortex-nexus-api-audit` · [Procedure](../../../docs/BACKGROUND-COLLECTION-WIZARD.md)

| Tool | Mode | Task | Before calling | Verify | If blocked or uncertain |
| --- | --- | --- | --- | --- | --- |
| `find_collection_downloads` | Read | Match known Nexus pairs to download candidates | Supply 1–100 pairs for the active game | Check partial results, duplicates and unverifiedIdentityCount. not_observed does not prove absence | Keep unknown pairs unresolved and verify original bytes separately |
| `assess_installed_candidates` | Read | Compare installed variants against a collection | Use up to 20 old and candidate pairs and the exact installed collection | Check native identity and install specifications. No migration or file proof | Keep unavailable comparisons open |
| `read_collection_health` | Read | Check recorded collection state and conflicts | Use current context | Inspect freshness and limits. It cannot attest to installation or deployment | Use diagnose_collection_install for a stall |
| `read_collection_release_state` | Read | Bind active flags, rule order and record hashes | Use the intended active Cyberpunk profile | Optional private roots and own-local download pins supplement the snapshot. Verify disk independently | Reject changed context or incompatible pins |
| `wait_for_collection_activity` | Read | Observe progress without polling | Start without afterCursor, then wait using the last cursor for at most 15 seconds | Snapshot, changed or timeout describes observations only | Restart observation after a host or profile change |
| `diagnose_collection_install` | Read | Explain a stalled install | Pin the active game and profile and the affected collection when known | Inspect counts, truncated rows, archive mismatches, queue and next.readTools. Idle does not imply completion | Follow the current blocker with dedicated reads |

## Acquisition and installation

`vortex-mod-lifecycle` · [Procedure](../../../docs/TRACKED-NEXUS-HELPER-REVIEW.md)

| Tool | Mode | Task | Before calling | Verify | If blocked or uncertain |
| --- | --- | --- | --- | --- | --- |
| `download_nexus` | Effect possible | Acquire or reuse one Nexus archive | Verify exact pair, expected size and independent SHA-256, check existing downloads | Check finished record, archive path, bytes and unchanged profile. No install | Reconcile the original request and check transfer state before further action |
| `read_tracked_nexus_original` | Read | Verify a finished tracked original | Supply expected size and SHA-256 and exact identity | Archive hash and ZIP, 7z or RAR header do not verify individual members | Hold unknown or claimed identities when exclusivity is required |
| `read_tracked_nexus_install_readiness` | Read | Inspect the older bounded archive route | Only for its supported ZIP or specific RAR5 fixture | This older check cannot substitute for a current plan | Use the matching dedicated plan for new installations |
| `read_tracked_nexus_zip_plan` | Read | Review one new tracked ZIP | Stock 2.12.0, finished download and no existing owner | Review modId, archive checks, members and reviewSHA256 | Hold refusals. Do not copy or reimport |
| `install_tracked_nexus_zip` | Effect possible | Install the reviewed ZIP disabled | Use the original downloadId and exact ZIP plan pins once | Verify one disabled owner and staged members before activation | Reconcile the same request ID without replay |
| `read_tracked_nexus_rar5_plan` | Read | Review one new tracked RAR5 | Stock 2.12.0, finished download and no existing owner | Review modId, archive checks, members and reviewSHA256 | Hold refusals. Do not convert or reimport |
| `install_tracked_nexus_rar5` | Effect possible | Install the reviewed RAR5 disabled | Use the original downloadId and exact RAR5 plan pins once | Verify one disabled owner and staged members before activation | Reconcile the same request ID without replay |
| `read_tracked_nexus_batch_plan` | Read | Prepare a v2 batch of new tracked archives | Use 2–8 eligible ZIP or RAR5 downloads, each with a stable request ID | Review the complete returned plan with deploy null. No installation yet | Hold the affected batch on any mismatch |
| `read_local_install_readiness` | Read | Verify the host for own-local ZIP installation | Check the actual official host and extension | This does not admit a specific package or grant permission | Stop on unreviewed sources |
| `install_local_archive` | Effect possible | Install a new original local ZIP disabled | Require verified host, unique own-local ZIP and no existing metadata or owner collision | Verify staging, single owner and unchanged deployment | Reconcile the original request. Never rename to evade a refusal |

## Plans and deployment

`vortex-mod-lifecycle` · [Procedure](../../../docs/NO-RESTART-WORKFLOW.md)

| Tool | Mode | Task | Before calling | Verify | If blocked or uncertain |
| --- | --- | --- | --- | --- | --- |
| `read_installed_switch_plan` | Read | Review switching installed alternatives | On admitted 2.12.0 require automatic deployment off, idle host and verified prior owner | Keep both switchGuard steps and independent disk proof. Deploy separately | Stop on changed files, flags or pending work outside the reviewed transition |
| `preflight_mod_plan` | Read | Check a reviewed plan against live state | Validate the complete plan offline first | Checks context, unused IDs and interlocks without reserving them | Reconcile any existing plan or request before proposing changes |
| `run_mod_plan` | Effect possible | Validate or execute a plan or explicit compatible v1 group | Default offline. Only apply an authorized plan after preflight | Check terminal receipts per step. A v2 batch stays disabled with no deploy | Use inspect_mod_plan and the original request IDs. Never replay a batch |
| `inspect_agent_queue` | Read | Inspect the shared local queue | Use the same workspace as the other clients | Queue status only. Check actual effects in journals and receipts | Reconcile interrupted requests by their original IDs. Never clear locks or replay |
| `inspect_mod_plan` | Read | Read an interrupted plan by full ID | Use the original workspace. Only eligible stopped v2 batches support reviewRemaining | A review_required result proposes an independent plan for untouched steps only | Hold uncertain steps. Preserve original IDs and revalidate the proposed plan |
| `reconcile_operation` | Read | Resolve a missing or ambiguous receipt | Use the original stable request ID | Inspect the exact terminal state and current evidence. This does not clear locks | Keep uncertain effects held without inventing a new ID |
| `set_mods_enabled` | Effect possible | Apply explicit profile flags | Check existing flags and preserve any supplied switchGuard inside the full switch plan | Verify every flag. No automatic deployment implied | Reconcile the original request and reread flags |
| `deploy_mods` | Effect possible | Request a separate managed deployment | Verify owners, flags, activity, game closure and rollback inputs | Check manifest, protected bytes, owners and hardlinks after success | Reconcile request, external changes and disk state before any retry |
| `set_deployment_automation` | Effect possible | Change the global auto-apply flag | Require specific scope, original expectedEnabled and idle host | Verify exact transition. Restore only after final verified deploy with no pending work | Reconcile the request and actual flag. Never force re-enable |
| `read_reviewed_after_rule` | Read | Review a single inherited ordering rule | On 2.12.0 keep prior winner deployed, new ZIP disabled and auto-apply off | Review all overlaps since the rule applies to the whole mod | Hold on changed owner, path or rule evidence |
| `add_reviewed_after_rule` | Effect possible | Apply the reviewed after rule once | Use the exact reviewed inputs, install receipt and digest | Check the one rule, flags, other collisions and pending deployment | Reconcile the request and verify rule fingerprints |
| `read_download_retirement_readiness` | Read | Review one finished download for retirement | Use the exact single-game download and identity | Check registered consumers, archive hash and request length bound | Preserve rollback and any uncertain consumers |
| `read_cleanup_inventory` | Read | Inspect cleanup candidates | Pin the active Cyberpunk profile | Check archive sizes, duplicates, versions, rules and usage across profiles | Keep installed owners and unknown consumers |
| `read_cleanup_batch` | Read | Review a free archive batch | Pin 1 to 32 exact unused downloads and the deployment manifest | Retain the ordered list, request IDs and review digest | Stop before effects on any changed pin or prior attempt |
| `apply_cleanup_batch` | Effect possible | Recycle a reviewed archive batch | Exclude external build inputs and rollback files and confirm the exact review | Check each watcher observation and Windows Recycle Bin receipt | Reconcile any uncertain child by request ID. Resume only the identical list |
| `retire_download` | Effect possible | Retire one reviewed download | Require explicit scope, exact readiness pins and retained recovery evidence | Verify watcher removal and Recycle Bin proof. No mod removal implied | Reconcile the original request without replaying removal |
| `retire_local_dev` | Effect possible | Remove up to eight obsolete local DEV installations and keep all ZIPs | Require confirmed obsolescence, exact ZIP, disabled state in all profiles, record and manifest hashes, auto deployment off | Verify removal of the staging tree and owner, retained ZIP and protected state | Reconcile the original request without replaying removal |

## Native questions

`vortex-mod-lifecycle` · [Procedure](../../../docs/NATIVE-DIALOGS.md)

| Tool | Mode | Task | Before calling | Verify | If blocked or uncertain |
| --- | --- | --- | --- | --- | --- |
| `read_native_dialog` | Read | Read the exact queued front question | Distinguish ordinary, retained stock and private sessions | Use the current fingerprint and supported typed choices | Leave ambiguous prompts pending |
| `respond_native_dialog` | Effect possible | Answer one authorized native question | Verify exact front identity and callback scope. Keep remember off | Check dismissal separately from settlement. Cancel can leave the earlier interlock | Read the original dialog operation and reconcile applicable request IDs |
| `read_native_dialog_operation` | Read | Check the response receipt | Use the original dialog request ID | Distinguish dismissal, failure and pending effects | For Ignore or Update reconcile the same ID before another action |

## Stock collections

`vortex-collection-management` · [Procedure](../../../docs/BACKGROUND-COLLECTION-WIZARD.md)

| Tool | Mode | Task | Before calling | Verify | If blocked or uncertain |
| --- | --- | --- | --- | --- | --- |
| `read_collection_update_prompt` | Read | Inspect a stock update prelude | Require the originating collection update event | Check exact old owner, slug and target revision | Hold ambiguous or stale prompts |
| `advance_collection_update_prompt` | Effect possible | Request the selected revision download | Match fresh update readiness, authorization and exact collection tuple | Check native request and subsequent transfer separately | Reconcile the original ID and tracked transfer |
| `read_collection_wizard` | Read | Inspect the current Install Now or Done step | Use a newly observed collection epoch | Verify exact owner, archive, revision, admission and available choices | Hold stale or unsupported states |
| `advance_collection_wizard` | Effect possible | Advance one reviewed stock transition | Keep exact context, member review digest and unique step ID | Confirm this transition only. Installation and deployment need separate evidence | Reconcile the original ID and current session |
| `run_collection_wizard` | Effect possible | Coordinate stock Install Now and Done | Validate offline first. For authorized application use distinct stable start and done IDs | Verify each terminal receipt and handle dedicated prompts separately | Preserve both IDs and inspect the blocked stage before continuing |
| `read_collection_dialog` | Read | Check one stock previous-version question | Require the retained stock session and observed install epoch | Check current tuple, member and eligible action. Callback origin is not exposed | Leave any unmatched question pending |
| `respond_collection_dialog` | Effect possible | Select Update current profile for one stock member | Match the exact stock epoch, approved update plan and fresh prompt. No remembered choice | Confirm only the dialog dismissal | Reconcile the original ID before reading another prompt |

## Private collections

`vortex-collection-management` · [Procedure](../../../docs/BACKGROUND-COLLECTION-WIZARD.md)

| Tool | Mode | Task | Before calling | Verify | If blocked or uncertain |
| --- | --- | --- | --- | --- | --- |
| `read_profile_clone_readiness` | Read | Check possible dependency effects of a rollback clone | Use the active Cyberpunk profile | Review rules that might cause additional installation | Hold unexpected dependency work |
| `clone_active_cyberpunk_profile` | Effect possible | Create an inactive rollback clone | Require explicit scope, verified readiness and unique name | Verify files and flags, unchanged active profile and no deployment | Reconcile the original ID and profile inventory without switching |
| `stage_reviewed_collection` | Effect possible | Stage a reviewed private root | Use admitted host, immutable archive, review and exact context | Check root identity, staged content and receipt. No Start implied | Reconcile the stage ID before inspecting readiness |
| `read_private_collection_start` | Read | Check same-renderer Install Now readiness | Bind the exact completed stage request | Distinguish verified, pending and restart-required states | Do not infer a restart permit or dispatch Start while pending |
| `read_private_collection_patch_readiness` | Read | Verify reusable staged patch targets | Check the exact reviewed collection and owners before Start | Inspect each expected postimage and all unavailable targets | Hold stale patches and unknown providers |
| `start_reviewed_private_collection` | Effect possible | Start one reviewed required install | Check source admission, reuse review and stage binding for the selected renderer | Success confirms session start only. Observe activity, archive identities and prompts | Preserve the Start ID and inspect current session and receipts |
| `read_private_collection_dialog` | Read | Inspect a private previous-version question | Match a committed Start, member, archive and old owner | A fingerprint alone cannot establish callback target profile | Hold missing native binding and never switch prompt routes |
| `respond_private_collection_dialog` | Effect possible | Answer one independently bound private prompt | Require proof of actual callback target and exact Start, owner, member and fingerprint | Only Update current profile with remember off. Dismissal is not installation | If binding is unavailable do not call. Reconcile any uncertain ID |
| `pause_collection_install` | Effect possible | Pause the exact private Start | Default settled Done. Early pause needs explicit authorization for native postprocessing and exact pending members | Verify pause history and manifest. Early pause may cause deployment | Inspect terminal history and original receipt before any next step |
| `dismiss_incomplete_private_collection` | Effect possible | Dismiss a terminal incomplete review | Match the committed Start, complete failed member keys and unchanged manifest | Record installationCompleted false even after dismissal | Reconcile original IDs and preserve unresolved members |
| `finish_reviewed_private_collection` | Effect possible | Complete the original private session | Verify the same host generation, exact Start and independently admitted reuse evidence | Check terminal native history and then verify deployment independently | Hold mismatches and reconcile the Done ID |
| `read_private_collection_install_specs` | Read | Verify installed member specifications | Use the enabled reviewed root on an admitted idle host | Compare native variant matches and staged patch outputs. Deployment still needs verification | Report incomplete matches without certifying migration |
| `refresh_private_collection_conflicts` | Effect possible | Request one fresh private conflict calculation | Require explicit scope, admitted enabled root and exact deployment manifest | Require native start, result and stop evidence. No rule changes or disk proof | Reconcile the request and hold stale results |
| `rebind_private_collection_ordering` | Effect possible | Repair two or three reviewed stale ordering references | Require sole enabled profile, same-archive historical owners, exact hashes and auto-apply off | Verify full rule order and preserved unrelated rules | Reconcile original ID and compare the entire retained rule set |
| `retire_reviewed_collection` | Effect possible | Remove an obsolete disabled private root | Require explicit removal authority, root fingerprints and a verified keeper | Check member mods and downloads survived. Root archive retirement has separate conditions | Reconcile the original request and retained recovery inputs |
