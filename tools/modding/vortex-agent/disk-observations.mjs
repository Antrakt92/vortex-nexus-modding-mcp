import fs from 'node:fs';
import os from 'node:os';
import {Worker} from 'node:worker_threads';

const need = (value, code) => {if (!value) throw Error(code);};
export const node = stat => `${stat.dev}:${stat.ino}`;
export const stamp = stat => [stat.dev, stat.ino, stat.size, stat.nlink, stat.mtimeNs, stat.ctimeNs].join(':');
export function checkParents(parents) {
  for (const [dir, id] of parents) {
    const stat = fs.lstatSync(dir, {bigint: true});
    need(stat.isDirectory() && !stat.isSymbolicLink() && node(stat) === id, 'DISK_BASELINE_PARENT_CHANGED');
  }
}
export function checkObservation(observation) {
  checkParents(observation.parents);
  need(stamp(fs.lstatSync(observation.file, {bigint: true})) === observation.generation, 'DISK_BASELINE_FILE_CHANGED');
}

const failure = 'DISK_BASELINE_RECHECK_FAILED';
const timeoutMs = 120000;

// One immutable slice for this capture only. Wait for a complete response
// every time and for a clean worker exit after the final response.
function startChecker(rows, rounds) {
  const worker = new Worker(new URL('./disk-recheck-worker.mjs', import.meta.url),
    {workerData: {rows, rounds}, execArgv: [], env: {}, stdout: true, stderr: true});
  let failed = false, pending;
  function settle(code) {
    if (code) failed = true;
    if (!pending) return;
    clearTimeout(pending.timer);
    if (code) pending.reject(Error(code));
    else pending.resolve();
    pending = undefined;
  }
  worker.on('error', () => settle(failure));
  worker.on('exit', code => settle(code === 0 && pending?.waitingForExit ? null : failure));
  worker.on('message', reply => {
    if (!pending || pending.waitingForExit || reply?.round !== pending.round) return settle(failure);
    if (reply.error === 'DISK_BASELINE_PARENT_CHANGED' || reply.error === 'DISK_BASELINE_FILE_CHANGED')
      return settle(reply.error);
    if (reply.error !== undefined || reply.count !== rows.length) return settle(failure);
    if (pending.round === rounds) pending.waitingForExit = true;
    else settle();
  });
  return {
    stop: () => worker.terminate(),
    healthy: () => !failed,
    check(round) {
      return new Promise((resolve, reject) => {
        pending = {round, resolve, reject, timer: setTimeout(() => settle(failure), timeoutMs)};
        if (failed) return settle(failure);
        try { worker.postMessage(round); } catch { settle(failure); }
      });
    },
  };
}

function workerCount(observations) {
  // Avoid launch cost for small inventories and large cross-thread clones for deep paths.
  if (observations.size < 384 || observations.size > 8192) return 0;
  let chars = 0;
  for (const {file, parents} of observations.values()) {
    chars += file.length;
    for (const [dir] of parents) chars += dir.length;
    if (chars > 8 * 1024 ** 2) return 0;
  }
  return Math.min(3, Math.max(0, os.availableParallelism() - 1));
}

// The first yield supplies the complete inventory. Each subsequent yield is
// a barrier before the generator may inspect discovery, serialize or write.
function result(steps) {
  const step = steps.next();
  need(step.done, failure);
  return step.value;
}

export function finishSerial(steps, {observations, rounds} = steps.next().value) {
  for (let round=1; round<=rounds; round++) {
    need(!steps.next().done, failure);
    for (const observation of observations.values()) checkObservation(observation);
  }
  return result(steps);
}

export async function finishRelease(steps) {
  const plan = steps.next().value;
  const {observations, rounds} = plan;
  const count = workerCount(observations);
  if (!count) return finishSerial(steps, plan);
  const local = Array.from(observations.values());
  const size = Math.floor(local.length / (count + 1)), workers = [];
  try {
    for (let i=0; i<count; i++) {
      const slice = local.splice(-size).map(({file, generation, parents}) => ({file, generation, parents}));
      workers.push(startChecker(slice, rounds));
    }
    for (let round=1; round<=rounds; round++) {
      need(!steps.next().done, failure);
      const deadline = performance.now() + timeoutMs;
      const checks = workers.map(worker => worker.check(round));
      checks.push((async () => {for (const row of local) checkObservation(row);})());
      await Promise.all(checks);
      // A failure can arrive after this worker replied, while waiting for a peer.
      need(workers.every(worker => worker.healthy()) && performance.now() < deadline, failure);
    }
  } finally { await Promise.all(workers.map(worker => worker.stop())); }
  return result(steps);
}
