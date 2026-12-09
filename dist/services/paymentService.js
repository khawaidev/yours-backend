"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PREMIUM_PLANS = exports.TOKEN_PACKS = void 0;
exports.isRazorpayConfigured = isRazorpayConfigured;
exports.createPaymentOrder = createPaymentOrder;
exports.verifyPaymentSignature = verifyPaymentSignature;
exports.confirmPayment = confirmPayment;
exports.getSubscription = getSubscription;
exports.isSubscriptionActive = isSubscriptionActive;
exports.getActiveSubscription = getActiveSubscription;
exports.cancelSubscription = cancelSubscription;
const crypto_1 = __importDefault(require("crypto"));
const razorpay_1 = __importDefault(require("razorpay"));
const config_1 = require("../config");
const walletService_1 = require("./walletService");
const pricingService_1 = require("./pricingService");
// Token packs sold on the recharge page (hard fallback; DB `token_packs` wins).
exports.TOKEN_PACKS = [
    { id: 'tokens_500', tokens: 500, usd: 1.99, inr: 99 },
    { id: 'tokens_1000', tokens: 1000, usd: 4.99, inr: 199 },
    { id: 'tokens_3500', tokens: 3500, usd: 9.99, inr: 499 },
    { id: 'tokens_8000', tokens: 8000, usd: 19.99, inr: 999 },
    { id: 'tokens_18000', tokens: 18000, usd: 39.99, inr: 1999 },
];
// Premium subscription plans (hard fallback; DB `pricing_regions` wins).
exports.PREMIUM_PLANS = [
    { id: 'premium_monthly', period: 'monthly', usd: 6.99, inr: 299, months: 1 },
    { id: 'premium_annual', period: 'annual', usd: 59.99, inr: 2699, months: 12 },
];
function getRazorpay() {
    return new razorpay_1.default({
        key_id: config_1.CONFIG.RAZORPAY.KEY_ID,
        key_secret: config_1.CONFIG.RAZORPAY.KEY_SECRET,
    });
}
function isRazorpayConfigured() {
    return Boolean(config_1.CONFIG.RAZORPAY.KEY_ID && config_1.CONFIG.RAZORPAY.KEY_SECRET);
}
/** Price in the smallest currency unit (paise / cents). */
function toSmallestUnit(amount) {
    return Math.round(amount * 100);
}
/**
 * Create a Razorpay order for a token pack or premium plan.
 *
 * @param userId          The purchasing user
 * @param itemId          'tokens_5000', 'premium_annual', etc.
 * @param countryCode     ISO-2 country (IN → INR, else USD)
 * @param receiptId       Optional client-supplied receipt string
 */
async function createPaymentOrder(userId, itemId, countryCode = 'US', receiptId) {
    if (!isRazorpayConfigured()) {
        throw new Error('Razorpay is not configured');
    }
    const country = (countryCode || 'US').toUpperCase();
    const currency = country === 'IN' ? 'INR' : 'USD';
    const packs = await pricingService_1.PricingService.getTokenPacks();
    const pack = packs.find((p) => p.id === itemId) || exports.TOKEN_PACKS.find((p) => p.id === itemId);
    const plan = exports.PREMIUM_PLANS.find((p) => p.id === itemId);
    let amount;
    let itemType;
    let description;
    if (pack) {
        amount = currency === 'INR' ? pack.inr : pack.usd;
        itemType = 'tokens';
        description = `${pack.tokens} Love Tokens`;
    }
    else if (plan) {
        // Resolve the premium price from the DB regional pricing (cached), so the
        // charged amount always matches the current published price.
        let premiumAmount;
        try {
            const region = await pricingService_1.PricingService.getPricingForCountry(country);
            premiumAmount =
                plan.period === 'annual'
                    ? region.premium_annual_price
                    : region.premium_price;
        }
        catch {
            premiumAmount = undefined;
        }
        amount =
            premiumAmount ??
                (currency === 'INR' ? plan.inr : plan.usd);
        itemType = 'premium';
        description =
            plan.period === 'annual' ? 'Premium (Annual)' : 'Premium (Monthly)';
    }
    else {
        throw new Error('Unknown item');
    }
    // Premium plans cannot be purchased again while an active plan is still
    // running. The user must wait for it to expire or cancel it first.
    if (plan) {
        const active = await getActiveSubscription(userId);
        if (active) {
            const end = active.current_period_end
                ? new Date(active.current_period_end).toLocaleDateString()
                : 'the end of the current period';
            throw new Error(`You already have an active Premium plan. It is valid until ${end}.`);
        }
    }
    const order = await getRazorpay().orders.create({
        amount: toSmallestUnit(amount),
        currency,
        receipt: receiptId || `rcpt_${Date.now()}`,
        notes: {
            userId,
            itemId,
            itemType,
            country,
        },
    });
    return {
        orderId: order.id,
        amount,
        amountInSmallestUnit: toSmallestUnit(amount),
        currency,
        itemType,
        itemId,
        description,
        keyId: config_1.CONFIG.RAZORPAY.KEY_ID,
    };
}
/**
 * Verify a Razorpay payment signature.
 * Standard implementation: HMAC-SHA256(order_id|payment_id, key_secret) base64.
 */
