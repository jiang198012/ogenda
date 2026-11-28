import { describe, expect, it } from "vitest";
import { isRetryableNetworkError, sharedRetry, withRetry } from "../../src/sync/retry";

describe("sync retry", () => {
  it("retries transient connection failures with injected delays", async () => {
    let calls = 0;
    const attempts: number[] = [];
    const result = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw new Error("net::ERR_CONNECTION_CLOSED");
        return "ok";
      },
      { delays: [10, 20], sleep: async (ms) => attempts.push(ms) },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(attempts).toEqual([10, 20]);
  });

  it("does not retry authentication or validation errors", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new Error("HTTP 401");
        },
        { delays: [0], sleep: async () => {} },
      ),
    ).rejects.toThrow("HTTP 401");
    expect(calls).toBe(1);
    expect(isRetryableNetworkError(new Error("HTTP 401"))).toBe(false);
  });

  it("stops retrying the remaining calendars once one has exhausted its network retries", async () => {
    const retries: number[] = [];
    const retry = sharedRetry({ delays: [10, 20], sleep: async () => {}, onRetry: (attempt) => retries.push(attempt) });
    let first = 0;
    let second = 0;
    await expect(retry(async () => { first++; throw new Error("net::ERR_CONNECTION_CLOSED"); })).rejects.toThrow();
    await expect(retry(async () => { second++; throw new Error("net::ERR_CONNECTION_CLOSED"); })).rejects.toThrow();
    expect(first).toBe(3);
    expect(second).toBe(1);
    expect(retries).toEqual([1, 2]);
  });

  it("keeps retrying later calendars after a non-network failure", async () => {
    const retry = sharedRetry({ delays: [10], sleep: async () => {} });
    await expect(retry(async () => { throw new Error("HTTP 403"); })).rejects.toThrow("HTTP 403");
    let calls = 0;
    const result = await retry(async () => {
      calls++;
      if (calls < 2) throw new Error("network down");
      return "ok";
    });
    expect(result).toBe("ok");
    expect(calls).toBe(2);
  });
});
