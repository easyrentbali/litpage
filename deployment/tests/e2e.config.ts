import type {E2EConfig} from 'e2e';
import {web} from '@e2e-dev/web';

const endpoint = new URL(process.env.LITPAGE_CDP!);
const base = new URL(process.env.LITPAGE_BASE_URL!);
if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port || endpoint.pathname !== '/') {
  throw new Error('Use the task-owned agent-browser loopback CDP endpoint');
}
if (base.protocol !== 'https:') throw new Error('Hosted HTTPS acceptance is required');

export default {
  tests: process.env.LITPAGE_COLORS_ONLY==='1' ? ['colors.e2e.ts'] : process.env.LITPAGE_VIEWS_ONLY==='1' ? ['views.e2e.ts','list_alignment.e2e.ts'] : process.env.LITPAGE_HTML_ONLY==='1' ? ['html_import.e2e.ts','list_alignment.e2e.ts'] : [process.env.LITPAGE_FIDELITY_ONLY === '1' ? 'fidelity.e2e.ts' : process.env.LITPAGE_NOTION_ONLY === '1' ? 'notion.e2e.ts' : 'acceptance.e2e.ts'], output: '.e2e/litpage-trial',
  workers: 1, retries: 0, cache: 'off', timeout: 250000,
  targets: [{name: 'litpage-trial', engine: web({connect: {cdpEndpoint: () => endpoint.origin}}),
    app: {url: base.origin, environment: 'staging'}}],
} satisfies E2EConfig;
