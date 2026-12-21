// Categorize + draft with Claude. Swap the model with the AI_MODEL secret.
const MODEL = Deno.env.get('AI_MODEL') ?? 'claude-sonnet-5-5';

export type AIResult = { category: string; confidence: number; sentiment: 'neutral' | 'upset' | 'angry'; order_number: string | null; reply: string };

export async function pingAI(key: string): Promise<string> {
  if (!key) throw new Error('No AI key set (and no shared ANTHROPIC_API_KEY secret).');
  const r = await fetch('https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } });
  if (!r.ok) throw new Error(`Anthropic said ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return 'Key works.';
}

// deno-lint-ignore no-explicit-any
export async function analyze(input: { key: string; storeName: string; thread: { from: string; text: string }[]; customerName: string; order: any; playbook: any[]; examples: any[]; signature: string; tone: string }): Promise<AIResult> {
  if (!input.key) throw new Error('No AI key set');
  const system = `You are the customer support agent for ${input.storeName}, an online store. You write replies the owner will review.
Tone: ${input.tone}. Sign off as "${input.signature}". Keep replies short and kind. Never promise anything not in the rules.
Never say an action (refund, cancel, replacement) is done unless the rule's example says so. The owner clicks the action separately.
Email types and rules:
${input.playbook.map(p => `- ${p.id} (${p.name}): ${p.rule}\n  Example reply: ${p.example.replace(/\n/g, ' / ')}`).join('\n')}
Past replies the owner approved (copy their style):
${input.examples.map(e => `[${e.category}] Customer: ${e.customer_text.slice(0, 300)}\nReply: ${e.reply_text.slice(0, 500)}`).join('\n\n') || '(none yet)'}
Order data (may be empty): ${JSON.stringify(input.order ?? {})}
Respond with ONLY JSON: {"category": one of [${input.playbook.map(p => `"${p.id}"`).join(',')}], "confidence": 0-1, "sentiment": "neutral"|"upset"|"angry", "order_number": string|null, "reply": string}
Use "chargeback" whenever they mention a bank, dispute, chargeback, fraud or scam.`;
  const messages = [{ role: 'user', content: `Customer name: ${input.customerName}\nThread (oldest first):\n${input.thread.map(m => `${m.from === 'customer' ? 'CUSTOMER' : 'STORE'}: ${m.text}`).join('\n---\n')}` }];
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'x-api-key': input.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 1000, system, messages }),
  });
  if (!r.ok) throw new Error(`AI ${r.status}: ${await r.text()}`);
  const text = (await r.json()).content?.[0]?.text ?? '{}';
  const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  return { category: json.category, confidence: +json.confidence || 0, sentiment: json.sentiment || 'neutral', order_number: json.order_number || null, reply: json.reply || '' };
}
