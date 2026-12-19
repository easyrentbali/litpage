// Run inside the pinned production image. Never print credentials or private content.
import { runStream } from '/app/apps/server/src/ai/client.ts';

const result = await runStream({
  system: [{ type: 'text', text: 'You are a terse connectivity test assistant.' }],
  messages: [{ role: 'user', content: 'Reply with exactly: LITPAGE_AI_OK' }],
  effort: 'low',
  maxTokens: 256,
});
const passed = result.text.includes('LITPAGE_AI_OK');
console.log(JSON.stringify({
  passed, model: result.model, stopReason: result.stopReason, usage: result.usage,
}));
if (!passed) process.exitCode = 1;
