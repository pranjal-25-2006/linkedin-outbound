export class ApiError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 429
  readonly details?: string[]
  constructor(status: ApiError['status'], message: string, details?: string[]) {
    super(message)
    this.status = status
    this.details = details
  }
}
