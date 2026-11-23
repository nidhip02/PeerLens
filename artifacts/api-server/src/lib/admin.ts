import type { Request } from "express";

// ADMIN_EMAILS is a comma-separated list, e.g. "a@cornell.edu, b@cornell.edu".
// It is read on every check so nobody is an admin if it is missing or empty.
function adminEmails(): Set<string> {
  return new Set(
    (process.env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  );
}

// Use this on the server before returning any admin-only data.
export function isAdmin(req: Request): boolean {
  if (!req.isAuthenticated()) return false;
  const email = req.user.email?.trim().toLowerCase();
  if (!email) return false;
  return adminEmails().has(email);
}
