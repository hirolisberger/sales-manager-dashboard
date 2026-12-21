import "server-only";
import { awsRuntime } from "./aws-runtime";
import { webSessions } from "./session-store";

export function sessions() {
  return process.env.APP_ENV === "aws" ? awsRuntime().sessions : webSessions;
}
export const apiFetch: typeof fetch = (input, init) =>
  (process.env.APP_ENV === "aws" ? awsRuntime().fetch : fetch)(input, init);
