// Optional AI fallback for verse detection: asks Claude (Anthropic API) or a local Ollama model
// which Bible verse, if any, a transcript sentence quotes or paraphrases.
// Results only ever go to Preview in the app; nothing here reaches the output directly.
const fs = require('fs');
const path = require('path');
const { safeStorage } = require('electron');

const CLAUDE_MODEL = 'claude-opus-5-5';

const SYSTEM = `You identify Bible verses in sentences from a live church sermon.
The text comes from speech recognition, so expect misheard words and a Nigerian English accent.
If the sentence quotes, reads or closely paraphrases one specific Bible verse, return that verse with
its book (full English Protestant book name, e.g. "1 Corinthians", "Psalms", "Song of Solomon"), chapter
and verse, and your confidence from 0 to 1. If it only mentions a general theme, a story without a
specific verse, or no scripture at all, return null for "verse". Prefer the verse the wording matches,
in any common English translation. Do not invent references.`;

const VERSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    verse: {
      anyOf: [
        {
          type: 'object',
          properties: {
            book: { type: 'string' }, chapter: { type: 'number' }, verse: { type: 'number' }, confidence: { type: 'number' }
          },
          required: ['book', 'chapter', 'verse', 'confidence'],
          additionalProperties: false
        },
        { type: 'null' }
      ]
    }
  },
  required: ['verse'],
  additionalProperties: false
};

class AiService {
  constructor(dataDir) {
    this.keyFile = path.join(dataDir, 'ai-key.bin');
    this.client = null;
  }

  // ---- API key, encrypted with Windows DPAPI via Electron safeStorage; never sent back to the page
  hasKey() { return fs.existsSync(this.keyFile); }

  setKey(key) {
    this.client = null;
    key = String(key || '').trim();
    if (!key) { try { fs.unlinkSync(this.keyFile); } catch { /* none */ } return false; }
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this computer');
    fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
    fs.writeFileSync(this.keyFile, safeStorage.encryptString(key));
    return true;
  }

  getClaudeClient() {
    if (this.client) return this.client;
    const Anthropic = require('@anthropic-ai/sdk').default;
    // With no saved key the SDK uses ANTHROPIC_API_KEY or an `ant auth login` profile.
    this.client = this.hasKey()
      ? new Anthropic({ apiKey: safeStorage.decryptString(fs.readFileSync(this.keyFile)), timeout: 20000, maxRetries: 1 })
      : new Anthropic({ timeout: 20000, maxRetries: 1 });
    return this.client;
  }

  userPrompt(text, context) {
    return (context ? `The preacher is currently in ${context}.\n` : '') + `Sentence: "${text}"`;
  }

  async findWithClaude(text, context) {
    const { z } = require('zod');
    const { betaZodOutputFormat } = require('@anthropic-ai/sdk/helpers/beta/zod');
    const Schema = z.object({
      verse: z.object({ book: z.string(), chapter: z.number(), verse: z.number(), confidence: z.number() }).nullable()
    });
    const client = this.getClaudeClient();
    const response = await client.beta.messages.parse({
      model: CLAUDE_MODEL,
      max_tokens: 2048,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',                       // retry on a fallback model if the request is declined
      output_config: { effort: 'low', format: betaZodOutputFormat(Schema) },
      system: SYSTEM,
      messages: [{ role: 'user', content: this.userPrompt(text, context) }]
    });
    if (response.stop_reason === 'refusal' || !response.parsed_output) return null;
    return response.parsed_output.verse;
  }

  async findWithOllama(text, context, url, model) {
    const base = String(url || 'http://localhost:11434').replace(/\/+$/, '');
    const res = await fetch(base + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({
        model: model || 'llama3.1', stream: false, format: VERSE_JSON_SCHEMA, options: { temperature: 0 },
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: this.userPrompt(text, context) }]
      })
    });
    if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    const parsed = JSON.parse(data.message && data.message.content || 'null');
    return parsed && parsed.verse ? parsed.verse : null;
  }

  // opts: {provider:'claude'|'ollama', text, context, ollamaUrl, ollamaModel}
  async find(opts) {
    const text = String(opts.text || '').slice(0, 1000);
    const v = opts.provider === 'ollama'
      ? await this.findWithOllama(text, opts.context, opts.ollamaUrl, opts.ollamaModel)
      : await this.findWithClaude(text, opts.context);
    if (!v || !v.book || !(v.chapter > 0) || !(v.verse > 0)) return null;
    return { book: String(v.book), chapter: Math.round(v.chapter), verse: Math.round(v.verse), confidence: Math.max(0, Math.min(1, +v.confidence || 0)) };
  }

  async ollamaModels(url) {
    const base = String(url || 'http://localhost:11434').replace(/\/+$/, '');
    const res = await fetch(base + '/api/tags', { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error('Ollama ' + res.status);
    const data = await res.json();
    return (data.models || []).map(m => m.name);
  }
}

module.exports = { AiService, CLAUDE_MODEL };
