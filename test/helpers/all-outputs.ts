import { allow, ask, denyFor } from "../../src/output.js";
import type { HookOutput } from "../../src/types.js";
import {
  MalformedPayloadError, ParseUnsafeError, InvalidConfigError,
  MissingAuthEnvError, ServiceUnavailableError, ActionDeniedError,
  GrantRevokedError, GrantExpiredError, GrantNotActiveError,
} from "../../src/errors.js";

export function allOutputFactoryResults(): HookOutput[] {
  return [
    allow(),
    ask("unrecognized"),
    ask("recognized_unclassified"),
    denyFor(new MalformedPayloadError("x")),
    denyFor(new ParseUnsafeError("x")),
    denyFor(new InvalidConfigError("x")),
    denyFor(new MissingAuthEnvError("x")),
    denyFor(new ServiceUnavailableError("x")),
    denyFor(new ActionDeniedError("x")),
    denyFor(new GrantRevokedError("x")),
    denyFor(new GrantExpiredError("x")),
    denyFor(new GrantNotActiveError("x")),
  ];
}
