import {TRACKED_ARCHIVES} from './receipts.cjs';

const requestId = {type: 'string', pattern: '^[a-zA-Z0-9_-]{8,80}$'};
const id = {type: 'string', minLength: 1, maxLength: 200};
const positive = {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER};
const strict = properties => ({type: 'object', properties, required: Object.keys(properties), additionalProperties: false});
const drivePath = {...id, pattern: '^[A-Za-z]:[\\\\/][^\\x00-\\x1f]*$'};
const archivePath = {type: 'string', maxLength: 4096, pattern: '^[A-Za-z]:[\\\\/][^\\x00-\\x1f\\x7f]*\\.zip$'};
const context = strict({gameId: id, profileId: id, gamePath: drivePath, stagingPath: drivePath, downloadPath: drivePath,
  filesystemIds: strict(Object.fromEntries(['gamePath', 'stagingPath', 'downloadPath'].map(key => [key, {type: 'string', pattern: '^\\d+:\\d+$'}])))});

export const RUN_COLLECTION_WIZARD_TOOL = {
  name: 'run_collection_wizard',
  description: 'Wait for and complete Install Now and Done in stock Vortex for one exact Cyberpunk collection and profile. Default apply=false validates offline. Apply requires two stable request IDs. Reuse both IDs after disconnect, timeout or a separately inspected native dialog. Only verified terminal receipts advance the sequence. Stops for native dialogs, optional-skip actions and uncertain receipts. Does not deploy or verify game files.',
  inputSchema: {type: 'object', additionalProperties: false,
    required: ['context', 'modId', 'archiveId', 'collectionId', 'revisionId', 'revisionNumber', 'startRequestId', 'doneRequestId'],
    properties: {context, modId: id, archiveId: id, collectionId: positive, revisionId: positive, revisionNumber: positive,
      trackedReviewSHA256: {type: 'string', pattern: '^[a-f0-9]{64}$'}, startRequestId: requestId, doneRequestId: requestId,
      apply: {type: 'boolean', default: false}, waitMs: {type: 'integer', minimum: 1000, maximum: 90000, default: 45000}}},
  annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true},
};

const digest = {type: 'string', pattern: '^[a-f0-9]{64}$'};
const archiveSize = {...positive, maximum: 64 * 1024 * 1024};
const switchStep = strict({operation:{const:'set_mods_enabled'},requestId,enabled:{type:'boolean'},
  modIds:{type:'array',minItems:1,maxItems:10,uniqueItems:true,items:id},switchGuard:strict({
    requestPrefix:{type:'string',pattern:'^[a-z0-9_-]{8,65}$'},
    pairs:{type:'array',minItems:1,maxItems:10,items:strict({priorId:id,nextId:id})},
    stateSHA256:digest,lifecycleSHA256:digest,manifestSHA256:digest,filesSHA256:digest,
  })});
