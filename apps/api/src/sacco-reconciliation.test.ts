import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nativeAuditEvidence,
  requireNewDispatch,
} from './sacco-reconciliation.js';
const audit = {
  id: '9007199254740993',
  actionName: 'DEPOSIT',
  entityName: 'SAVINGSACCOUNT',
  maker: 'individual_maker',
  processingResult: 'processed',
  resourceId: '9007199254740994',
  commandAsJson: '{"transactionAmount":12.34,"note":"private fixture"}',
};
test('an old engine key never authorises another dispatch after a pending or uncertain receipt', () => {
  requireNewDispatch('new');
  for (const status of [
    'pending',
    'uncertain',
    'succeeded',
    'rejected',
    undefined,
  ])
    assert.throws(
      () => requireNewDispatch(status),
      /FINERACT_OUTCOME_UNCERTAIN/,
    );
});
test('captures exact native audit references with a hash instead of persisting customer command values', () => {
  const evidence = nativeAuditEvidence(audit, audit.id);
  assert.equal(evidence.proof['resource_id'], '9007199254740994');
  assert.equal(evidence.command['transactionAmount'], '12.34');
  assert(!JSON.stringify(evidence.proof).includes('private fixture'));
  assert.match(evidence.evidenceHash, /^[a-f0-9]{64}$/);
  assert.notEqual(
    nativeAuditEvidence(
      { ...audit, commandAsJson: '{"transactionAmount":12.35}' },
      audit.id,
    ).evidenceHash,
    evidence.evidenceHash,
  );
});
test('rejects wrong references, credential audit entities and malformed audit bodies', () => {
  for (const bad of [
    { ...audit, id: '42' },
    { ...audit, entityName: 'USER' },
    { ...audit, resourceId: 9007199254740994 },
    { ...audit, commandAsJson: '[]' },
    { ...audit, commandAsJson: 'broken' },
  ])
    assert.throws(() => nativeAuditEvidence(bad, audit.id));
});
test('native audit zero-valued optional resource slots are absent references', () => {
  const evidence = nativeAuditEvidence(
    { ...audit, subresourceId: '0' },
    audit.id,
  );
  assert.equal(evidence.proof['sub_resource_id'], undefined);
});
test('missing native processing labels remain explicitly unknown, never assumed posted', () => {
  const result = nativeAuditEvidence(
    { ...audit, processingResult: null },
    audit.id,
  );
  assert.equal(result.proof['processing_result'], 'not_reported');
});
