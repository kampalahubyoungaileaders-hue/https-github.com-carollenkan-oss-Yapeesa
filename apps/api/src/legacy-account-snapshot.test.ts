import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractLegacyAccounts,
  legacyStatements,
} from './legacy-account-snapshot.js';
import { parseAccountSnapshot } from '../../web/src/import-reconciliation.js';
const schema = (table: string, names: string[]) =>
  `CREATE TABLE \`${table}\` (${names.map((n) => `\`${n}\` varchar(255)`).join(',')});`;
const savings = [
  'id',
  'currency_code',
  'currency_digits',
  'status_enum',
  'account_balance_derived',
  'private_note',
];
const loan = [
  'id',
  'currency_code',
  'currency_digits',
  'loan_status_id',
  'total_outstanding_derived',
  'principal_outstanding_derived',
  'interest_outstanding_derived',
  'fee_charges_outstanding_derived',
  'penalty_charges_outstanding_derived',
  'total_overpaid_derived',
];
const prefix = schema('m_savings_account', savings) + schema('m_loan', loan);
const dump =
  prefix +
  "INSERT INTO `m_savings_account` VALUES\n(9007199254740993,'UGX',2,300,-12.34,'private; \\' name'),(2,'UGX',2,300,0,'another''note');" +
  "INSERT INTO `m_loan` VALUES(1,'UGX',2,700,0,0,0,NULL,0,12.34);";
async function* chunks(s: string, size = 19) {
  for (let i = 0; i < s.length; i += size) yield s.slice(i, i + size);
}
const key = Buffer.alloc(32, 7);
test('private snapshot preserves exact balances and separate overpayments while excluding identifiers/free text', async () => {
  const result = await extractLegacyAccounts(chunks(dump), key);
  assert.equal(result.accounts, 3);
  assert(!result.csv.includes('9007199254740993'));
  assert(!result.csv.includes('private'));
  assert(!result.csv.includes('another'));
  const snapshot = parseAccountSnapshot(result.csv);
  assert.deepEqual(snapshot.issues, []);
  assert.equal(snapshot.accounts[0]!.amounts[0], -1234n);
  assert.equal(snapshot.accounts[2]!.amounts[5], 1234n);
  assert.equal(result.nullDerived['loan.fee_charges_outstanding_derived'], 1);
  assert.equal(
    result.csv,
    (await extractLegacyAccounts(chunks(dump, 1), key)).csv,
  );
  assert.notEqual(
    result.csv,
    (await extractLegacyAccounts(chunks(dump), Buffer.alloc(32, 8))).csv,
  );
});
test('SQL boundaries preserve quoted semicolons, escaped quotes and comments across tiny chunks', async () => {
  const statements = [];
  for await (const statement of legacyStatements(
    chunks(
      "-- comment;\nSELECT 'a;\\'b'; /* ignore; */ SELECT 'c'';d'; -- trailing;\n",
      1,
    ),
  ))
    statements.push(statement);
  assert.equal(statements.length, 2);
});
test('malformed/ambiguous sources, duplicate accounts, expressions and fractional precision fail closed', async () => {
  for (const bad of [
    dump.replace('-12.34', '-12.345'),
    dump.replace('9007199254740993', '2'),
    dump.replace('-12.34', '1+2'),
    dump.replace('700,0,0,0', '700,1,0,0'),
    dump.slice(0, -3),
    dump.replace('VALUES\n', '(id) VALUES\n'),
  ])
    await assert.rejects(() => extractLegacyAccounts(chunks(bad), key));
  await assert.rejects(() =>
    extractLegacyAccounts(chunks(dump), Buffer.alloc(8)),
  );
});
test('extra SQL decimal scale is removed only when every extra digit is zero', async () => {
  const result = await extractLegacyAccounts(
    chunks(dump.replace('-12.34', '-12.340000')),
    key,
  );
  assert(result.csv.includes('-12.34,'));
  assert(!result.csv.includes('-12.340000'));
  assert(result.formatNormalizations > 0);
  await assert.rejects(() =>
    extractLegacyAccounts(chunks(dump.replace('-12.34', '-12.340001')), key),
  );
});
test('dump routines are bounded statements and never contribute executable account rows', async () => {
  const routine =
    "DELIMITER ;;\nCREATE PROCEDURE ignored() BEGIN INSERT INTO `m_savings_account` VALUES(9,'UGX',2,300,99,'not actual data'); END ;;\nDELIMITER ;\n";
  const result = await extractLegacyAccounts(
    chunks(prefix + '\n' + routine + dump.slice(prefix.length), 1),
    key,
  );
  assert.equal(result.accounts, 3);
  await assert.rejects(() =>
    extractLegacyAccounts(
      chunks(
        prefix +
          '\nDELIMITER $$\nCREATE PROCEDURE incomplete() BEGIN SELECT 1;',
      ),
      key,
    ),
  );
});

test('unsupported top-level writes cannot yield an incomplete successful snapshot', async () => {
  for (const statement of [
    'INSERT IGNORE INTO `m_loan` VALUES(2);',
    'INSERT INTO `another_db`.`m_loan` VALUES(2);',
    'REPLACE INTO `m_loan` VALUES(2);',
    'UPDATE `m_loan` SET total_outstanding_derived=1;',
    'DELETE FROM `m_savings_account` WHERE id=2;',
    '/*!50000 INSERT INTO `m_loan` VALUES(2) */;',
    '/* preceding note */ /*!50000 INSERT INTO `m_loan` VALUES(2) */;',
    'TRUNCATE TABLE `m_loan`;',
    "LOAD DATA INFILE 'ignored' INTO TABLE `m_loan`;",
    'CALL update_balances();',
  ])
    await assert.rejects(() =>
      extractLegacyAccounts(chunks(dump + statement), key),
    );
  const upper = await extractLegacyAccounts(
    chunks(dump.replaceAll('m_loan', 'M_LOAN')),
    key,
  );
  assert.equal(upper.csv, (await extractLegacyAccounts(chunks(dump), key)).csv);
});
