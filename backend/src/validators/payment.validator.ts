import { z } from 'zod';

export const createOrderValidator = z.object({
  body: z.object({
    order_id: z.string().min(1, 'Order ID is required').optional(),
    receipt: z.string().min(1, 'Receipt is required').optional(),
    // Client-supplied amount and currency are strictly ignored in favor of DB orders.grand_total,
    // but allowed in schema to avoid breaking older frontend clients during migration.
    amount: z.number().optional(),
    currency: z.string().optional(),
  }).refine((data) => data.order_id || data.receipt, {
    message: 'Either order_id or receipt must be provided',
    path: ['order_id'],
  }),
});

export const verifyPaymentValidator = z.object({
  body: z.object({
    order_id: z.string().min(1).optional(),
    razorpay_order_id: z.string().min(1, 'Razorpay order ID is required'),
    razorpay_payment_id: z.string().min(1, 'Razorpay payment ID is required'),
    razorpay_signature: z.string().min(1, 'Razorpay signature is required'),
  }),
});

