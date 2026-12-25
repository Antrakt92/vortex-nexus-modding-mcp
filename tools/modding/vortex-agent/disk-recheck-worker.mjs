import {parentPort, workerData} from 'node:worker_threads';
import {checkObservation} from './disk-observations.mjs';

let expected = 1;
parentPort.on('message', round => {
  let count = 0;
  try {
    if (round !== expected++) throw Error('DISK_BASELINE_RECHECK_FAILED');
    for (const row of workerData.rows) {
      checkObservation(row);
      count++;
    }
    parentPort.postMessage({round, count});
    if (round === workerData.rounds) parentPort.close();
  } catch (error) {
    const code = ['DISK_BASELINE_PARENT_CHANGED','DISK_BASELINE_FILE_CHANGED'].includes(error.message)
      ? error.message : 'DISK_BASELINE_RECHECK_FAILED';
    parentPort.postMessage({round, count, error: code});
    parentPort.close();
  }
});
