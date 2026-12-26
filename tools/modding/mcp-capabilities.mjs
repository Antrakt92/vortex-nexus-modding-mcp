// Static inspection by default. Live comparison only initializes the reviewed
// bridge and requests its tool list. No adapter imports or operation dispatch.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const guide = 'tools/modding/references/mcp-capabilities.md';
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
export const loadCatalog = () => JSON.parse(read(guide.replace('.md', '.json')));
const lf = s => s.replaceAll('\r\n', '\n');
const digest = s => createHash('sha256').update(lf(s)).digest('hex');
const owners = ['vortex-nexus-api-audit', 'vortex-mod-lifecycle', 'vortex-collection-management'];

function section(text, start, end) {
  const i = text.indexOf(start), j = text.indexOf(end, i + start.length);
  if (i < 0 || j < 0) throw Error('DECLARATION_BOUNDARY');
  return text.slice(i, j);
}

// This is an offline change detector for the reviewed registration layout.
// A source match alone cannot establish what is running in Vortex.
export function sourceContract(reader = read) {
  const [extension, receipts, bridge, plans] = ['extension.cjs', 'receipts.cjs', 'bridge.mjs', 'plan-tool.mjs']
    .map(file => lf(reader('tools/modding/vortex-agent/' + file)));
  const register = section(extension, 'function register(', 'function start(');
  const archives = section(receipts, 'const TRACKED_ARCHIVES', 'const trackedRoute');
  const local = section(bridge, 'const INSPECT_TOOL =', '];');
  const tokens = local.match(/const LOCAL_TOOLS\s*=\s*\[([A-Z_,\s]+)$/)?.[1];
  if (!tokens) throw Error('LOCAL_DECLARATIONS');
  const names = new Set();
  function add(name) {
    if (!name || names.has(name)) throw Error('INVALID_REGISTRATION');
    names.add(name);
  }
  for (const [, name] of register.matchAll(/^\s*add\(\s*['"](\w+)['"]\s*,/gm)) add(name);
  for (const field of ['plan', 'install']) {
    if (!new RegExp('^\\s*add\\(\\s*' + field + '\\s*,', 'm').test(register)) continue;
    const pattern = new RegExp('\\b' + field + '\\s*:\\s*["\\x27](\\w+)["\\x27]', 'g');
    for (const [, name] of archives.matchAll(pattern)) add(name);
  }
  if (/\.filter\(tool => tool\.name !== 'install_download' && !LOCAL_TOOLS\.some/.test(bridge))
    names.delete('install_download');
  for (const symbol of tokens.split(',').map(s => s.trim())) {
    const declaration = new RegExp('const ' + symbol + '\\s*=\\s*\\{\\s*name:\\s*["\\x27](\\w+)["\\x27]');
    add((local + '\n' + plans).match(declaration)?.[1]);
  }
  const sources = { register, archives, local, plans,
    metadata: section(bridge, 'function maintainedToolMetadata(', 'export const MAX_RESPONSE_BYTES'),
    bridgeFilter: bridge.split('\n').filter(line => line.includes("tool.name !== 'install_download'")).join('\n') };
  return { names: [...names].sort(), pins: Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, digest(v)])) };
}

function namesDiff(expected, actual) {
  return { added: actual.filter(n => !expected.includes(n)).sort(),
    removed: expected.filter(n => !actual.includes(n)).sort() };
}

export function checkSource(catalog, reader = read) {
  const actual = sourceContract(reader);
  const issues = [], diff = namesDiff(catalog.tools.map(t => t.name), actual.names);
  if (diff.added.length || diff.removed.length) issues.push({ code: 'REVIEW_OPERATION_CHANGE', ...diff });
  for (const field of new Set([...Object.keys(actual.pins), ...Object.keys(catalog.pins)]))
    if (catalog.pins[field] !== actual.pins[field]) issues.push({ code: 'REVIEW_DECLARATION_CHANGE', field });
  return issues;
}

export function toolSchema(catalog, item) {
  return { name: item.name, annotations: item.annotations, inputSchema: item.inputSchema,
    ...(item.output === null ? {} : { outputSchema: catalog.outputs[item.output] }) };
}

export function checkCatalog(catalog, reader = read) {
  const names = new Set(), topics = new Map(), issues = [];
  for (const t of catalog.tools) {
    if (!/^[a-z][a-z0-9_]+$/.test(t.name) || t.name === 'install_download' || names.has(t.name)
        || !owners.includes(t.skill) || ![t.topic, t.purpose, t.requires, t.result, t.onFailure]
          .every(v => typeof v === 'string' && v.trim() && !/[|\r\n]/.test(v))
        || typeof t.annotations?.readOnlyHint !== 'boolean'
        || t.annotations.destructiveHint !== !t.annotations.readOnlyHint
        || t.inputSchema?.type !== 'object'
        || (t.output !== null && !Object.hasOwn(catalog.outputs, t.output))
        || !/^(?:docs|tools\/modding\/vortex-agent)\/[\w-]+\.md$/.test(t.guide))
      issues.push({ code: 'INVALID_CARD', name: t.name });
    const group = [t.skill, t.guide];
    if (topics.has(t.topic) && !isDeepStrictEqual(topics.get(t.topic), group))
      issues.push({ code: 'INCONSISTENT_TOPIC', name: t.name });
    topics.set(t.topic, group);
    names.add(t.name);
  }
  for (const file of new Set(catalog.tools.map(t => t.guide))) {
    try {
      if (!issues.length && !reader(file).trim()) throw Error();
    } catch { issues.push({ code: 'MISSING_GUIDE', file }); }
  }
  for (const skill of owners) if (!catalog.tools.some(t => t.skill === skill))
    issues.push({ code: 'MISSING_OWNER', skill });
  return issues;
}

// Ignore key order, order in set-valued keywords and non-contractual prose.
// Property names (including "description" and "title") are data.
function normalize(x, key = '') {
  if (Array.isArray(x)) {
    const items = x.map(v => normalize(v));
    return ['required', 'enum', 'type'].includes(key)
      ? items.sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : items;
  }
  if (x === null || typeof x !== 'object') return x;
  const map = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'].includes(key);
  return Object.fromEntries(Object.keys(x).sort()
    .filter(k => map || !['description', 'title', '$comment', 'examples'].includes(k))
    .map(k => [k, normalize(x[k], map ? '' : k)]));
}

function differences(a, b, key = '') {
  if (isDeepStrictEqual(a, b)) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return [key];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .flatMap(k => differences(a[k], b[k], key ? key + '.' + k : k));
}

export function compareTools(catalog, tools) {
  const map = new Map(), issues = [];
  for (const tool of tools) {
    if (!/^[a-z][a-z0-9_]*$/.test(tool?.name ?? '') || map.has(tool.name))
      throw Error('INVALID_TOOL_LIST');
    map.set(tool.name, tool);
  }
  const diff = namesDiff(catalog.tools.map(t => t.name), [...map.keys()]);
  if (diff.added.length || diff.removed.length) issues.push({ code: 'REVIEW_OPERATION_CHANGE', ...diff });
  for (const item of catalog.tools) {
    const actual = map.get(item.name);
    if (!actual) continue;
    const expected = toolSchema(catalog, item);
    const fields = ['annotations', 'inputSchema', 'outputSchema']
      .flatMap(k => differences(normalize(expected[k]), normalize(actual[k]), k));
    if (fields.length) issues.push({ code: 'REVIEW_SCHEMA_CHANGE', name: item.name, skill: item.skill, fields });
  }
  return issues;
}

export async function collectPages(list) {
  const tools = [], seen = new Set();
  let cursor;
  for (let i = 0; i < 32; i++) {
    const page = await list(cursor === undefined ? {} : { cursor });
    if (!Array.isArray(page?.tools)) throw Error('INVALID_PAGE');
    tools.push(...page.tools);
    cursor = page.nextCursor;
    if (cursor === undefined) return tools;
    if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) throw Error('INVALID_CURSOR');
    seen.add(cursor);
  }
  throw Error('PAGE_LIMIT');
}

// Callers select only a reviewed bridge. The CLI has no executable, URL,
// operation-name or argument override. Never include a server reply in errors.
export async function liveTools(bridge = path.join(here, 'vortex-agent/bridge.mjs')) {
  const proc = spawn(process.execPath, [bridge], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const reader = createInterface({ input: proc.stdout, crlfDelay: Infinity });
  const lines = reader[Symbol.asyncIterator]();
  let expired = false, sequence = 0;
  const timer = setTimeout(() => { expired = true; proc.kill(); }, 30000);
  proc.once('error', () => reader.close());
  proc.stdin.on('error', () => reader.close());
  async function rpc(method, params, notify = false) {
    const id = notify ? undefined : ++sequence;
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    if (notify) return;
    const { value, done } = await lines.next();
    if (done || value.length > 8 * 1024 * 1024) throw Error();
    const response = JSON.parse(value);
    if (response.jsonrpc !== '2.0' || response.id !== id || !response.result || response.error) throw Error();
    return response.result;
  }
  try {
    await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {},
      clientInfo: { name: 'vortex-capabilities', version: '1' } });
    await rpc('notifications/initialized', {}, true);
    return await collectPages(params => rpc('tools/list', params));
  } catch {
    throw Error(expired ? 'BRIDGE_TIMEOUT' : 'BRIDGE_LIST_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
    proc.stdin.end();
    reader.close();
    proc.kill();
  }
}

export function renderGuide(catalog) {
  const readOnly = catalog.tools.filter(t => t.annotations.readOnlyHint).length;
  const lines = ['# Vortex MCP operations by task', '',
    'Generated from [the reviewed registry](mcp-capabilities.json). Run commands from `tools/modding`.', '',
    '- `node mcp-capabilities.mjs --skill SKILL` lists operations for one workflow.',
    '- `node mcp-capabilities.mjs --show NAME` returns one card with exact input, annotations and any output schema.',
    '- `node mcp-capabilities.mjs` checks source registrations and this guide offline. Use `--live` only in the configured workspace with running Vortex. It initializes the bridge and lists tools. It never submits a plan.',
    '- For changes review the source, loaded schemas, host restrictions and affected scenarios. Edit the registry, then run `--write-guide` and repeat both checks. Do not refresh pins on an unexplained difference.', '',
    catalog.tools.length + ' operations. ' + readOnly + ' carry the read-only hint. The other ' +
      (catalog.tools.length - readOnly) + ' can have effects, including commands that default to validation.',
    'Skill names route work and grant no permission. Use [the workflow](../../../docs/AGENT-WORKFLOW.md) and [tool guide](../AGENT-TOOLS.md) for cross-skill tasks. A listed tool still requires the correct running adapter, active profile, live readiness and user scope. The generic install_download route is disabled. A missing output schema promises no particular response shape.', ''];
  let last;
  for (const [i, t] of catalog.tools.entries()) {
    if (last !== t.topic) {
      lines.push('## ' + t.topic, '', '`' + t.skill + '` · [Procedure](../../../' + t.guide + ')', '',
        '| Tool | Mode | Task | Before calling | Verify | If blocked or uncertain |', '| --- | --- | --- | --- | --- | --- |');
      last = t.topic;
    }
    lines.push('| `' + t.name + '` | ' + (t.annotations.readOnlyHint ? 'Read' : 'Effect possible') +
      ' | ' + [t.purpose, t.requires, t.result, t.onFailure].join(' | ') + ' |');
    if (catalog.tools[i + 1]?.topic !== last) lines.push('');
  }
  return lines.join('\n');
}

async function main(args) {
  const catalog = loadCatalog(), [mode, key] = args;
  const issues = checkCatalog(catalog);
  if (['--show', '--skill'].includes(mode) && args.length === 2) {
    if (issues.length) throw Error('INVALID_REGISTRY');
    const chosen = catalog.tools.filter(t => (mode === '--show' ? t.name : t.skill) === key);
    if (!chosen.length) throw Error('UNKNOWN_SELECTION');
    console.log(JSON.stringify(mode === '--show' ? { ...chosen[0], ...toolSchema(catalog, chosen[0]) }
      : chosen.map(t => t.name), null, 2));
    return;
  }
  if (args.length > 1 || ![undefined, '--live', '--write-guide'].includes(mode)) throw Error('INVALID_OPTIONS');
  issues.push(...checkSource(catalog));
  if (!issues.length && mode === '--write-guide') fs.writeFileSync(path.join(root, guide), renderGuide(catalog));
  if (lf(read(guide)) !== renderGuide(catalog)) issues.push({ code: 'STALE_GUIDE' });
  let live = false;
  if (mode === '--live' && !issues.length) {
    issues.push(...compareTools(catalog, await liveTools()));
    live = true;
  }
  console.log(JSON.stringify({ tools: catalog.tools.length, live, issues }, null, 2));
  if (issues.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch(error => {
    console.error(/^[A-Z_]+$/.test(error.message) ? error.message : 'CAPABILITY_CHECK_FAILED');
    process.exitCode = 1;
  });
