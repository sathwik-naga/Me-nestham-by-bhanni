/**
 * Isolated Unit Tests for OTPService.cleanupExpiredOTPs Reliability & Deduplication
 * Run with isolated test env (no live Supabase connection required).
 */
import assert from 'assert';
import { OTPService } from '../modules/otp/otp.service';
import logger from '../utils/logger';

interface MockResponse {
  data?: Array<{ id: string }> | null;
  error?: any;
  throwError?: any;
}

function createMockSupabase(responses: MockResponse[]) {
  let callCount = 0;

  const client = {
    from: (_table: string) => ({
      delete: () => ({
        or: (_filter: string) => ({
          select: async (_cols: string) => {
            const next = responses[Math.min(callCount, responses.length - 1)];
            callCount++;
            if (next.throwError) {
              throw next.throwError;
            }
            return {
              data: next.data ?? null,
              error: next.error ?? null,
            };
          },
        }),
      }),
    }),
  };

  return {
    client: client as any,
    getCallCount: () => callCount,
  };
}

function captureLogs() {
  const warnings: string[] = [];
  const errors: string[] = [];
  const origWarn = logger.warn.bind(logger);
  const origError = logger.error.bind(logger);

  (logger as any).warn = (msg: any) => {
    warnings.push(String(msg));
    return logger;
  };
  (logger as any).error = (msg: any) => {
    errors.push(String(msg));
    return logger;
  };

  return {
    warnings,
    errors,
    restore: () => {
      (logger as any).warn = origWarn;
      (logger as any).error = origError;
    },
  };
}

