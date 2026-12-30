/**
 * doctor-cmd.ts — `fozikio doctor`.
 *
 * Answers "why isn't my install working?" and, for every failure, says what to
 * run next. A check that reports a problem without a remedy is only half a
 * diagnosis, so every non-ok result carries a `fix`.
 *
 * Exits 1 when any check fails, so it works as a cron gate.
 */

import { existsSync } from 'node:fs';
import { parse } from '../cli/args.js';
import { c } from '../cli/ui/color.js';
import { mark, sym } from '../cli/ui/symbols.js';
import { loadConfig } from './config-loader.js';
import type { CortexConfig } from '../core/config.js';
import { EMBEDDINGS_COMMAND, findEmbedRuntime, runtimeDir } from '../services/embed-runtime.js';
import { SERVICE_IDS, SERVICES, type Diagnostic, type ServiceId } from '../services/registry.js';
import { status } from '../services/supervisor.js';

export interface Check {
  group: string;
  label: string;
  level: 'ok' | 'warn' | 'error';
  detail?: string;
  fix?: string;
}

// ─── Runtime ─────────────────────────────────────────────────────────────────

function checkNode(): Check {
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 22) {
    return { group: 'runtime', label: 'node', level: 'ok', detail: `v${process.versions.node}` };
  }
  return {
    group: 'runtime',
    label: 'node',
    level: 'error',
    detail: `v${process.versions.node} is below the supported floor`,
    fix: 'upgrade to Node 22 or newer',
  };
}

// ─── Config + store ──────────────────────────────────────────────────────────

