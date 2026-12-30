/**
 * embeddings-cmd.ts — `fozikio embeddings`, and the step `fozikio init` shares with it.
 *
 * Installs the built-in embedding runtime, downloads the model and embeds one string. A workspace that
 * reports ready has therefore embedded something, instead of failing on the agent's first `observe`.
 */

import { parse } from '../cli/args.js';
import { BuiltInEmbedProvider } from '../providers/builtin-embed.js';
import {
  EMBEDDINGS_COMMAND, RUNTIME_SIZE, findEmbedRuntime, installEmbedRuntime,
} from '../services/embed-runtime.js';

export interface EmbeddingSetup {
  find: () => unknown;
  install: () => void;
  /** Embed one string, downloading the model if it is not cached. */
  warm: () => Promise<unknown>;
}

const DEFAULT_SETUP: EmbeddingSetup = {
  find: findEmbedRuntime,
  install: () => installEmbedRuntime(),
  warm: () => new BuiltInEmbedProvider().embed('ready'),
};

const log = (s: string): void => { console.error(s); };

/** Make built-in embeddings work. Returns false, after printing what to do next, when that fails. */
export async function ensureEmbeddings(setup: EmbeddingSetup = DEFAULT_SETUP): Promise<boolean> {
  try {
    if (!setup.find()) {
      log(`  installing built-in embeddings (${RUNTIME_SIZE}) ...`);
      setup.install();
    }
    await setup.warm();
    log('  \u25C7 embeddings ready');
    return true;
  } catch (err) {
    log('');
    log(`  \u2717 built-in embeddings are not ready: ${err instanceof Error ? err.message : String(err)}`);
    log('    observe and query need them. Check your connection, then run:');
    log(`      ${EMBEDDINGS_COMMAND}`);
    log('    or use Ollama instead: set `embed: ollama` in .fozikio/agent.yaml');
    log('');
    return false;
  }
}

export async function runEmbeddings(argv: string[]): Promise<void> {
  parse(argv);
  if (!await ensureEmbeddings()) process.exitCode = 1;
}
