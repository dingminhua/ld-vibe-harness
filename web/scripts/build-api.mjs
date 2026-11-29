import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(__dirname, '..');
const buildRoot = join(webRoot, '.build-api');
const outApi = join(webRoot, 'api-js');
const outShared = join(webRoot, 'shared-js');

const tscBin = join(webRoot, 'node_modules', 'typescript', 'bin', 'tsc');
if (!existsSync(tscBin)) {
  throw new Error(`TypeScript compiler not found at ${tscBin}; run pnpm install in web/ first.`);
}

rmSync(buildRoot, { recursive: true, force: true });
rmSync(outApi, { recursive: true, force: true });
rmSync(outShared, { recursive: true, force: true });

execFileSync(process.execPath, [tscBin, '-p', join(webRoot, 'tsconfig.api.json')], {
  cwd: webRoot,
  stdio: 'inherit',
});

function rewriteAndCopy(srcDir, destDir) {
  if (!existsSync(srcDir)) return;
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    const srcPath = join(srcDir, entry);
    const destPath = join(destDir, entry);
    const st = statSync(srcPath);
    if (st.isDirectory()) {
      rewriteAndCopy(srcPath, destPath);
      continue;
    }
    if (!entry.endsWith('.js')) continue;
    let code = readFileSync(srcPath, 'utf8');
    // Rewrite any residual .ts specifiers and point ../../shared/ imports to ../../shared-js/
    code = code.replace(/(from\s+['"][^'"]+)\.ts(['"])/g, '$1.js$2');
    code = code.replace(/(import\s*\(\s*['"][^'"]+)\.ts(['"]\s*\))/g, '$1.js$2');
    code = code.replace(/(from\s+['"](?:\.\.\/)+)shared\//g, '$1shared-js/');
    code = code.replace(/(import\s*\(\s*['"](?:\.\.\/)+)shared\//g, '$1shared-js/');
    writeFileSync(destPath, code, 'utf8');
  }
}

rewriteAndCopy(join(buildRoot, 'api'), outApi);
rewriteAndCopy(join(buildRoot, 'shared'), outShared);
rmSync(buildRoot, { recursive: true, force: true });

function assertNoResidualSpecifiers(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      assertNoResidualSpecifiers(fullPath);
      continue;
    }
    if (!entry.endsWith('.js')) continue;
    const content = readFileSync(fullPath, 'utf8');
    if (/from\s+['"][^'"]+\.ts['"]/.test(content) || /from\s+['"](?:\.\.\/)+shared\//.test(content)) {
      throw new Error(`Unrewritten specifier remains in ${fullPath}`);
    }
  }
}

assertNoResidualSpecifiers(outApi);
assertNoResidualSpecifiers(outShared);

const serverEntry = join(outApi, 'server.js');
if (!existsSync(serverEntry)) {
  throw new Error(`Expected built API entry not found: ${serverEntry}`);
}

console.log(`[build-api] Built api-js and shared-js in ${webRoot}`);
