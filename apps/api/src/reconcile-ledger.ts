import { Database } from './common/database';
import { LedgerService } from './common/ledger';

async function main() {
  const db = new Database();
  try {
    const ledger = new LedgerService(db);
    const differences = await ledger.reconcile();
    console.log(
      JSON.stringify({
        wallet_differences: differences.filter((row) => 'user_id' in row).length,
        order_differences: differences.filter((row) => 'order_id' in row).length,
      }),
    );
    process.exitCode = differences.length ? 1 : 0;
  } finally {
    await db.destroy();
  }
}

void main().catch(() => {
  console.error('Ledger reconciliation could not run');
  process.exitCode = 1;
});
