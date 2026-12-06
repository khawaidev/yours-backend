"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isClothingPrompt = exports.isNsfwPrompt = void 0;
/**
 * Deterministic detector for adult / explicit image requests.
 *
 * Image generation is routed by the *request text* rather than by inspecting
 * the generated picture: safe/clothed/lingerie requests go to deAPI Qwen Edit,
 * while nudity and explicit sexual requests go to Kie Seedream. Keeping this
 * deterministic (instead of trusting an LLM flag) makes the routing reliable
 * even when the chat model softens the user's wording.
 *
 * Earlier product notes are explicit that clothes, bras, panties, lingerie,
 * swimwear, etc. are SAFE content, so those words deliberately do NOT trigger
 * the NSFW path on their own.
 */
const NSFW_PATTERNS = [
    // Nudity / undressing
    /\b(nude|nudes|nudity|naked)\b/i,
    /\b(topless|bottomless|shirtless)\b/i,
    /\b(undress|undressed|undressing|striptease|stripping|stripped)\b/i,
    /\bstrip\b/i,
    /\b(take|taking|tear|tearing|pull|pulling|rip|ripping)\s+(off|down)\b.{0,40}\b(clothes|clothing|dress|shirt|top|bra|panties|underwear|lingerie)\b/i,
    /\b(no|without|bare)\s+(clothes|clothing|top|shirt|dress|bra|panties|underwear)\b/i,
    /\b(bare|exposed|expose|naked|flash)\b.{0,25}\b(breasts?|tits?|boobs?|chest|ass|butt|pussy|vagina|penis|nipples?|genitals?)\b/i,
    /\b(show|showing|flash|flashing)\b.{0,20}\b(tits?|boobs?|breasts?)\b/i,
    // Explicit anatomy
    /\b(pussy|vagina|vulva|penis|cock|dick|testicles|anus|asshole|areola|nipples?)\b/i,
    // Sexual acts
    /\b(sex|fucking|fuck|blowjob|handjob|titjob|oral sex|anal|penetration|creampie|cumshot|cumming|cum|ejaculat\w*|orgasm|masturbat\w*|fingering|dildo|vibrator|squirting|threesome|orgy|gangbang|69)\b/i,
    /\b(ride|riding|missionary|doggy)\b.{0,25}\b(me|him|cock|dick)\b/i,
    /\b(lick|licking|suck|sucking|eat|eating)\b.{0,25}\b(pussy|vagina|cock|dick|ass)\b/i,
    // Porn / explicit labels
    /\b(nsfw|explicit|porn|porno|xxx|erotic|hentai|lewd|uncensored)\b/i,
];
/**
 * Words that indicate a clothed / lingerie request. Used to keep safe
 * follow-ups ("put on a dress", "send one in a bra") on the deAPI model even
 * when the previous generated image was explicit.
 */
const CLOTHING_PATTERN = /\b(clothes|clothed|clothing|outfit|dressed|dress|shirt|t-shirt|tee|blouse|top|jeans|pants|skirt|shorts|bra|panties|underwear|lingerie|bikini|swimsuit|swimwear|nightgown|nightdress|robe|towel|uniform|saree|sari|lehenga|gown)\b/i;
function isNsfwPrompt(text) {
    const value = String(text || '').trim();
    if (!value)
        return false;
    return NSFW_PATTERNS.some((pattern) => pattern.test(value));
}
exports.isNsfwPrompt = isNsfwPrompt;
function isClothingPrompt(text) {
    const value = String(text || '').trim();
    if (!value)
        return false;
    return CLOTHING_PATTERN.test(value);
}
exports.isClothingPrompt = isClothingPrompt;