function verifyPaymentSignature(orderId, paymentId, signature) {
    if (!orderId || !paymentId || !signature)
        return false;
    const body = `${orderId}|${paymentId}`;
    const expected = crypto_1.default
        .createHmac('sha256', config_1.CONFIG.RAZORPAY.KEY_SECRET)
        .update(body)
        .digest('hex');
    const received = Buffer.from(signature, 'base64').toString('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(received);
    if (a.length !== b.length)
        return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++)
        diff |= a[i] ^ b[i];
    return diff === 0;
}
/**
 * Confirm a paid order and apply the purchase:
 * - Token pack  → credits the user's wallet
 * - Premium plan → upserts an active subscription
 */
async function confirmPayment(userId, orderId, paymentId, signature, itemId) {
    if (!verifyPaymentSignature(orderId, paymentId, signature)) {
        throw new Error('Invalid payment signature');
    }
    // Idempotency: skip if this payment was already applied.
    const { data: existing } = await config_1.supabaseAdmin
        .from('wallet_transactions')
        .select('id')
        .eq('reference_type', 'razorpay_payment')
        .eq('reference_id', paymentId)
        .maybeSingle();
    if (existing) {
        return { success: true, alreadyApplied: true };
    }
    const packs = await pricingService_1.PricingService.getTokenPacks();
    const pack = packs.find((p) => p.id === itemId) || exports.TOKEN_PACKS.find((p) => p.id === itemId);
    const plan = exports.PREMIUM_PLANS.find((p) => p.id === itemId);
    if (pack) {
        const result = await walletService_1.WalletService.processTransaction(userId, 'purchase', pack.tokens, `${pack.tokens} Love Tokens`, paymentId);
        // Tag the ledger entry as a razorpay purchase.
        await config_1.supabaseAdmin
            .from('wallet_transactions')
            .update({ reference_type: 'razorpay_payment' })
            .eq('id', result.transaction.id);
        return { success: true, wallet: result.wallet };
    }
    if (plan) {
        // Re-check at confirmation time too: two checkouts could have been
        // opened before the first one finished, or an order could be replayed.
        const active = await getActiveSubscription(userId);
        if (active) {
            throw new Error('You already have an active Premium plan.');
        }
        const now = new Date();
        // Monthly Premium runs for exactly 30 days from the moment of purchase.
        // Annual Premium runs for exactly 365 days.
        const durationDays = plan.period === 'annual' ? 365 : 30;
        const periodEnd = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);
        const { data: sub, error: subError } = await config_1.supabaseAdmin
            .from('subscriptions')
            .upsert({
            user_id: userId,
            plan_type: plan.id,
            status: 'active',
            current_period_start: now.toISOString(),
            current_period_end: periodEnd.toISOString(),
            cancel_at_period_end: false,
            updated_at: now.toISOString(),
        }, { onConflict: 'user_id' })
            .select()
            .single();
        if (subError)
            throw new Error(`Subscription update failed: ${subError.message}`);
        // Record a ledger entry for the premium purchase.
        const result = await walletService_1.WalletService.processTransaction(userId, 'purchase', 0, `Premium (${plan.period})`, paymentId);
        await config_1.supabaseAdmin
            .from('wallet_transactions')
            .update({ reference_type: 'razorpay_payment' })
            .eq('id', result.transaction.id);
        return { success: true, subscription: sub };
    }
    throw new Error('Unknown item');
}
/**
 * Fetch the current subscription for a user (if any).
 */
async function getSubscription(userId) {
    const { data } = await config_1.supabaseAdmin
        .from('subscriptions')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
    return data || null;
}
/**
 * True when a subscription row represents a currently active paid plan.
 * A cancelled/expired plan, or one past its period end, is not active.
 */
function isSubscriptionActive(sub) {
    if (!sub || sub.status !== 'active' || sub.cancel_at_period_end)
        return false;
    const planType = String(sub.plan_type || '').toLowerCase();
    const isPaidPlan = planType === 'plus' || planType === 'premium' || planType.startsWith('premium_');
    if (!isPaidPlan)
        return false;
    return !sub.current_period_end || new Date(sub.current_period_end).getTime() > Date.now();
}
/** Fetch the user's subscription only when it is currently active. */
async function getActiveSubscription(userId) {
    const sub = await getSubscription(userId);
    return isSubscriptionActive(sub) ? sub : null;
}
/**
 * Cancel the user's Premium plan immediately. Afterwards the account is
 * treated as free and can subscribe to a new plan right away.
 */
async function cancelSubscription(userId) {
    const active = await getActiveSubscription(userId);
    if (!active) {
        throw new Error('No active Premium plan to cancel');
    }
    const now = new Date().toISOString();
    const { data, error } = await config_1.supabaseAdmin
        .from('subscriptions')
        .update({
        status: 'cancelled',
        cancel_at_period_end: true,
        updated_at: now,
    })
        .eq('id', active.id)
        .select()
        .single();
    if (error) {
        throw new Error(`Subscription cancellation failed: ${error.message}`);
    }
    return data;
}
