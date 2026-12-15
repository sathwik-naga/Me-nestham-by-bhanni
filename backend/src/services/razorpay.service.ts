import Razorpay from 'razorpay';
import crypto from 'crypto';
import env from '../config/env';
import logger from '../utils/logger';
import { AppError } from '../middleware/error';

export interface RazorpayOrder {
  id: string;
  amount: number | string;
  currency: string;
  receipt?: string;
  status: string;
}

export interface RazorpayPaymentEntity {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
  method?: string;
  email?: string;
  contact?: string;
  fee?: number;
  tax?: number;
  error_code?: string;
  error_description?: string;
}

export class RazorpayService {
  private razorpay: Razorpay;

  constructor() {
    const keyId = env.RAZORPAY_KEY_ID || 'rzp_test_placeholder';
    const keySecret = env.RAZORPAY_KEY_SECRET || 'razorpay_secret_placeholder';

    this.razorpay = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });
  }

  /**
   * Create order in Razorpay
   */
  async createRazorpayOrder(amount: number, currency: string, receipt: string): Promise<RazorpayOrder> {
    try {
      if (!env.RAZORPAY_KEY_SECRET && process.env.NODE_ENV === 'production') {
        throw new AppError('Razorpay credentials missing in production environment', 500);
      }

      logger.info(`Creating Razorpay order. Amount: ${amount}, Currency: ${currency}, Receipt: ${receipt}`);

      const options = {
        amount, // in paise
        currency,
        receipt,
      };

      const order = await this.razorpay.orders.create(options);
      logger.info(`Razorpay order created successfully. ID: ${order.id}`);
      return order as RazorpayOrder;
    } catch (err: unknown) {
      if (err instanceof AppError) throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to create Razorpay order: ${errMsg}`);
      throw new AppError('Failed to initialize transaction with payment provider', 500);
    }
  }

  /**
   * Fetch order from Razorpay to check status and avoid duplicate order creation
   */
  async fetchRazorpayOrder(orderId: string): Promise<RazorpayOrder | null> {
    try {
      logger.info(`Fetching Razorpay order ${orderId}`);
      const order = await this.razorpay.orders.fetch(orderId);
      return order as RazorpayOrder;
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn(`Failed to fetch Razorpay order ${orderId}: ${errMsg}`);
      return null;
    }
  }

  /**
   * Fetch payment entity from Razorpay to verify captured state and amount
   */
  async fetchPayment(paymentId: string): Promise<RazorpayPaymentEntity> {
    try {
      logger.info(`Fetching payment details from Razorpay for Payment ID: ${paymentId}`);
      const payment = await this.razorpay.payments.fetch(paymentId);
      return payment as unknown as RazorpayPaymentEntity;
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to fetch payment details from Razorpay for ${paymentId}: ${errMsg}`);
      throw new AppError('Failed to fetch payment details from payment gateway', 502);
    }
  }

  /**
   * Verify signature of payment confirmation using timing-safe comparison
   */
  verifyPaymentSignature(orderId: string, paymentId: string, signature: string): boolean {
    try {
      logger.info(`Verifying payment signature for Order: ${orderId}, Payment: ${paymentId}`);

      const keySecret = env.RAZORPAY_KEY_SECRET;
      if (!keySecret) {
        logger.error('Signature verification blocked: RAZORPAY_KEY_SECRET is not configured');
        return false;
      }

      const expectedSignature = crypto
        .createHmac('sha256', keySecret)
        .update(`${orderId}|${paymentId}`)
        .digest('hex');

      const expectedBuf = Buffer.from(expectedSignature, 'utf-8');
      const signatureBuf = Buffer.from(signature, 'utf-8');

      if (expectedBuf.length !== signatureBuf.length) {
        logger.warn(`Signature length mismatch for Order: ${orderId}`);
        return false;
      }

      const isVerified = crypto.timingSafeEqual(expectedBuf, signatureBuf);
      if (isVerified) {
        logger.info(`Signature verification succeeded for Order: ${orderId}`);
      } else {
        logger.warn(`Signature verification failed for Order: ${orderId}`);
      }
      return isVerified;
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error(`Error during signature verification: ${errMsg}`);
      return false;
    }
  }

  /**
   * Validate webhook signature from Razorpay.
   * Fails closed if RAZORPAY_WEBHOOK_SECRET is unset.
   */
  verifyWebhookSignature(body: string, signature: string): boolean {
    try {
      logger.info(`Verifying Razorpay webhook signature`);

      const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET;
      if (!webhookSecret) {
        logger.error('CRITICAL: RAZORPAY_WEBHOOK_SECRET is missing. Webhook verification failed closed.');
        throw new AppError('Server configuration error: Webhook secret is not configured', 500);
      }

      const expectedSignature = crypto
        .createHmac('sha256', webhookSecret)
        .update(body)
        .digest('hex');

      const expectedBuf = Buffer.from(expectedSignature, 'utf-8');
      const signatureBuf = Buffer.from(signature, 'utf-8');

      if (expectedBuf.length !== signatureBuf.length) {
        logger.warn('Webhook signature length mismatch');
        return false;
      }

      const isVerified = crypto.timingSafeEqual(expectedBuf, signatureBuf);
      if (isVerified) {
        logger.info('Webhook signature verified successfully');
      } else {
        logger.warn('Webhook signature verification failed');
      }
      return isVerified;
    } catch (err: unknown) {
      if (err instanceof AppError) throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error(`Error verifying webhook signature: ${errMsg}`);
      return false;
    }
  }
}
