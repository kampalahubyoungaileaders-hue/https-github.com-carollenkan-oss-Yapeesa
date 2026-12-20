import {
  inspectLenderCollectionsReport,
  installLenderCollectionsReport,
  lenderCollectionsReport,
} from '../apps/api/src/lender-collections.js';
import { cashJournalReport } from '../apps/api/src/sacco-cash-journal.js';
import { Fineract } from '../apps/api/src/fineract.js';
import {
  cashCustodyReport,
  cashCloseReport,
  inspectCashCloseReport,
  installCashCloseReport,
  inspectCashCustodyReport,
  installCashCustodyReport,
  cashierDayReport,
  inspectCashierDayReport,
  installCashierDayReport,
  cashPostingQueueReport,
  inspectCashPostingQueueReport,
  installCashPostingQueueReport,
  inspectCashJournalReport,
  installCashJournalReport,
} from '../apps/api/src/sacco-cash-custody.js';
import {
  inspectCashReport,
  installCashReport,
} from '../apps/api/src/sacco-report-setup.js';
import {
  inspectPendingApprovalReport,
  installPendingApprovalReport,
  pendingApprovalReport,
} from '../apps/api/src/sacco-pending-recovery.js';
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(
    'Configure private native cashier reports. Use --custody for original-maker evidence, --day-review for cash movement evidence, --cash-journal for native ledger comparison, --cash-close for final close evidence, --posting-queue for posting hold preflight, --pending-recovery for interrupted approvals or --lender-collections for the lender worklist. Without --apply, only inspect. Set CASH_REPORT_ENDPOINT, CASH_REPORT_TENANT, CASH_REPORT_USERNAME, CASH_REPORT_PASSWORD in a private environment. Local loopback requires CASH_REPORT_LOCAL_TEST=1. No financial records are posted.',
  );
} else {
  try {
    if (
      args.some(
        (a) =>
          ![
            '--apply',
            '--custody',
            '--pending-recovery',
            '--lender-collections',
            '--day-review',
            '--cash-journal',
            '--cash-close',
            '--posting-queue',
          ].includes(a),
      ) ||
      args.filter((a) => a !== '--apply').length > 1 ||
      new Set(args).size !== args.length
    )
      throw new Error('arguments');
    const url = process.env['CASH_REPORT_ENDPOINT'],
      tenant = process.env['CASH_REPORT_TENANT'],
      username = process.env['CASH_REPORT_USERNAME'],
      password = process.env['CASH_REPORT_PASSWORD'];
    if (!url || !tenant || !username || !password)
      throw new Error('configuration');
    const native = new Fineract(
      { url, localTest: process.env['CASH_REPORT_LOCAL_TEST'] === '1' },
      tenant,
      { username, password },
    );
    const request = native.request.bind(native);
    const report = args.includes('--lender-collections')
      ? {
          name: lenderCollectionsReport.name,
          inspect: inspectLenderCollectionsReport,
          install: installLenderCollectionsReport,
        }
      : args.includes('--cash-close')
        ? {
            name: cashCloseReport.name,
            inspect: inspectCashCloseReport,
            install: installCashCloseReport,
          }
        : args.includes('--cash-journal')
          ? {
              name: cashJournalReport.name,
              inspect: inspectCashJournalReport,
              install: installCashJournalReport,
            }
          : args.includes('--posting-queue')
            ? {
                name: cashPostingQueueReport.name,
                inspect: inspectCashPostingQueueReport,
                install: installCashPostingQueueReport,
              }
            : args.includes('--day-review')
              ? {
                  name: cashierDayReport.name,
                  inspect: inspectCashierDayReport,
                  install: installCashierDayReport,
                }
              : args.includes('--pending-recovery')
                ? {
                    name: pendingApprovalReport.name,
                    inspect: inspectPendingApprovalReport,
                    install: installPendingApprovalReport,
                  }
                : args.includes('--custody')
                  ? {
                      name: cashCustodyReport.name,
                      inspect: inspectCashCustodyReport,
                      install: installCashCustodyReport,
                    }
                  : {
                      name: 'Yapesa Cashier Cash v1',
                      inspect: inspectCashReport,
                      install: installCashReport,
                    };
    const result = await (
      args.includes('--apply') ? report.install : report.inspect
    )(request);
    console.log(
      JSON.stringify({
        report: report.name,
        status: result.status,
        ...('created' in result ? { created: result.created } : {}),
        financialRecordsPosted: 0,
      }),
    );
  } catch {
    console.error(
      'Cash report setup did not complete. Check private configuration, operator report permissions and existing report definition. No automatic write retry was made.',
    );
    process.exitCode = 1;
  }
}
