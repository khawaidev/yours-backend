const test = require('node:test');
const assert = require('node:assert/strict');

const { FALLBACK_TOKEN_PACKS } = require('../dist/services/pricingService');
const { TOKEN_PACKS, PREMIUM_PLANS } = require('../dist/services/paymentService');
const { TokenBillingService, TOKEN_RATES } = require('../dist/services/tokenBillingService');

test('top-up token packs match INR and USD tiers', () => {
    const expected = [
        { id: 'tokens_500', tokens: 500, usd: 1.99, inr: 99 },
        { id: 'tokens_1000', tokens: 1000, usd: 4.99, inr: 199 },
        { id: 'tokens_3500', tokens: 3500, usd: 9.99, inr: 499 },
        { id: 'tokens_8000', tokens: 8000, usd: 19.99, inr: 999 },
        { id: 'tokens_18000', tokens: 18000, usd: 39.99, inr: 1999 },
    ];
    assert.deepEqual(FALLBACK_TOKEN_PACKS, expected);
    assert.deepEqual(TOKEN_PACKS, expected);
});

test('premium plans match INR and USD prices', () => {
    assert.deepEqual(PREMIUM_PLANS, [
        { id: 'premium_monthly', period: 'monthly', usd: 6.99, inr: 299, months: 1 },
        { id: 'premium_annual', period: 'annual', usd: 59.99, inr: 2699, months: 12 },
    ]);
});

test('feature token rates match specification', () => {
    assert.equal(TOKEN_RATES.IMAGE_GENERATION, 40);
    assert.equal(TOKEN_RATES.VIDEO_GENERATION_5S, 220);
    assert.equal(TOKEN_RATES.VOICE_CALL_PER_MIN, 60);
    assert.equal(TOKEN_RATES.TEXT_PER_10K_MODEL_TOKENS, 12);
    assert.equal(TOKEN_RATES.VOICE_MESSAGE_PER_SEC, 1);

    assert.equal(TokenBillingService.calculateImageCost(), 40);
    assert.equal(TokenBillingService.calculateVideoCost(), 220);

    assert.equal(TokenBillingService.calculateVoiceCallCost(60), 60);
    assert.equal(TokenBillingService.calculateVoiceCallCost(30), 30);
    assert.equal(TokenBillingService.calculateVoiceCallCost(0), 0);

    assert.equal(TokenBillingService.calculateTextCost(10000), 12);
    assert.equal(TokenBillingService.calculateTextCost(5000), 6);
    assert.equal(TokenBillingService.calculateTextCost(0), 0);

    assert.equal(TokenBillingService.calculateVoiceMessageCost(15), 15);
    assert.equal(TokenBillingService.calculateVoiceMessageCost(4.5), 4.5);
    assert.equal(TokenBillingService.calculateVoiceMessageCost(0), 0);
});

test('voice call settlement rolls partial minutes forward', () => {
    const cases = [
        // pending, session, charge, next pending
        [0, 0, 0, 0],
        [0, 45, 0, 45],
        [45, 30, 60, 15],
        [15, 130, 120, 25],
        [0, 60, 60, 0],
        [59, 1, 60, 0],
        [60, 60, 120, 0],
        [0, 61, 60, 1],
    ];
    for (const [pending, session, charge, next] of cases) {
        const result = TokenBillingService.computeVoiceCallSettlement(pending, session);
        assert.equal(result.charge, charge, `${pending}s + ${session}s should charge ${charge}`);
        assert.equal(result.pendingSeconds, next, `${pending}s + ${session}s should carry ${next}`);
        assert.equal(result.totalSeconds, pending + session);
        assert.equal(result.minutes, charge / TOKEN_RATES.VOICE_CALL_PER_MIN);
    }
});

test('estimateAudioDurationSeconds parses WAV header accurately', () => {
    // 24000 Hz, 1 channel, 16-bit => byteRate = 48000 bytes/sec
    // 2.5 seconds => dataSize = 120000 bytes
    const dataSize = 120000;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + dataSize, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(24000, 24);
    buf.writeUInt32LE(48000, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(dataSize, 40);

    assert.equal(TokenBillingService.estimateAudioDurationSeconds(buf, 'audio/wav'), 2.5);
});

test('isPremiumSubscription validates plan_type, status, and period end', () => {
    const future = new Date(Date.now() + 86400000).toISOString();
    const past = new Date(Date.now() - 86400000).toISOString();

    assert.equal(TokenBillingService.isPremiumSubscription(null), false);
    assert.equal(TokenBillingService.isPremiumSubscription({ plan_type: 'free', status: 'active' }), false);
    assert.equal(TokenBillingService.isPremiumSubscription({ plan_type: 'premium_monthly', status: 'cancelled', current_period_end: future }), false);
    assert.equal(TokenBillingService.isPremiumSubscription({ plan_type: 'premium_annual', status: 'expired', current_period_end: future }), false);
    assert.equal(TokenBillingService.isPremiumSubscription({ plan_type: 'premium_monthly', status: 'active', current_period_end: past }), false);
    assert.equal(TokenBillingService.isPremiumSubscription({ plan_type: 'premium_monthly', status: 'active', current_period_end: future }), true);
    assert.equal(TokenBillingService.isPremiumSubscription({ plan_type: 'premium_annual', status: 'active', current_period_end: future }), true);
    assert.equal(TokenBillingService.isPremiumSubscription({ plan_type: 'plus', status: 'active' }), true);
});

