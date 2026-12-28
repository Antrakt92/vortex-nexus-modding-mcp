import receipts from './receipts.cjs';

// These predicates classify the adapter envelope only. Callers must still
// bind it to the requested parameters, durable evidence and observed state.
function settled(record) {
  return record !== null && typeof record === 'object' && !Array.isArray(record)
    && record.protocol === 'vortex-agent/1' && record.incompleteCompletionObserved === false
    && record.interlock === null && Array.isArray(record.receiptIssues) && record.receiptIssues.length === 0;
}

export function unusedReceipt(record) {
  return settled(record) && record.terminalOperationVerified === false
    && record.adapterTerminalReceiptObserved === false && record.attempt === null
    && record.completion === null && record.failure === null;
}

function terminal(record, operation) {
  return settled(record) && record.adapterTerminalReceiptObserved === true
    && record.attempt?.operation === operation;
}

export function completedReceipt(record, operation) {
  return terminal(record,operation) && record.terminalOperationVerified === true
    && record.failure === null && receipts.validCompletion(record.completion,record.attempt);
}

export function refusedBeforeEffect(record, operation) {
  return terminal(record,operation) && record.terminalOperationVerified === false
    && record.completion === null && receipts.validAttempt(record.attempt)
    && receipts.validFailure(record.failure,record.attempt) && record.failure.effectsMayHaveOccurred === false;
}
