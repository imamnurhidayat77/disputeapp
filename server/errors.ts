/** An error whose message is safe to show the user, with the HTTP status to send. Anything else is logged and reported generically. */
/** `code` lets the client react to one error in a set way (for example ask for a zip password). */
export class HttpError extends Error { constructor(public status: number, msg: string, public code?: string) { super(msg); } }
export const fail = (s: number, m: string): never => { throw new HttpError(s, m); };
