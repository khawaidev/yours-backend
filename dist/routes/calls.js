"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const config_1 = require("../config");
const auth_1 = require("../middleware/auth");
const telegramService_1 = require("../services/telegramService");
const tokenBillingService_1 = require("../services/tokenBillingService");
const router = (0, express_1.Router)();
function formatDuration(totalSeconds) {
    totalSeconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    if (h > 0)
        return `${h}h ${m}m`;
    if (m > 0)
        return `${m}m ${s}s`;
    return `${s}s`;
}
const RATING_SCALE = { excellent: 5, okay: 3, could_be_better: 1 };
const RATING_LABEL = { excellent: 'Excellent', okay: 'Okay', could_be_better: 'Could be better' };
const ISSUE_ICONS = {
    voice: '🎙️',
    speed: '⚡',
    smarter: '🧠',
    understanding: '👂',
};
function issueIcon(key) {
    return ISSUE_ICONS[key] || '•';
}
/**
 * POST /api/v1/calls
 * Begin a voice call: create the call record, return its id.
 */
router.post('/', auth_1.requireAuth, async (req, res) => {
    try {
        const { userId, characterId, conversationId } = req.body || {};
        if (!userId || !characterId) {
            return res.status(400).json({ success: false, error: 'userId and characterId required' });
        }
        if (!(0, auth_1.requireOwnership)(req, res, userId))
            return;
        const isPremium = await tokenBillingService_1.TokenBillingService.isPremiumUser(userId);
        if (!isPremium) {
            return res.status(403).json({
                success: false,
                code: 'PREMIUM_REQUIRED',
                error: 'Premium subscription required for voice calls.',
            });
        }
        const balanceCheck = await tokenBillingService_1.TokenBillingService.checkBalance(userId, 1);
        if (!balanceCheck.ok) {
            return res.status(402).json({
                success: false,
                code: 'INSUFFICIENT_TOKENS',
                balance: balanceCheck.balance,
                required: 1,
                error: 'Insufficient Love Tokens for voice call (60 tokens/min).',
            });
        }
        const { data: call, error } = await config_1.supabaseAdmin
            .from('calls')
            .insert({
            user_id: userId,
            character_id: characterId,
            conversation_id: conversationId || null,
            model: process.env.GEMINI_LIVE_MODEL || 'gemini-3.1-flash-live-preview',
        })
            .select()
            .single();
        if (error)
            throw new Error(error.message);
        return res.status(201).json({ success: true, callId: call.id, call });
    }
    catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});
/**
 * POST /api/v1/calls/:id/start
 * Record when the live voice session actually became ready. Billing measures
 * the call from this server-side timestamp, not from the initial POST /calls.
 */
router.post('/:id/start', auth_1.requireAuth, async (req, res) => {
    try {
        const callId = req.params.id;
        const { userId, startedAt } = req.body || {};
        if (!userId || !(0, auth_1.requireOwnership)(req, res, userId))
            return;
        const connectedAt = new Date().toISOString();
        const { data: updated, error } = await config_1.supabaseAdmin
            .from('calls')
            .update({ connected_at: connectedAt })
            .eq('id', callId)
            .eq('user_id', userId)
            .is('ended_at', null)
            .is('connected_at', null)
            .select();
        if (error)
            throw new Error(error.message);
        if (updated && updated.length > 0) {
            return res.json({ success: true, connectedAt: updated[0].connected_at });
        }
        const { data: existing } = await config_1.supabaseAdmin
            .from('calls')
            .select('id, connected_at, ended_at')
            .eq('id', callId)
            .eq('user_id', userId)
            .maybeSingle();
        if (!existing) {
            return res.status(404).json({ success: false, error: 'Call not found' });
        }
        // Idempotent: already started or already ended — never move the start.
        return res.json({
            success: true,
            alreadyStarted: true,
            connectedAt: existing.connected_at,
            endedAt: existing.ended_at,
            clientStartedAt: startedAt || null,
        });
    }
    catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});
/**
 * POST /api/v1/calls/:id/end
 * Finish a call: record metrics, settle Love Tokens using the actual live
 * duration, and carry any unbilled seconds into the next call.
 */
