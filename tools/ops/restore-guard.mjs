import assert from 'node:assert/strict';

export function validateRestoredTarget(table, proof, source, arnPrefix) {
  assert.ok(table && source.TableId && source.TableArn);
  assert.ok(proof.target.startsWith('surtironda-restore-' + proof.stage + '-'));
  assert.ok(proof.backupArn.startsWith(source.TableArn + '/backup/'));
  assert.notEqual(table.TableArn, source.TableArn);
  assert.equal(table.TableArn, arnPrefix + proof.target);
  assert.ok(table.TableId);
  assert.notEqual(table.TableId, source.TableId);
  if (proof.targetId) assert.equal(table.TableId, proof.targetId);
  const summaryArn = table.RestoreSummary?.SourceBackupArn;
  if (summaryArn) assert.equal(summaryArn, proof.backupArn);
  else {
    const accepted = proof.restoreAcceptance;
    assert.ok(accepted?.requestId, 'Falta la aceptación de RestoreTableFromBackup.');
    assert.equal(accepted.sourceBackupArn, proof.backupArn);
    assert.equal(accepted.tableId, table.TableId);
    assert.equal(accepted.tableArn, table.TableArn);
  }
}
