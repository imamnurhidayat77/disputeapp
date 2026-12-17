/** An error whose message is safe to show the user, with the HTTP status to send. Anything else is logged and reported generically. */
export class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
export const fail = (s: number, m: string): never => { throw new HttpError(s, m); };
