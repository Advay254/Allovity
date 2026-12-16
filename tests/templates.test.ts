import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// ejs ships without type declarations, so it is loaded through require.
const ejs = createRequire(import.meta.url)('ejs') as {
  compile: (source: string, options: { filename: string }) => unknown;
};

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

describe('templates', () => {
  const files = walk('views').filter((file) => file.endsWith('.ejs'));

  it('finds the templates', () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it.each(files)('%s compiles', (file) => {
    expect(() => ejs.compile(readFileSync(file, 'utf8'), { filename: file })).not.toThrow();
  });
});
