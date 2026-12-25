'use strict';

// Detect duplicate decoded keys before JSON.parse discards them. This accepts
// ordinary JSON formatting; callers still pin the original bytes separately.
function parseStrictJSON(bytes, options = {}) {
  return parseDocument(bytes, options);
}

// Only joined offline evidence can budget two to four named state objects.
// Paths come from the reader's schema, never from the input document.
function parseStrictSnapshotGroup(bytes, options, paths) {
  if (!Array.isArray(paths) || paths.length < 2 || paths.length > 4)
    throw Error('STRICT_JSON_INVALID');
  const root = new Map();
  for (const [index, path] of paths.entries()) {
    if (typeof path !== 'string' || path.length > 128 || !/^(?:[a-zA-Z]+\.){1,5}state$/.test(path))
      throw Error('STRICT_JSON_INVALID');
    let node = root;
    for (const key of path.split('.')) {
      if (node.slot) throw Error('STRICT_JSON_INVALID');
      if (!node.has(key)) node.set(key, new Map());
      node = node.get(key);
    }
    if (node.slot || node.size) throw Error('STRICT_JSON_INVALID');
    node.slot = index + 1;
  }
  return parseDocument(bytes, options, root, paths.length);
}

function parseDocument(bytes, options, root, slots = 1) {
  const fail = code => {throw Error(code);};
  if (!(bytes instanceof Uint8Array) || !options || typeof options !== 'object' || Array.isArray(options)
      || Object.keys(options).some(key => !['maxBytes', 'maxDepth', 'maxTokens'].includes(key)))
    fail('STRICT_JSON_INVALID');
  const {maxBytes = 8 * 1024 * 1024, maxDepth = 32, maxTokens = 200000} = options;
  if (![maxBytes, maxDepth, maxTokens].every(n => Number.isSafeInteger(n) && n > 0)
      || maxBytes > 64 * 1024 * 1024 || maxDepth > 128 || maxTokens > 2000000
      || bytes.byteLength > maxBytes) fail('STRICT_JSON_LIMIT');
  let text;
  try {text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);}
  catch {fail('STRICT_JSON_INVALID');}
  const token = /[\x20\x09\x0a\x0d]+|"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|[{}\[\]:,]|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const stack = []; let at = 0, count = 0, observed = 0;
  // The envelope and each state have separate ceilings. The entire document
  // must also fit the number of snapshots actually present.
  const budgets = root && Array(slots + 1).fill(maxTokens);
  const total = maxTokens * slots;
  while (at < text.length) {
    token.lastIndex = at;
    const found = token.exec(text);
    if (!found) fail('STRICT_JSON_INVALID');
    const value = found[0]; at = token.lastIndex;
    if (/^[\x20\x09\x0a\x0d]/.test(value)) continue;
    if (++count > total) fail('STRICT_JSON_LIMIT');
    const parent = stack.at(-1);
    const branch = value === '{' ? (parent ? parent.next : root) : undefined;
    const slot = branch?.slot ?? parent?.slot ?? 0;
    if (budgets && --budgets[slot] < 0) fail('STRICT_JSON_LIMIT');
    if (value === '{' || value === '[') {
      if (stack.length >= maxDepth) fail('STRICT_JSON_LIMIT');
      if (branch?.slot) observed++;
      stack.push({kind: value, keys: value === '{' ? new Set() : null, wantsKey: true, branch, slot});
    } else if (value === '}' || value === ']') {
      if (stack.pop()?.kind !== (value === '}' ? '{' : '[')) fail('STRICT_JSON_INVALID');
    } else {
      if (value === ',' && parent?.kind === '{') parent.wantsKey = true;
      else if (value.startsWith('"') && parent?.kind === '{' && parent.wantsKey) {
        let key;
        try {key = JSON.parse(value);} catch {fail('STRICT_JSON_INVALID');}
        if (parent.keys.has(key)) fail('STRICT_JSON_DUPLICATE_KEY');
        parent.keys.add(key); parent.wantsKey = false;
        if (parent.branch) parent.next = parent.branch.get(key);
      } else if (/^[-0-9]/.test(value) && !Number.isFinite(Number(value))) fail('STRICT_JSON_INVALID');
    }
  }
  if (stack.length) fail('STRICT_JSON_INVALID');
  if (budgets && count > Math.max(1, observed) * maxTokens) fail('STRICT_JSON_LIMIT');
  try {return JSON.parse(text);} catch {fail('STRICT_JSON_INVALID');}
}

module.exports = {parseStrictJSON, parseStrictSnapshotGroup};
