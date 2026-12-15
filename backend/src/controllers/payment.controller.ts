import { Request, Response, NextFunction } from 'express';
import { RazorpayService } from '../services/razorpay.service';
import { OrderRepository } from '../repositories/order.repository';
import { AppError } from '../middleware/error';
import { supabaseAdmin } from '../lib/supabase';
import { EmailService } from '../services/email.service';
import { EmailRepository } from '../repositories/email.repository';
import { ResendProvider } from '../providers/resend.provider';
import logger from '../utils/logger';

const razorpayService = new RazorpayService();
const orderRepository = new OrderRepository();
const emailService = new EmailService(new EmailRepository(), new ResendProvider());

export class PaymentController {
  /**
   * POST /api/payments/create-order
   * Strictly derives payment amount from authoritative database order state.
   * Utilizes payment-attempt lifecycle to prevent concurrent gateway order clobbering.
   */
  async createOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new AppError('Unauthorized: User session not found', 401);
      }

      // Accept order_id or receipt identifier
      const targetOrderId = req.body.order_id || req.body.receipt;
      if (!targetOrderId) {
        throw new AppError('Order ID is required to initialize payment', 400);
      }

      // 1. Fetch the order from trusted database state
      const order = await orderRepository.getOrderById(targetOrderId);
      if (!order) {
        throw new AppError('Order not found', 404);
      }

      // 2. Enforce customer ownership (prevent cross-tenant payment hijacking)
      if (order.user_id !== req.user.id) {
        logger.warn(`Security alert: User ${req.user.id} attempted to initialize payment for order ${order.id} owned by ${order.user_id}`);
        throw new AppError('Forbidden: Access denied to this order', 403);
      }

      // 3. Verify order status and payment status permit payment
      if (order.status !== 'pending' || order.payment_status !== 'pending') {
        throw new AppError(`Order cannot be paid: status is ${order.status}, payment status is ${order.payment_status}`, 400);
      }

      // 4. Derive authoritative payable amount from database (orders.grand_total is the net balance due)
      const payablePaise = Math.round(Number(order.grand_total) * 100);
      if (payablePaise <= 0) {
        throw new AppError('Order has zero payable balance and does not require gateway payment', 400);
      }

      // 5. Payment-Attempt Lifecycle Check: Re-use active gateway order if one is already open
      const activeAttempt = await orderRepository.getActivePaymentAttempt(order.id, payablePaise);
      if (activeAttempt && activeAttempt.gateway_order_id) {
        const existingRzpOrder = await razorpayService.fetchRazorpayOrder(activeAttempt.gateway_order_id);
        if (
          existingRzpOrder &&
          (existingRzpOrder.status === 'created' || existingRzpOrder.status === 'attempted') &&
          Number(existingRzpOrder.amount) === payablePaise
        ) {
          logger.info(`Reusing active payment attempt ${activeAttempt.id} (Razorpay ID: ${existingRzpOrder.id}) for order ${order.id}`);
          res.status(200).json({
            status: 'success',
            message: 'Existing active Razorpay order retrieved',
            data: {
              id: existingRzpOrder.id,
              amount: existingRzpOrder.amount,
              currency: existingRzpOrder.currency || 'INR',
              receipt: order.id,
            },
          });
          return;
        }
      }

      // 6. Register a new payment attempt reservation in DB
      const attempt = await orderRepository.createPaymentAttempt(order.id, payablePaise, 'INR');

      // 7. Invoke Razorpay API server-side (outside any database transaction/lock)
      const razorpayOrder = await razorpayService.createRazorpayOrder(payablePaise, 'INR', order.id);

      // 8. Atomically bind newly generated gateway order reference to the attempt and local order
      await orderRepository.updatePaymentAttemptGatewayOrder(attempt.id, razorpayOrder.id);
      await orderRepository.updateOrderPayment(order.id, {
        razorpay_order_id: razorpayOrder.id,
      });

      res.status(200).json({
        status: 'success',
        message: 'Razorpay order created successfully',
        data: {
          id: razorpayOrder.id,
          amount: razorpayOrder.amount,
          currency: razorpayOrder.currency,
          receipt: order.id,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/payments/verify
   * Securely validates client payment callback against Razorpay gateway and database state.
   */
  async verify(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new AppError('Unauthorized: User session not found', 401);
      }

      const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

      // 1. Fetch order by stored razorpay_order_id (or attempt history fallback)
      const order = await orderRepository.getOrderByRazorpayOrderId(razorpay_order_id);
      if (!order) {
        logger.error(`Order not found for razorpay_order_id ${razorpay_order_id}`);
        throw new AppError('Order not found for payment reference', 404);
      }

      // 2. Enforce customer ownership
      if (order.user_id !== req.user.id) {
        logger.warn(`Security alert: User ${req.user.id} attempted to verify order ${order.id} owned by ${order.user_id}`);
        throw new AppError('Forbidden: Access denied to this order', 403);
      }

      // 3. Prevent resurrection of cancelled orders
      if (order.status === 'cancelled' || order.payment_status === 'cancelled') {
        logger.warn(`Verification attempted on cancelled order ${order.id}`);
        throw new AppError('Order has been cancelled and cannot accept payment', 400);
      }

      // 4. Duplicate verification idempotency: if already paid, return 200 immediately
      if (order.payment_status === 'paid') {
        logger.info(`Idempotent verification: order ${order.id} is already paid.`);
        res.status(200).json({
          status: 'success',
          message: 'Payment verified successfully (already processed)',
          data: { order },
        });
        return;
      }

      // 5. Verify HMAC signature using the STORED Razorpay order ID and provided payment ID
      const isSignatureValid = razorpayService.verifyPaymentSignature(
        order.razorpay_order_id!,
        razorpay_payment_id,
        razorpay_signature
      );

      if (!isSignatureValid) {
        logger.warn(`Signature verification failed for order ${order.id}, razorpay_order_id ${razorpay_order_id}`);
        await orderRepository.recordDiscrepancy({
          order_id: order.id,
          gateway_order_id: razorpay_order_id,
          gateway_payment_id: razorpay_payment_id,
          discrepancy_type: 'invalid_signature_verification',
          details: { razorpay_order_id, razorpay_payment_id },
        });

        // Notify admin of signature failure
        const email = order.shipping_address?.email || req.user?.email || '';
        const name = order.shipping_address?.full_name || (req.user as any)?.name || 'Customer';
        await emailService.sendAdminPaymentFailedEmail(
          order.id,
          name,
          email,
          order.grand_total || 0,
          'Invalid signature during Razorpay verification'
        );

        throw new AppError('Payment verification failed: Invalid signature', 400);
      }

      // 6. Fetch actual payment entity from Razorpay to verify captured state and exact amount
      const paymentEntity = await razorpayService.fetchPayment(razorpay_payment_id);

      // Verify payment entity belongs to the correct Razorpay order
      if (paymentEntity.order_id !== order.razorpay_order_id) {
        logger.error(`Payment gateway order ID mismatch: expected ${order.razorpay_order_id}, got ${paymentEntity.order_id}`);
        throw new AppError('Payment verification failed: Gateway order ID mismatch', 400);
      }

      // Verify payment status is strictly captured
      if (paymentEntity.status !== 'captured') {
        logger.warn(`Payment ${razorpay_payment_id} status is ${paymentEntity.status}, not captured.`);
        throw new AppError(`Payment is ${paymentEntity.status} and not yet captured. Please await confirmation.`, 400);
      }

      // Verify currency
      if (paymentEntity.currency !== 'INR') {
        logger.error(`Payment currency mismatch: expected INR, got ${paymentEntity.currency}`);
        throw new AppError('Payment verification failed: Currency mismatch', 400);
      }

      // Verify captured amount matches authoritative database grand_total
      const expectedPaise = Math.round(Number(order.grand_total) * 100);
      if (Number(paymentEntity.amount) !== expectedPaise) {
        logger.error(`Payment amount mismatch: expected ${expectedPaise} paise, got ${paymentEntity.amount} paise.`);
        await orderRepository.recordDiscrepancy({
          order_id: order.id,
          gateway_order_id: razorpay_order_id,
          gateway_payment_id: razorpay_payment_id,
          discrepancy_type: 'amount_mismatch',
          details: { expectedPaise, actualPaise: paymentEntity.amount },
        });
        throw new AppError('Payment verification failed: Amount paid does not match order total', 400);
      }

      // 7. Converge on atomic payment confirmation (with durable order_payments ledger)
      const { alreadyPaid, duplicateCaptureFlagged, order: updatedOrder } = await orderRepository.confirmPaymentAtomic({
        orderId: order.id,
        gatewayOrderId: razorpay_order_id,
        gatewayPaymentId: razorpay_payment_id,
        amountPaise: Number(paymentEntity.amount),
        currency: paymentEntity.currency,
        signature: razorpay_signature,
        paymentMethod: paymentEntity.method || 'razorpay',
        verificationSource: 'verify_endpoint',
      });

      if (duplicateCaptureFlagged) {
        logger.warn(`Duplicate capture flagged for order ${order.id}. Gateway payment: ${razorpay_payment_id}`);
        res.status(200).json({
          status: 'success',
          message: 'Order already paid. Duplicate payment flagged for reconciliation.',
          data: { order: updatedOrder },
        });
        return;
      }

      logger.info(`Order payment successfully confirmed. Order ID: ${order.id}`);

      // 8. Trigger customer confirmation email durably with unique idempotency key
      if (!alreadyPaid) {
        try {
          const email = order.shipping_address?.email || req.user?.email || '';
          const name = order.shipping_address?.full_name || (req.user as any)?.name || 'Customer';
          if (email) {
            await emailService.sendPaymentConfirmationEmail(
              email,
              name,
              order.id,
              razorpay_payment_id,
              order.grand_total || 0,
              paymentEntity.method || 'Razorpay',
              `payment_confirmed_${order.id}`
            );
          }
        } catch (emailErr) {
          logger.warn(`Failed to enqueue payment confirmation email: ${emailErr}`);
        }
      }

      res.status(200).json({
        status: 'success',
        message: 'Payment verified successfully',
        data: { order: updatedOrder },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/payments/webhook
   * Public webhook endpoint receiving asynchronous lifecycle events from Razorpay.
   * Features fail-closed secret validation, lease-based deduplication, and atomic confirmation.
   */
  async webhook(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const signature = req.headers['x-razorpay-signature'] as string;
      if (!signature) {
        logger.warn('Webhook received without x-razorpay-signature header');
        throw new AppError('Unauthorized: Webhook signature is required', 401);
      }

      // 1. Extract raw body buffer as string
      const rawBody = req.rawBody
        ? req.rawBody.toString('utf-8')
        : (typeof req.body === 'string' ? req.body : JSON.stringify(req.body));

      // 2. Verify webhook signature (fails closed if secret missing)
      const isVerified = razorpayService.verifyWebhookSignature(rawBody, signature);
      if (!isVerified) {
        logger.warn('Webhook signature verification failed');
        throw new AppError('Forbidden: Invalid webhook signature', 403);
      }

      const event = req.body;
      const eventType = event.event;
      // Extract durable event ID from header or body
      const eventId = (req.headers['x-razorpay-event-id'] as string) || event.id || `evt_hash_${Date.now()}`;

      logger.info(`Webhook event received: ${eventType} (Event ID: ${eventId})`);

      // 3. Acquire lease on webhook event for durable retryable deduplication with fencing token
      const { status: leaseStatus, leaseToken } = await orderRepository.acquireWebhookEventLease(
        eventId,
        eventType,
        event
      );

      if (leaseStatus === 'already_completed') {
        logger.info(`Webhook event ${eventId} already permanently processed. Acknowledging 200 OK.`);
        res.status(200).json({ status: 'success', message: 'Event already processed' });
        return;
      }
      if (leaseStatus === 'in_progress') {
        // Section 5 Guard: Never return 200 OK while worker is in flight!
        // Returning 429 ensures the gateway retries if the active worker crashes.
        logger.warn(`Webhook event ${eventId} is currently in progress by another worker. Returning 429 for gateway retry.`);
        res.status(429).json({
          status: 'in_progress',
          message: 'Webhook event is currently being processed by another worker. Please retry.',
        });
        return;
      }

      // 4. Process Payment Events inside a protected try-catch block
      try {
        if (eventType === 'payment.captured') {
          const paymentEntity = event.payload?.payment?.entity;
          const razorpayOrderId = paymentEntity?.order_id;
          const razorpayPaymentId = paymentEntity?.id;

          if (razorpayOrderId) {
            const order = await orderRepository.getOrderByRazorpayOrderId(razorpayOrderId);
            if (!order) {
              // Order not found: could be a race with local DB creation. Fail event to trigger gateway retry!
              logger.warn(`Webhook payment.captured: order not found for razorpay_order_id ${razorpayOrderId}. Will retry.`);
              throw new AppError(`Order not found for razorpay_order_id ${razorpayOrderId}`, 404);
            }

            // Guard: Never resurrect cancelled orders
            if (order.status === 'cancelled' || order.payment_status === 'cancelled') {
              logger.error(`Critical alert: Payment captured for cancelled order ${order.id}. Flagging for reconciliation.`);
              await orderRepository.recordDiscrepancy({
                order_id: order.id,
                gateway_order_id: razorpayOrderId,
                gateway_payment_id: razorpayPaymentId,
                discrepancy_type: 'payment_captured_on_cancelled_order',
                details: { paymentEntity },
              });
              await orderRepository.completeWebhookEvent(eventId, leaseToken);
              res.status(200).json({ status: 'success', message: 'Discrepancy recorded' });
              return;
            }

            // Verify amount
            const expectedPaise = Math.round(Number(order.grand_total) * 100);
            if (Number(paymentEntity.amount) !== expectedPaise) {
              logger.error(`Webhook amount mismatch for order ${order.id}: expected ${expectedPaise}, got ${paymentEntity.amount}`);
              await orderRepository.recordDiscrepancy({
                order_id: order.id,
                gateway_order_id: razorpayOrderId,
                gateway_payment_id: razorpayPaymentId,
                discrepancy_type: 'webhook_amount_mismatch',
                details: { expectedPaise, actualPaise: paymentEntity.amount },
              });
              await orderRepository.completeWebhookEvent(eventId, leaseToken);
              res.status(200).json({ status: 'success', message: 'Discrepancy recorded' });
              return;
            }

            // Converged atomic payment confirmation
            const { alreadyPaid, duplicateCaptureFlagged } = await orderRepository.confirmPaymentAtomic({
              orderId: order.id,
              gatewayOrderId: razorpayOrderId,
              gatewayPaymentId: razorpayPaymentId,
              amountPaise: Number(paymentEntity.amount),
              currency: paymentEntity.currency || 'INR',
              signature: signature,
              paymentMethod: paymentEntity.method || 'razorpay',
              verificationSource: 'webhook',
            });

            if (!alreadyPaid && !duplicateCaptureFlagged) {
              logger.info(`Webhook payment.captured confirmed order ${order.id}`);
              // Enqueue confirmation email durably
              try {
                const updatedOrder = await orderRepository.getOrderById(order.id);
                if (updatedOrder) {
                  const { data: { user } } = await supabaseAdmin.auth.admin.getUserById(updatedOrder.user_id);
                  const email = user?.email || updatedOrder.shipping_address?.email || '';
                  const fullName = updatedOrder.shipping_address?.full_name || user?.user_metadata?.full_name || 'Customer';
                  if (email) {
                    await emailService.sendPaymentConfirmationEmail(
                      email,
                      fullName,
                      updatedOrder.id,
                      razorpayPaymentId || 'N/A',
                      updatedOrder.grand_total || 0,
                      paymentEntity.method || 'Razorpay',
                      `payment_confirmed_${updatedOrder.id}`
                    );
                  }
                }
              } catch (emailErr) {
                logger.error(`Failed to send payment success notification: ${emailErr}`);
              }
            } else {
              logger.info(`Webhook payment.captured: order ${order.id} was already confirmed or duplicate flagged.`);
            }
          }
        } else if (eventType === 'payment.failed') {
          const paymentEntity = event.payload?.payment?.entity;
          const razorpayOrderId = paymentEntity?.order_id;

          if (razorpayOrderId) {
            const order = await orderRepository.getOrderByRazorpayOrderId(razorpayOrderId);
            if (order) {
              // Guard: Never allow payment.failed to overwrite confirmed and captured payment
              if (order.payment_status === 'paid' || order.status === 'confirmed') {
                logger.info(`Webhook payment.failed ignored: order ${order.id} is already paid and confirmed.`);
                await orderRepository.completeWebhookEvent(eventId, leaseToken);
                res.status(200).json({ status: 'success', message: 'Ignored for confirmed order' });
                return;
              }

              // Only mark failed if still pending
              if (order.payment_status === 'pending') {
                await orderRepository.updateOrderPayment(order.id, {
                  payment_status: 'failed',
                });
                logger.info(`Webhook payment.failed: marked pending order ${order.id} as failed.`);

                // Alert admin of payment failure
                try {
                  const email = order.shipping_address?.email || '';
                  const name = order.shipping_address?.full_name || 'Customer';
                  await emailService.sendAdminPaymentFailedEmail(
                    order.id,
                    name,
                    email,
                    order.grand_total || 0,
                    paymentEntity?.error_description || 'Razorpay payment failed webhook event'
                  );
                } catch (emailErr) {
                  logger.error(`Failed to send admin payment failed notification: ${emailErr}`);
                }
              }
            }
          }
        } else {
          logger.info(`Webhook event ignored: ${eventType}`);
        }

        // 5. Mark event completed with lease token fencing only after financial processing successfully concludes
        const completed = await orderRepository.completeWebhookEvent(eventId, leaseToken);
        if (!completed) {
          logger.warn(`[LEASE FENCING] Worker lost lease or token stale for event ${eventId}. 0 rows updated.`);
        }

        res.status(200).json({
          status: 'success',
          message: 'Webhook processed successfully',
          data: {},
        });
      } catch (innerErr: any) {
        // Mark event failed with fencing token so lease expires and Razorpay retries or recovery engine can re-attempt processing
        await orderRepository.failWebhookEvent(eventId, leaseToken, innerErr?.message || 'Processing failed');
        throw innerErr;
      }
    } catch (error) {
      next(error);
    }
  }
}
