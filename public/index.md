# Safe Inspector

Safe Inspector provides read-only transaction intelligence for Safe accounts.

It imports public Safe account data, reviews pending and executed transactions, and reconciles calldata, events, traces, and state differences. Safe Inspector cannot propose, sign, or execute a transaction.

## Start here

- [Inspect a Safe](https://safe-inspector.vercel.app/safes)
- [Use Safe Inspector with Safe](https://safe-inspector.vercel.app/use-with-safe)
- [Open a live example](https://safe-inspector.vercel.app/safe/50/0xc8bae80ca5c2c9ec3bd4ac16c422220a33b6b173/tx/0xd424ea5162581bd8a8d34ed799f435629ae6be98d2e951443d8f33453c6d1640)
- [Read the project documentation](https://github.com/ybcoder01/Safe-Simulator/blob/main/docs/PROJECT_STATUS.md)

## Safety model

- Public-chain reads only
- No transaction signing or execution
- Unknown evidence remains explicitly unknown
- Unverified code and unmapped storage are never silently treated as safe