router.post('/:id/end', auth_1.requireAuth, async (req, res) => {
    try {
        const callId = req.params.id;
        const { userId, metrics } = req.body || {};
        if (!userId || !(0, auth_1.requireOwnership)(req, res, userId))
            return;
        const metricsObj = metrics || {};
        const turns = Math.max(0, Math.floor(Number(metricsObj.turns) || 0));
        const interruptions = Math.max(0, Math.floor(Number(metricsObj.interruptions) || 0));
        const avgLatency = Math.max(0, Math.floor(Number(metricsObj.avgResponseLatencyMs) || 0));
        const sttFailures = Math.max(0, Math.floor(Number(metricsObj.userSttFailures) || 0));
        const aiFailures = Math.max(0, Math.floor(Number(metricsObj.aiResponseFailures) || 0));
        const { data: existing } = await config_1.supabaseAdmin
            .from('calls')
            .select('*')
            .eq('id', callId)
            .eq('user_id', userId)
            .maybeSingle();
        if (!existing) {
            return res.status(404).json({ success: false, error: 'Call not found' });
        }
        // Real duration: prefer the server-stamped live start, fall back to the
        // client metric when the start event never arrived.
        let durationSeconds;
        if (existing.connected_at) {
            durationSeconds = Math.max(0, Math.round((Date.now() - new Date(existing.connected_at).getTime()) / 1000));
        }
        else {
            durationSeconds = Math.max(0, Math.round(Number(metricsObj.durationSeconds) || 0));
        }
        // Claim the call atomically so a duplicate end (finishCall + pagehide)
        // can never settle the same session twice.
        const { data: claimed, error: claimErr } = await config_1.supabaseAdmin
            .from('calls')
            .update({
            ended_at: new Date().toISOString(),
            duration_seconds: durationSeconds,
            turns,
            interruptions,
            avg_response_latency_ms: avgLatency,
            user_stt_failures: sttFailures,
            ai_response_failures: aiFailures,
        })
            .eq('id', callId)
            .eq('user_id', userId)
            .is('ended_at', null)
            .select();
        if (claimErr)
            throw new Error(claimErr.message);
        if (!claimed || claimed.length === 0) {
            // Already ended (e.g. finishCall + pagehide race). Re-read so the
            // response reflects the winning request's duration.
            const { data: settled } = await config_1.supabaseAdmin
                .from('calls')
                .select('duration_seconds')
                .eq('id', callId)
                .eq('user_id', userId)
                .maybeSingle();
            const settledSeconds = Number(settled && settled.duration_seconds) || 0;
            return res.json({
                success: true,
                alreadyEnded: true,
                durationSeconds: settledSeconds,
                durationText: formatDuration(settledSeconds),
                message: null,
                tokensCharged: 0,
                wallet: undefined,
            });
        }
        let billing = { charged: 0, wallet: null, pendingSeconds: 0, totalSeconds: durationSeconds };
        if (durationSeconds > 0) {
            billing = await tokenBillingService_1.TokenBillingService.settleVoiceCall(userId, durationSeconds, callId);
        }
        // Audit fields on the call record (best-effort).
        try {
            await config_1.supabaseAdmin
                .from('calls')
                .update({
                billed_seconds: billing.totalSeconds || 0,
                charged_tokens: billing.charged || 0,
            })
                .eq('id', callId);
        }
        catch (e) { /* audit update is best-effort */ }
        return res.json({
            success: true,
            durationSeconds,
            durationText: formatDuration(durationSeconds),
            message: null,
            tokensCharged: billing.charged || 0,
            pendingSeconds: billing.pendingSeconds || 0,
            wallet: billing.wallet ? { credits: billing.wallet.credits } : undefined,
        });
    }
    catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});
/**
 * POST /api/v1/calls/:id/feedback
 * Save the post-call rating / issues / comment and notify the Telegram bot.
 */
router.post('/:id/feedback', auth_1.requireAuth, async (req, res) => {
    try {
        const callId = req.params.id;
        const { userId, rating, issues, comment } = req.body || {};
        if (!userId || !(0, auth_1.requireOwnership)(req, res, userId))
            return;
        const ratingKey = String(rating || '').toLowerCase().replace(/\s+/g, '_');
        const ratingVal = RATING_SCALE[ratingKey] != null ? RATING_SCALE[ratingKey] : null;
        const { data: existing } = await config_1.supabaseAdmin
            .from('calls')
            .select('*')
            .eq('id', callId)
            .eq('user_id', userId)
            .maybeSingle();
        if (!existing) {
            return res.status(404).json({ success: false, error: 'Call not found' });
        }
        const issueList = Array.isArray(issues) ? issues.filter(Boolean).slice(0, 20) : [];
        const { data: fb, error: fbErr } = await config_1.supabaseAdmin
            .from('call_feedback')
            .insert({
            call_id: callId,
            user_id: userId,
            character_id: existing.character_id,
            rating: ratingVal,
            rating_label: RATING_LABEL[ratingKey] || null,
            issues: issueList,
            comment: (comment || '').trim() || null,
            duration_seconds: existing.duration_seconds || 0,
            turns: existing.turns || 0,
            interruptions: existing.interruptions || 0,
            avg_response_latency_ms: existing.avg_response_latency_ms || 0,
            user_stt_failures: existing.user_stt_failures || 0,
            ai_response_failures: existing.ai_response_failures || 0,
        })
            .select()
            .single();
        if (fbErr)
            throw new Error(fbErr.message);
        // Notify the developer's Telegram bot.
        const durationText = formatDuration(existing.duration_seconds || 0);
        const ratingDisplay = ratingVal != null ? `${ratingVal}/5` : 'n/a';
        const issuesText = issueList.length
            ? issueList.map((i) => `  ${issueIcon(i)} ${String(i).replace(/_/g, ' ')}`).join('\n')
            : '  None reported';
        const commentText = (comment || '').trim() ? `"${String(comment).trim().slice(0, 500)}"` : '—';
        const avgLatencyS = ((existing.avg_response_latency_ms || 0) / 1000).toFixed(1);
        const telegramText = [
            '📞 Call Feedback',
            '',
            `⭐ Rating: ${ratingDisplay}`,
            '',
            'Issues:',
            issuesText,
            '',
            '📊 Call metrics:',
            `Duration: ${durationText}`,
            `Turns: ${existing.turns || 0}`,
            `Interruptions: ${existing.interruptions || 0}`,
            `Avg response latency: ${avgLatencyS}s`,
            `User speech recognition failures: ${existing.user_stt_failures || 0}`,
            `AI response failures: ${existing.ai_response_failures || 0}`,
            '',
            '💬 User comment:',
            commentText,
            '',
            `Call ID: ${String(callId).slice(0, 8)}...`,
        ].join('\n');
        telegramService_1.TelegramService.sendMessage(telegramText).catch(() => { });
        return res.status(201).json({ success: true, feedback: fb });
    }
    catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});
module.exports = router;
