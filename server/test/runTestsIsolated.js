import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ary-test-suite-'));

// Provide initial products mock for grocery tests in isolated environment
const testGroceryProducts = [
  {
    id: "gprod-test-milk",
    name: "Anchor Milk Powder 400g",
    category: "Milk & Dairy",
    brand: "Anchor",
    unitGroup: "count",
    unit: "pack",
    packSize: 1,
    price: 1080,
    stock: 45,
    lowStock: 5,
    sku: "MILK-ANC-400G",
    description: "100% pure New Zealand full cream milk powder",
    isAvailable: true,
    providerId: "user-provider-fresh",
    providerName: "Lanka Fresh Groceries",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }
];

await fs.writeFile(path.join(tempDir, 'grocery-products.json'), JSON.stringify(testGroceryProducts, null, 2));

const env = {
  ...process.env,
  DATA_DIR: tempDir,
  ENABLE_DEMO_SEED: 'true',
  NODE_ENV: 'test'
};

function runTest(testFile) {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', [testFile], {
      cwd: path.join(__dirname, '..'),
      env,
      stdio: 'inherit'
    });
    proc.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`${testFile} exited with code ${code}`));
    });
  });
}

try {
  await runTest('test/verify.js');
  await runTest('test/persistentStateFile.js');
  await runTest('test/superAdminCommission.js');
  await runTest('test/dedicatedAccountRoutes.js');
  await runTest('test/dynamicServiceCategories.js');
  await runTest('test/securityAuditFixes.js');
  console.log('\n🎉 ALL INTEGRATION TESTS COMPLETED SUCCESSFULLY IN ISOLATED SANDBOX!\n');
} finally {
  await fs.rm(tempDir, { recursive: true, force: true });
}
