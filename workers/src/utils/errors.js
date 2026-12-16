export class ApiError extends Error {
  constructor(message, code = 'bad-request', status = 400) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}
