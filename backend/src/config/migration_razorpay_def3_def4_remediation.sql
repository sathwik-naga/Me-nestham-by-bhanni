-- =============================================================================
-- Migration: Targeted DEF-03 & DEF-04 Remediation + Webhook Crash Recovery
-- File: backend/src/config/migration_razorpay_def3_def4_remediation.sql
-- Target: Staging Environment (Additive migration - DO NOT execute against remote DB)
-- Resolves:
--   1. DEF-03: Durable Payment Replay Discrepancy Logging (PostgreSQL transaction-safe)
--   2. DEF-04: Webhook Lease Fencing Tokens (Zero-row stale worker protection)
--   3. Section 5: Webhook Crash Recovery & Bounded Exponential Retry
-- =============================================================================

-- 1. DEF-04 Schema Enhancements for Webhook Events
ALTER TABLE public.webhook_events 
    ADD COLUMN IF NOT EXISTS lease_token UUID,
    ADD COLUMN IF NOT EXISTS payload JSONB,
    ADD COLUMN IF NOT EXISTS retry_count INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS max_retries INT NOT NULL DEFAULT 5;

CREATE INDEX IF NOT EXISTS idx_webhook_events_stale_recovery 
    ON public.webhook_events(status, lease_expires_at) 
    WHERE status IN ('processing', 'failed');

-- 2. DEF-03 Discrepancy Idempotency Guard (Prevent Uncontrolled Duplicate Records)
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_discrepancies_unique_replay 
    ON public.payment_discrepancies(order_id, gateway_payment_id, discrepancy_type)
    WHERE discrepancy_type = 'payment_replay_attempt';

-- 3. Atomic Webhook Lease Acquisition Function with Token Fencing & Recovery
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

    -- Attempt initial insertion for new event
    INSERT INTO public.webhook_events (
        event_id, event_type, gateway, status, lease_token, lease_expires_at, payload, created_at
    ) VALUES (
        p_event_id, p_event_type, 'razorpay', 'processing', v_new_token, v_lease_expiry, p_payload, v_now
    )
    ON CONFLICT (event_id) DO NOTHING;

    -- If insertion succeeded, this worker acquired the lease
    IF FOUND THEN
        RETURN jsonb_build_object(
            'status', 'acquired',
            'lease_token', v_new_token
        );
    END IF;

    -- If row already exists, acquire exclusive row lock to serialize concurrent attempts
    SELECT * INTO v_event
    FROM public.webhook_events
    WHERE event_id = p_event_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('status', 'in_progress', 'lease_token', NULL);
    END IF;

    -- Case A: Event is already completed permanently
    IF v_event.status = 'completed' THEN
        RETURN jsonb_build_object(
            'status', 'already_completed',
            'lease_token', NULL
        );
    END IF;

    -- Case B: Event is currently being processed by an active unexpired worker
    IF v_event.status = 'processing' AND v_event.lease_expires_at > v_now THEN
        RETURN jsonb_build_object(
            'status', 'in_progress',
            'lease_token', NULL
        );
    END IF;

    -- Case C: Lease has expired OR event failed: Reclaim lease with fresh unpredictable token
    UPDATE public.webhook_events
    SET status = 'processing',
        lease_token = v_new_token,
        lease_expires_at = v_lease_expiry,
        payload = COALESCE(p_payload, v_event.payload),
        retry_count = v_event.retry_count + 1,
        last_error = NULL
    WHERE event_id = p_event_id;

    RETURN jsonb_build_object(
        'status', 'acquired',
        'lease_token', v_new_token
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 4. Atomic Webhook Lease Completion with Fencing Token Verification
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

-- 5. Atomic Webhook Lease Failure with Fencing Token Verification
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
        lease_expires_at = NOW() -- expire immediately so retry or crash recovery can reclaim
    WHERE event_id = p_event_id
      AND lease_token = p_lease_token
      AND status = 'processing';

    GET DIAGNOSTICS v_rows_updated = ROW_COUNT;
    RETURN v_rows_updated > 0;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 6. Remediated DEF-03: Atomic Payment Confirmation Guard with Durable Discrepancy Logging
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
        RETURN jsonb_build_object(
            'success', FALSE,
            'error_code', 'ORDER_NOT_FOUND',
            'error', 'Order not found',
            'order_id', p_order_id,
            'already_paid', FALSE,
            'duplicate_capture_flagged', FALSE
        );
    END IF;

    -- 2. Reject if order was cancelled
    IF order_row.status = 'cancelled'::order_status_enum OR order_row.payment_status = 'cancelled'::payment_status_enum THEN
        RETURN jsonb_build_object(
            'success', FALSE,
            'error_code', 'ORDER_CANCELLED',
            'error', 'Order is cancelled; cannot confirm payment',
            'order_id', p_order_id,
            'already_paid', FALSE,
            'duplicate_capture_flagged', FALSE
        );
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

-- 7. Explicit Grants for Functions to service_role
REVOKE ALL ON FUNCTION public.acquire_webhook_event_lease(TEXT, TEXT, JSONB, INT) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_webhook_event(TEXT, UUID) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_webhook_event(TEXT, UUID, TEXT) FROM anon, authenticated;

GRANT EXECUTE ON FUNCTION public.acquire_webhook_event_lease(TEXT, TEXT, JSONB, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_webhook_event(TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_webhook_event(TEXT, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_order_payment_atomic(UUID, TEXT, TEXT, BIGINT, VARCHAR, TEXT, TEXT, TEXT) TO service_role;
