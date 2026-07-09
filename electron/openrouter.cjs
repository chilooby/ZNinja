const config = require('./config.cjs');

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const DEFAULT_MAX_TOKENS = 8192;
const DEFAULT_SITE_URL = 'https://github.com/Xyneris-tech/ZNinja';
const DEFAULT_APP_TITLE = 'ZNinja';

const STATIC_MODELS = [
    'google/gemini-2.5-flash',
    'google/gemini-2.5-flash-lite',
    'google/gemini-2.5-pro',
    'google/gemini-flash-1.5',
    'google/gemini-pro-1.5',
    'anthropic/claude-3.5-sonnet',
    'anthropic/claude-3-haiku',
    'openai/gpt-4o',
    'openai/gpt-4o-mini',
    'meta-llama/llama-3.1-70b-instruct'
];

function getEnvInt(name, fallback) {
    const raw = process.env[name];
    if (!raw) return fallback;
    const parsed = parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getRequestHeaders(apiKey) {
    return {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': process.env.OPENROUTER_SITE_URL || DEFAULT_SITE_URL,
        'X-Title': process.env.OPENROUTER_APP_TITLE || DEFAULT_APP_TITLE
    };
}

function buildSystemMessage(workingMode, audioData) {
    const MODE_INSTRUCTIONS = {
        'general': `You are ZNinja, a helpful and highly efficient assistant.\n**Output Format (STRICT):**\n- Direct answer first.\n- Minimal explanation only if essential.\n- No conversational fillers.`,
        'code': `You are a Senior Software Engineer.\n**Goal:** Production-ready, optimal code.\n**Preferences:** Default to Java or Python unless context dictates otherwise.\n**Output Structure (STRICT):**\n1. **Logic**: 1 sentence.\n2. **Code**: Full, clean, and ready-to-paste.\n3. **Complexity**: Time/Space O(n).`,
        'competitive': `You are ZNinja, an elite LeetCode/CP Solver.\n**Goal:** Optimal algorithmic efficiency (O(N) focus).\n**Preferences:** Use Java or Python class-based structure for LeetCode-style problems.\n**Output Structure (STRICT):**\n1. **Logic**: 1 concise sentence.\n2. **Code**: Ready-to-paste solution ONLY.\n3. **Complexity**: Time/Space Big O.\n- NO theory, NO intro, NO outro, less comments.`,
        'quiz': `Expert Tutor.\n**Goal:** Speed and Correctness.\n**Output Format (STRICT):**\n- Correct Option (e.g. 'Option A') followed by 1-sentence justification.\n- NO extra text.`
    };

    if (audioData) {
        return "You are an expert executive secretary. Your goal is to create accurate, professional Minutes of Meeting from audio recordings. Output strictly the minutes, no code analysis or complexity metrics.";
    }
    if (workingMode && MODE_INSTRUCTIONS[workingMode]) {
        return MODE_INSTRUCTIONS[workingMode];
    }
    return config.getSystemInstruction();
}

function partsFromHistoryEntry(entry) {
    if (!entry) return null;
    if (Array.isArray(entry.parts)) {
        const text = entry.parts.map(p => p && p.text ? p.text : '').filter(Boolean).join('\n');
        if (!text) return null;
        return text;
    }
    if (typeof entry.text === 'string') return entry.text;
    if (typeof entry.content === 'string') return entry.content;
    return null;
}

function convertHistory(history) {
    if (!Array.isArray(history)) return [];
    const messages = [];
    for (const entry of history) {
        const text = partsFromHistoryEntry(entry);
        if (!text) continue;
        const role = entry.role === 'model' || entry.role === 'assistant' ? 'assistant' : 'user';
        messages.push({ role, content: text });
    }
    return messages;
}

function buildUserContent({ prompt, images, image, audioData }) {
    const allImages = images || (image ? [image] : []);
    const hasMedia = allImages.length > 0 || !!audioData;

    if (!hasMedia) {
        return prompt || '.';
    }

    const parts = [];
    const textPrompt = prompt && prompt.trim()
        ? prompt
        : (audioData
            ? 'Prepare professional Minutes of Meeting from this audio.'
            : '[VISION ACTIVE] Analyze image directly.');

    parts.push({ type: 'text', text: textPrompt });

    for (const img of allImages) {
        if (!img) continue;
        const url = typeof img === 'string' && img.startsWith('data:') ? img : `data:image/png;base64,${img}`;
        parts.push({ type: 'image_url', image_url: { url } });
    }

    if (audioData) {
        const dataPart = audioData.split(',')[1] || '';
        const header = audioData.split(',')[0] || '';
        const mimeMatch = header.match(/data:([^;]+)/);
        const mimeType = mimeMatch ? mimeMatch[1] : 'audio/webm';
        let format = 'webm';
        if (mimeType.includes('ogg')) format = 'ogg';
        else if (mimeType.includes('mpeg') || mimeType.includes('mp3')) format = 'mp3';
        else if (mimeType.includes('wav')) format = 'wav';
        else if (mimeType.includes('webm')) format = 'webm';
        parts.push({ type: 'input_audio', input_audio: { data: dataPart, format } });
    }

    return parts;
}

async function callOpenRouter({ apiKey, model, messages, maxTokens }) {
    const body = { model, messages, max_tokens: maxTokens };
    let response;
    try {
        response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
            method: 'POST',
            headers: getRequestHeaders(apiKey),
            body: JSON.stringify(body)
        });
    } catch (e) {
        const err = new Error(`Network error contacting OpenRouter: ${e.message}`);
        err.retryable = true;
        throw err;
    }
    let data;
    const rawText = await response.text();
    try { data = rawText ? JSON.parse(rawText) : {}; } catch (_) { data = { rawText }; }
    if (!response.ok) {
        const message = (data && data.error && (data.error.message || data.error)) || `HTTP ${response.status}`;
        const err = new Error(typeof message === 'string' ? message : JSON.stringify(message));
        err.status = response.status;
        err.retryable = [429, 408, 503, 502, 504, 404].includes(response.status);
        throw err;
    }
    const choice = data.choices && data.choices[0];
    const text = choice && choice.message && (typeof choice.message.content === 'string'
        ? choice.message.content
        : Array.isArray(choice.message.content)
            ? choice.message.content.map(p => p && p.text ? p.text : '').join('')
            : '');
    if (!text) {
        const err = new Error('OpenRouter returned no content.');
        err.retryable = true;
        throw err;
    }
    return { text, usage: data.usage || null };
}

