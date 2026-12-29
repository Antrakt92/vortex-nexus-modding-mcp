// Stock Vortex 2.12 returns inspection objects from Promise.allSettled.
// Normalize at the SDK boundary and drain siblings even after a rejection.
export function settleReviewReads(reads) {
  return Promise.all(reads.map(async read => {
    try { return {status:'fulfilled',value:await read}; }
    catch (reason) { return {status:'rejected',reason}; }
  }));
}
