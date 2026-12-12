"use client";
// Single-flight mutation wrapper for the seller console. Buttons disable and spin while the
// request is in the air, and the toast fires only once the gateway has answered — never
// optimistically. Every seller write (orders, stock, menus, pricing, ads, prescriptions, returns,
// reviews) goes through here so a double tap cannot send two writes.
import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";

export interface SellerMutationOptions<TResult> {
  /** Toast copy on success; a function receives the result. */
  success?: string | ((result: TResult) => string);
  /** Runs after a successful write (refetch, cache update). */
  onSuccess?: (result: TResult) => void;
  /** Overrides the error title ("Could not save"). */
  errorTitle?: string;
  /**
   * Runs when the write failed, with the error that produced the toast. An optimistic caller uses
   * this (or the `undefined` return of `run`) to roll its mirrored state back and show an inline
   * error, instead of leaving a switch looking like it silently reverted.
   */
  onError?: (err: unknown) => void;
}

export function useSellerMutation<TArgs extends unknown[], TResult>(
  fn: (...args: TArgs) => Promise<TResult>,
  opts: SellerMutationOptions<TResult> = {},
) {
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const run = useCallback(async (...args: TArgs): Promise<TResult | undefined> => {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    setPending(true);
    try {
      const result = await fnRef.current(...args);
      const { success, onSuccess } = optsRef.current;
      if (success) {
        toast.success(typeof success === "function" ? success(result) : success);
      }
      onSuccess?.(result);
      return result;
    } catch (err) {
      const description =
        err instanceof Error && err.message ? err.message : "The server rejected the change.";
      toast.error(optsRef.current.errorTitle ?? "Could not save", { description });
      optsRef.current.onError?.(err);
      return undefined;
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }, []);

  return { run, pending };
}
