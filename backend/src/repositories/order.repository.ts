import crypto from 'crypto';
import { supabaseAdmin } from '../lib/supabase';
import { Order, OrderStatus, PaymentStatus, CheckoutInput } from '../interfaces/order.interface';
import { AppError } from '../middleware/error';
import logger from '../utils/logger';

export class OrderRepository {
  /**
   * Invoke database-level transaction via Postgres RPC to create an order atomically
   */
  async createOrderAtomic(
    userId: string,
    input: CheckoutInput & {
      tax?: number;
      coupon_code?: string | null;
      gift_card_code?: string | null;
      gift_card_discount?: number;
    }
  ): Promise<string> {
    try {
      const { data: orderId, error } = await supabaseAdmin.rpc('create_order_atomic', {
        p_user_id: userId,
        p_billing_address: input.billing_address,
        p_shipping_address: input.shipping_address,
        p_shipping_fee: input.shipping_fee || 0,
        p_discount: input.discount || 0,
        p_tax: input.tax || 0,
        p_coupon_code: input.coupon_code || null,
        p_gift_card_code: input.gift_card_code || null,
        p_gift_card_discount: input.gift_card_discount || 0,
      });

      if (error) {
        logger.warn(`Database checkout transaction failed for user ${userId}: ${error.message}`);
        if (
          error.message.includes('empty') ||
          error.message.includes('stock') ||
          error.message.includes('active') ||
          error.message.includes('exist')
        ) {
          throw new AppError(error.message, 400);
        }
        throw new AppError('Internal transaction failure during order processing', 500);
      }

      return orderId as string;
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Unexpected error in createOrderAtomic: ${err}`);
      throw new AppError('Internal server error during atomic order transaction', 500);
    }
  }

  /**
   * Retrieve order and its snapshotted items by ID
   */
  async getOrderById(orderId: string): Promise<Order | null> {
    try {
      const { data, error } = await supabaseAdmin
        .from('orders')
        .select('*, items:order_items(*)')
        .eq('id', orderId)
        .single();

      if (error) {
        if (error.code === 'PGRST116') return null;
        logger.error(`Database error fetching order ${orderId}: ${error.message}`);
        throw new AppError('Failed to retrieve order records', 500);
      }

      return data as Order;
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Unexpected error in getOrderById: ${err}`);
      throw new AppError('Internal server error during order details retrieval', 500);
    }
  }

  /**
   * Fetch paginated list of orders for a specific user (RESTORED FOR ORDER.SERVICE)
   */
  async getUserOrders(
    userId: string,
    page: number,
    limit: number
  ): Promise<{ orders: Order[]; total: number }> {
    try {
      const from = (page - 1) * limit;
      const to = from + limit - 1;

      const { data, error, count } = await supabaseAdmin
        .from('orders')
        .select('*', { count: 'exact' })
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .range(from, to);

      if (error) {
        logger.error(`Database error fetching user orders for user ${userId}: ${error.message}`);
        throw new AppError('Failed to retrieve user orders list', 500);
      }

      return {
        orders: (data || []) as Order[],
        total: count || 0,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Unexpected error in getUserOrders: ${err}`);
      throw new AppError('Internal server error during user orders retrieval', 500);
    }
  }

  /**
   * Retrieve paginated order history for a customer using limit/offset
   */
  async getOrdersByUserId(
    userId: string,
    limit: number = 10,
    offset: number = 0
  ): Promise<{ orders: Order[]; total: number }> {
    try {
      const { data, error, count } = await supabaseAdmin
        .from('orders')
        .select('*, items:order_items(*)', { count: 'exact' })
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

      if (error) {
        logger.error(`Database error fetching user orders for ${userId}: ${error.message}`);
        throw new AppError('Failed to retrieve order history', 500);
      }

      return {
        orders: (data as Order[]) || [],
        total: count || 0,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Unexpected error in getOrdersByUserId: ${err}`);
      throw new AppError('Internal server error during orders retrieval', 500);
    }
  }

  /**
   * Fetch paginated list of all orders across the system (Admin only) (RESTORED FOR ORDER.SERVICE)
   */
  async getAllOrders(page: number, limit: number): Promise<{ orders: Order[]; total: number }> {
    try {
      const from = (page - 1) * limit;
      const to = from + limit - 1;

      const { data, error, count } = await supabaseAdmin
        .from('orders')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(from, to);

      if (error) {
        logger.error(`Database error fetching all orders: ${error.message}`);
        throw new AppError('Failed to retrieve system orders list', 500);
      }

      return {
        orders: (data || []) as Order[],
        total: count || 0,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Unexpected error in getAllOrders: ${err}`);
      throw new AppError('Internal server error during system orders retrieval', 500);
    }
  }

  /**
   * Update status details of an existing order
   * Supports both object updates: { status?, payment_status? } and string status: (orderId, status, notes)
   */
  async updateOrderStatus(
    orderId: string,
    updatesOrStatus: { status?: OrderStatus; payment_status?: PaymentStatus } | OrderStatus,
    notes?: string
  ): Promise<Order> {
    try {
      let updates: Record<string, any>;
      if (typeof updatesOrStatus === 'string') {
        updates = { status: updatesOrStatus };
      } else {
        updates = { ...updatesOrStatus };
      }

      if (notes !== undefined) {
        updates.notes = notes;
      }
      updates.updated_at = new Date().toISOString();

      const { data, error } = await supabaseAdmin
        .from('orders')
        .update(updates)
        .eq('id', orderId)
        .select()
        .single();

      if (error) {
        logger.error(`Database error updating order ${orderId}: ${error.message}`);
        throw new AppError('Failed to update order status details', 500);
      }

      return data as Order;
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Unexpected error in updateOrderStatus: ${err}`);
      throw new AppError('Internal server error during order state modifications', 500);
    }
  }

  /**
   * Update payment information details of an existing order
   */
  async updateOrderPayment(
    orderId: string,
    updates: {
      status?: OrderStatus;
      payment_status?: PaymentStatus;
      razorpay_order_id?: string | null;
      razorpay_payment_id?: string | null;
      razorpay_signature?: string | null;
      payment_method?: string | null;
      paid_at?: string | null;
    }
  ): Promise<Order> {
    try {
      const { data, error } = await supabaseAdmin
        .from('orders')
        .update(updates)
        .eq('id', orderId)
        .select()
        .single();

      if (error) {
        logger.error(`Database error updating order payment ${orderId}: ${error.message}`);
        throw new AppError('Failed to update order payment details', 500);
      }

      return data as Order;
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Unexpected error in updateOrderPayment: ${err}`);
      throw new AppError('Internal server error during order payment modifications', 500);
    }
  }

  /**
   * Look up order details by Razorpay reference ID
   */
  async getOrderByRazorpayOrderId(razorpayOrderId: string): Promise<Order | null> {
    try {
      // 1. Direct match on orders
      const { data, error } = await supabaseAdmin
        .from('orders')
        .select('*, items:order_items(*)')
        .eq('razorpay_order_id', razorpayOrderId)
        .single();

      if (!error && data) {
        return data as Order;
      }

      // 2. Fallback match via order_payment_attempts table (resolves historical attempts)
      const { data: attempt } = await supabaseAdmin
        .from('order_payment_attempts')
        .select('order_id')
        .eq('gateway_order_id', razorpayOrderId)
        .single();

      if (attempt?.order_id) {
        return await this.getOrderById(attempt.order_id);
      }

      return null;
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Unexpected error in getOrderByRazorpayOrderId: ${err}`);
      throw new AppError('Internal server error during order details retrieval', 500);
    }
  }

  /**
   * Look up order details by Razorpay payment ID
   */
  async getOrderByRazorpayPaymentId(razorpayPaymentId: string): Promise<Order | null> {
    try {
      const { data, error } = await supabaseAdmin
        .from('orders')
        .select('*, items:order_items(*)')
        .eq('razorpay_payment_id', razorpayPaymentId)
        .single();

      if (error) {
        if (error.code === 'PGRST116') return null;
        logger.error(`Database error fetching order by razorpay_payment_id ${razorpayPaymentId}: ${error.message}`);
        throw new AppError('Failed to retrieve order by Razorpay payment ID', 500);
      }

      return data as Order;
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Unexpected error in getOrderByRazorpayPaymentId: ${err}`);
      throw new AppError('Internal server error during order details retrieval', 500);
    }
  }

  /**
   * Update payment information details using Razorpay reference ID
   */
  async updateOrderByRazorpayOrderId(
    razorpayOrderId: string,
    updates: {
      status?: OrderStatus;
      payment_status?: PaymentStatus;
      razorpay_order_id?: string | null;
      razorpay_payment_id?: string | null;
      razorpay_signature?: string | null;
      payment_method?: string | null;
      paid_at?: string | null;
    }
  ): Promise<Order> {
    try {
      const { data, error } = await supabaseAdmin
        .from('orders')
        .update(updates)
        .eq('razorpay_order_id', razorpayOrderId)
        .select()
        .single();

      if (error) {
        logger.error(`Database error updating order by razorpay_order_id ${razorpayOrderId}: ${error.message}`);
        throw new AppError('Failed to update order details by Razorpay reference', 500);
      }

      return data as Order;
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Unexpected error in updateOrderByRazorpayOrderId: ${err}`);
      throw new AppError('Internal server error during order payment modifications', 500);
    }
  }

  /**
   * Acquire a lease on a webhook event with unique fencing token.
   * Returns:
   * - { status: 'acquired', leaseToken: string }: caller owns lease and must pass leaseToken to complete/fail
   * - { status: 'already_completed' }: event was already fully processed and committed
   * - { status: 'in_progress' }: another active worker is currently processing this event
   */
  async acquireWebhookEventLease(
    eventId: string,
    eventType: string,
    payload?: any
  ): Promise<{ status: 'acquired' | 'already_completed' | 'in_progress'; leaseToken?: string }> {
    try {
      // 1. Try atomic PostgreSQL RPC first
      const { data, error } = await supabaseAdmin.rpc('acquire_webhook_event_lease', {
        p_event_id: eventId,
        p_event_type: eventType,
        p_payload: payload || null,
        p_lease_duration_seconds: 120,
      });

      if (!error && data) {
        return {
          status: data.status,
          leaseToken: data.lease_token || undefined,
        };
      }

      // 2. TypeScript fallback if RPC is not yet applied
      const leaseDurationMinutes = 2;
      const leaseExpiresAt = new Date(Date.now() + leaseDurationMinutes * 60 * 1000).toISOString();
      const generatedToken = crypto.randomUUID();

      const { error: insertError } = await supabaseAdmin
        .from('webhook_events')
        .insert({
          event_id: eventId,
          event_type: eventType,
          gateway: 'razorpay',
          status: 'processing',
          lease_token: generatedToken,
          lease_expires_at: leaseExpiresAt,
          payload: payload || null,
          created_at: new Date().toISOString(),
        });

      if (!insertError) {
        return { status: 'acquired', leaseToken: generatedToken };
      }

      if (insertError.code === '23505' || insertError.message?.includes('unique') || insertError.message?.includes('duplicate')) {
        const { data: existingEvent, error: fetchError } = await supabaseAdmin
          .from('webhook_events')
          .select('*')
          .eq('event_id', eventId)
          .single();

        if (fetchError || !existingEvent) {
          logger.warn(`Could not fetch existing webhook event ${eventId}: ${fetchError?.message}`);
          return { status: 'in_progress' };
        }

        if (existingEvent.status === 'completed') {
          return { status: 'already_completed' };
        }

        const now = new Date();
        const existingLeaseExpiry = new Date(existingEvent.lease_expires_at || 0);

        if (existingEvent.status === 'processing' && existingLeaseExpiry > now) {
          return { status: 'in_progress' };
        }

        // Expired lease or failed status: reclaim atomically with new token
        const { data: updatedEvent, error: updateError } = await supabaseAdmin
          .from('webhook_events')
          .update({
            status: 'processing',
            lease_token: generatedToken,
            lease_expires_at: leaseExpiresAt,
            payload: payload || existingEvent.payload,
            last_error: null,
          })
          .eq('event_id', eventId)
          .select()
          .maybeSingle();

        if (!updateError && updatedEvent) {
          return { status: 'acquired', leaseToken: generatedToken };
        }
      }

      if (insertError.code === '42P01') {
        logger.warn(`webhook_events table not yet present in database. Proceeding without durable lease.`);
        return { status: 'acquired', leaseToken: generatedToken };
      }

      return { status: 'in_progress' };
    } catch (err) {
      logger.error(`Unexpected error in acquireWebhookEventLease for event ${eventId}: ${err}`);
      return { status: 'in_progress' };
    }
  }

  /**
   * Mark a webhook event permanently completed after durable financial changes commit.
   * Requires matching event_id and lease_token to guarantee fencing against stale workers.
   */
  async completeWebhookEvent(eventId: string, leaseToken?: string): Promise<boolean> {
    try {
      if (leaseToken) {
        // Try atomic RPC
        const { data, error } = await supabaseAdmin.rpc('complete_webhook_event', {
          p_event_id: eventId,
          p_lease_token: leaseToken,
        });

        if (!error && typeof data === 'boolean') {
          if (!data) {
            logger.warn(`[LEASE FENCING] Worker lost lease or stale token for event ${eventId}. Completion rejected (0 rows updated).`);
          }
          return data;
        }

        // Fallback: conditional update requiring matching lease_token and processing status
        const { data: updated, error: updateErr } = await supabaseAdmin
          .from('webhook_events')
          .update({
            status: 'completed',
            processed_at: new Date().toISOString(),
            last_error: null,
          })
          .eq('event_id', eventId)
          .eq('lease_token', leaseToken)
          .eq('status', 'processing')
          .select('event_id');

        const success = !updateErr && Array.isArray(updated) && updated.length > 0;
        if (!success) {
          logger.warn(`[LEASE FENCING] Worker lost lease or stale token for event ${eventId}. 0 rows updated.`);
        }
        return success;
      }

      // Legacy fallback if no token supplied
      logger.warn(`completeWebhookEvent called without leaseToken for event ${eventId}`);
      await supabaseAdmin
        .from('webhook_events')
        .update({
          status: 'completed',
          processed_at: new Date().toISOString(),
          last_error: null,
        })
        .eq('event_id', eventId);
      return true;
    } catch (err) {
      logger.warn(`Failed to complete webhook event ${eventId}: ${err}`);
      return false;
    }
  }

  /**
   * Mark a webhook event failed so Razorpay retries or crash recovery can re-acquire lease.
   * Requires matching event_id and lease_token to avoid clobbering a newer worker's lease.
   */
  async failWebhookEvent(eventId: string, leaseToken?: string, errorMsg?: string): Promise<boolean> {
    try {
      if (leaseToken) {
        // Try atomic RPC
        const { data, error } = await supabaseAdmin.rpc('fail_webhook_event', {
          p_event_id: eventId,
          p_lease_token: leaseToken,
          p_error_message: errorMsg || null,
        });

        if (!error && typeof data === 'boolean') {
          if (!data) {
            logger.warn(`[LEASE FENCING] Worker lost lease or stale token for failed event ${eventId}. Failure update rejected.`);
          }
          return data;
        }

        // Fallback: conditional update
        const { data: updated, error: updateErr } = await supabaseAdmin
          .from('webhook_events')
          .update({
            status: 'failed',
            last_error: (errorMsg || 'Processing failed').substring(0, 500),
            lease_expires_at: new Date().toISOString(),
          })
          .eq('event_id', eventId)
          .eq('lease_token', leaseToken)
          .eq('status', 'processing')
          .select('event_id');

        const success = !updateErr && Array.isArray(updated) && updated.length > 0;
        if (!success) {
          logger.warn(`[LEASE FENCING] Worker lost lease or stale token for failed event ${eventId}. 0 rows updated.`);
        }
        return success;
      }

      await supabaseAdmin
        .from('webhook_events')
        .update({
          status: 'failed',
          last_error: (errorMsg || 'Processing failed').substring(0, 500),
          lease_expires_at: new Date().toISOString(),
        })
        .eq('event_id', eventId);
      return true;
    } catch (err) {
      logger.warn(`Failed to mark webhook event ${eventId} as failed: ${err}`);
      return false;
    }
  }

  /**
   * Section 5: Webhook Crash Recovery Engine.
   * Scans for webhook events in 'processing' or 'failed' status whose lease has expired
   * and retry_count < max_retries, and returns them for recovery execution.
   */
  async getStaleWebhookEvents(limit: number = 20): Promise<Array<{
    event_id: string;
    event_type: string;
    payload: any;
    retry_count: number;
    max_retries: number;
  }>> {
    try {
      const now = new Date().toISOString();
      const { data, error } = await supabaseAdmin
        .from('webhook_events')
        .select('event_id, event_type, payload, retry_count, max_retries')
        .in('status', ['processing', 'failed'])
        .lt('lease_expires_at', now)
        .lt('retry_count', 5)
        .order('lease_expires_at', { ascending: true })
        .limit(limit);

      if (error || !data) {
        return [];
      }
      return data;
    } catch (err) {
      logger.error(`Error querying stale webhook events for recovery: ${err}`);
      return [];
    }
  }

  /**
   * Record payment discrepancy for manual audit and reconciliation
   */
  async recordDiscrepancy(discrepancy: {
    order_id?: string | null;
    gateway_order_id?: string | null;
    gateway_payment_id?: string | null;
    discrepancy_type: string;
    details: Record<string, any>;
  }): Promise<void> {
    try {
      const { error } = await supabaseAdmin
        .from('payment_discrepancies')
        .insert({
          order_id: discrepancy.order_id || null,
          gateway_order_id: discrepancy.gateway_order_id || null,
          gateway_payment_id: discrepancy.gateway_payment_id || null,
          discrepancy_type: discrepancy.discrepancy_type,
          details: discrepancy.details,
          created_at: new Date().toISOString(),
        });

      if (error && error.code !== '42P01') {
        logger.error(`Failed to record payment discrepancy: ${error.message}`);
      }
    } catch (err) {
      logger.warn(`Unexpected error recording payment discrepancy: ${err}`);
    }
  }

  /**
   * Register a new payment attempt for an order in the attempt lifecycle ledger
   */
  async createPaymentAttempt(
    orderId: string,
    amountPaise: number,
    currency: string = 'INR'
  ): Promise<{ id: string; gateway_order_id?: string | null }> {
    try {
      const { data, error } = await supabaseAdmin
        .from('order_payment_attempts')
        .insert({
          order_id: orderId,
          amount_paise: amountPaise,
          currency,
          status: 'initiated',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .select('id, gateway_order_id')
        .single();

      if (error) {
        if (error.code === '42P01') {
          // Table not yet migrated
          return { id: `local_attempt_${Date.now()}` };
        }
        logger.error(`Error creating payment attempt for order ${orderId}: ${error.message}`);
        return { id: `local_attempt_${Date.now()}` };
      }

      return data;
    } catch (err) {
      logger.warn(`Unexpected error in createPaymentAttempt: ${err}`);
      return { id: `local_attempt_${Date.now()}` };
    }
  }

  /**
   * Update payment attempt with newly generated gateway order reference
   */
  async updatePaymentAttemptGatewayOrder(attemptId: string, gatewayOrderId: string): Promise<void> {
    try {
      if (attemptId.startsWith('local_attempt_')) return;
      await supabaseAdmin
        .from('order_payment_attempts')
        .update({
          gateway_order_id: gatewayOrderId,
          status: 'active',
          updated_at: new Date().toISOString(),
        })
        .eq('id', attemptId);
    } catch (err) {
      logger.warn(`Unexpected error in updatePaymentAttemptGatewayOrder: ${err}`);
    }
  }

  /**
   * Check for an existing active payment attempt for an order matching required amount
   */
  async getActivePaymentAttempt(
    orderId: string,
    amountPaise: number
  ): Promise<{ id: string; gateway_order_id: string } | null> {
    try {
      const { data, error } = await supabaseAdmin
        .from('order_payment_attempts')
        .select('id, gateway_order_id')
        .eq('order_id', orderId)
        .eq('status', 'active')
        .eq('amount_paise', amountPaise)
        .not('gateway_order_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error || !data || !data.gateway_order_id) {
        return null;
      }

      return { id: data.id, gateway_order_id: data.gateway_order_id };
    } catch (err) {
      return null;
    }
  }

  /**
   * Atomically confirm payment under row lock and record into order_payments ledger.
   * Prevents payment replays across orders and flags double captures.
   */
  async confirmPaymentAtomic(params: {
    orderId: string;
    gatewayOrderId: string;
    gatewayPaymentId: string;
    amountPaise: number;
    currency?: string;
    signature?: string | null;
    paymentMethod?: string | null;
    verificationSource: 'verify_endpoint' | 'webhook';
  }): Promise<{ alreadyPaid: boolean; duplicateCaptureFlagged?: boolean; order: Order }> {
    try {
      // 1. Try atomic PostgreSQL RPC first
      const { data, error } = await supabaseAdmin.rpc('confirm_order_payment_atomic', {
        p_order_id: params.orderId,
        p_gateway_order_id: params.gatewayOrderId,
        p_gateway_payment_id: params.gatewayPaymentId,
        p_amount_paise: params.amountPaise,
        p_currency: params.currency || 'INR',
        p_signature: params.signature || null,
        p_payment_method: params.paymentMethod || 'razorpay',
        p_verification_source: params.verificationSource,
      });

      if (!error && data) {
        if (!data.success) {
          if (data.error_code === 'PAYMENT_REPLAY_DETECTED') {
            logger.warn(`Payment replay rejected for order ${params.orderId}, payment ${params.gatewayPaymentId}`);
            throw new AppError(data.error || 'Payment already associated with another order', 400);
          }
          if (data.error_code === 'ORDER_CANCELLED') {
            throw new AppError(data.error || 'Cannot confirm payment on a cancelled order', 400);
          }
          if (data.error_code === 'ORDER_NOT_FOUND') {
            throw new AppError(data.error || 'Order not found', 404);
          }
          throw new AppError(data.error || 'Payment confirmation failed', 400);
        }

        const order = await this.getOrderById(params.orderId);
        return {
          alreadyPaid: Boolean(data.already_paid),
          duplicateCaptureFlagged: Boolean(data.duplicate_capture_flagged),
          order: order!,
        };
      }

      // Legacy fallback if an older unmigrated function throws exception:
      if (error && error.message.includes('already used for order')) {
        throw new AppError(error.message, 400);
      }

      // 2. Graceful fallback if RPC is not yet deployed:
      logger.warn(`confirm_order_payment_atomic RPC not available (${error?.message}). Running conditional update fallback.`);

      const existingOrder = await this.getOrderById(params.orderId);
      if (!existingOrder) {
        throw new AppError('Order not found', 404);
      }

      if (existingOrder.status === 'cancelled' || existingOrder.payment_status === 'cancelled') {
        throw new AppError('Cannot confirm payment on a cancelled order', 400);
      }

      if (existingOrder.payment_status === 'paid') {
        return {
          alreadyPaid: true,
          duplicateCaptureFlagged: false,
          order: existingOrder,
        };
      }

      // Check if this payment ID was already used
      const { data: existingPayment } = await supabaseAdmin
        .from('order_payments')
        .select('*')
        .eq('gateway_payment_id', params.gatewayPaymentId)
        .maybeSingle();

      if (existingPayment) {
        if (existingPayment.order_id !== params.orderId) {
          await this.recordDiscrepancy({
            order_id: params.orderId,
            gateway_order_id: params.gatewayOrderId,
            gateway_payment_id: params.gatewayPaymentId,
            discrepancy_type: 'payment_replay_attempt_fallback',
            details: { attempted_order: params.orderId, original_order: existingPayment.order_id },
          });
          throw new AppError(`Gateway payment was already used for order ${existingPayment.order_id}`, 400);
        }
        return { alreadyPaid: true, duplicateCaptureFlagged: false, order: existingOrder };
      }

      // Update orders conditionally where payment_status != 'paid'
      const { data: updated, error: updateErr } = await supabaseAdmin
        .from('orders')
        .update({
          payment_status: 'paid',
          status: 'confirmed',
          razorpay_order_id: params.gatewayOrderId,
          razorpay_payment_id: params.gatewayPaymentId,
          razorpay_signature: params.signature || existingOrder.razorpay_signature,
          payment_method: params.paymentMethod || 'razorpay',
          paid_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', params.orderId)
        .neq('payment_status', 'paid')
        .select()
        .single();

      if (updateErr) {
        const recheck = await this.getOrderById(params.orderId);
        if (recheck?.payment_status === 'paid') {
          return { alreadyPaid: true, duplicateCaptureFlagged: false, order: recheck };
        }
        throw new AppError(`Failed to update order payment: ${updateErr.message}`, 500);
      }

      // Insert into order_payments ledger
      try {
        await supabaseAdmin
          .from('order_payments')
          .insert({
            order_id: params.orderId,
            gateway: 'razorpay',
            gateway_order_id: params.gatewayOrderId,
            gateway_payment_id: params.gatewayPaymentId,
            amount_paise: params.amountPaise,
            currency: params.currency || 'INR',
            status: 'captured',
            verification_source: params.verificationSource,
            captured_at: new Date().toISOString(),
          });
      } catch (ledgerErr) {
        logger.warn(`Could not insert into order_payments ledger: ${ledgerErr}`);
      }

      return {
        alreadyPaid: false,
        duplicateCaptureFlagged: false,
        order: (updated as Order) || existingOrder,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`Error in confirmPaymentAtomic: ${err}`);
      throw new AppError('Internal transaction error confirming payment', 500);
    }
  }

  /**
   * Atomically cancel order and restore deducted inventory
   */
  async cancelAndRestoreOrderAtomic(orderId: string, reason: string = 'stale_pending_checkout'): Promise<void> {
    try {
      const { data, error } = await supabaseAdmin.rpc('cancel_and_restore_order_atomic', {
        p_order_id: orderId,
        p_reason: reason,
      });

      if (error) {
        logger.warn(`RPC cancel_and_restore_order_atomic failed: ${error.message}. Running fallback status cancellation.`);
        await this.updateOrderStatus(orderId, 'cancelled', `Cancelled: ${reason}`);
        return;
      }

      logger.info(`Order ${orderId} successfully cancelled and inventory restored. Result: ${JSON.stringify(data)}`);
    } catch (err) {
      logger.error(`Unexpected error in cancelAndRestoreOrderAtomic: ${err}`);
      throw new AppError('Internal server error during order cancellation and inventory restoration', 500);
    }
  }
}
