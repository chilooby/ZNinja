#!/usr/bin/env node
/**
 * scripts/smoke-openrouter.cjs
 *
 * Smoke test for the ZNinja OpenRouter integration:
 *   1. Loads .env from repo root
 *   2. GET https://openrouter.ai/api/v1/models — confirms primary/fallback IDs surface in the list
 *   3. POST https://openrouter.ai/api/v1/chat/completions — 1-token ping using the configured primary model
 *
 * Prints ONLY:
 *   { ok, models: { primary, fallback }, chat: { ok, sample, usedModel } }
 *
 * NEVER prints the API key, the Authorization header, or any raw response bodies.
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const BASE_URL = 'https://openrouter.ai/api/v1';
const SITE_URL = process.env.OPENROUTER_SITE_URL || 'https://github.com/Xyneris-tech/ZNinja';
const APP_TITLE = process.env.OPENROUTER_APP_TITLE || 'ZNinja';

function commonHeaders(apiKey) {
    return {
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': SITE_URL,
        'X-Title': APP_TITLE,
    };
}

async function checkModels(apiKey, primary, fallback) {
    const result = { primary: false, fallback: false };
    try {
        const res = await fetch(`${BASE_URL}/models`, { headers: commonHeaders(apiKey) });
        if (!res.ok) return result;
        const data = await res.json();
        if (!data || !Array.isArray(data.data)) return result;
        const ids = new Set(data.data.map(m => m.id).filter(Boolean));
        result.primary = ids.has(primary);
        result.fallback = ids.has(fallback);
    } catch (_) {
        // swallow, leave both false
    }
    return result;
}

async function pingChat(apiKey, model) {
    try {
        const res = await fetch(`${BASE_URL}/chat/completions`, {
            method: 'POST',
            headers: { ...commonHeaders(apiKey), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model,
                messages: [{ role: 'user', content: 'ping' }],
                max_tokens: 1,
            }),
        });
        if (!res.ok) return { ok: false, sample: null, usedModel: null };
        const data = await res.json();
        const sample = data?.choices?.[0]?.message?.content;
        const usedModel = data?.model || null;
        return { ok: true, sample: typeof sample === 'string' ? sample.slice(0, 40) : null, usedModel };
    } catch (_) {
        return { ok: false, sample: null, usedModel: null };
    }
}

(async function main() {
    const apiKey = (process.env.OPENROUTER_API_KEY || '').trim();
    const primary = process.env.OPENROUTER_MODEL || 'google/gemini-2.5-flash';
    const fallback = process.env.OPENROUTER_FALLBACK_MODEL || 'google/gemini-2.5-flash-lite';

    if (!apiKey) {
        console.log(JSON.stringify({ ok: false, models: { primary: false, fallback: false }, chat: { ok: false, sample: null, usedModel: null } }, null, 2));
        process.exit(1);
    }

    const models = await checkModels(apiKey, primary, fallback);
    const chat = await pingChat(apiKey, primary);

    const ok = models.primary && models.fallback && chat.ok;
    console.log(JSON.stringify({ ok, models, chat }, null, 2));
    process.exit(ok ? 0 : 2);
})();
