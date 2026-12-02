// Claude, two ways:
//  - "claude-code": runs the `claude` CLI already installed (and logged in) on this computer.
//    Uses your Claude subscription, so no API tokens are bought.
//  - "api": calls the Claude API with an API key. Use this on a server.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { DATA_DIR, getSetting } from './db.js';

const WORK_DIR = path.join(DATA_DIR, 'claude-workdir');
fs.mkdirSync(WORK_DIR, { recursive: true });

const API_MODEL = process.env.CLAUDE_API_MODEL || 'claude-opus-5-5';

export function aiMode() {
  return getSetting('ai_mode', process.env.AI_MODE || (process.env.ANTHROPIC_API_KEY ? 'api' : 'claude-code'));
}

function apiKey() {
  return getSetting('api_key') || process.env.ANTHROPIC_API_KEY || '';
}

// ---------- Claude Code ----------

function claudeBin() {
  return process.env.CLAUDE_PATH || 'claude';
}

function spawnClaude(args, opts) {
  // On Windows the npm install of Claude Code is a .cmd file, which needs a shell.
  return new Promise((resolve, reject) => {
    const start = (useShell) => {
      const finalArgs = useShell ? args.map((a) => `"${String(a).replace(/"/g, '\\"')}"`) : args;
      const child = spawn(claudeBin(), finalArgs, { ...opts, shell: useShell, windowsHide: true });
      child.once('error', (err) => {
        if (err.code === 'ENOENT' && process.platform === 'win32' && !useShell) return start(true);
        reject(err);
      });
      child.once('spawn', () => resolve(child));
    };
    start(false);
  });
}

export async function claudeCodeVersion() {
  try {
    const child = await spawnClaude(['--version'], { cwd: WORK_DIR });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    const code = await new Promise((r) => child.on('close', r));
    return code === 0 ? out.trim() : null;
  } catch {
    return null;
  }
}

// Turn a tool call into a short line for the progress list ("Searched: ...", "Read: ...").
function describeTool(name, input = {}) {
  if (/search/i.test(name) && input.query) return { kind: 'search', text: String(input.query) };
  if (/fetch/i.test(name) && input.url) return { kind: 'page', text: String(input.url) };
  return null;
}

