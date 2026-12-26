# Group reviews

The Reviews tab lists recorded share/loan calculation differences and their saved
review cases. Ordinary members cannot browse the queue. Verified Fencher
administrators can inspect it; decisions require actual current group officer
roles and MFA, including for an administrator who wants to participate.

An officer opens a case with a reason. The server captures the eligible original
record, including client inputs, authoritative amounts and calculation version.
Money in evidence is serialized as integer strings. The source cannot be changed.

An officer proposes an outcome and reason. Two distinct current officers approve
that exact latest proposal. Replacing a proposal stales earlier consent; removed
roles no longer count. Outcomes confirm the original record or record that a
correction is required. Both are append-only decisions; neither changes money.
The original discrepancy flag remains as historical evidence, with the separate
review decision linked beside it.

Closed-meeting and completed-share-out reviews preserve the original snapshot.
The Reviews tab lists eligible share purchases, fine payments, and Social Fund
contributions by journal. Two current officers can approve a full cash refund.
The secretary confirms the exact cash returned on the registered writer device
in a later open meeting of the same active cycle.

- A share refund debits share capital. A fine refund debits fine income and
  reopens the unpaid portion of the original charge. Both consume unrestricted
  cash after setting aside the Social Fund reserve.
- A Social Fund contribution refund reduces the restricted fund and requires
  sufficient fund and meeting cash, an active contributor, and an approver from
  the destination meeting's configured Social Fund roles. If the rule requires
  separate approval, that officer must differ from the recorder. The current
  meeting's own contribution requirement remains in force.

The refund links to the original posting and retains the old closing receipt.
Each original payment can be refunded once. Grants, loan movements, and
finalized share-outs have different obligations and remain subject to separate
approved adjustment policies.

Actor-bound UUIDv7 commands replay permanently. Clients cannot insert or edit
review tables directly. The review executor has no journal-write privileges. The separate refund command requires the recorder role and the approved journal.
CSV exports include references, reasons, proposing/requesting actors and decisions.
