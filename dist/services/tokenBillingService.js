"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TokenBillingService = exports.TOKEN_RATES = void 0;
const walletService_1 = require("./walletService");
const config_1 = require("../config");

const TOKEN_RATES = {
    IMAGE_GENERATION: 40,
    VIDEO_GENERATION_5S: 220,
    VOICE_CALL_PER_MIN: 60,
    TEXT_PER_10K_MODEL_TOKENS: 12,
    VOICE_MESSAGE_PER_SEC: 1,
};
exports.TOKEN_RATES = TOKEN_RATES;

// Voice-call billing carries unbilled seconds across calls so short sessions
// are never charged a full minute. State is kept per user (in memory + DB) and
// only ever holds the previous leftover and the latest session length.
const VOICE_BILLING_CACHE_MAX = 10000;
const voiceBillingCache = new Map();
const voiceBillingLocks = new Map();

function round2(n) {
    return Math.round(Number(n || 0) * 100) / 100;
}

// MPEG-1 / MPEG-2 Layer III bitrate & sample-rate tables for MP3 duration parsing.
const MP3_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MP3_BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MP3_SAMPLE_RATES = {
    3: [44100, 48000, 32000], // MPEG1
    2: [22050, 24000, 16000], // MPEG2
    0: [11025, 12000, 8000],  // MPEG2.5
};

function estimateMp3DurationSeconds(buffer) {
    let offset = 0;
    // Skip ID3v2 tag if present
    if (buffer.length >= 10 && buffer.toString('ascii', 0, 3) === 'ID3') {
        const size = ((buffer[6] & 0x7f) << 21) |
            ((buffer[7] & 0x7f) << 14) |
            ((buffer[8] & 0x7f) << 7) |
            (buffer[9] & 0x7f);
        offset = 10 + size;
    }
    let totalSeconds = 0;
    let frames = 0;
    while (offset + 4 <= buffer.length) {
        if (buffer[offset] !== 0xff || (buffer[offset + 1] & 0xe0) !== 0xe0) {
            offset++;
            continue;
        }
        const versionBits = (buffer[offset + 1] >> 3) & 0x03;
        const layerBits = (buffer[offset + 1] >> 1) & 0x03;
        const bitrateIdx = (buffer[offset + 2] >> 4) & 0x0f;
        const sampleRateIdx = (buffer[offset + 2] >> 2) & 0x03;
        const padding = (buffer[offset + 2] >> 1) & 0x01;
        if (versionBits === 1 || layerBits !== 1 || bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) {
            offset++;
            continue;
        }
        const sampleRates = MP3_SAMPLE_RATES[versionBits];
        const sampleRate = sampleRates ? sampleRates[sampleRateIdx] : 0;
        const bitrateKbps = versionBits === 3 ? MP3_BITRATES_V1_L3[bitrateIdx] : MP3_BITRATES_V2_L3[bitrateIdx];
        if (!sampleRate || !bitrateKbps) {
            offset++;
            continue;
        }
        const samplesPerFrame = versionBits === 3 ? 1152 : 576;
        const frameSize = Math.floor((samplesPerFrame / 8 * (bitrateKbps * 1000)) / sampleRate) + padding;
        if (frameSize < 4) {
            offset++;
            continue;
        }
        totalSeconds += samplesPerFrame / sampleRate;
        frames++;
        offset += frameSize;
    }
    if (frames > 0 && totalSeconds > 0) {
        return round2(totalSeconds);
    }
    // Fallback: assume 128 kbps
    return round2(buffer.length / 16000);
}

class TokenBillingService {
    static calculateImageCost() {
        return TOKEN_RATES.IMAGE_GENERATION;
    }

    static calculateVideoCost() {
        return TOKEN_RATES.VIDEO_GENERATION_5S;
    }

    static calculateTextCost(totalModelTokens) {
        const n = Number(totalModelTokens) || 0;
        if (n <= 0) return 0;
        return Math.max(0.01, round2((n / 10000) * TOKEN_RATES.TEXT_PER_10K_MODEL_TOKENS));
    }