async function runClaudeCode({ system, prompt, web, timeoutMs, onProgress }) {
  const sysFile = path.join(WORK_DIR, `system-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
  fs.writeFileSync(sysFile, system);
  const tools = web ? 'WebSearch,WebFetch' : '';
  const args = [
    '-p',
    // stream-json lets us show each search and page visit while Claude works.
    '--output-format', onProgress ? 'stream-json' : 'json',
    ...(onProgress ? ['--verbose'] : []),
    '--no-session-persistence',
    // Keep Claude Code lean: no MCP servers, no personal settings, no skills, our own system prompt.
    '--strict-mcp-config',
    '--setting-sources', '',
    '--disable-slash-commands',
    '--system-prompt-file', sysFile,
    '--tools', tools,
  ];
  if (web) args.push('--allowedTools', tools, '--max-turns', '60');
  else args.push('--max-turns', '3');
  if (process.env.CLAUDE_CODE_MODEL) args.push('--model', process.env.CLAUDE_CODE_MODEL);

  try {
    // Make sure Claude Code uses your Claude login (subscription), not an API key from this app's environment.
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    const child = await spawnClaude(args, { cwd: WORK_DIR, env });
    let out = '';
    let err = '';
    let finalEvent = null;
    let buffer = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (!onProgress) return;
      buffer += d;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'result') finalEvent = ev;
        if (ev.type !== 'assistant') continue;
        for (const block of ev.message?.content || []) {
          const step = block.type === 'tool_use' && describeTool(block.name, block.input);
          if (step) onProgress(step);
        }
      }
    });
    child.stderr.on('data', (d) => (err += d));
    child.stdin.end(prompt);
    const timer = setTimeout(() => child.kill(), timeoutMs);
    const code = await new Promise((r) => child.on('close', r));
    clearTimeout(timer);

    let parsed = finalEvent;
    if (!parsed) {
      try { parsed = JSON.parse(onProgress ? buffer : out); } catch { /* handled below */ }
    }
    if (!parsed) {
      const hint = (err || out).trim().split('\n').slice(-3).join(' ');
      if (code === null) throw new Error('Claude Code took too long and was stopped.');
      throw new Error(`Claude Code did not answer. ${hint || 'Is it installed and logged in? Run "claude" in a terminal once.'}`);
    }
    if (parsed.is_error) {
      throw new Error(`Claude Code: ${parsed.result || parsed.subtype || 'error'}`);
    }
    return parsed.result || '';
  } finally {
    fs.rmSync(sysFile, { force: true });
  }
}

// ---------- Claude API ----------

async function runApi({ system, prompt, web, onProgress }) {
  const key = apiKey();
  if (!key) throw new Error('Add your Claude API key in Settings first.');
  const client = new Anthropic({ apiKey: key });
  const tools = web
    ? [
        { type: 'web_search_20260209', name: 'web_search', max_uses: 20 },
        { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 40 },
      ]
    : undefined;
  const messages = [{ role: 'user', content: prompt }];

  for (let turn = 0; turn < 10; turn++) {
    let msg;
    try {
      const stream = client.beta.messages
        .stream({
          model: API_MODEL,
          max_tokens: 32000,
          system,
          messages,
          ...(tools ? { tools } : {}),
          output_config: { effort: 'medium' },
          // If a request is declined by a safety classifier, retry it on a fallback model.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
        });
      if (onProgress) {
        stream.on('contentBlock', (block) => {
          const step = block.type === 'server_tool_use' && describeTool(block.name, block.input);
          if (step) onProgress(step);
        });
      }
      msg = await stream.finalMessage();
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw new Error('Your Claude API key was not accepted. Check it in Settings.');
      if (e instanceof Anthropic.RateLimitError) throw new Error('Claude API rate limit reached. It will try again shortly.');
      if (e instanceof Anthropic.APIError) throw new Error(`Claude API: ${e.message}`);
      throw e;
    }
    if (msg.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: msg.content });
      continue;
    }
    if (msg.stop_reason === 'refusal') throw new Error('Claude declined to write this.');
    return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  }
  throw new Error('Claude did not finish in time.');
}

// ---------- shared ----------

// Only a couple of Claude runs at a time, so a laptop stays usable.
const MAX_PARALLEL = Number(process.env.CLAUDE_PARALLEL || 2);
let active = 0;
const waiting = [];
async function slot(fn) {
  if (active >= MAX_PARALLEL) await new Promise((r) => waiting.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

export function ask({ system, prompt, web = false, timeoutMs, onProgress }) {
  timeoutMs ??= web ? 15 * 60_000 : 4 * 60_000;
  return slot(() => (aiMode() === 'api' ? runApi({ system, prompt, web, onProgress }) : runClaudeCode({ system, prompt, web, timeoutMs, onProgress })));
}

// Find the first complete JSON object or array in Claude's answer. After web searches the
// answer can be followed by a "Sources:" list of markdown links, so we can't just take
// everything up to the last bracket.
function firstJSONBlock(text, from) {
  const open = text[from];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) return c === close ? text.slice(from, i + 1) : null;
    }
  }
  return null;
}

export function parseJSON(text) {
  const cleaned = String(text).replace(/```(?:json)?/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch { /* look for a JSON block inside the text */ }
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] !== '{' && cleaned[i] !== '[') continue;
    const block = firstJSONBlock(cleaned, i);
    if (!block) continue;
    try {
      const value = JSON.parse(block);
      // Our answers are objects, or lists of objects; skip things like "[3]" in the prose.
      const usable = Array.isArray(value) ? value.every((v) => v && typeof v === 'object') : value && typeof value === 'object';
      if (usable) return value;
    } catch { /* keep looking */ }
  }
  console.error('Could not read Claude\'s answer:', cleaned.slice(0, 500));
  throw new Error('Claude did not return the expected format. Try again.');
}

export async function askJSON(opts) {
  const text = await ask(opts);
  try {
    return parseJSON(text);
  } catch (e) {
    // Don't throw away a long web search over formatting: ask once more, without tools, to reformat it.
    const shape = opts.prompt.slice(opts.prompt.lastIndexOf('JSON only'));
    const fixed = await ask({
      system: 'You convert text into JSON. Output only the JSON, nothing else.',
      prompt: `Put the information from this text into JSON. Do not add or invent anything.\nUse the format from the original instructions: ${shape}\n\nText:\n${text}`,
    });
    return parseJSON(fixed);
  }
}

export async function aiStatus() {
  const mode = aiMode();
  if (mode === 'api') return { mode, ready: !!apiKey(), detail: apiKey() ? `Using ${API_MODEL}` : 'No API key yet' };
  const version = await claudeCodeVersion();
  return { mode, ready: !!version, detail: version ? `Claude Code ${version.replace(/\s*\(Claude Code\)/, '')}` : 'Claude Code was not found on this computer' };
}
