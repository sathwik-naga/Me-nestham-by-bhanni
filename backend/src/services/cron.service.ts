import { OTPService } from '../modules/otp/otp.service';
import { supabaseAdmin } from '../lib/supabase';
import { OrderRepository } from '../repositories/order.repository';
import logger from '../utils/logger';

export class CronMaintenanceService {
  private static instance: CronMaintenanceService;
  private otpService: OTPService = new OTPService();
  private orderRepository: OrderRepository = new OrderRepository();
  private intervalTimer: NodeJS.Timeout | null = null;

  private constructor() {}

  public static getInstance(): CronMaintenanceService {
    if (!CronMaintenanceService.instance) {
      CronMaintenanceService.instance = new CronMaintenanceService();
    }
    return CronMaintenanceService.instance;
  }

  /**
   * Start scheduled background maintenance engine (Runs every 1 hour)
   */
  public startMaintenanceEngine(): void {
    const ONE_HOUR = 60 * 60 * 1000;

    logger.info('🚀 Production Maintenance Cron Engine started (1-hour cycle).');

    // Run initial cleanup cycle on server boot
    this.executeMaintenanceCycle();

    this.intervalTimer = setInterval(() => {
      this.executeMaintenanceCycle();
    }, ONE_HOUR);
  }

  /**
   * Stop background maintenance engine
   */
  public stopMaintenanceEngine(): void {
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
      logger.info('Production Maintenance Cron Engine stopped.');
    }
  }

  /**
   * Execute full background maintenance cycle
   */
  public async executeMaintenanceCycle(): Promise<void> {
    logger.info('[CRON MAINT] Starting automated background maintenance cycle...');

    try {
      // 1. Delete Expired OTPs
      const cleanedOTPs = await this.otpService.cleanupExpiredOTPs();

      // 2. Delete Stale / Unconfirmed Cart Items older than 30 days
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const { data: cleanedCarts } = await supabaseAdmin
        .from('cart')
        .delete()
        .lt('created_at', thirtyDaysAgo)
        .select('id');

      // 3. Verify & Cancel Stale Pending Orders older than 24 hours, restoring inventory atomically
      const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: staleOrders, error: staleOrdersErr } = await supabaseAdmin
        .from('orders')
        .select('id')
        .eq('payment_status', 'pending')
        .eq('status', 'pending')
        .lt('created_at', twentyFourHoursAgo);

      let cancelledCount = 0;
      if (!staleOrdersErr && staleOrders && staleOrders.length > 0) {
        for (const order of staleOrders) {
          try {
            await this.orderRepository.cancelAndRestoreOrderAtomic(order.id, 'expired_pending_abandonment_24h');
            cancelledCount++;
          } catch (cancelErr: any) {
            logger.error(`[CRON MAINT] Failed to cancel and restore order ${order.id}: ${cancelErr?.message}`);
          }
        }
      }

      // 4. Recover Stale / Crashed Webhook Deliveries (Section 5 Recovery Engine)
      const recoveredWebhooks = await this.recoverStaleWebhookDeliveries();

      logger.info(
        `[CRON MAINT] Cycle Complete: Cleaned ${cleanedOTPs} OTPs, ${cleanedCarts?.length || 0} stale carts, cancelled and restored ${cancelledCount} abandoned pending orders, recovered ${recoveredWebhooks} crashed webhook deliveries.`
      );
    } catch (err: any) {
      logger.error(`[CRON MAINT] Error during background maintenance cycle: ${err?.message}`);
    }
  }

  /**
   * Section 5: Webhook Crash Recovery Processor
   * Recovers abandoned or crashed webhook deliveries with expired leases.
   */
  public async recoverStaleWebhookDeliveries(): Promise<number> {
    try {
      const staleEvents = await this.orderRepository.getStaleWebhookEvents(10);
      if (!staleEvents || staleEvents.length === 0) return 0;

      let recoveredCount = 0;
      for (const stale of staleEvents) {
        if (!stale.payload) {
          if (stale.retry_count >= 5) {
            await this.orderRepository.recordDiscrepancy({
              discrepancy_type: 'webhook_abandoned_without_payload',
              details: { event_id: stale.event_id, event_type: stale.event_type },
            });
          }
          continue;
        }

        // Reclaim lease with fresh recovery token
        const { status, leaseToken } = await this.orderRepository.acquireWebhookEventLease(
          stale.event_id,
          stale.event_type,
          stale.payload
        );

        if (status !== 'acquired' || !leaseToken) continue;

        try {
          // Replay payment confirmation using payload
          const event = stale.payload;
          if (stale.event_type === 'payment.captured') {
            const paymentEntity = event.payload?.payment?.entity;
            const razorpayOrderId = paymentEntity?.order_id;
            const razorpayPaymentId = paymentEntity?.id;

            if (razorpayOrderId && razorpayPaymentId) {
              const order = await this.orderRepository.getOrderByRazorpayOrderId(razorpayOrderId);
              if (order && order.status !== 'cancelled' && order.payment_status !== 'cancelled') {
                await this.orderRepository.confirmPaymentAtomic({
                  orderId: order.id,
                  gatewayOrderId: razorpayOrderId,
                  gatewayPaymentId: razorpayPaymentId,
                  amountPaise: Number(paymentEntity.amount),
                  currency: paymentEntity.currency || 'INR',
                  signature: null,
                  paymentMethod: paymentEntity.method || 'razorpay',
                  verificationSource: 'webhook',
                });
              }
            }
          }
          await this.orderRepository.completeWebhookEvent(stale.event_id, leaseToken);
          recoveredCount++;
        } catch (recoverErr: any) {
          await this.orderRepository.failWebhookEvent(stale.event_id, leaseToken, recoverErr?.message);
        }
      }
      return recoveredCount;
    } catch (err: any) {
      logger.error(`[CRON MAINT] Error in recoverStaleWebhookDeliveries: ${err?.message}`);
      return 0;
    }
  }
}

export const cronMaintenance = CronMaintenanceService.getInstance();
