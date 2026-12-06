-- Update token_packs and pricing_regions to match current top-up & premium plans.

-- 1. Deactivate legacy token packs and upsert new ones
UPDATE public.token_packs SET is_active = false WHERE id IN ('tokens_250', 'tokens_750', 'tokens_2000', 'tokens_5000', 'tokens_12000');

INSERT INTO public.token_packs (id, tokens, usd, inr, is_active, display_order)
VALUES
    ('tokens_500',   500,   1.99,  99,   true, 1),
    ('tokens_1000',  1000,  4.99,  199,  true, 2),
    ('tokens_3500',  3500,  9.99,  499,  true, 3),
    ('tokens_8000',  8000,  19.99, 999,  true, 4),
    ('tokens_18000', 18000, 39.99, 1999, true, 5)
ON CONFLICT (id) DO UPDATE SET
    tokens = EXCLUDED.tokens,
    usd = EXCLUDED.usd,
    inr = EXCLUDED.inr,
    is_active = EXCLUDED.is_active,
    display_order = EXCLUDED.display_order;

-- 2. Update US and IN premium pricing
UPDATE public.pricing_regions
SET
    plus_price = 6.99,
    premium_price = 6.99,
    premium_annual_price = 59.99,
    premium_annual_monthly_price = 5.00,
    premium_save_percent = 28,
    premium_free_months = 3
WHERE region = 'US';

UPDATE public.pricing_regions
SET
    plus_price = 299.00,
    premium_price = 299.00,
    premium_annual_price = 2699.00,
    premium_annual_monthly_price = 224.92,
    premium_save_percent = 28,
    premium_free_months = 3
WHERE region = 'IN';
