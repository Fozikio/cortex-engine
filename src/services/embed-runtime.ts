/**
 * embed-runtime.ts — finds, loads and installs the runtime behind `embed: built-in`.
 *
 * @huggingface/transformers is an optional peer: with the native ONNX runtime it takes about 500 MB,
 * which an install that embeds through Ollama or Vertex should not pay for. So the package is not a
 * dependency, and `fozikio init` installs it when the workspace actually uses built-in embeddings.
 *
 * It goes to ~/.fozikio/embeddings (beside the NLI virtualenv) rather than into the project, because the
 * engine runs from several places: a local install, a global one, or the npx cache that the generated
 * `.mcp.json` uses. A copy in the project is out of reach for the last two. One shared copy serves all
 * of them, and the package.json of the user's project is left alone.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { root } from './paths.js';

const PACKAGE = '@huggingface/transformers';

/** 3.x pulls in `sharp` and `tar` versions with open high-severity advisories; 4.4 does not, and returns the same vectors. */
const PACKAGE_RANGE = '^4.4.0';

/** The command that repairs a missing runtime. Error messages and `doctor` both print it. */
export const EMBEDDINGS_COMMAND = 'npx fozikio embeddings';

/** Shown before the download starts, so nobody is surprised by it. */
export const RUNTIME_SIZE = 'about 600 MB, once per machine';

export type EmbedPipeline = (
  text: string | string[],
  options?: Record<string, unknown>,
) => Promise<{ tolist: () => number[][] }>;

export interface TransformersModule {
  env: { cacheDir?: string };
  pipeline: (task: string, model: string, options?: Record<string, unknown>) => Promise<EmbedPipeline>;
}

/** `package`: installed next to the engine. `shared`: installed by `fozikio init` or `fozikio embeddings`. */
export type RuntimeSource = 'package' | 'shared';

export function runtimeDir(): string {
  return join(root(), 'embeddings');
}

/** Where the shared runtime keeps the model, so reinstalling the packages does not download it again. */
export function modelDir(): string {
  return join(runtimeDir(), 'models');
}

function sharedRequire(): NodeJS.Require {
  return createRequire(join(runtimeDir(), 'package.json'));
}

function resolves(req: NodeJS.Require): boolean {
  try {
    req.resolve(PACKAGE);
    return true;
  } catch {
    return false;
  }
}

/** Which runtime `embed: built-in` would use, without loading it. Null when there is none. */
export function findEmbedRuntime(): RuntimeSource | null {
  if (resolves(createRequire(import.meta.url))) return 'package';
  if (resolves(sharedRequire())) return 'shared';
  return null;
}

/** Load the runtime. A missing one names the command that installs it; a broken one keeps its own error. */
export async function loadTransformers(): Promise<TransformersModule> {
  const source = findEmbedRuntime();
  if (source === 'package') {
    // @ts-ignore — optional peer dependency, may or may not be installed
    return await import('@huggingface/transformers') as unknown as TransformersModule;
  }
  if (source === 'shared') {
    const mod = sharedRequire()(PACKAGE) as TransformersModule;
    mod.env.cacheDir = modelDir();
    return mod;
  }
  throw new Error(`Built-in embeddings are not installed yet. Run: ${EMBEDDINGS_COMMAND}`);
}

/** Runs `npm install` in `dir`; returns its exit code. */
export type NpmInstall = (dir: string) => number;

const npmInstall: NpmInstall = (dir) => {
  // `npm` is a .cmd file on Windows, which only starts through a shell. Nothing here is user input.
  const result = spawnSync('npm install --no-fund --loglevel=error', {
    cwd: dir,
    shell: true,
    // npm's output goes to stderr: stdout stays free for a caller that parses it.
    stdio: ['ignore', 2, 2],
    // onnxruntime-node's postinstall otherwise downloads GPU binaries that a CPU embedding never uses.
    env: { ...process.env, ONNXRUNTIME_NODE_INSTALL: 'skip' },
  });
  return result.status ?? 1;
};

/** Install the shared runtime. Safe to repeat: npm repairs whatever is missing. */
export function installEmbedRuntime(run: NpmInstall = npmInstall): void {
  const dir = runtimeDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'fozikio-embeddings',
    private: true,
    description: 'Runtime for cortex-engine built-in embeddings. Written by `fozikio embeddings`.',
    dependencies: { [PACKAGE]: PACKAGE_RANGE },
  }, null, 2) + '\n', 'utf-8');

  const code = run(dir);
  if (code !== 0) throw new Error(`npm install failed in ${dir} (exit ${code})`);
}
