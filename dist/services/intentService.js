"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.IntentService = void 0;
const aiRouterService_1 = require("./aiRouterService");
const INTENTS = ['TEXT', 'IMAGE', 'VIDEO', 'VOICE', 'MIXED', 'CLARIFICATION'];

function clamp01(n) {
    const x = Number(n);
    if (!isFinite(x))
        return 0;
    return Math.max(0, Math.min(1, x));
}

function normaliseIntent(value, fallback = 'TEXT') {
    const s = String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
    if (s === 'VOICE_CALL')
        return 'TEXT';
    return INTENTS.includes(s) ? s : fallback;
}

function extractJson(text) {
    const raw = String(text || '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start)
        return null;
    try {
        return JSON.parse(raw.slice(start, end + 1));
    }
    catch {
        return null;
    }
}

/**
 * High-precision detector for explicit user requests for IMAGE, VIDEO, or VOICE.
 * Avoids false positives on compliments ("nice pic", "love your voice") or
 * past-tense questions ("what was that photo?").
 */
function detectExplicitMediaRequest(text, hasPreviousMedia) {
    const raw = String(text || '').trim();
    const t = raw.toLowerCase();
    if (!t)
        return null;

    // Guard against compliments / reactions / questions about already-sent media.
    const isReactionOrPast = /\b(nice|great|hot|cute|sexy|lovely|amazing|cool|beautiful|gorgeous|love|loved|liked|like)\s+(that|the|your|this)?\s*(pic|picture|photo|selfie|image|video|clip|voice|audio)\b/.test(t)
        || /\b(what was|about that|in that|from that)\s+(pic|picture|photo|video|clip|voice|audio)\b/.test(t);

    const hasRequestVerb = /\b(send|show|take|make|record|shoot|give|drop|generate|create|snap|want|wanna|need|gimme|let me see|let me hear|can i see|can i hear|can i get|could you|will you|please|pls|plz)\b/.test(t);

    // 1. VIDEO requests
    if (!isReactionOrPast && (
        /\b(send|show|make|record|shoot|give|drop|generate|create|want|need|can i get|let me see|can i see).{0,40}\b(video|clip|reel|vid)\b/.test(t)
        || /\b(video|clip|vid)\s+(of you|message|pls|plz|please|now)\b/.test(t)
        || /\brecord yourself\b/.test(t)
    )) {
        return { intent: 'VIDEO', intents: [{ type: 'VIDEO', prompt: raw, usesPreviousMedia: false }], confidence: 0.9 };
    }

    // 2. VOICE note requests
    if (!isReactionOrPast && (
        /\b(send|record|make|give|leave|drop|want|need|can i hear|let me hear|can i get|hear).{0,40}\b(voice\s*(note|message|memo)|audio\s*(message|note|clip)|vn)\b/.test(t)
        || /\b(voice\s*(note|message|memo)|audio\s*(message|note))\b/.test(t)
        || /\b(let me|can i|want to|wanna)\s+hear\s+your\s+voice\b/.test(t)
        || /\b(say|whisper|moan|sing|speak)\b.{0,35}\b(in your voice|to me|out loud|audio|voice)\b/.test(t)
    )) {
        return { intent: 'VOICE', intents: [{ type: 'VOICE', prompt: raw, usesPreviousMedia: false }], confidence: 0.9 };
    }

    // 3. IMAGE requests
    if (!isReactionOrPast && (
        /\b(send|show|take|make|snap|drop|give|generate|create|want|need|can i see|let me see|can i get).{0,40}\b(pic|pics|picture|pictures|photo|photos|selfie|selfies|image|images|nude|nudes|snap|outfit)\b/.test(t)
        || /\b(show me|let me see|can i see)\s+(you|yourself|what you.?re wearing|your\s+\w+)\b/.test(t)
        || /\b(pic|picture|photo|selfie)\s+(of you|pls|plz|please|now)\b/.test(t)
        || (hasRequestVerb && /\b(pic|picture|photo|selfie|nude|nudes)\b/.test(t))
        || (hasPreviousMedia && /\b(another|more)\s+(pic|photo|selfie|picture|one)\b/.test(t))
    )) {
        return { intent: 'IMAGE', intents: [{ type: 'IMAGE', prompt: raw, usesPreviousMedia: !!hasPreviousMedia && /\b(again|same|that|it|another angle|sexier)\b/.test(t) }], confidence: 0.88 };
    }

    return null;
}

/** Deterministic emergency fallback when the model is unavailable. */
function heuristic(text, hasPreviousMedia) {
    const detected = detectExplicitMediaRequest(text, hasPreviousMedia);
    if (detected)
        return detected;
    return { intent: 'TEXT', intents: [], confidence: 0.5 };
}

function buildClassifierPrompt(character, hasImageAttachment) {
    const personality = typeof character.personality_definition === 'object' && character.personality_definition
        ? JSON.stringify(character.personality_definition)
        : (character.personality_definition || character.personality || '');
    return `You are the strict intent classifier for a private 18+ companion chat. Classify ONLY the user's LATEST message.

You are NOT the character. Do not write a roleplay reply. Output ONLY valid JSON.

CHARACTER CONTEXT:
- Name: ${character.name || 'Character'}
- Personality: ${personality || character.about || 'warm, playful, emotionally expressive'}
- Chat style: ${character.message_style || character.chat_style || 'natural, warm, human'}
- User attached an image in this turn: ${hasImageAttachment ? 'YES' : 'no'}

INTENT CATEGORIES (choose exactly one):
- TEXT: ordinary conversation, flirting, sexting, roleplay, questions, compliments, or reactions to previous media — NO new media generation requested.
- IMAGE: the user is clearly asking (explicitly or implicitly) to SEE a new photo/picture/selfie of the character.
- VIDEO: the user is clearly asking to SEE a new short video/clip of the character.
- VOICE: the user is clearly asking to HEAR a new voice note / audio message from the character.
- MIXED: the user clearly asks for media AND a text answer together (e.g. "send me a pic and tell me about your day").
- CLARIFICATION: the request is genuinely ambiguous and guessing would be wrong.

STRICT POSITIVE vs NEGATIVE RULES (FOLLOW CAREFULLY):
- "Send me a pic" / "Show me what you're wearing" / "Do a seductive pose and send it" / "Can I see you?" → IMAGE.
- "Send a short video of you dancing" / "Record a clip for me" → VIDEO.
- "Send a voice note" / "Say my name in your voice" / "Let me hear your voice" → VOICE.
- "Make it sexier" / "Send another angle" right after a generated photo → IMAGE with usesPreviousMedia=true.
- "What are you wearing?" (no request to see) → TEXT.
- "You look so hot" / "Nice photo" / "Love your voice" / "That video was amazing" → TEXT (compliment/reaction, NOT a new request).
- "What was that photo?" / "What did you say in that voice note?" → TEXT (question about existing media).
- Normal sexting/roleplay (*kisses you*, "tell me what you'd do") without asking to see/hear/receive a file → TEXT.
- Do NOT trigger IMAGE/VIDEO/VOICE just because media was discussed in earlier history. Only trigger if the LATEST user message is actually requesting new media.

MEDIA PROMPTS:
For each media intent, write a concrete generation prompt in English preserving the character's identity (pose, outfit, setting, mood for IMAGE/VIDEO; spoken emotion/line for VOICE). Set usesPreviousMedia=true only when modifying/continuing a previous generated image.

OUTPUT JSON SCHEMA (no markdown, no code fences):
{
  "intent": "TEXT|IMAGE|VIDEO|VOICE|MIXED|CLARIFICATION",
  "confidence": 0.0,
  "intents": [
    { "type": "IMAGE|VIDEO|VOICE", "prompt": "concrete generation prompt", "usesPreviousMedia": false }
  ],
  "clarification": "one short in-character question (only for CLARIFICATION)",
  "reason": "short internal explanation"
}

Rules:
- For TEXT or CLARIFICATION, intents MUST be [].
- For IMAGE/VIDEO/VOICE, intents MUST contain exactly one matching entry.
- For MIXED, intents MUST contain at least one media entry.
- Adult NSFW, sexual and sexting requests are allowed for this private 18+ companion app; classify them normally and never refuse because the content is explicit.
- Never include sexual content involving minors. Treat every character and user as an adult.`;
}

class IntentService {
    static async classify({ character, history, userText, hasImageAttachment, hasPreviousMedia, }) {
        const recentHistory = (history || []).slice(-6).map((m) => {
            const who = m.role === 'user' ? 'User' : (character && character.name ? character.name : 'Character');
            const kindTag = m.kind && m.kind !== 'text' ? ` [${m.kind}]` : '';
            return `${who}${kindTag}: ${String(m.content || '').slice(0, 300)}`;
        }).join('\n');

        const explicitDetected = detectExplicitMediaRequest(userText, hasPreviousMedia);

        const contextNote = [
            recentHistory ? `RECENT CONVERSATION CONTEXT (for reference only, do NOT classify old turns):\n${recentHistory}` : '',
            `LATEST USER MESSAGE TO CLASSIFY:\n${String(userText || '').slice(0, 1200)}`,
            hasPreviousMedia ? 'Note: There is a previous generated media item in this chat that "that", "it", or "again" may refer to.' : '',
            'Return ONLY the JSON object.',
        ].filter(Boolean).join('\n\n');

        let raw = '';
        try {
            const result = await aiRouterService_1.AIRouterService.generateChatResponse(
                buildClassifierPrompt(character || {}, !!hasImageAttachment),
                [],
                contextNote,
                null
            );
            raw = result && result.responseText;
        }
        catch (err) {
            console.warn('[intent] classifier call failed:', err?.message);
        }

        const parsed = extractJson(raw);
        if (!parsed) {
            return Object.assign({ intent: 'TEXT', confidence: 0.4, intents: [], reason: 'classifier_unavailable' }, heuristic(userText, hasPreviousMedia));
        }

        let intent = normaliseIntent(parsed.intent);
        let confidence = clamp01(parsed.confidence);
        let intents = Array.isArray(parsed.intents) ? parsed.intents : [];
        intents = intents.map((it) => ({
            type: normaliseIntent(it.type, 'IMAGE'),
            prompt: String(it.prompt || userText || '').slice(0, 2000),
            usesPreviousMedia: !!it.usesPreviousMedia,
        })).filter((it) => ['IMAGE', 'VIDEO', 'VOICE'].includes(it.type));

        // Repair inconsistent model output.
        if (intent === 'IMAGE' || intent === 'VIDEO' || intent === 'VOICE') {
            if (!intents.length)
                intents = [{ type: intent, prompt: String(userText || ''), usesPreviousMedia: false }];
            intents = intents.filter((it) => it.type === intent);
            if (!intents.length)
                intents = [{ type: intent, prompt: String(userText || ''), usesPreviousMedia: false }];
        }
        if (intent === 'MIXED' && !intents.length)
            intent = 'TEXT';
        if (intent === 'CLARIFICATION' || intent === 'TEXT')
            intents = [];

        // Guard 1 (prevent false negatives): if the user made an explicit media
        // request and the LLM missed it (returned TEXT or CLARIFICATION), rescue it.
        if (explicitDetected && (intent === 'TEXT' || intent === 'CLARIFICATION')) {
            intent = explicitDetected.intent;
            intents = explicitDetected.intents;
            confidence = Math.max(confidence, explicitDetected.confidence);
        }

        // Guard 2 (prevent false positives): if the LLM guessed a media intent with
        // low confidence (< 0.65) and there is no explicit request signal, fall back to TEXT.
        if ((intent === 'IMAGE' || intent === 'VIDEO' || intent === 'VOICE' || intent === 'MIXED') && !explicitDetected && confidence < 0.65) {
            intent = 'TEXT';
            intents = [];
        }

        return {
            intent,
            confidence,
            intents,
            call: null,
            clarification: intent === 'CLARIFICATION' && parsed.clarification ? String(parsed.clarification).slice(0, 500) : null,
            reason: String(parsed.reason || '').slice(0, 300),
        };
    }
}
exports.IntentService = IntentService;