    static calculateVoiceMessageCost(durationSeconds) {
        const s = Number(durationSeconds) || 0;
        if (s <= 0) return 0;
        return Math.max(0.01, round2(s * TOKEN_RATES.VOICE_MESSAGE_PER_SEC));
    }

    static calculateVoiceCallCost(durationSeconds) {
        const s = Number(durationSeconds) || 0;
        if (s <= 0) return 0;
        return Math.max(0.01, round2((s / 60) * TOKEN_RATES.VOICE_CALL_PER_MIN));
    }

    /**
     * Pure rollover math for a completed call session.
     * `pendingSeconds` is the unbilled remainder carried from previous calls.
     * A full 60s block costs VOICE_CALL_PER_MIN tokens; the leftover seconds
     * stay pending for the next session.
     */
    static computeVoiceCallSettlement(pendingSeconds, sessionSeconds) {
        const pending = Math.max(0, Math.round(Number(pendingSeconds) || 0));
        const session = Math.max(0, Math.round(Number(sessionSeconds) || 0));
        const total = pending + session;
        const minutes = Math.floor(total / 60);
        return {
            pendingSeconds: total - minutes * 60,
            sessionSeconds: session,
            totalSeconds: total,
            minutes,
            charge: round2(minutes * TOKEN_RATES.VOICE_CALL_PER_MIN),
        };
    }

    static _cacheVoiceBillingState(userId, state) {
        if (voiceBillingCache.size >= VOICE_BILLING_CACHE_MAX && !voiceBillingCache.has(userId)) {
            const oldest = voiceBillingCache.keys().next().value;
            if (oldest !== undefined) voiceBillingCache.delete(oldest);
        }
        voiceBillingCache.set(userId, state);
    }

    static async _loadVoiceBillingState(userId) {
        const cached = voiceBillingCache.get(userId);
        if (cached) return cached;
        let state = { pendingSeconds: 0, lastSessionSeconds: 0 };
        try {
            const { data, error } = await config_1.supabaseAdmin
                .from('voice_call_billing')
                .select('pending_seconds, last_session_seconds')
                .eq('user_id', userId)
                .maybeSingle();
            if (error) throw error;
            if (data) {
                state = {
                    pendingSeconds: Math.max(0, Math.round(Number(data.pending_seconds) || 0)),
                    lastSessionSeconds: Math.max(0, Math.round(Number(data.last_session_seconds) || 0)),
                };
            }
        }
        catch (err) {
            console.warn('voice_call_billing load failed (using in-memory state):', err.message);
        }
        this._cacheVoiceBillingState(userId, state);
        return state;
    }

    static async _saveVoiceBillingState(userId, state) {
        this._cacheVoiceBillingState(userId, state);
        try {
            const { error } = await config_1.supabaseAdmin
                .from('voice_call_billing')
                .upsert({
                user_id: userId,
                pending_seconds: state.pendingSeconds,
                last_session_seconds: state.lastSessionSeconds,
                updated_at: new Date().toISOString(),
            }, { onConflict: 'user_id' });
            if (error) throw error;
        }
        catch (err) {
            console.warn('voice_call_billing save failed (state kept in memory):', err.message);
        }
    }

    /** Serialize settlements for one user so concurrent ends can't double-charge. */
    static _withVoiceBillingLock(userId, fn) {
        const previous = voiceBillingLocks.get(userId) || Promise.resolve();
        const run = previous.then(fn, fn);
        const tail = run.then(() => { }, () => { });
        voiceBillingLocks.set(userId, tail);
        tail.then(() => {
            if (voiceBillingLocks.get(userId) === tail) voiceBillingLocks.delete(userId);
        });
        return run;
    }

