import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { isPgMissingRelation, isPgUniqueViolation } from "./pg-error";

function createPgError(fields: {
  message: string;
  code: string;
  constraint?: string;
  detail?: string;
  table?: string;
}): Error {
  return Object.assign(new Error(fields.message), fields);
}

test("detects PostgreSQL unique violations wrapped in DrizzleQueryError cause", () => {
  const pgError = createPgError({
    message:
      'duplicate key value violates unique constraint "registration_records_ip_unique"',
    code: "23505",
    constraint: "registration_records_ip_unique",
    detail: "Key (ip)=(23.100.107.14) already exists.",
    table: "registration_records",
  });
  const drizzleError = new DrizzleQueryError(
    'insert into "registration_records" ("id", "ip", "username", "created_at") values (default, $1, $2, default)',
    ["23.100.107.14", "pentest_x9"],
    pgError,
  );

  assert.equal(
    isPgUniqueViolation(drizzleError, [
      "registration_records_ip_unique",
      "registration_records.ip",
    ]),
    true,
  );
  assert.equal(
    isPgUniqueViolation(drizzleError, [
      "users_username_unique",
      "users.username",
    ]),
    false,
  );
});

test("detects direct PostgreSQL unique violations for username and invite code constraints", () => {
  const usernameDup = createPgError({
    message: 'duplicate key value violates unique constraint "users_username_unique"',
    code: "23505",
    constraint: "users_username_unique",
  });
  const inviteDup = new DrizzleQueryError(
    'insert into "users" ...',
    [],
    createPgError({
      message: 'duplicate key value violates unique constraint "users_invite_code_unique"',
      code: "23505",
      constraint: "users_invite_code_unique",
    }),
  );

  assert.equal(
    isPgUniqueViolation(usernameDup, ["users_username_unique", "users.username"]),
    true,
  );
  assert.equal(
    isPgUniqueViolation(inviteDup, [
      "users_invite_code_unique",
      "users.invite_code",
    ]),
    true,
  );
  assert.equal(isPgUniqueViolation(new Error("boom"), ["users.username"]), false);
});

test("detects missing relation 42P01 both directly and via DrizzleQueryError cause", () => {
  const pgMissing = createPgError({
    message: 'relation "image_model_costs" does not exist',
    code: "42P01",
  });
  const wrapped = new DrizzleQueryError(
    'select * from "image_model_costs"',
    [],
    pgMissing,
  );

  assert.equal(isPgMissingRelation(pgMissing), true);
  assert.equal(isPgMissingRelation(wrapped), true);
  assert.equal(isPgMissingRelation(new Error("other")), false);

  const circular: Error & { cause?: unknown } = new Error("loop");
  circular.cause = circular;
  assert.equal(isPgUniqueViolation(circular, ["users.username"]), false);
  assert.equal(isPgMissingRelation(circular), false);
});

test("register route and optional-table services unwrap Drizzle PG errors", () => {
  const registerSource = readFileSync(
    "src/app/api/auth/register/route.ts",
    "utf8",
  );
  const imageCostsSource = readFileSync(
    "src/server/services/image-costs.ts",
    "utf8",
  );
  const modelChannelsSource = readFileSync(
    "src/server/services/model-channels.ts",
    "utf8",
  );

  assert.match(registerSource, /isPgUniqueViolation/);
  assert.doesNotMatch(registerSource, /if\s*\(e\?\.code\s*!==\s*"23505"\)/);
  assert.match(imageCostsSource, /isPgMissingRelation/);
  assert.match(modelChannelsSource, /isPgMissingRelation/);
});
