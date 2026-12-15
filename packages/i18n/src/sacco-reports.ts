export const saccoReportText = {
  title: 'Run accounting reports',
  close: 'Close accounting reports',
  refresh: 'Load available reports',
  choose: 'Choose a report',
  select: 'Select…',
  run: 'Run report',
  pdf: 'Generate current PDF',
  csv: 'Export displayed results as CSV',
  working: 'Working…',
  error:
    'Unable to run this report. Check your report permissions and parameters.',
  limit:
    'This report exceeds the supported size. Choose a narrower period or scope; no results were truncated.',
  unavailable:
    'This report is unavailable for your staff account or uses an unsupported format.',
  generated: 'Generated at',
  rows: 'Records',
  previous: 'Previous page',
  next: 'Next page',
  empty: 'No records matched these parameters.',
  help: 'Run configured accounting reports with your individual staff permissions. Amounts are displayed exactly as reported. No report changes financial records.',
  pdfHelp:
    'PDF generation runs the report again using the displayed parameters. Its generation time identifies that fresh snapshot.',
  allCode:
    'Use the report’s documented reference values; -1 selects all only where that report supports it.',
} as const;