    /**
     * Settle one completed call session against the user's carryover.
     * Charges only when accumulated seconds cross a full 60s block and stores
     * the remaining seconds for the next call.
     */
    static async settleVoiceCall(userId, sessionSeconds, referenceId) {
        const session = Math.max(0, Math.round(Number(sessionSeconds) || 0));
        return this._withVoiceBillingLock(userId, async () => {
            const state = await this._loadVoiceBillingState(userId);
            const settlement = this.computeVoiceCallSettlement(state.pendingSeconds, session);
            let billing = { charged: 0, wallet: null, transaction: null };
            if (settlement.charge > 0) {
                billing = await this.chargeAfterSuccess(userId, 'voice_call', settlement.charge, `Voice call (${settlement.minutes} min, ${session}s session)`, referenceId);
            }
            await this._saveVoiceBillingState(userId, {
                pendingSeconds: settlement.pendingSeconds,
                lastSessionSeconds: session,
            });
            return {
                charged: billing.charged,
                wallet: billing.wallet || null,
                transaction: billing.transaction || null,
                pendingSeconds: settlement.pendingSeconds,
                minutes: settlement.minutes,
                totalSeconds: settlement.totalSeconds,
                sessionSeconds: session,
            };
        });
    }

    static estimateAudioDurationSeconds(buffer, mimeType = '') {
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) return 0;
        const mime = String(mimeType || '').toLowerCase();
        if (mime.includes('wav') && buffer.length >= 44 && buffer.toString('ascii', 0, 4) === 'RIFF') {
            const byteRate = buffer.readUInt32LE(28);
            const dataSize = buffer.readUInt32LE(40) || (buffer.length - 44);
            if (byteRate > 0) {
                return round2(dataSize / byteRate);
            }
        }
        if (mime.includes('mpeg') || mime.includes('mp3')) {
            return estimateMp3DurationSeconds(buffer);
        }
        return round2(buffer.length / 16000);
    }

    static isPremiumSubscription(sub) {
        if (!sub || !sub.plan_type) return false;
        const plan = String(sub.plan_type).toLowerCase();
        const isPaid = plan === 'plus' || plan === 'premium' || plan.startsWith('premium_');
        if (!isPaid) return false;
        if (sub.status === 'cancelled' || sub.status === 'expired') return false;
        if (sub.current_period_end && new Date(sub.current_period_end).getTime() <= Date.now()) {
            return false;
        }
        return true;
    }

    static async isPremiumUser(userId) {
        const { data: sub } = await config_1.supabaseAdmin
            .from('subscriptions')
            .select('plan_type, status, current_period_end')
            .eq('user_id', userId)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
        return this.isPremiumSubscription(sub);
    }

    /**
     * Check whether the user has at least `minRequired` tokens before starting
     * a generation. Returns { ok, balance, required }.
     */
    static async checkBalance(userId, minRequired = 1) {
        const wallet = await walletService_1.WalletService.getBalance(userId);
        const balance = Number(wallet.credits || 0);
        const required = Number(minRequired) || 0;
        const ok = required > 0 ? balance >= required : balance > 0;
        return { ok, balance: round2(balance), required };
    }

    /**
     * Deduct tokens ONLY after a generation/call has succeeded.
     * Caps deduction at the user's current balance so a completed generation
     * never errors out during post-billing.
     */
    static async chargeAfterSuccess(userId, type, cost, description, referenceId) {
        const requested = round2(cost);
        const wallet = await walletService_1.WalletService.getBalance(userId);
        const balance = Number(wallet.credits || 0);
        if (requested <= 0 || balance <= 0) {
            return { charged: 0, wallet };
        }
        const actualCharge = round2(Math.min(balance, requested));
        if (actualCharge <= 0) {
            return { charged: 0, wallet };
        }
        const result = await walletService_1.WalletService.processTransaction(
            userId,
            type,
            -actualCharge,
            description,
            referenceId
        );
        return { charged: actualCharge, wallet: result.wallet, transaction: result.transaction };
    }
}
exports.TokenBillingService = TokenBillingService;
