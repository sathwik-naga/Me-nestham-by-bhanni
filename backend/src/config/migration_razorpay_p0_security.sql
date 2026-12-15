-- =============================================================================
-- Migration: Razorpay P0 Security, Payment Ledger, Lifecycle & Webhook Deduplication
-- File: backend/src/config/migration_razorpay_p0_security.sql
-- Target: Staging / Production Preparation (Documentation only in Stage 2C - NOT executed remotely)
-- Resolves: BLK-15, Payment Replay, Phantom Stock Inflation, Webhook Deduplication,
--           Payment Attempt Lifecycle, and Financial Discrepancy Auditing.
-- =============================================================================

-- 1. Authoritative Captured-Payment Ledger (BLK-15 Resolution)
CREATE TABLE IF NOT EXISTS public.order_payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
    gateway TEXT NOT NULL DEFAULT 'razorpay',
    gateway_order_id TEXT NOT NULL,
    gateway_payment_id TEXT NOT NULL UNIQUE,
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    currency VARCHAR(10) NOT NULL DEFAULT 'INR',
    status TEXT NOT NULL CHECK (status IN ('captured', 'refunded', 'partially_refunded')),
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    verification_source TEXT NOT NULL CHECK (verification_source IN ('verify_endpoint', 'webhook')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_payments_order_id ON public.order_payments(order_id);
CREATE INDEX IF NOT EXISTS idx_order_payments_gateway_payment_id ON public.order_payments(gateway_payment_id);
CREATE INDEX IF NOT EXISTS idx_order_payments_gateway_order_id ON public.order_payments(gateway_order_id);

-- 2. Persisted Payment-Attempt Lifecycle Ledger (Fixes Concurrent Gateway Order Clobbering)
CREATE TABLE IF NOT EXISTS public.order_payment_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
    gateway TEXT NOT NULL DEFAULT 'razorpay',
    gateway_order_id TEXT UNIQUE,
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    currency VARCHAR(10) NOT NULL DEFAULT 'INR',
    status TEXT NOT NULL CHECK (status IN ('initiated', 'active', 'completed', 'failed', 'abandoned')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_attempts_order_id ON public.order_payment_attempts(order_id);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_gateway_order_id ON public.order_payment_attempts(gateway_order_id);

-- 3. Durable Webhook Events Ledger with Leases (Fixes Premature Deduplication & Replay)
CREATE TABLE IF NOT EXISTS public.webhook_events (
    event_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    gateway TEXT NOT NULL DEFAULT 'razorpay',
    status TEXT NOT NULL CHECK (status IN ('processing', 'completed', 'failed')),
    lease_token UUID,
    lease_expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '2 minutes'),
    payload JSONB,
    retry_count INT NOT NULL DEFAULT 0,
    max_retries INT NOT NULL DEFAULT 5,
    processed_at TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_events_status ON public.webhook_events(status);
CREATE INDEX IF NOT EXISTS idx_webhook_events_lease ON public.webhook_events(lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_webhook_events_stale_recovery ON public.webhook_events(status, lease_expires_at) WHERE status IN ('processing', 'failed');

-- 4. Payment Discrepancies Audit Ledger
CREATE TABLE IF NOT EXISTS public.payment_discrepancies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
    gateway_order_id TEXT,
    gateway_payment_id TEXT,
    discrepancy_type TEXT NOT NULL,
    details JSONB NOT NULL,
    resolved BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_discrepancies_order_id ON public.payment_discrepancies(order_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_discrepancies_unique_replay ON public.payment_discrepancies(order_id, gateway_payment_id, discrepancy_type) WHERE discrepancy_type = 'payment_replay_attempt';

-- 5. Row Level Security Hardening & Access Policies
ALTER TABLE public.order_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_discrepancies ENABLE ROW LEVEL SECURITY;

-- Revoke all public access from untrusted client roles
REVOKE ALL ON public.order_payments FROM anon, authenticated;
REVOKE ALL ON public.order_payment_attempts FROM anon, authenticated;
REVOKE ALL ON public.webhook_events FROM anon, authenticated;
REVOKE ALL ON public.payment_discrepancies FROM anon, authenticated;

-- Grant exclusive management to backend service role
GRANT ALL ON public.order_payments TO service_role;
GRANT ALL ON public.order_payment_attempts TO service_role;
GRANT ALL ON public.webhook_events TO service_role;
GRANT ALL ON public.payment_discrepancies TO service_role;

DROP POLICY IF EXISTS service_role_order_payments ON public.order_payments;
CREATE POLICY service_role_order_payments ON public.order_payments FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS service_role_order_payment_attempts ON public.order_payment_attempts;
CREATE POLICY service_role_order_payment_attempts ON public.order_payment_attempts FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS service_role_webhook_events ON public.webhook_events;
CREATE POLICY service_role_webhook_events ON public.webhook_events FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS service_role_payment_discrepancies ON public.payment_discrepancies;
CREATE POLICY service_role_payment_discrepancies ON public.payment_discrepancies FOR ALL TO service_role USING (true) WITH CHECK (true);


-- 6. Atomic Payment Confirmation Guard with Replay Rejection
-- Invariant 1: A gateway payment ID can belong to exactly one order.
-- Invariant 2: If payment was previously captured for another order, reject immediately.
-- Invariant 3: If order was already marked paid, flag second capture as discrepancy (no silent loss).
CREATE OR REPLACE FUNCTION public.confirm_order_payment_atomic(
    p_order_id UUID,
    p_gateway_order_id TEXT,
    p_gateway_payment_id TEXT,
    p_amount_paise BIGINT,
    p_currency VARCHAR,
    p_signature TEXT,
    p_payment_method TEXT,
    p_verification_source TEXT
)
RETURNS JSONB AS $$
DECLARE
    order_row public.orders%ROWTYPE;
    existing_payment_row public.order_payments%ROWTYPE;
BEGIN
    -- 1. Acquire exclusive row lock on the target order
    SELECT * INTO order_row
    FROM public.orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order % not found', p_order_id;
    END IF;

    -- 2. Reject if order was cancelled
    IF order_row.status = 'cancelled'::order_status_enum OR order_row.payment_status = 'cancelled'::payment_status_enum THEN
        RAISE EXCEPTION 'Order % is cancelled; cannot confirm payment', p_order_id;
    END IF;

    -- 3. Strict Payment Replay Guard: Inspect if gateway_payment_id was already recorded
    SELECT * INTO existing_payment_row
    FROM public.order_payments
    WHERE gateway_payment_id = p_gateway_payment_id;

    IF FOUND THEN
        -- If attached to another order, REJECT AND RECORD DURABLE DISCREPANCY!
        IF existing_payment_row.order_id <> p_order_id THEN
            -- Durable discrepancy record with ON CONFLICT DO NOTHING to prevent uncontrolled duplicates
            INSERT INTO public.payment_discrepancies (
                order_id, gateway_order_id, gateway_payment_id, discrepancy_type, details
            ) VALUES (
                p_order_id, p_gateway_order_id, p_gateway_payment_id,
                'payment_replay_attempt',
                jsonb_build_object(
                    'attempted_order_id', p_order_id,
                    'original_order_id', existing_payment_row.order_id,
                    'amount_paise', p_amount_paise
                )
            )
            ON CONFLICT (order_id, gateway_payment_id, discrepancy_type)
            WHERE discrepancy_type = 'payment_replay_attempt'
            DO NOTHING;

            -- CRITICAL (DEF-03 FIX): Return structured failure WITHOUT raising exception.
            -- This allows the discrepancy record to commit durably to disk while rejecting the payment!
            RETURN jsonb_build_object(
                'success', FALSE,
                'error_code', 'PAYMENT_REPLAY_DETECTED',
                'error', 'Payment already associated with another order',
                'order_id', p_order_id,
                'already_paid', FALSE,
                'duplicate_capture_flagged', FALSE
            );
        END IF;

        -- If attached to this exact order, handle as idempotent duplicate confirmation
        RETURN jsonb_build_object(
            'success', TRUE,
            'already_paid', TRUE,
            'duplicate_capture_flagged', FALSE,
            'order_id', p_order_id,
            'status', order_row.status,
            'payment_status', order_row.payment_status
        );
    END IF;

    -- 4. Check if order was already marked paid via a different payment ID (Double Capture)
    IF order_row.payment_status = 'paid'::payment_status_enum THEN
        INSERT INTO public.payment_discrepancies (
            order_id, gateway_order_id, gateway_payment_id, discrepancy_type, details
        ) VALUES (
            p_order_id, p_gateway_order_id, p_gateway_payment_id,
            'duplicate_payment_captured_for_paid_order',
            jsonb_build_object(
                'existing_payment_id', order_row.razorpay_payment_id,
                'duplicate_payment_id', p_gateway_payment_id,
                'amount_paise', p_amount_paise
            )
        );
        -- Return already_paid = TRUE with explicit discrepancy flag for refund reconciliation
        RETURN jsonb_build_object(
            'success', TRUE,
            'already_paid', TRUE,
            'duplicate_capture_flagged', TRUE,
            'order_id', order_row.id,
            'status', order_row.status,
            'payment_status', order_row.payment_status
        );
    END IF;

    -- 5. Insert new authoritative payment ledger entry
    INSERT INTO public.order_payments (
        order_id,
        gateway,
        gateway_order_id,
        gateway_payment_id,
        amount_paise,
        currency,
        status,
        captured_at,
        verification_source
    ) VALUES (
        p_order_id,
        'razorpay',
        p_gateway_order_id,
        p_gateway_payment_id,
        p_amount_paise,
        COALESCE(p_currency, 'INR'),
        'captured',
        NOW(),
        p_verification_source
    );

    -- 6. Update order status atomically
    UPDATE public.orders
    SET payment_status = 'paid'::payment_status_enum,
        status = 'confirmed'::order_status_enum,
        razorpay_order_id = p_gateway_order_id,
        razorpay_payment_id = p_gateway_payment_id,
        razorpay_signature = p_signature,
        payment_method = COALESCE(p_payment_method, 'razorpay'),
        paid_at = NOW(),
        updated_at = NOW()
    WHERE id = p_order_id;

    -- 7. Mark matching payment attempt completed
    UPDATE public.order_payment_attempts
    SET status = 'completed',
        updated_at = NOW()
    WHERE gateway_order_id = p_gateway_order_id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'already_paid', FALSE,
        'duplicate_capture_flagged', FALSE,
        'order_id', p_order_id,
        'status', 'confirmed',
        'payment_status', 'paid'
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;


-- 7. Atomic Cancellation and Inventory Restoration RPC
-- Corrects Variant vs Product Inventory Math:
-- - If variant_id IS NOT NULL: Restores ONLY product_variants.stock (NOT products.stock)
-- - If variant_id IS NULL: Restores products.stock
-- - Locks catalog items in deterministic UUID order
-- - Restores gift card balance and records usage compensation
CREATE OR REPLACE FUNCTION public.cancel_and_restore_order_atomic(
    p_order_id UUID,
    p_reason TEXT DEFAULT 'stale_pending_checkout'
)
RETURNS JSONB AS $$
DECLARE
    order_row public.orders%ROWTYPE;
    item_record RECORD;
BEGIN
    -- 1. Exclusively lock the order row
    SELECT * INTO order_row
    FROM public.orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order % not found', p_order_id;
    END IF;

    -- 2. Idempotency: if already cancelled, return immediately without restoring twice
    IF order_row.status = 'cancelled'::order_status_enum THEN
        RETURN jsonb_build_object(
            'success', TRUE,
            'already_cancelled', TRUE,
            'order_id', p_order_id,
            'message', 'Order was already cancelled'
        );
    END IF;

    -- 3. Guard: Do not cancel paid orders without explicit refund processing
    IF order_row.payment_status = 'paid'::payment_status_enum THEN
        RAISE EXCEPTION 'Cannot cancel paid order % without refund processing', p_order_id;
    END IF;

    -- 4. Lock products and variants in deterministic UUID order to eliminate deadlocks
    PERFORM 1 FROM public.products p
    WHERE p.id IN (
        SELECT DISTINCT product_id FROM public.order_items
        WHERE order_id = p_order_id AND product_id IS NOT NULL
    )
    ORDER BY p.id FOR UPDATE;

    PERFORM 1 FROM public.product_variants pv
    WHERE pv.id IN (
        SELECT DISTINCT variant_id FROM public.order_items
        WHERE order_id = p_order_id AND variant_id IS NOT NULL
    )
    ORDER BY pv.id FOR UPDATE;

    -- 5. Restore stock for each snapshotted order item
    -- Strictly mirrors create_order_atomic stock deduction logic:
    FOR item_record IN
        SELECT product_id, variant_id, quantity
        FROM public.order_items
        WHERE order_id = p_order_id
    LOOP
        IF item_record.variant_id IS NOT NULL THEN
            -- Variant product: restore variant stock ONLY
            UPDATE public.product_variants
            SET stock = stock + item_record.quantity,
                updated_at = NOW()
            WHERE id = item_record.variant_id;
        ELSE
            -- Non-variant product: restore parent product stock
            IF item_record.product_id IS NOT NULL THEN
                UPDATE public.products
                SET stock = stock + item_record.quantity,
                    updated_at = NOW()
                WHERE id = item_record.product_id;
            END IF;
        END IF;
    END LOOP;

    -- 6. Restore Gift Card balance if deducted
    IF order_row.gift_card_code IS NOT NULL AND COALESCE(order_row.gift_card_discount, 0) > 0 THEN
        UPDATE public.gift_cards
        SET balance = balance + order_row.gift_card_discount,
            updated_at = NOW()
        WHERE code = order_row.gift_card_code;

        -- Record compensating gift card usage row if gift_card_usage table exists
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'gift_card_usage') THEN
            INSERT INTO public.gift_card_usage (
                gift_card_id,
                user_id,
                order_id,
                amount_used
            )
            SELECT id, order_row.user_id, p_order_id, (-1 * order_row.gift_card_discount)
            FROM public.gift_cards
            WHERE code = order_row.gift_card_code;
        END IF;
    END IF;

    -- 7. Update order status to 'cancelled'
    UPDATE public.orders
    SET status = 'cancelled'::order_status_enum,
        payment_status = 'cancelled'::payment_status_enum,
        notes = COALESCE(notes, '') || ' [Cancelled: ' || p_reason || ']',
        updated_at = NOW()
    WHERE id = p_order_id;

    -- 8. Mark active payment attempts abandoned
    UPDATE public.order_payment_attempts
    SET status = 'abandoned',
        updated_at = NOW()
    WHERE order_id = p_order_id AND status IN ('initiated', 'active');

    RETURN jsonb_build_object(
        'success', TRUE,
        'already_cancelled', FALSE,
        'order_id', p_order_id,
        'status', 'cancelled',
        'restored_items_count', (SELECT COUNT(*) FROM public.order_items WHERE order_id = p_order_id)
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;


-- 8. Atomic Webhook Lease Acquisition Function with Token Fencing & Recovery
CREATE OR REPLACE FUNCTION public.acquire_webhook_event_lease(
    p_event_id TEXT,
    p_event_type TEXT,
    p_payload JSONB DEFAULT NULL,
    p_lease_duration_seconds INT DEFAULT 120
)
RETURNS JSONB AS $$
DECLARE
    v_event public.webhook_events%ROWTYPE;
    v_new_token UUID;
    v_now TIMESTAMPTZ := NOW();
    v_lease_expiry TIMESTAMPTZ := NOW() + (p_lease_duration_seconds || ' seconds')::INTERVAL;
BEGIN
    v_new_token := gen_random_uuid();

    INSERT INTO public.webhook_events (
        event_id, event_type, gateway, status, lease_token, lease_expires_at, payload, created_at
    ) VALUES (
        p_event_id, p_event_type, 'razorpay', 'processing', v_new_token, v_lease_expiry, p_payload, v_now
    )
    ON CONFLICT (event_id) DO NOTHING;

    IF FOUND THEN
        RETURN jsonb_build_object('status', 'acquired', 'lease_token', v_new_token);
    END IF;

    SELECT * INTO v_event
    FROM public.webhook_events
    WHERE event_id = p_event_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('status', 'in_progress', 'lease_token', NULL);
    END IF;

    IF v_event.status = 'completed' THEN
        RETURN jsonb_build_object('status', 'already_completed', 'lease_token', NULL);
    END IF;

    IF v_event.status = 'processing' AND v_event.lease_expires_at > v_now THEN
        RETURN jsonb_build_object('status', 'in_progress', 'lease_token', NULL);
    END IF;

    UPDATE public.webhook_events
    SET status = 'processing',
        lease_token = v_new_token,
        lease_expires_at = v_lease_expiry,
        payload = COALESCE(p_payload, v_event.payload),
        retry_count = v_event.retry_count + 1,
        last_error = NULL
    WHERE event_id = p_event_id;

    RETURN jsonb_build_object('status', 'acquired', 'lease_token', v_new_token);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 9. Atomic Webhook Lease Completion with Fencing Token Verification
CREATE OR REPLACE FUNCTION public.complete_webhook_event(
    p_event_id TEXT,
    p_lease_token UUID
)
RETURNS BOOLEAN AS $$
DECLARE
    v_rows_updated INT;
BEGIN
    UPDATE public.webhook_events
    SET status = 'completed',
        processed_at = NOW(),
        last_error = NULL
    WHERE event_id = p_event_id
      AND lease_token = p_lease_token
      AND status = 'processing';

    GET DIAGNOSTICS v_rows_updated = ROW_COUNT;
    RETURN v_rows_updated > 0;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 10. Atomic Webhook Lease Failure with Fencing Token Verification
CREATE OR REPLACE FUNCTION public.fail_webhook_event(
    p_event_id TEXT,
    p_lease_token UUID,
    p_error_message TEXT DEFAULT NULL
)
RETURNS BOOLEAN AS $$
DECLARE
    v_rows_updated INT;
BEGIN
    UPDATE public.webhook_events
    SET status = 'failed',
        last_error = SUBSTRING(p_error_message FROM 1 FOR 500),
        lease_expires_at = NOW()
    WHERE event_id = p_event_id
      AND lease_token = p_lease_token
      AND status = 'processing';

    GET DIAGNOSTICS v_rows_updated = ROW_COUNT;
    RETURN v_rows_updated > 0;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Grants for RPC functions
REVOKE ALL ON FUNCTION public.acquire_webhook_event_lease(TEXT, TEXT, JSONB, INT) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_webhook_event(TEXT, UUID) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_webhook_event(TEXT, UUID, TEXT) FROM anon, authenticated;

GRANT EXECUTE ON FUNCTION public.acquire_webhook_event_lease(TEXT, TEXT, JSONB, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_webhook_event(TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_webhook_event(TEXT, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_order_payment_atomic(UUID, TEXT, TEXT, BIGINT, VARCHAR, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_and_restore_order_atomic(UUID, TEXT) TO service_role;
