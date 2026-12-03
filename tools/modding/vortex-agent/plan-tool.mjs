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

export const RUN_PLAN_TOOL = {
  name: 'run_mod_plan',
  description: 'Validate or apply an authorized reviewed plan of pinned Nexus downloads, new own-local noninteractive Cyberpunk ZIP installations, explicit enable/disable changes and one optional final deploy. Install steps precede enable/disable steps and install disabled through the existing guarded tool; no replacement, tracked-archive installation, general Nexus installation, FOMOD or automatic migration. Default apply=false is offline validation. Apply preserves a stable planId, original request IDs and durable intent before each write. Existing journals cannot be replayed or resumed. Cancellation stops later steps after original receipt reconciliation; native work is not cancelled. Receipts are not disk deployment proof.',
  inputSchema: {type: 'object', required: ['plan'], additionalProperties: false, properties: {
    apply: {type: 'boolean', default: false},
    plan: {...strict({version: {const: 1}, context, steps: {type: 'array', maxItems: 100, items: {oneOf: [
      strict({operation: {const: 'set_mods_enabled'}, requestId, modIds: {type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: id}, enabled: {type: 'boolean'}}),
      strict({operation: {const: 'download_nexus'}, requestId, nexusModId: positive, nexusFileId: positive,
        size: positive, sha256: {type: 'string', pattern: '^[a-f0-9]{64}$'}, reuseOnly: {type: 'boolean'}}),
      strict({operation: {const: 'install_local_archive'}, requestId, archivePath,
        size: {type: 'integer', minimum: 1, maximum: 64 * 1024 * 1024}, sha256: {type: 'string', pattern: '^[a-f0-9]{64}$'}}),
    ]}}, deploy: {oneOf: [{type: 'null'}, strict({requestId})]}}),
      anyOf: [{properties: {steps: {minItems: 1}}}, {properties: {deploy: {type: 'object'}}}],
    },
  }},
  annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true},
};

export const PREFLIGHT_PLAN_TOOL = {
  name: 'preflight_mod_plan',
  description: 'Check a reviewed plan against live Vortex without applying it. Checks local journal absence, the pinned game/profile/filesystem context, unused request IDs and adapter interlock, and own-local install readiness when applicable. Observations can become stale. Does not verify archive contents, individual mod eligibility or deployed files.',
  inputSchema: strict({plan: RUN_PLAN_TOOL.inputSchema.properties.plan}),
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
};

export const INSPECT_PLAN_TOOL = {
  name: 'inspect_mod_plan',
  description: 'Read a durable local plan journal by its full planId and reconcile only its exact recorded intent request IDs, with at most four reads in flight. Reports historical adapter receipts and uncertainty; never resumes, retries or clears a lock. Missing local history does not prove no effects in another workspace. Not current-state or disk deployment proof.',
  inputSchema: {type: 'object', required: ['planId'], additionalProperties: false,
    properties: {planId: {type: 'string', pattern: '^[a-f0-9]{64}$'}}},
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
};
