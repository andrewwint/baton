import { randomUUID } from "node:crypto";

const sessions = new Map();

export function signIn(user) {
  const token = randomUUID();
  sessions.set(token, { userId: user.id });
  return token;
}

export function currentUserId(token) {
  return sessions.get(token)?.userId ?? null;
}

export function signOut(token) {
  sessions.delete(token);
}