async function runTests() {
  console.log('🧪 Running OTP Cleanup Reliability Tests...\n');

  // Test 1: Transient Cloudflare 526 followed by success + sanitized logging
  {
    const delays: number[] = [];
    const logs = captureLogs();
    try {
      const mock = createMockSupabase([
        {
          error: {
            status: 526,
            message:
              '<html><body>Cloudflare 526 Invalid SSL certificate</body></html> apikey=supersecret eyJhbGciOiJIUzI1NiJ9.payload.sig',
          },
        },
        { data: [{ id: 'otp-1' }, { id: 'otp-2' }] },
      ]);

      const service = new OTPService({
        dbClient: mock.client,
        scheduleCleanup: false,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
      });

      const deleted = await service.cleanupExpiredOTPs();
      assert.strictEqual(deleted, 2, 'Should succeed and return deleted count on retry');
      assert.strictEqual(mock.getCallCount(), 2, 'Should retry once after transient 526');
      assert.strictEqual(delays.length, 1, 'Should wait once between attempts');
      assert.ok(delays[0] >= 1000 && delays[0] < 1250, `Expected jittered ~1000ms delay, got ${delays[0]}`);
      assert.strictEqual(logs.errors.length, 0, 'Recovered transient error must not log final error');
      assert.strictEqual(logs.warnings.length, 1, 'Transient 526 must emit structured warning');

      const warnMsg = logs.warnings[0];
      assert.ok(warnMsg.includes('"httpStatus":526'), 'Warning must include httpStatus 526');
      assert.ok(warnMsg.includes('"operation":"cleanup_expired_email_otps"'), 'Warning must include operation name');
      assert.ok(!warnMsg.includes('<html>'), 'Must strip raw HTML tags from logs');
      assert.ok(!warnMsg.includes('supersecret'), 'Must redact apikey query secrets');
      assert.ok(!warnMsg.includes('eyJhbGciOi'), 'Must redact JWT strings');
      console.log('  ✅ Test 1: Transient Cloudflare 526 retried with backoff & sanitized logs, succeeded on attempt 2');
    } finally {
      logs.restore();
    }
  }

  // Test 2: Persistent Cloudflare 526 exhausts max 3 attempts and returns 0 safely
  {
    const delays: number[] = [];
    const logs = captureLogs();
    try {
      const persistent526 = {
        error: {
          message: 'Cloudflare 526 Invalid SSL certificate',
        },
      };
      const mock = createMockSupabase([persistent526, persistent526, persistent526]);

      const service = new OTPService({
        dbClient: mock.client,
        scheduleCleanup: false,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
      });

      const deleted = await service.cleanupExpiredOTPs();
      assert.strictEqual(deleted, 0, 'Must return 0 safely after exhausting retries');
      assert.strictEqual(mock.getCallCount(), 3, 'Must execute exactly 3 attempts');
      assert.strictEqual(delays.length, 2, 'Must apply 2 backoff sleeps across 3 attempts');
      assert.ok(delays[0] >= 1000 && delays[0] < 1250);
      assert.ok(delays[1] >= 2000 && delays[1] < 2250);
      assert.strictEqual(logs.warnings.length, 2);
      assert.strictEqual(logs.errors.length, 1);
      assert.ok(logs.errors[0].includes('"attempt":3'));
      assert.ok(logs.errors[0].includes('"httpStatus":526'));
      console.log('  ✅ Test 2: Persistent 526 stopped at 3 attempts with exponential backoff and returned 0 safely');
    } finally {
      logs.restore();
    }
  }

  // Test 3: Non-retryable 401 and 403 responses never retry and return 0 immediately
  for (const status of [401, 403]) {
    const delays: number[] = [];
    const logs = captureLogs();
    try {
      const mock = createMockSupabase([
        { error: { status, message: `Unauthorized (${status})` } },
        { data: [{ id: 'should-not-run' }] },
      ]);

      const service = new OTPService({
        dbClient: mock.client,
        scheduleCleanup: false,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
      });

      const deleted = await service.cleanupExpiredOTPs();
      assert.strictEqual(deleted, 0);
      assert.strictEqual(mock.getCallCount(), 1, `HTTP ${status} must not be retried`);
      assert.strictEqual(delays.length, 0);
      assert.strictEqual(logs.warnings.length, 0);
      assert.strictEqual(logs.errors.length, 1);
      assert.ok(logs.errors[0].includes('"retryable":false'));
      console.log(`  ✅ Test 3 (${status}): Non-retryable HTTP ${status} aborted immediately without retrying`);
    } finally {
      logs.restore();
    }
  }

  // Test 4: Thrown network timeout (ETIMEDOUT) followed by success
  {
    const delays: number[] = [];
    const logs = captureLogs();
    try {
      const timeoutErr = Object.assign(new Error('fetch failed: network timeout'), { code: 'ETIMEDOUT' });
      const mock = createMockSupabase([
        { throwError: timeoutErr },
        { data: [{ id: 'otp-99' }] },
      ]);

      const service = new OTPService({
        dbClient: mock.client,
        scheduleCleanup: false,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
      });

      const deleted = await service.cleanupExpiredOTPs();
      assert.strictEqual(deleted, 1);
      assert.strictEqual(mock.getCallCount(), 2);
      assert.strictEqual(delays.length, 1);
      assert.ok(logs.warnings[0].includes('"errorCode":"ETIMEDOUT"'));
      console.log('  ✅ Test 4: Network timeout (ETIMEDOUT) retried and succeeded on attempt 2');
    } finally {
      logs.restore();
    }
  }

  // Test 5: Timer start, duplicate prevention across multiple OTPService instances, and concurrent coalescing
  {
    const origSetInterval = global.setInterval;
    let intervalCallCount = 0;

    (global as any).setInterval = (fn: (...args: any[]) => void, ms?: number) => {
      intervalCallCount++;
      return origSetInterval(fn, ms);
    };

    try {
      OTPService.stopScheduledCleanup();
      const mock = createMockSupabase([{ data: [{ id: 'otp-concurrent' }] }]);
      const s1 = new OTPService({ dbClient: mock.client, scheduleCleanup: true });
      const s2 = new OTPService({ dbClient: mock.client, scheduleCleanup: true });
      const s3 = new OTPService({ dbClient: mock.client, scheduleCleanup: true });

      assert.strictEqual(intervalCallCount, 1, '3 OTPService instances must create at most 1 scheduled cleanup timer');

      const [r1, r2, r3] = await Promise.all([
        s1.cleanupExpiredOTPs(),
        s2.cleanupExpiredOTPs(),
        s3.cleanupExpiredOTPs(),
      ]);
      assert.strictEqual(r1, 1);
      assert.strictEqual(r2, 1);
      assert.strictEqual(r3, 1);
      assert.strictEqual(mock.getCallCount(), 1, 'Concurrent cleanup calls must coalesce into 1 DB execution');
      console.log('  ✅ Test 5: Multiple OTPService instances share 1 cleanup timer and coalesce concurrent calls');
    } finally {
      OTPService.stopScheduledCleanup();
      (global as any).setInterval = origSetInterval;
    }
  }

  // Test 6: Controlled timer stop and restart lifecycle
  {
    const origSetInterval = global.setInterval;
    const origClearInterval = global.clearInterval;
    let startCount = 0;
    let clearCount = 0;

    (global as any).setInterval = (fn: (...args: any[]) => void, ms?: number) => {
      startCount++;
      return origSetInterval(fn, ms);
    };
    (global as any).clearInterval = (handle: any) => {
      clearCount++;
      return origClearInterval(handle);
    };

    try {
      OTPService.stopScheduledCleanup();
      new OTPService({ scheduleCleanup: true });
      assert.strictEqual(startCount, 1, 'Initial start must register 1 timer');

      OTPService.stopScheduledCleanup();
      assert.strictEqual(clearCount, 1, 'stopScheduledCleanup must clear active timer once');

      // Calling stop again when already stopped must be an idempotent no-op
      OTPService.stopScheduledCleanup();
      assert.strictEqual(clearCount, 1, 'Repeated stopScheduledCleanup must be a no-op');

      // Restarting via startScheduledCleanup or new instance must register a fresh timer
      OTPService.startScheduledCleanup();
      assert.strictEqual(startCount, 2, 'Restart after stop must register a fresh timer');

      OTPService.stopScheduledCleanup();
      assert.strictEqual(clearCount, 2);
      console.log('  ✅ Test 6: stopScheduledCleanup cleanly stops timer, stays idempotent, and permits restart');
    } finally {
      OTPService.stopScheduledCleanup();
      (global as any).setInterval = origSetInterval;
      (global as any).clearInterval = origClearInterval;
    }
  }

  // Test 7: Stopping timer mid-flight does not cancel or corrupt an active cleanup promise
  {
    let resolveDeferred!: (val: { data: Array<{ id: string }>; error: null }) => void;
    let dbCalls = 0;
    const slowMockClient = {
      from: () => ({
        delete: () => ({
          or: () => ({
            select: () => {
              dbCalls++;
              return new Promise((resolve) => {
                resolveDeferred = resolve;
              });
            },
          }),
        }),
      }),
    } as any;

    try {
      OTPService.startScheduledCleanup();
      const s1 = new OTPService({ dbClient: slowMockClient, scheduleCleanup: false });
      const s2 = new OTPService({ dbClient: slowMockClient, scheduleCleanup: false });

      const activePromise1 = s1.cleanupExpiredOTPs();
      const activePromise2 = s2.cleanupExpiredOTPs();

      // Stop scheduled timer while cleanup promise is still awaiting DB response
      OTPService.stopScheduledCleanup();

      // Now finish the deferred DB delete
      resolveDeferred({ data: [{ id: 'otp-a' }, { id: 'otp-b' }, { id: 'otp-c' }], error: null });

      const [res1, res2] = await Promise.all([activePromise1, activePromise2]);
      assert.strictEqual(dbCalls, 1, 'Coalesced in-flight calls must invoke DB only once');
      assert.strictEqual(res1, 3, 'Active cleanup promise must still resolve cleanly after timer stop');
      assert.strictEqual(res2, 3, 'Coalesced second caller must also resolve cleanly after timer stop');
      console.log('  ✅ Test 7: Stopping timer does not cancel or corrupt active/coalesced cleanup promises');
    } finally {
      OTPService.stopScheduledCleanup();
    }
  }

  console.log('\n🎉 All OTP Cleanup Reliability Tests Passed!');
}

runTests().catch((err) => {
  console.error('❌ Test failure:', err);
  process.exit(1);
});
