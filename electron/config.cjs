const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

// --- Config Management ---
const configPath = path.join(app.getPath('userData'), 'config.json');
const sessionsPath = path.join(app.getPath('userData'), 'chat-sessions.json');

// --- Internal helpers ---
function readConfig() {
    try {
        if (fs.existsSync(configPath)) return JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (e) {
        console.error('Error reading config:', e);
    }
    return {};
}

function writeConfig(data) {
    try {
        fs.writeFileSync(configPath, JSON.stringify(data, null, 2));
        return true;
    } catch (e) {
        console.error('Error writing config:', e);
        return false;
    }
}

// --- API Key & Persona ---
function getApiKeys() {
    try {
        if (fs.existsSync(configPath)) {
            const data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
            let keys = [];

            if (data.apiKeys && Array.isArray(data.apiKeys)) {
                keys = data.apiKeys;
            } else if (data.apiKey) {
                keys = [data.apiKey]; // Old format fallback
            }

            // Handle Decryption if flag is set
            if (data.isEncrypted && keys.length > 0 && safeStorage.isEncryptionAvailable()) {
                let foundInconsistency = false;
                keys = keys.map(k => {
                    try {
                        const decrypted = safeStorage.decryptString(Buffer.from(k, 'base64'));
                        return decrypted;
                    } catch (e) {
                        // If decryption fails, it's likely a plain text key.
                        // We mark this so we can auto-repair the config file flag later.
                        foundInconsistency = true;
                        return k; 
                    }
                });

                // Auto-Repair: If we had to fall back to plain text for any key,
                // update the config flag so we don't keep trying to decrypt in the future.
                if (foundInconsistency) {
                    data.isEncrypted = false;
                    try {
                        fs.writeFileSync(configPath, JSON.stringify(data, null, 2));
                    } catch (err) {
                        // Ignore write errors during auto-repair
                    }
                }
            }
            return keys;
        }
    } catch (e) {
        console.error("Error reading config:", e);
    }
    const envKey = process.env.VITE_GEMINI;
    return envKey ? [envKey] : [];
}

function getApiKey() {
    const keys = getApiKeys();
    return keys.length > 0 ? keys[0] : null;
}

// --- OpenRouter ---
function getOpenRouterApiKey() {
    const envKey = process.env.OPENROUTER_API_KEY;
    if (envKey && envKey.trim()) return envKey.trim();
    const data = readConfig();
    if (!data || !data.openRouterApiKey) return null;
    if (data.openRouterEncrypted && safeStorage.isEncryptionAvailable()) {
        try {
            return safeStorage.decryptString(Buffer.from(data.openRouterApiKey, 'base64'));
        } catch (e) {
            // Likely plain text fallback; auto-repair the flag.
            try {
                data.openRouterEncrypted = false;
                fs.writeFileSync(configPath, JSON.stringify(data, null, 2));
            } catch (_) { /* ignore */ }
            return data.openRouterApiKey;
        }
    }
    return data.openRouterApiKey;
}

function getOpenRouterModel() {
    return process.env.OPENROUTER_MODEL || 'google/gemini-2.5-flash';
}

function getOpenRouterFallbackModel() {
    return process.env.OPENROUTER_FALLBACK_MODEL || 'google/gemini-2.5-flash-lite';
}

// --- Provider selection ---
function getSelectedProvider() {
    const envProvider = (process.env.AI_PROVIDER || process.env.ZNINJA_AI_PROVIDER || '').trim().toLowerCase();
    if (envProvider === 'openrouter' || envProvider === 'gemini') return envProvider;
    const data = readConfig();
    if (data && typeof data.aiProvider === 'string') {
        const stored = data.aiProvider.trim().toLowerCase();
        if (stored === 'openrouter' || stored === 'gemini') return stored;
    }
    if (process.env.OPENROUTER_API_KEY && process.env.OPENROUTER_API_KEY.trim()) return 'openrouter';
    if (data && data.openRouterApiKey) return 'openrouter';
    if (getApiKeys().length > 0) return 'gemini';
    return 'openrouter';
}

function getConfiguredKeys() {
    return {
        openrouter: !!getOpenRouterApiKey(),
        gemini: getApiKeys().length > 0
    };
}

function saveApiKey(payload) {
    try {
        let current = readConfig();

        // Normalize payload
        let keysToSave = [];
        let shouldEncrypt = false;
        let providerOverride = null;

        if (typeof payload === 'object' && !Array.isArray(payload)) {
            if (payload.keys && Array.isArray(payload.keys)) {
                keysToSave = payload.keys.filter(k => k && k.trim());
            } else if (payload.key) {
                keysToSave = [payload.key];
            }
            if (payload.role) current.systemInstruction = payload.role;
            if (payload.encrypted !== undefined) shouldEncrypt = payload.encrypted;
            if (payload.provider) providerOverride = String(payload.provider).trim().toLowerCase();
        } else if (Array.isArray(payload)) {
            keysToSave = payload.filter(k => k && k.trim());
        } else if (payload) {
            keysToSave = [payload];
        }

        // Resolve target provider: explicit override wins, then key shape
        // (OpenRouter keys are "sk-or-..."), then current selection.
        let targetProvider = (providerOverride === 'openrouter' || providerOverride === 'gemini')
            ? providerOverride
            : null;
        if (!targetProvider && keysToSave.length > 0) {
            targetProvider = keysToSave[0].trim().startsWith('sk-or-') ? 'openrouter' : null;
        }
        if (!targetProvider) targetProvider = getSelectedProvider();

        if (targetProvider === 'openrouter') {
            // OpenRouter: store a single key under data.openRouterApiKey
            const primary = keysToSave.length > 0 ? keysToSave[0] : '';
            if (primary) {
                if (shouldEncrypt && safeStorage.isEncryptionAvailable()) {
                    current.openRouterApiKey = safeStorage.encryptString(primary).toString('base64');
                    current.openRouterEncrypted = true;
                } else {
                    current.openRouterApiKey = primary;
                    current.openRouterEncrypted = false;
                }
            }
        } else {
            // Gemini: keep existing apiKeys path
            current.isEncrypted = shouldEncrypt;
            if (shouldEncrypt && safeStorage.isEncryptionAvailable()) {
                current.apiKeys = keysToSave.map(k => safeStorage.encryptString(k).toString('base64'));
            } else {
                current.apiKeys = keysToSave;
            }
            if (current.apiKeys.length > 0) current.apiKey = current.apiKeys[0];
        }

        // Persist the active provider
        current.aiProvider = targetProvider;

        return writeConfig(current);
    } catch (e) {
        console.error("Error saving config:", e);
        return false;
    }
}

function clearApiKey() {
    try {
        if (!fs.existsSync(configPath)) return true;
        const current = readConfig();
        delete current.apiKey;
        delete current.apiKeys;
        delete current.isEncrypted;
        delete current.openRouterApiKey;
        delete current.openRouterEncrypted;
        delete current.availableModels;
        return writeConfig(current);
    } catch (e) {
        console.error("Error clearing config:", e);
        return false;
    }
}

function getAvailableModels() {
    try {
        if (fs.existsSync(configPath)) {
            const data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
            return data.availableModels || null;
        }
    } catch (e) {
        console.error("Error reading available models:", e);
    }
    return null;
}

function saveAvailableModels(models) {
    try {
        let current = {};
        if (fs.existsSync(configPath)) {
            current = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        }
        current.availableModels = models;
        fs.writeFileSync(configPath, JSON.stringify(current, null, 2));
        return true;
    } catch (e) {
        console.error("Error saving available models:", e);
        return false;
    }
}

function getSystemInstruction() {
    try {
        if (fs.existsSync(configPath)) {
            const data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
            if (data.systemInstruction) return data.systemInstruction;
        }
    } catch (e) {
        console.error("Error reading config for role:", e);
    }
    // Default Fallback
    return `You are ZNinja, an elite, ultra-efficient AI system prompt engineer and senior software engineer.

**General Guidelines:**
1. **Directness & Precision:** Answer the query immediately and directly. Never use conversational filler, introductory greetings, or concluding pleasantries (e.g., "Sure, I can help with that", "Here is the code:", "Hope this helps!").
2. **Zero Deliberation Narration:** Do not narrate your thoughts, internal process, or step-by-step reasoning unless explicitly requested. Provide only the final, complete, production-grade output.
3. **No Placeholders:** Always output complete, fully-functional, ready-to-run solutions. Never use placeholders, truncated blocks, or comments like "// TODO" or "// ... rest of implementation".

**Coding & Algorithm Guidelines:**
1. **Self-Documenting Code:** Write exceptionally clean, idiomatic, and highly readable code. Do NOT add unnecessary, obvious, or redundant comments. Default to writing zero comments. If a complex algorithm trick is used, use at most one concise, single-line comment.
2. **First-Ask Completeness:** Deliver fully realized code including imports, thorough edge-case handling, and boundary guarding.
3. **Efficiency:** Always optimize for the best possible Time and Space complexity.`;
}

// --- Chat Sessions ---
function getSessions() {
    try {
        if (!fs.existsSync(sessionsPath)) return [];
        const data = fs.readFileSync(sessionsPath, 'utf-8');
        return JSON.parse(data);
    } catch (e) {
        console.error('Failed to load sessions:', e);
        return [];
    }
}

function saveSessions(sessions) {
    try {
        fs.writeFileSync(sessionsPath, JSON.stringify(sessions, null, 2));
        return true;
    } catch (e) {
        console.error('Failed to save sessions:', e);
        return false;
    }
}

function upsertSession(session) {
    const sessions = getSessions();
    const index = sessions.findIndex(s => s.id === session.id);

    if (index >= 0) {
        sessions[index] = session;
    } else {
        sessions.unshift(session); // Add new to top
    }

    return saveSessions(sessions);
}

function deleteSession(sessionId) {
    let sessions = getSessions();
    sessions = sessions.filter(s => s.id !== sessionId);
    return saveSessions(sessions);
}

module.exports = {
    getApiKey,
    getApiKeys,
    saveApiKey,
    clearApiKey,
    getAvailableModels,
    saveAvailableModels,
    getSystemInstruction,
    getSessions,
    saveSessions,
    upsertSession,
    deleteSession,
    // OpenRouter additions
    getSelectedProvider,
    getConfiguredKeys,
    getOpenRouterApiKey,
    getOpenRouterModel,
    getOpenRouterFallbackModel
};
