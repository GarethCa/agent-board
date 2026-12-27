import { signWebhook } from '../src/intake-webhook.ts';
import type { connectTestClient } from './helpers.ts';

/** Posts a signed body to the webhook source `hook` of flow `flowId`, under the address and secret it has now. */
export async function webhookSender(client: Awaited<ReturnType<typeof connectTestClient>>, flowId: string) {
  const { url } = await client.call('intake.webhook', { flowId, sourceId: 'hook' });
  const { secret } = await client.call('intake.webhookSecret', { flowId, sourceId: 'hook' });
  return (body: string, seconds = Math.floor(Date.now() / 1000)) =>
    fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-signature-256': signWebhook(secret, seconds, body), 'x-signature-timestamp': String(seconds) } });
}
