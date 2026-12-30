/**
 * BuiltInEmbedProvider — local embeddings using @huggingface/transformers.
 *
 * Uses all-MiniLM-L6-v2 (384 dimensions). No Ollama, no API keys, no external services needed.
 * The runtime is not a dependency of this package: `fozikio init` installs it, or
 * `fozikio embeddings` at any time. See services/embed-runtime.ts.
 */

import type { EmbedProvider } from '../core/embed.js';
import { loadTransformers, type EmbedPipeline } from '../services/embed-runtime.js';

let pipeline: EmbedPipeline | null = null;

async function getPipeline(): Promise<EmbedPipeline> {
  if (pipeline) return pipeline;

  const { pipeline: createPipeline } = await loadTransformers();

  let downloadStarted = false;
  pipeline = await createPipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
    dtype: 'fp32',
    progress_callback: (progress: { status: string }) => {
      if (progress.status === 'download' && !downloadStarted) {
        downloadStarted = true;
        process.stderr.write('[cortex] loading the embedding model (90 MB download on first use) ...\n');
      }
    },
  });

  return pipeline;
}

export class BuiltInEmbedProvider implements EmbedProvider {
  readonly dimensions = 384;
  readonly name = 'built-in (all-MiniLM-L6-v2)';

  async embed(text: string): Promise<number[]> {
    const pipe = await getPipeline();
    const output = await pipe(text, { pooling: 'mean', normalize: true });
    return output.tolist()[0];
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    const pipe = await getPipeline();
    const output = await pipe(texts, { pooling: 'mean', normalize: true });
    return output.tolist();
  }
}
