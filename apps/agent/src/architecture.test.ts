// Machine checks for the agent's project rules. Each check walks the agent's
// source with sourceFiles and is paired with a test proving it catches a
// known-bad example, so a check that silently matches nothing cannot pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_ROOT = dirname(fileURLToPath(import.meta.url));
const SOURCE_EXTENSIONS = new Set(['.ts', '.mts', '.js', '.mjs']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist']);

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sourceFiles(path);
      return SOURCE_EXTENSIONS.has(extname(entry.name)) ? [path] : [];
    }),
  );
  return nested.flat();
}

/** Non-test source files, as paths relative to src/, with their text. */
async function productionSources(): Promise<Array<{ path: string; source: string }>> {
  const files = (await sourceFiles(SOURCE_ROOT)).filter((file) => !/\.test\.[cm]?[jt]s$/.test(file));
  return Promise.all(
    files.map(async (file) => ({
      path: relative(SOURCE_ROOT, file).split('\\').join('/'),
      source: await readFile(file, 'utf8'),
    })),
  );
}

// [agent.hero-object-names] ---------------------------------------------------

const HERO_NAMING_MODULE = 'tools/heroImages.ts';

/**
 * A quoted or template string that reaches a `heroes/` path segment before it
 * closes. Quoted strings end at the line; a template may span lines.
 */
const HERO_PATH_LITERAL =
  /'(?:[^'\\\n]|\\.)*?(?<![\w-])heroes\/|"(?:[^"\\\n]|\\.)*?(?<![\w-])heroes\/|`(?:[^`\\]|\\.)*?(?<![\w-])heroes\//g;

function heroPathLiterals(source: string): string[] {
  return [...source.matchAll(HERO_PATH_LITERAL)].map((match) => match[0]);
}

test('only the hero naming module writes a heroes/ object path', async () => {
  const sources = await productionSources();
  assert.ok(sources.some(({ path }) => path === HERO_NAMING_MODULE), 'found no hero naming module to exempt');

  const offenders = sources
    .filter(({ path }) => path !== HERO_NAMING_MODULE)
    .flatMap(({ path, source }) =>
      heroPathLiterals(source).map(
        (literal) =>
          `[agent.hero-object-names] ${path} writes ${JSON.stringify(literal)} - build hero object names with the functions in ${HERO_NAMING_MODULE}`,
      ),
    );
  assert.deepEqual(offenders, []);
});

test('a heroes/ path literal is caught however it is quoted', () => {
  const caught = heroPathLiterals(
    [
      'const a = `heroes/${slug}.${ext}`;',
      "const b = 'heroes/uploads/' + name;",
      'const c = "heroes/" + slug;',
      'const d = `${base}/heroes/${slug}.png`;',
      "const e = `${flag ? 'a' : 'b'}heroes/x`;",
      'const f = `',
      '  heroes/${slug}`;',
    ].join('\n'),
  );
  assert.equal(caught.length, 6);

  assert.deepEqual(
    heroPathLiterals(
      [
        '// Old heroes/<slug>.jpg URLs keep loading.',
        "const g = `social/${slug}.png`;",
        "const h = 'superheroes/list';",
        "const i = 'heroes';",
      ].join('\n'),
    ),
    [],
  );
});
