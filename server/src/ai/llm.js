// Claude calls with structured outputs (JSON validated against zod schemas).
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { config } from '../config.js';

let client;
export const llmEnabled = () => config.aiEnabled && !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE || process.env.AI_FORCE_LLM);

async function structured(schema, system, user, effort = 'low') {
  client ??= new Anthropic();
  const resp = await client.beta.messages.parse({
    model: config.anthropicModel,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default', // re-run on a fallback model if the primary declines
    output_config: { effort, format: zodOutputFormat(schema) },
    system,
    messages: [{ role: 'user', content: user }],
  });
  if (resp.stop_reason === 'refusal') throw new Error('the AI declined this request');
  if (!resp.parsed_output) throw new Error('the AI returned no structured output');
  return resp.parsed_output;
}

const SYS = 'You are Mirro, an AI facilitator inside a collaborative whiteboard. Be concise and concrete. Only use content present in the input; never invent participants.';

export async function llmCluster(notes) {
  const schema = z.object({ clusters: z.array(z.object({ label: z.string(), noteIndexes: z.array(z.number().int()) })) });
  const list = notes.map((n, i) => `${i}: ${n.text.replace(/\s+/g, ' ')}`).join('\n');
  const out = await structured(schema, SYS,
    `Group these sticky notes into 2-8 themes. Each theme gets a short label (1-4 words, Title Case). Every note index must appear in exactly one theme.\n\nNotes:\n${list}`);
  return out.clusters.map((c) => ({ label: c.label, notes: c.noteIndexes.filter((i) => notes[i]).map((i) => notes[i]) }));
}

export async function llmDiagram(prompt) {
  const schema = z.object({
    title: z.string(),
    nodes: z.array(z.object({ id: z.string(), label: z.string(), kind: z.enum(['client', 'service', 'database', 'cache', 'queue', 'loadbalancer', 'storage', 'external', 'step', 'decision']) })),
    edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.string() })),
  });
  return structured(schema, SYS,
    `Turn this request into a diagram of 4-16 nodes with directed edges (edge labels short, may be empty). Use kinds: client/service/database/cache/queue/loadbalancer/storage/external for architecture; step/decision for flows.\n\nRequest: ${prompt}`, 'medium');
}

export async function llmSummary(objects) {
  const schema = z.object({
    title: z.string(),
    summary: z.string(),
    themes: z.array(z.string()),
    actionItems: z.array(z.object({ text: z.string(), owner: z.string() })),
  });
  return structured(schema, SYS,
    `Summarise this whiteboard in 3-5 sentences, list the main themes, and extract concrete action items (owner = a name if the board states one, else ""). Items are "[type] text" and frames contain the items listed under them.\n\n${describeBoard(objects)}`, 'medium');
}

export async function llmCritique(objects) {
  const schema = z.object({ comments: z.array(z.object({ targetIndex: z.number().int(), text: z.string(), severity: z.enum(['low', 'medium', 'high']) })) });
  const items = objects.filter((o) => o.type !== 'connector' && o.text);
  const byId = new Map(items.map((o, i) => [o.id, i]));
  const nodes = items.map((o, i) => `${i}: [${o.type}] ${o.text.replace(/\s+/g, ' ')}`).join('\n');
  const edges = objects.filter((o) => o.type === 'connector' && byId.has(o.from) && byId.has(o.to)).map((o) => `${byId.get(o.from)} -> ${byId.get(o.to)}${o.text ? ` (${o.text})` : ''}`).join('\n');
  const out = await structured(schema, `${SYS} You review system designs like a senior staff engineer.`,
    `Critique this system design. Give 3-8 specific, actionable review comments (scalability, single points of failure, consistency, security, observability, cost). targetIndex = the node the comment is about, or -1 for the whole design.\n\nNodes:\n${nodes}\n\nEdges:\n${edges || '(none)'}`, 'medium');
  return out.comments.map((c) => ({ objectId: items[c.targetIndex]?.id || null, text: `[${c.severity}] ${c.text}` }));
}

export async function llmIdeas(text) {
  const schema = z.object({ ideas: z.array(z.string()) });
  const out = await structured(schema, SYS, `Split this spoken brainstorm transcript into separate short sticky-note ideas (each under 15 words, keep the speaker's meaning).\n\nTranscript: ${text}`);
  return out.ideas;
}

export function describeBoard(objects) {
  const frames = objects.filter((o) => o.type === 'frame');
  const inFrame = (o, f) => o.x >= f.x && o.y >= f.y && o.x + o.w <= f.x + f.w && o.y + o.h <= f.y + f.h;
  const lines = [];
  const used = new Set();
  for (const f of frames) {
    lines.push(`Frame "${f.text}":`);
    for (const o of objects) if (o !== f && o.type !== 'connector' && o.type !== 'frame' && o.text && inFrame(o, f)) { lines.push(`  - [${o.type}] ${o.text}`); used.add(o.id); }
  }
  for (const o of objects) if (!used.has(o.id) && o.type !== 'frame' && o.type !== 'connector' && o.text) lines.push(`- [${o.type}] ${o.text}`);
  return lines.join('\n');
}
