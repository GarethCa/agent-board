// A stdio MCP server for the demo-ask test: `board` lists three shapes as the board tool does, `add_shape` adds one
// under the next ref (item:b1, item:b2, …), and any other call is answered with its name and arguments. With
// SHAPES_EMPTY_BOARD=1 the board has no shapes.
import { createInterface } from 'node:readline';

const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
const SHAPES = ['item:a1  shape server  "Daemon"', 'item:a2  shape service  "Claude Code"', 'item:a3  shape service  "Codex"'];
const BOARD = process.env.SHAPES_EMPTY_BOARD === '1' ? 'No items.' : SHAPES.join('\n');
let added = 0;
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') reply(id, { protocolVersion: '2025-06-18', capabilities: { tools: {} } });
  if (method === 'tools/list') reply(id, { tools: ['board', 'add_shape', 'connect'].map((name) => ({ name, inputSchema: { type: 'object' } })) });
  if (method === 'tools/call') {
    const call = `${params.name} ${JSON.stringify(params.arguments)}`;
    const text = params.name === 'board' ? BOARD : params.name === 'add_shape' ? `Added item:b${++added}  shape ${params.arguments.shape}. ${call}` : call;
    reply(id, { content: [{ type: 'text', text }] });
  }
});
