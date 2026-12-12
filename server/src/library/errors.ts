export class NotFoundError extends Error {
  readonly code = 'NOT_FOUND';
  override name = 'NotFoundError';
}

export class ConflictError extends Error {
  readonly code = 'CONFLICT';
  override name = 'ConflictError';
}

export class ValidationError extends Error {
  readonly code = 'VALIDATION';
  override name = 'ValidationError';
}
