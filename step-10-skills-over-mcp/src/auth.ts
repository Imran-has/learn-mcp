import { SignJWT, jwtVerify } from "jose";

export interface AuthEnv {
  stockroom_auth_db: D1Database;
  BETTER_AUTH_SECRET: string; // reused as JWT secret
  BETTER_AUTH_URL: string;
}

// The claims we put inside every JWT
export interface JwtClaims {
  sub: string;      // userId
  orgId: string;    // organizationId chosen at sign-in
  role: string;     // 'admin' | 'member' — re-checked from DB on every request
  email: string;
}

function secretKey(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/** Sign a JWT that expires in 24 hours. */
export async function signToken(claims: JwtClaims, secret: string): Promise<string> {
  return new SignJWT({ ...claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("24h")
    .sign(secretKey(secret));
}

/** Verify a JWT and return its claims, or null if invalid/expired. */
export async function verifyToken(token: string, secret: string): Promise<JwtClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(secret));
    return payload as unknown as JwtClaims;
  } catch {
    return null;
  }
}

/** Extract the Bearer token from the Authorization header. */
export function extractBearer(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  return header.slice(7);
}

/** Simple password hashing using Web Crypto (SHA-256 + salt). */
export async function hashPassword(password: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(salt + password);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Generate a random ID (URL-safe, 21 chars). */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}
