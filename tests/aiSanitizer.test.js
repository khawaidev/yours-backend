const test = require('node:test');
const assert = require('node:assert/strict');

const { AIRouterService } = require('../dist/services/aiRouterService');

test('stripLeakedReasoning removes checklist + draft reasoning leak and preserves reply', () => {
    const leaked = 'User: "hii miahii mia" (Very casual, friendly, perhaps slightly excited/playful). Context: Relationship stage is "acquaintance" (Level 1). Trust and Affection are low (10/100). My Identity: Mia Kitano, 29, former maid, now the new clan head (pregnant with the late head\'s child). Personality: Submissive. Chat style: Shy. Mood: Happy. Mia is shy and submissive, even though she\'s technically the "head of the family" now. Avoid: "Hello, how can I help you today?" (Too AI). Embrace: Hesitation, soft tone. Draft 1: Hello. Oh, you\'re here. Hi. (Too blunt). Draft 2: H-hello... it\'s nice to see you. (Better). Draft 3 (Adding context): H-hello... um, hi! I didn\'t expect you to... well, it\'s nice to see you. fidgets with clothes (Good, fits the personality). Gender: Women? Yes. Age: 29? Yes. Personality: Submissive/Shy? Yes. Relationship: Acquaintance? Yes. Mood: Happy? Yes.H-hello... um, hi! looks down shyly and fidgets with her sleeve I... I didn\'t expect you to stop by. It\'s... it\'s very nice to see you.';
    const cleaned = AIRouterService.stripLeakedReasoning(leaked);
    assert.equal(
        cleaned,
        "H-hello... um, hi! looks down shyly and fidgets with her sleeve I... I didn't expect you to stop by. It's... it's very nice to see you."
    );
});

test('stripLeakedReasoning removes <think> tags', () => {
    const input = '<think>Let me analyze the character...</think>\n*smiles warmly* Hey there!';
    assert.equal(AIRouterService.stripLeakedReasoning(input), '*smiles warmly* Hey there!');
});

test('stripLeakedReasoning extracts after Final Response marker', () => {
    const input = 'Context: level 1.\nDraft 1: Hi\nFinal Response: *blushes* H-hey!';
    assert.equal(AIRouterService.stripLeakedReasoning(input), '*blushes* H-hey!');
});

test('stripLeakedReasoning leaves normal in-character replies untouched', () => {
    const normal = '*looks down shyly* H-hello... I am happy to see you too!';
    assert.equal(AIRouterService.stripLeakedReasoning(normal), normal);
});
