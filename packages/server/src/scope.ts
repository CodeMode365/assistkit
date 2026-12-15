import { ValidationError } from "@assistkit/core";

/**
 * The identity of the caller, resolved by trusted server code (an `authenticate` hook or the
 * application calling the assistant directly). Never constructed from request bodies.
 */
export interface Principal {
  readonly userId: string;
  readonly tenantId?: string | undefined;
  readonly roles?: readonly string[] | undefined;
  readonly permissions?: readonly string[] | undefined;
  /** Arbitrary trusted attributes, e.g. plan or locale. */
  readonly attributes?: Readonly<Record<string, unknown>> | undefined;
}

/** Storage partition. Every store operation is scoped by both fields. */
export interface Scope {
  readonly tenantId: string;
  readonly userId: string;
}

export const DEFAULT_TENANT = "default";
export const ANONYMOUS_USER = "anonymous";

const SCOPE_PART = /^[A-Za-z0-9_.:@-]{1,200}$/;

function checkPart(value: string, field: string): string {
  if (!SCOPE_PART.test(value)) {
    throw new ValidationError(`Invalid ${field}: use 1-200 characters from A-Z a-z 0-9 _ . : @ -`, {
      issues: [{ path: field, message: "Invalid identifier" }],
      expose: false,
    });
  }
  return value;
}

export function scopeOf(principal: Principal | undefined, defaultTenant = DEFAULT_TENANT): Scope {
  if (!principal) return { tenantId: defaultTenant, userId: ANONYMOUS_USER };
  return {
    tenantId: checkPart(principal.tenantId ?? defaultTenant, "tenantId"),
    userId: checkPart(principal.userId, "userId"),
  };
}

export function sameScope(a: Scope, b: Scope): boolean {
  return a.tenantId === b.tenantId && a.userId === b.userId;
}
