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

Closed-meeting/completed-share-out review requests preserve the original closing
or distribution snapshot. The Reviews tab also lists eligible closed share
purchases and fine payments by journal. After two current officers explicitly approve a cash refund
for that journal, the secretary can record the exact cash refund on the registered
writer device in a later open meeting of the same cycle. Use this action after
handing the cash to the member. It reduces the receiving meeting’s cash and the
member’s shares, links to the original purchase and preserves the original
closing receipt. The group’s Social Fund reserve is excluded from available
cash. Other closed-record adjustments require a separate worked policy.

Actor-bound UUIDv7 commands replay permanently. Clients cannot insert or edit
review tables directly. The review executor has no journal-write privileges. The separate refund command requires the recorder role and the approved journal.
CSV exports include references, reasons, proposing/requesting actors and decisions.
