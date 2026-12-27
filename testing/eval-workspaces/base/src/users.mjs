export function createUser(id, email) {
  if (!email.includes("@")) throw new Error("invalid email");
  return { id, email, admin: false };
}
