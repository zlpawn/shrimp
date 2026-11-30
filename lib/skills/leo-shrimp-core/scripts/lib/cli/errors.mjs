export const EXIT = Object.freeze({
  OK: 0,
  INTERNAL: 1,
  USAGE: 2,
  NOT_FOUND: 3,
  CONFLICT: 4,
  RUNTIME: 6,
});

const EXIT_BY_TYPE = {
  usage: EXIT.USAGE,
  validation: EXIT.USAGE,
  not_found: EXIT.NOT_FOUND,
  conflict: EXIT.CONFLICT,
  runtime: EXIT.RUNTIME,
  internal: EXIT.INTERNAL,
};

export class CliError extends Error {
  constructor({ type = "usage", code = "cli_error", message, hint, fields, details } = {}) {
    super(message || code);
    this.name = "CliError";
    this.type = type;
    this.code = code;
    this.hint = hint;
    this.fields = fields;
    this.details = details;
  }

  get exitCode() {
    return EXIT_BY_TYPE[this.type] ?? EXIT.INTERNAL;
  }

  toJSON() {
    return {
      type: this.type,
      code: this.code,
      message: this.message,
      ...(this.hint ? { hint: this.hint } : {}),
      ...(this.fields?.length ? { fields: this.fields } : {}),
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function toCliError(error) {
  if (error instanceof CliError) return error;
  // Config validation failures carry per-field issues; surface them as one message.
  if (error?.code === "invalid_gateway_config" && Array.isArray(error.issues)) {
    return new CliError({
      type: "validation",
      code: error.code,
      message: error.issues.map((issue) => issue.message).join("\n") || error.message,
      details: error.issues,
    });
  }
  return new CliError({
    type: "internal",
    code: error?.code || "internal_error",
    message: error?.message || String(error),
  });
}
