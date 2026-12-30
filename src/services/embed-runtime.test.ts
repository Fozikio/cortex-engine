/**
 * Built-in embeddings on a fresh install: @huggingface/transformers is not a dependency, so a missing
 * runtime has to name the command that installs it, and the shared copy has to be found and used.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  findEmbedRuntime, installEmbedRuntime, loadTransformers, modelDir, runtimeDir,
} from './embed-runtime.js';
import { ensureEmbeddings } from '../bin/embeddings-cmd.js';
import { checkEmbeddings, serviceNeed } from '../bin/doctor-cmd.js';
import { DEFAULT_CONFIG } from '../core/config.js';

let home: string;
const savedHome = process.env.FOZIKIO_HOME;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'fozikio-home-'));
  process.env.FOZIKIO_HOME = home;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.FOZIKIO_HOME;
  else process.env.FOZIKIO_HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Stands in for `npm install`: the same layout, with a stub package. */
function fakeNpm(dir: string): number {
  const pkg = join(dir, 'node_modules', '@huggingface', 'transformers');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@huggingface/transformers', main: 'index.cjs' }));
  writeFileSync(join(pkg, 'index.cjs'), 'module.exports = { env: {}, pipeline: async () => async () => ({ tolist: () => [[1, 0]] }) };');
  return 0;
}

describe('embedding runtime', () => {
  it('is missing on a fresh machine, and the error names the command', async () => {
    expect(findEmbedRuntime()).toBeNull();
    await expect(loadTransformers()).rejects.toThrow('npx fozikio embeddings');
  });

  it('is found and loaded from the shared directory once installed', async () => {
    installEmbedRuntime(fakeNpm);
    expect(findEmbedRuntime()).toBe('shared');
    const mod = await loadTransformers();
    expect(mod.env.cacheDir).toBe(modelDir());
    const pkg = JSON.parse(readFileSync(join(runtimeDir(), 'package.json'), 'utf-8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['@huggingface/transformers']).toBe('^4.4.0');
  });

  it('reports a failed npm install', () => {
    expect(() => installEmbedRuntime(() => 1)).toThrow(/npm install failed/);
    expect(existsSync(join(runtimeDir(), 'package.json'))).toBe(true);
  });
});

describe('ensureEmbeddings', () => {
  it('installs only when the runtime is missing, and always embeds once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const install = vi.fn();
    const warm = vi.fn(async () => [1, 0]);
    expect(await ensureEmbeddings({ find: () => 'shared', install, warm })).toBe(true);
    expect(install).not.toHaveBeenCalled();
    expect(await ensureEmbeddings({ find: () => null, install, warm })).toBe(true);
    expect(install).toHaveBeenCalledOnce();
    expect(warm).toHaveBeenCalledTimes(2);
  });

  it('says what to run when the download fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ok = await ensureEmbeddings({ find: () => null, install: () => { throw new Error('offline'); }, warm: async () => [] });
    expect(ok).toBe(false);
    const printed = error.mock.calls.map((c) => String(c[0])).join('\n');
    expect(printed).toContain('offline');
    expect(printed).toContain('npx fozikio embeddings');
  });
});

describe('doctor on a fresh install', () => {
  it('fails on missing embeddings with the exact command, and passes once they are there', () => {
    const [missing] = checkEmbeddings(DEFAULT_CONFIG);
    expect(missing?.level).toBe('error');
    expect(missing?.fix).toContain('npx fozikio embeddings');
    installEmbedRuntime(fakeNpm);
    expect(checkEmbeddings(DEFAULT_CONFIG)[0]?.level).toBe('ok');
    expect(checkEmbeddings({ ...DEFAULT_CONFIG, embed: 'ollama' })).toEqual([]);
  });

  it('asks for a service only when the config uses it', () => {
    expect(serviceNeed('ollama', DEFAULT_CONFIG, {}).need).toBe('partial');
    expect(serviceNeed('ollama', { ...DEFAULT_CONFIG, embed: 'ollama' }, {}).need).toBe('required');
    expect(serviceNeed('ollama', { ...DEFAULT_CONFIG, llm: 'openai' }, {}).need).toBe('unused');
    expect(serviceNeed('nli', DEFAULT_CONFIG, {}).need).toBe('unused');
    expect(serviceNeed('nli', DEFAULT_CONFIG, { CORTEX_NLI_URL: 'http://127.0.0.1:11435' }).need).toBe('required');
  });
});
