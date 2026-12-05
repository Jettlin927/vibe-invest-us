import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

async function sourceFiles(directory: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await sourceFiles(path))
    else if (['.ts', '.tsx'].includes(extname(entry.name))) files.push(path)
  }
  return files
}

test('生产存储只使用 Product DAO 和 PostgreSQL', async () => {
  const productionRoots = [
    'services/analysis-api/src',
    'apps/web/src',
    'packages/contracts/src',
    'packages/domain/src',
    'packages/db/src',
  ].map((path) => join(repositoryRoot, path))
  const files = (await Promise.all(productionRoots.map(sourceFiles))).flat()
  const contents = await Promise.all(files.map(async (path) => ({ path, text: await readFile(path, 'utf8') })))

  for (const { path: nativePath, text } of contents) {
    const path = nativePath.replaceAll('\\', '/')
    const controlledMigrationFile = path.endsWith('/sqlite-migration.ts') || path.endsWith('/sqlite-migration-cli.ts')
    if (!controlledMigrationFile) assert.doesNotMatch(text, /sqlite|DatabaseSync|DATABASE_PATH|\.db\b/i, path)
    if (!path.includes('/packages/db/')) {
      assert.doesNotMatch(text, /from ['"]pg['"]|\.query\s*\(/, path)
    }
    if (controlledMigrationFile) {
      assert.doesNotMatch(text, /\bcreatePool\b|\.query\s*\(|\bBEGIN\b|\bCOMMIT\b|\bROLLBACK\b/, path)
    }
  }
})

test('普通 Runtime 设置不再由环境变量覆盖 PostgreSQL', async () => {
  const [server, compose, environment] = await Promise.all([
    readFile(new URL('../src/server.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../../compose.yaml', import.meta.url), 'utf8'),
    readFile(new URL('../../../.env.example', import.meta.url), 'utf8'),
  ])
  assert.doesNotMatch(server, /ANALYSIS_CONCURRENCY/)
  assert.doesNotMatch(compose, /ANALYSIS_CONCURRENCY/)
  assert.doesNotMatch(environment, /ANALYSIS_CONCURRENCY/)
})