const legacySteps = [
  strict({operation: {const: 'set_mods_enabled'}, requestId, modIds: {type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: id}, enabled: {type: 'boolean'}}),
  strict({operation: {const: 'download_nexus'}, requestId, nexusModId: positive, nexusFileId: positive,
    size: positive, sha256: digest, reuseOnly: {type: 'boolean'}}),
  strict({operation: {const: 'install_local_archive'}, requestId, archivePath, size: archiveSize, sha256: digest}),
];
const trackedSteps = TRACKED_ARCHIVES.map(({install: operation}) =>
  strict({operation: {const: operation}, requestId, downloadId: {type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$'},
    nexusModId: positive, nexusFileId: positive, size: archiveSize, sha256: digest,
    modId: {type: 'string', pattern: '^[A-Za-z0-9](?:[A-Za-z0-9 ._()+-]{0,178}[A-Za-z0-9_()+-])?$', maxLength: 180},
    sourceSHA256: digest, archiveGenerationSHA256: digest}));
const operationsOf = steps => ({items: {properties: {operation: {enum: steps.map(s => s.properties.operation.const)}}}});

const planSchema = {type: 'object', additionalProperties: false, required: ['version', 'context', 'steps', 'deploy'],
  properties: {version: {enum: [1, 2]}, context, initialStateSHA256: digest,
    remainingOf: strict({planId: digest, evidenceSHA256: digest}),
    steps: {type: 'array', maxItems: 100, items: {oneOf: [...legacySteps, switchStep, ...trackedSteps]}},
    deploy: {oneOf: [{type: 'null'}, strict({requestId})]}},
  oneOf: [
    {properties: {version: {const: 1}, steps: {items: {...operationsOf(legacySteps).items, not:{required:['switchGuard']}}}},
      not: {anyOf: [{required: ['initialStateSHA256']}, {required: ['remainingOf']}]}},
    {properties: {version: {const: 2}, context: {properties: {gameId: {const: 'cyberpunk2077'}}},
      steps: {...operationsOf(trackedSteps), minItems: 2, maxItems: 8}, deploy: {type: 'null'}},
      required: ['initialStateSHA256'], not: {required: ['remainingOf']}},
    {properties: {version: {const: 2}, context: {properties: {gameId: {const: 'cyberpunk2077'}}},
      steps: {...operationsOf(trackedSteps), minItems: 1, maxItems: 7}, deploy: {type: 'null'}},
      required: ['initialStateSHA256','remainingOf']},
    {properties:{version:{const:1},context:{properties:{gameId:{const:'cyberpunk2077'}}},
      steps:{minItems:1,maxItems:2,items:{required:['switchGuard']}},deploy:{type:'null'}},not:{anyOf:[{required:['initialStateSHA256']},{required:['remainingOf']}]}},
  ],
  anyOf: [{properties: {steps: {minItems: 1}}}, {properties: {deploy: {type: 'object'}}}],
};

const planInputs = {plan: planSchema,
  additionalPlans: {type: 'array', minItems: 1, maxItems: 9, items: planSchema}};

export const RUN_PLAN_TOOL = {
  name: 'run_mod_plan',
  description: 'Validate offline (default) or apply an authorized plan. Optionally add 1–9 compatible version 1 plans in additionalPlans. Require the same context, disjoint resources and either the same final deploy requestId or no deploy in any plan. Exclude version switches and tracked batches. Inspect the combined planId after interruption. Version 1 supports pinned Nexus downloads, new own-local Cyberpunk ZIP installs (disabled before explicit flag changes) and one optional final deploy. For installed Cyberpunk version switches supply the exact version 1 plan from read_installed_switch_plan, with no deploy. For version 2 supply the exact read_tracked_nexus_batch_plan result. After a stopped batch, inspect_mod_plan with reviewRemaining=true can propose its untouched suffix with the original IDs. A full batch installs 2–8 new tracked Cyberpunk ZIP or RAR5 downloads disabled on stock 2.12.0, up to 64 MiB each and 256 MiB total. It preserves download IDs and excludes activation and deployment. No replacement, FOMOD or automatic migration. Apply records intent before each write. Reconcile original request IDs after interruption. Journals cannot be replayed or resumed. Cancellation stops later steps after reconciliation. Verify disk deployment separately.',
  inputSchema: {type: 'object', required: ['plan'], additionalProperties: false, properties: {
    apply: {type: 'boolean', default: false},
    ...planInputs,
  }},
  annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true},
};

export const PREFLIGHT_PLAN_TOOL = {
  name: 'preflight_mod_plan',
  description: 'Check a reviewed plan or the exact same group supplied to run_mod_plan against live Vortex without applying it. Checks local journal absence, pinned game/profile/filesystem context, unused request IDs and adapter interlock. Version 1 checks own-local install readiness or revalidates the installed version switch, when present. Version 2 checks the reviewed tracked archive batch. Observations can become stale and do not prove deployment.',
  inputSchema: {type:'object', required:['plan'], additionalProperties:false, properties:planInputs},
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
};

export const INSPECT_PLAN_TOOL = {
  name: 'inspect_mod_plan',
  description: 'Read the local journal by full planId and check historical receipts. For a stopped version 2 tracked batch only, set reviewRemaining=true to verify previous owners, sources, current state and unused IDs. Returns a separate plan for untouched steps requiring explicit review, preflight and apply. Never resumes, retries or clears locks. Missing local history cannot exclude effects in other workspaces. Verify deployment separately.',
  inputSchema: {type: 'object', required: ['planId'], additionalProperties: false,
    properties: {planId: digest, reviewRemaining: {type: 'boolean', const: true}}},
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
};

export const INSPECT_QUEUE_TOOL = {
  name: 'inspect_agent_queue',
  description: 'Inspect the shared local queue for this workspace. Check the original plan journal or operation receipts before acting on an interruption. This read never retries a write or clears a lock.',
  inputSchema: strict({}),
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
};