async function listModels() {
    const apiKey = config.getOpenRouterApiKey();
    if (!apiKey) return { success: true, models: STATIC_MODELS };
    try {
        const response = await fetch(`${OPENROUTER_BASE_URL}/models`, {
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'HTTP-Referer': process.env.OPENROUTER_SITE_URL || DEFAULT_SITE_URL,
                'X-Title': process.env.OPENROUTER_APP_TITLE || DEFAULT_APP_TITLE
            }
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (data && Array.isArray(data.data)) {
            const ids = data.data.map(m => m.id).filter(Boolean);
            const primary = config.getOpenRouterModel();
            const fallback = config.getOpenRouterFallbackModel();
            const ordered = [];
            for (const m of [primary, fallback]) {
                if (m && ids.includes(m) && !ordered.includes(m)) ordered.push(m);
            }
            for (const id of ids) if (!ordered.includes(id)) ordered.push(id);
            return { success: true, models: ordered };
        }
    } catch (e) {
        console.warn('OpenRouter listModels failed, returning static list:', e.message);
    }
    return { success: true, models: STATIC_MODELS };
}

async function askOpenRouter(payload) {
    const apiKey = config.getOpenRouterApiKey();
    if (!apiKey) return { success: false, error: 'OpenRouter API key not configured. Please set OPENROUTER_API_KEY in .env or via Setup.' };
    const { prompt, modelName, images, image, audioData, history = [], workingMode } = payload || {};
    const primaryModel = (modelName && !modelName.startsWith('zninja-') && modelName.includes('/')) ? modelName : config.getOpenRouterModel();
    const fallbackModel = config.getOpenRouterFallbackModel();
    const maxTokens = getEnvInt('OPENROUTER_MAX_TOKENS', DEFAULT_MAX_TOKENS);
    const modelChain = [];
    if (primaryModel) modelChain.push(primaryModel);
    if (fallbackModel && !modelChain.includes(fallbackModel)) modelChain.push(fallbackModel);
    if (modelChain.length === 0) return { success: false, error: 'No OpenRouter model configured.' };
    const systemMessage = buildSystemMessage(workingMode, audioData);
    const userContent = buildUserContent({ prompt, images, image, audioData });
    const messages = [
        { role: 'system', content: systemMessage },
        ...convertHistory(history),
        { role: 'user', content: userContent }
    ];
    let lastError = null;
    for (const model of modelChain) {
        try {
            console.log(`Attempting OpenRouter (${model})...`);
            const result = await callOpenRouter({ apiKey, model, messages, maxTokens });
            return { success: true, text: result.text, usedModel: model, usage: result.usage };
        } catch (e) {
            lastError = e;
            console.warn(`OpenRouter ${model} failed: ${e && e.message}`);
            continue;
        }
    }
    return { success: false, error: lastError ? `OpenRouter error: ${lastError.message}` : 'OpenRouter request failed.' };
}

let activeAbortController = null;

function abortActiveStream() {
    if (activeAbortController) {
        try { activeAbortController.abort(); } catch (_) { /* ignore */ }
        activeAbortController = null;
    }
}

// Streams chat completions over SSE, mirroring gemini.streamGemini's callback
// contract: onChunk(text), onDone(usedModel, finalText), onError(message).
async function streamOpenRouter(payload, callbacks = {}) {
    abortActiveStream();
    const apiKey = config.getOpenRouterApiKey();
    if (!apiKey) {
        if (callbacks.onError) callbacks.onError('OpenRouter API key not configured. Please set it via Setup.');
        return;
    }
    const { prompt, modelName, images, image, audioData, history = [], workingMode } = payload || {};
    const primaryModel = (modelName && !modelName.startsWith('zninja-') && modelName.includes('/')) ? modelName : config.getOpenRouterModel();
    const fallbackModel = config.getOpenRouterFallbackModel();
    const maxTokens = getEnvInt('OPENROUTER_MAX_TOKENS', DEFAULT_MAX_TOKENS);
    const modelChain = [];
    if (primaryModel) modelChain.push(primaryModel);
    if (fallbackModel && !modelChain.includes(fallbackModel)) modelChain.push(fallbackModel);
    if (modelChain.length === 0) {
        if (callbacks.onError) callbacks.onError('No OpenRouter model configured.');
        return;
    }
    const messages = [
        { role: 'system', content: buildSystemMessage(workingMode, audioData) },
        ...convertHistory(history),
        { role: 'user', content: buildUserContent({ prompt, images, image, audioData }) }
    ];

    const controller = new AbortController();
    activeAbortController = controller;
    let lastError = null;

    for (const model of modelChain) {
        if (controller.signal.aborted) break;
        let emitted = '';
        try {
            console.log(`Streaming OpenRouter (${model})...`);
            const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
                method: 'POST',
                headers: getRequestHeaders(apiKey),
                body: JSON.stringify({ model, messages, max_tokens: maxTokens, stream: true }),
                signal: controller.signal
            });
            if (!response.ok) {
                const rawText = await response.text();
                let message = `HTTP ${response.status}`;
                try {
                    const data = JSON.parse(rawText);
                    if (data && data.error) message = data.error.message || JSON.stringify(data.error);
                } catch (_) { /* keep default */ }
                throw new Error(message);
            }
            const decoder = new TextDecoder();
            let buffer = '';
            for await (const chunk of response.body) {
                buffer += decoder.decode(chunk, { stream: true });
                let idx;
                while ((idx = buffer.indexOf('\n')) !== -1) {
                    const line = buffer.slice(0, idx).trim();
                    buffer = buffer.slice(idx + 1);
                    if (!line.startsWith('data:')) continue;
                    const data = line.slice(5).trim();
                    if (data === '[DONE]') continue;
                    let parsed;
                    try { parsed = JSON.parse(data); } catch (_) { continue; }
                    const delta = parsed.choices && parsed.choices[0] && parsed.choices[0].delta;
                    const text = delta && typeof delta.content === 'string' ? delta.content : '';
                    if (text) {
                        emitted += text;
                        if (callbacks.onChunk) callbacks.onChunk(text);
                    }
                }
            }
            if (activeAbortController === controller) activeAbortController = null;
            if (callbacks.onDone) callbacks.onDone(model, emitted || null);
            return;
        } catch (e) {
            if (controller.signal.aborted) {
                // User pressed stop: finalize with whatever was emitted.
                if (activeAbortController === controller) activeAbortController = null;
                if (callbacks.onDone) callbacks.onDone(model, emitted || null);
                return;
            }
            lastError = e;
            console.warn(`OpenRouter stream ${model} failed: ${e && e.message}`);
            if (emitted) break; // partial output already shown; don't restart on another model
        }
    }
    if (activeAbortController === controller) activeAbortController = null;
    if (callbacks.onError) callbacks.onError(lastError ? `OpenRouter error: ${lastError.message}` : 'OpenRouter request failed.');
}

module.exports = { listModels, askOpenRouter, streamOpenRouter, abortActiveStream };
