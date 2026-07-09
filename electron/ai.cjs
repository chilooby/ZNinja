const config = require('./config.cjs');
const openrouter = require('./openrouter.cjs');
const gemini = require('./gemini.cjs');

function resolveProvider() {
    const selected = config.getSelectedProvider();
    const keys = config.getConfiguredKeys();
    if (selected === 'openrouter' && keys.openrouter) return 'openrouter';
    if (selected === 'gemini' && keys.gemini) return 'gemini';
    if (keys.openrouter) return 'openrouter';
    if (keys.gemini) return 'gemini';
    return selected || 'openrouter';
}

async function listModels() {
    const provider = resolveProvider();
    if (provider === 'openrouter') return openrouter.listModels();
    // Gemini: serve cached models first (fast), fall back to fresh fetch
    const storedModels = config.getAvailableModels();
    if (storedModels && storedModels.length > 0) {
        return { success: true, models: storedModels };
    }
    return gemini.listModels();
}

async function askAI(payload) {
    const provider = resolveProvider();
    if (provider === 'openrouter') {
        const result = await openrouter.askOpenRouter(payload);
        if (result && result.success) return result;
        if (config.getApiKey()) {
            console.warn('OpenRouter failed, falling back to Gemini legacy provider.');
            const fallback = await gemini.askGemini(payload);
            if (fallback && fallback.success) return fallback;
            return result;
        }
        return result;
    }
    return gemini.askGemini(payload);
}

async function streamAI(payload, callbacks) {
    const provider = resolveProvider();
    if (provider === 'openrouter') return openrouter.streamOpenRouter(payload, callbacks);
    return gemini.streamGemini(payload, callbacks);
}

function abortActiveStream() {
    openrouter.abortActiveStream();
    gemini.abortActiveStream();
}

module.exports = { listModels, askAI, streamAI, abortActiveStream, resolveProvider };
