/** Shared by every check-in flow's server action to decide whether a thrown
 * error was a transient network/connectivity failure (worth letting the
 * client retry) versus a genuine server/validation error. Kept out of any
 * "use server" file since Next.js requires every export of such a file to
 * be an async function. */
export function isConnectivityError(error: unknown): boolean {
  const value = error as { name?: string; message?: string; status?: number } | null;
  if (!value) return false;
  if (typeof value.status === "number") return false;
  const text = `${value.name ?? ""} ${value.message ?? ""}`.toLowerCase();
  return value.name === "TypeError" || /network|fetch|timed out|timeout|offline|aborted|connection/.test(text);
}
