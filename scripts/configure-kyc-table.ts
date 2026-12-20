import { Fineract } from '../apps/api/src/fineract.js';
import {
  inspectKycTable,
  installKycTable,
  kycTableName,
} from '../apps/api/src/kyc-native.js';
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(
    'Inspect the versioned client KYC evidence-reference table, or create with --apply. Set KYC_TABLE_ENDPOINT, KYC_TABLE_TENANT, KYC_TABLE_USERNAME and KYC_TABLE_PASSWORD privately. Local loopback additionally requires KYC_TABLE_LOCAL_TEST=1. No customer or financial records are written.',
  );
} else {
  try {
    if (args.length > 1 || (args.length === 1 && args[0] !== '--apply'))
      throw Error('arguments');
    const url = process.env['KYC_TABLE_ENDPOINT'],
      tenant = process.env['KYC_TABLE_TENANT'],
      username = process.env['KYC_TABLE_USERNAME'],
      password = process.env['KYC_TABLE_PASSWORD'];
    if (!url || !tenant || !username || !password) throw Error('configuration');
    const native = new Fineract(
      { url, localTest: process.env['KYC_TABLE_LOCAL_TEST'] === '1' },
      tenant,
      { username, password },
    );
    const result =
      args[0] === '--apply'
        ? await installKycTable(native.request.bind(native))
        : await inspectKycTable(native.request.bind(native));
    console.log(
      JSON.stringify({
        table: kycTableName,
        ...result,
        customerRecordsWritten: 0,
        financialRecordsPosted: 0,
      }),
    );
  } catch {
    console.error(
      'KYC table setup did not complete. Check the private configuration, native operator permissions and existing schema. No automatic write retry was made.',
    );
    process.exitCode = 1;
  }
}
