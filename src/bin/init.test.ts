/**
 * init.test.ts — the generated .mcp.json names a package npm can resolve (#107), and
 * `init --here` keeps a project's own CLAUDE.md, AGENTS.md and .mcp.json (#108), and a fresh
 * `init` leaves a workspace whose embeddings work, or says how to get them.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMcpJson, buildMcpServerEntry, parseInitArgs, writeMcpJson, runInit } from './init.js';
import { loadConfig } from './config-loader.js';
import { createContext } from '../mcp/server.js';
import { createTools, CORE_TOOLS } from '../mcp/tools.js';
import type { CortexConfig } from '../core/config.js';

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'fozikio-init-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('buildMcpJson', () => {
  it('pins the scoped package, not the pre-rename stub', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      const json = JSON.parse(buildMcpJson('1.7.1', platform)) as { mcpServers: { cortex: { args: string[] } } };
      expect(json.mcpServers.cortex.args).toContain('@fozikio/cortex-engine@1.7.1');
      expect(json.mcpServers.cortex.args.some((a) => /^cortex-engine@/.test(a))).toBe(false);
    }
  });

  it('wraps npx in cmd /c on Windows only', () => {
    expect(buildMcpServerEntry('1.7.1', 'win32')).toEqual({ command: 'cmd', args: ['/c', 'npx', '-y', '@fozikio/cortex-engine@1.7.1'] });
    expect(buildMcpServerEntry('1.7.1', 'linux')).toEqual({ command: 'npx', args: ['-y', '@fozikio/cortex-engine@1.7.1'] });
  });
});

describe('writeMcpJson', () => {
  it('writes a fresh file when there is none', () => {
    const d = tmp();
    expect(writeMcpJson(d, '1.7.1', 'linux')).toBe('written');
    expect(JSON.parse(readFileSync(join(d, '.mcp.json'), 'utf-8'))).toEqual({
      mcpServers: { cortex: { command: 'npx', args: ['-y', '@fozikio/cortex-engine@1.7.1'] } },
    });
  });

  it('adds cortex beside the servers already there', () => {
    const d = tmp();
    writeFileSync(join(d, '.mcp.json'), JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }));
    expect(writeMcpJson(d, '1.7.1', 'linux')).toBe('merged');
    const json = JSON.parse(readFileSync(join(d, '.mcp.json'), 'utf-8')) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(json.mcpServers)).toEqual(['github', 'cortex']);
    expect(json.mcpServers.github).toEqual({ command: 'gh-mcp' });
  });

  it('leaves a file that already has a cortex server untouched', () => {
    const d = tmp();
    const theirs = JSON.stringify({ mcpServers: { cortex: { command: 'npx', args: ['fozikio', 'serve', '--agent', 'anthems'] } } });
    writeFileSync(join(d, '.mcp.json'), theirs);
    expect(writeMcpJson(d, '1.7.1', 'linux')).toBe('kept');
    expect(readFileSync(join(d, '.mcp.json'), 'utf-8')).toBe(theirs);
  });

  it('leaves a file it cannot parse untouched', () => {
    const d = tmp();
    writeFileSync(join(d, '.mcp.json'), '{ not json');
    expect(writeMcpJson(d, '1.7.1', 'linux')).toBe('unreadable');
    expect(readFileSync(join(d, '.mcp.json'), 'utf-8')).toBe('{ not json');
  });
});

describe('runInit --here', () => {
  it('keeps the project\'s CLAUDE.md and AGENTS.md and merges its .mcp.json', async () => {
    const d = tmp();
    const claude = '# My project\n\nSeven thousand words of design record.\n';
    const agents = '# Roster\n';
    writeFileSync(join(d, 'CLAUDE.md'), claude);
    writeFileSync(join(d, 'AGENTS.md'), agents);
    writeFileSync(join(d, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await runInit(['--here', '--skip-embeddings'], d);

    expect(readFileSync(join(d, 'CLAUDE.md'), 'utf-8')).toBe(claude);
    expect(readFileSync(join(d, 'AGENTS.md'), 'utf-8')).toBe(agents);
    const mcp = JSON.parse(readFileSync(join(d, '.mcp.json'), 'utf-8')) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(mcp.mcpServers)).toEqual(['other', 'cortex']);
    expect(existsSync(join(d, '.fozikio', 'agent.yaml'))).toBe(true);
    expect(readFileSync(join(d, '.fozikio', 'CLAUDE.md'), 'utf-8')).toContain('cortex-engine');
    expect(existsSync(join(d, '.fozikio', 'AGENTS.md'))).toBe(true);
    const summary = (console.error as unknown as { mock: { calls: string[][] } }).mock.calls.map((c) => c[0]).join('\n');
    expect(summary).toContain('CLAUDE.md');
    expect(summary).toContain('kept');
  });

  it('writes the pointers into an empty directory as before', async () => {
    const d = tmp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runInit(['--here', '--skip-embeddings'], d);
    expect(existsSync(join(d, 'CLAUDE.md'))).toBe(true);
    expect(existsSync(join(d, 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(d, '.fozikio', 'CLAUDE.md'))).toBe(false);
    const mcp = JSON.parse(readFileSync(join(d, '.mcp.json'), 'utf-8')) as { mcpServers: { cortex: { args: string[] } } };
    expect(mcp.mcpServers.cortex.args.some((a) => a.startsWith('@fozikio/cortex-engine@'))).toBe(true);
  });
});

describe('init flags', () => {
  it('accepts -y and --yes, and never takes a flag for the workspace name', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(parseInitArgs(['my-agent', '-y'])?.name).toBe('my-agent');
    expect(parseInitArgs(['-y', 'my-agent'])?.name).toBe('my-agent');
    expect(parseInitArgs(['my-agent', '--yes'])?.name).toBe('my-agent');
    expect(parseInitArgs(['-y'])).toBeNull();
    expect(parseInitArgs(['my-agent', '-x'])).toBeNull();
  });

  it('writes the chosen llm to agent.yaml', async () => {
    const d = tmp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runInit(['--here', '--llm', 'kimi', '--skip-embeddings'], d);
    expect(loadConfig(d).llm).toBe('kimi');
  });
});

describe('init and built-in embeddings', () => {
  const output = (): string =>
    (console.error as unknown as { mock: { calls: string[][] } }).mock.calls.map((c) => c[0]).join('\n');

  it('creates only my-agent, and sets up embeddings before naming the next step', async () => {
    const d = tmp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const setup = vi.fn(async () => { console.error('SETUP'); return true; });
    await runInit(['my-agent', '-y'], d, setup);
    expect(readdirSync(d)).toEqual(['my-agent']);
    expect(setup).toHaveBeenCalledOnce();
    expect(output().indexOf('SETUP')).toBeLessThan(output().indexOf('next: cd my-agent'));
    expect(process.exitCode).toBeUndefined();
  });

  it('exits 1 when embeddings could not be set up, and keeps the workspace', async () => {
    const d = tmp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runInit(['my-agent'], d, async () => false);
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(d, 'my-agent', '.fozikio', 'agent.yaml'))).toBe(true);
  });

  it('installs nothing for another provider, or with --skip-embeddings', async () => {
    const d = tmp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const setup = vi.fn(async () => true);
    await runInit(['a', '--embed', 'ollama'], d, setup);
    await runInit(['b', '--skip-embeddings'], d, setup);
    expect(setup).not.toHaveBeenCalled();
    expect(output()).toContain('npx fozikio embeddings');
  });
});

describe('the tools a new workspace has (#177)', () => {
  /** Files init writes that tell an agent what to call. */
  function agentFiles(ws: string): string[] {
    const under = (dir: string): string[] => (existsSync(join(ws, dir))
      ? readdirSync(join(ws, dir), { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))
      : []);
    return [
      join(ws, 'CLAUDE.md'), join(ws, 'AGENTS.md'), join(ws, '.fozikio', 'README.md'), join(ws, '.fozikio', 'TOOLS.md'),
      ...under(join('.claude', 'skills')), ...under(join('.claude', 'hooks')), ...under('reflex-rules'),
    ].filter((f) => existsSync(f));
  }

  async function served(config: CortexConfig): Promise<string[]> {
    const { activeTools } = await createContext({ ...config, store_options: { sqlite_path: ':memory:' } });
    return activeTools.map((t) => t.name).sort();
  }

  async function newWorkspace(): Promise<string> {
    const d = tmp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runInit(['my-agent', '--skip-embeddings'], d);
    return join(d, 'my-agent');
  }

  it('are the ones TOOLS.md lists, and as many as init says', async () => {
    const ws = await newWorkspace();
    const names = await served(loadConfig(ws));
    const toolsMd = readFileSync(join(ws, '.fozikio', 'TOOLS.md'), 'utf-8');
    const reference = toolsMd.slice(toolsMd.search(/^## Tools \(/m));
    expect([...reference.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]).sort()).toEqual(names);
    expect(reference).toContain(`## Tools (${names.length})`);
    expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toMatch(new RegExp(`tools .* ${names.length} on`));
  });

  it('include every tool the generated files tell an agent to call', async () => {
    const ws = await newWorkspace();
    const names = new Set(await served(loadConfig(ws)));
    const all = new Set(createTools().map((t) => t.name));
    const files = agentFiles(ws);
    expect(files.some((f) => f.includes('cortex-memory'))).toBe(true);
    expect(files.some((f) => f.includes('hooks'))).toBe(true);
    const missing = files.flatMap((f) => [...readFileSync(f, 'utf-8').matchAll(/\b([a-z_]+)\(/g)]
      .map((m) => m[1]).filter((n) => all.has(n) && !names.has(n)).map((n) => `${n} in ${f}`));
    expect(missing).toEqual([]);
  });

  it('stay as they were for a config with its own cognitive_tools', async () => {
    const d = tmp();
    mkdirSync(join(d, '.fozikio'));
    writeFileSync(join(d, '.fozikio', 'agent.yaml'),
      'cortex:\n  project:\n    store: sqlite\n    primary: true\n    cognitive_tools: [goal_set]\n');
    expect(await served(loadConfig(d))).toEqual([...CORE_TOOLS, 'predict', 'goal_set'].sort());
  });
});
