import { db } from '../src/db';
import { getFinanceHealth } from '../src/services/financeHealth';

async function main() {
  const health = await getFinanceHealth();
  console.log(JSON.stringify(health, null, 2));
  await db.destroy();
  if (!health.ok) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
