/** The part of `navigator.locks` the Web Lock users in this package (and the web app) rely on. */
export type LockManagerLike = {
  request<T>(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T>;
};
