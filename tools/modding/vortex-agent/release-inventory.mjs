const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const need = (condition, code) => { if (!condition) throw Error(code); };

// Use exact store keys. Different installed variants may share an archive or
// a Nexus ID. Only repeated keys within the same inventory are ambiguous.
export function indexReleaseRows(state, context, {validId, invalid, duplicate, mismatch = invalid}) {
  function index(rows, valid) {
    need(Array.isArray(rows) && rows.length <= 12000, invalid);
    const result = new Map();
    for (const row of rows) {
      need(record(row) && validId(row.id) && valid(row), invalid);
      need(!result.has(row.id), duplicate);
      result.set(row.id, row);
    }
    return result;
  }

  const {automation,otherGames}=state;
  need(record(automation) && ['deploy','install','enable','start','minimized']
    .every(key=>typeof automation[key] === 'boolean'), invalid);
  need(record(otherGames) && !Object.hasOwn(otherGames,context.gameId)
    && Object.values(otherGames).every(digest), invalid);

  const mods = index(state.raw.mods, row => !Object.hasOwn(row,'nativeIdMismatch')
    && digest(row.ruleHash) && digest(row.recordSHA256));
  const profiles = index(state.raw.profiles, row => digest(row.recordSHA256) && record(row.modState)
    && Object.values(row.modState).every(flag => typeof flag?.enabled === 'boolean'));
  const downloads = index(state.raw.downloads, row => digest(row.recordSHA256)
    && Array.isArray(row.recordKeys) && row.recordKeys.every(key => typeof key === 'string')
    && new Set(row.recordKeys).size === row.recordKeys.length);
  const tags = index(state.tags, row => (row.referenceTag === null || typeof row.referenceTag === 'string')
    && Array.isArray(row.referenceTags) && row.referenceTags.every(tag => typeof tag === 'string'));
  const {gameDownloads} = state.raw;
  need(Number.isSafeInteger(gameDownloads) && gameDownloads >= 0 && gameDownloads <= downloads.size, invalid);
  const active = profiles.get(context.profileId);
  need(active?.gameId === context.gameId && mods.size === tags.size, invalid);
  for (const [id, mod] of mods) {
    need(tags.has(id), invalid);
    const enabled = Object.hasOwn(active.modState, id) && active.modState[id].enabled;
    need(mod.enabled === enabled, mismatch);
  }
  return {mods, profiles, downloads, tags};
}
