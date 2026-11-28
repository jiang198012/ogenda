/** 网络同步失败时使用有限次数的退避重试，避免把瞬态连接错误直接暴露给用户。 */
export interface RetryOptions {
  delays?: number[];
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (attempt: number, delay: number, error: unknown) => void;
  shouldRetry?: (error: unknown) => boolean;
}

const DEFAULT_DELAYS = [1000, 3000];
const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function isRetryableNetworkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ERR_CONNECTION_(?:CLOSED|RESET|REFUSED)|ECONN(?:RESET|REFUSED|ABORTED)|ETIMEDOUT|ENOTFOUND|network|fetch failed|failed to fetch|timeout/i.test(
    message,
  );
}

export async function withRetry<T>(operation: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const delays = options.delays ?? DEFAULT_DELAYS;
  const sleep = options.sleep ?? realSleep;
  const shouldRetry = options.shouldRetry ?? isRetryableNetworkError;
  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= delays.length || !shouldRetry(error)) throw error;
      const delay = delays[attempt++];
      options.onRetry?.(attempt, delay, error);
      await sleep(delay);
    }
  }
}

/**
 * 多个日历共用的重试:某个日历的网络错误重试用尽后,本轮其余日历只试一次不再重试——
 * 网络多半整体不通,逐个日历再等一轮只会让提示和等待时间按日历数成倍增加。
 */
export function sharedRetry(options: RetryOptions = {}): <T>(operation: () => Promise<T>) => Promise<T> {
  const shouldRetry = options.shouldRetry ?? isRetryableNetworkError;
  let networkExhausted = false;
  return async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await withRetry(operation, networkExhausted ? { ...options, delays: [] } : options);
    } catch (error) {
      if (shouldRetry(error)) networkExhausted = true;
      throw error;
    }
  };
}