function checkConfig(): { checks: Check[]; config?: CortexConfig } {
  const out: Check[] = [];
  let config: CortexConfig | undefined;
  try {
    config = loadConfig();
    out.push({
      group: 'config',
      label: 'config.yaml',
      level: 'ok',
      detail: `store=${config.store} embed=${config.embed} llm=${config.llm}`,
    });

    if (config.store === 'sqlite') {
      const sqlitePath = config.store_options?.sqlite_path ?? './cortex.db';
      out.push(existsSync(sqlitePath)
        ? { group: 'config', label: 'store', level: 'ok', detail: sqlitePath }
        : {
          group: 'config',
          label: 'store',
          level: 'warn',
          detail: `${sqlitePath} does not exist yet`,
          fix: 'it is created on first write — run `fozikio memory health` to initialise',
        });
    }

    // Adjudication silently degrades to the LLM when the service is running
    // but nothing is configured to reach it, which is invisible at runtime.
    const nliUrl = process.env.CORTEX_NLI_URL ?? config.nli?.url;
    if (config.nli?.enabled && !nliUrl) {
      out.push({
        group: 'config',
        label: 'nli',
        level: 'warn',
        detail: 'enabled but no url configured — adjudication falls back to the LLM',
        fix: 'set nli.url in config.yaml, or CORTEX_NLI_URL in the environment',
      });
    } else if (config.nli?.enabled) {
      out.push({ group: 'config', label: 'nli', level: 'ok', detail: `adjudicating via ${nliUrl}` });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    out.push({
      group: 'config',
      label: 'config.yaml',
      level: 'error',
      detail: msg.includes('ENOENT') || msg.includes('not found') ? 'not found' : msg,
      fix: 'run `fozikio init` to scaffold a workspace',
    });
  }
  return { checks: out, config };
}

/** `embed: built-in` needs a runtime that `npm install` does not bring. */
export function checkEmbeddings(config: CortexConfig): Check[] {
  if (config.embed !== 'built-in') return [];
  const source = findEmbedRuntime();
  if (!source) {
    return [{
      group: 'config',
      label: 'embeddings',
      level: 'error',
      detail: 'built-in embeddings are not installed: observe and query fail without them',
      fix: `run \`${EMBEDDINGS_COMMAND}\``,
    }];
  }
  return [{
    group: 'config',
    label: 'embeddings',
    level: 'ok',
    detail: source === 'shared' ? `built-in, from ${runtimeDir()}` : 'built-in, installed next to the engine',
  }];
}

// ─── Services ────────────────────────────────────────────────────────────────

function fromDiagnostic(group: string, label: string, d: Diagnostic): Check {
  return { group, label, level: d.level, detail: d.message, fix: d.fix };
}

/**
 * What a service being down means for this config. Reporting an unused daemon as a failure sends
 * people to install something they do not need.
 */
export function serviceNeed(
  id: ServiceId,
  config: CortexConfig,
  env: NodeJS.ProcessEnv = process.env,
): { need: 'required' | 'partial' | 'unused'; impact?: string } {
  if (id === 'nli') {
    return { need: config.nli?.enabled || env.CORTEX_NLI_URL ? 'required' : 'unused' };
  }
  if (config.embed === 'ollama') return { need: 'required' };
  if (config.llm !== 'ollama') return { need: 'unused' };
  return {
    need: 'partial',
    impact: 'observe, recall and query work without it; dream, reflect and digest need a language model',
  };
}

async function checkServices(config?: CortexConfig): Promise<Check[]> {
  const out: Check[] = [];

  for (const id of SERVICE_IDS) {
    const def = SERVICES[id];
    const { need, impact } = config ? serviceNeed(id, config) : { need: 'required' as const, impact: undefined };

    if (need === 'unused') {
      out.push({ group: 'services', label: def.label, level: 'ok', detail: 'not used by this config' });
      continue;
    }
    const failure: Check['level'] = need === 'required' ? 'error' : 'warn';

    for (const diagnostic of await def.preflight()) {
      const check = fromDiagnostic('services', def.label, diagnostic);
      out.push(check.level === 'error' ? { ...check, level: failure } : check);
    }

    const s = await status(def);
    if (s.state === 'up') {
      out.push({
        group: 'services',
        label: def.label,
        level: 'ok',
        detail: `responding on ${s.url} in ${s.probe.latencyMs}ms`,
      });
    } else if (s.state === 'degraded') {
      out.push({
        group: 'services',
        label: def.label,
        level: failure,
        detail: s.detail,
        fix: `run \`fozikio service restart ${def.id}\``,
      });
    } else {
      out.push({
        group: 'services',
        label: def.label,
        level: failure,
        detail: `not responding on ${s.url} ${sym.bullet} ${impact ?? def.impact}`,
        fix: s.supervisable
          ? `run \`fozikio service start ${def.id}\``
          : 'cannot be started from here — see the warnings above',
      });
    }
  }
  return out;
}

// ─── Render ──────────────────────────────────────────────────────────────────

function glyphFor(level: Check['level']): string {
  return level === 'ok' ? mark.ok() : level === 'warn' ? mark.warn() : mark.fail();
}

function render(checks: Check[]): void {
  let currentGroup = '';
  console.log('');
  for (const check of checks) {
    if (check.group !== currentGroup) {
      currentGroup = check.group;
      console.log(`  ${c.bold(currentGroup.toUpperCase())}`);
    }
    const detail = check.detail ? ` ${c.dim(check.detail)}` : '';
    console.log(`   ${glyphFor(check.level)} ${check.label}${detail}`);
    if (check.fix && check.level !== 'ok') {
      console.log(`     ${c.dim(sym.arrow)} ${c.cyan(check.fix)}`);
    }
  }
  console.log('');

  const failed = checks.filter((ch) => ch.level === 'error').length;
  const warned = checks.filter((ch) => ch.level === 'warn').length;

  if (failed === 0 && warned === 0) {
    console.log(`  ${mark.ok()} ${c.green('everything checks out')}`);
  } else {
    const parts: string[] = [];
    if (failed) parts.push(c.red(`${failed} problem${failed === 1 ? '' : 's'}`));
    if (warned) parts.push(c.yellow(`${warned} warning${warned === 1 ? '' : 's'}`));
    console.log(`  ${parts.join(c.dim(' · '))}`);
  }
  console.log('');
}

export async function runDoctor(argv: string[]): Promise<void> {
  const parsed = parse(argv);

  const { checks: configChecks, config } = checkConfig();
  const checks: Check[] = [
    checkNode(),
    ...configChecks,
    ...(config ? checkEmbeddings(config) : []),
    ...(await checkServices(config)),
  ];

  if (parsed.globals.json) {
    console.log(JSON.stringify({
      ok: !checks.some((ch) => ch.level === 'error'),
      checks,
    }, null, 2));
  } else {
    render(checks);
  }

  if (checks.some((ch) => ch.level === 'error')) process.exitCode = 1;
}
