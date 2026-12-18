export class HttpError extends Error {
  constructor(public status: number, message: string, public code = "error") {
    super(message);
  }
}
export const badRequest = (m: string) => new HttpError(400, m, "bad_request");
export const unauthorized = (m = "Please sign in") => new HttpError(401, m, "unauthorized");
export const forbidden = (m = "You don't have access to this") => new HttpError(403, m, "forbidden");
export const notFound = (m = "Not found") => new HttpError(404, m, "not_found");
export const conflict = (m: string) => new HttpError(409, m, "conflict");
export const tooMany = (m: string) => new HttpError(429, m, "too_many");
export const moduleOff = (name: string) => new HttpError(403, `${name} is switched off for this restaurant`, "module_disabled");
