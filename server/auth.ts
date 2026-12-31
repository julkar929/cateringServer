import crypto from 'node:crypto';
import type { Request } from 'express';
import { betterAuth } from 'better-auth';
import { mongodbAdapter } from 'better-auth/adapters/mongodb';
import { toNodeHandler } from 'better-auth/node';
import { jwt } from 'better-auth/plugins';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { db, saveStore } from './db.ts';
import { store } from './store.ts';

const url = () => (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
export let authHandler: ReturnType<typeof toNodeHandler>;
let jwks: ReturnType<typeof createRemoteJWKSet>;

export function initAuth(): void {
  if (!process.env.BETTER_AUTH_SECRET) throw new Error('BETTER_AUTH_SECRET is required');
  const auth = betterAuth({
    baseURL: url(), basePath: '/api/ba', secret: process.env.BETTER_AUTH_SECRET,
    database: mongodbAdapter(db()),
    emailAndPassword: { enabled: true, minPasswordLength: 8 },
    socialProviders: { google: {
      clientId: process.env.GOOGLE_CLIENT_ID || '', clientSecret: process.env.GOOGLE_CLIENT_SECRET || '' } },
    plugins: [jwt({ jwt: { issuer: url(), audience: url(), expirationTime: '15m' } })],
  });
  authHandler = toNodeHandler(auth);
  jwks = createRemoteJWKSet(new URL(`${url()}/api/ba/jwks`));
}

// Verifies the Bearer token and returns the CaterPro profile. The role always comes from the database.
export async function profileFromRequest(req: Request) {
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  if (!token) return null;
  const payload: any = await jwtVerify(token, jwks, { issuer: url(), audience: url() })
    .then((r) => r.payload, () => null);
  if (!payload?.sub || !payload.email) return null;
  const email = String(payload.email).toLowerCase();
  const verified = payload.emailVerified === true;
  let user: any = store.users.find((u: any) => u.authId === payload.sub)
    ?? store.users.find((u) => u.email.toLowerCase() === email);
  let changed = false;
  if (!user) {
    user = { id: crypto.randomUUID(), authId: payload.sub, name: payload.name, email, role: 'customer',
      isActive: true, createdAt: new Date().toISOString(), passwordHash: '' };
    store.users.push(user);
    changed = true;
  } else if (!user.authId) {
    if (!verified) return null; // an unverified signup cannot claim an existing profile
    user.authId = payload.sub;
    changed = true;
  } else if (user.authId !== payload.sub) return null;
  if (verified && email === process.env.ADMIN_EMAIL?.toLowerCase() && user.role !== 'admin') {
    user.role = 'admin';
    changed = true;
  }
  if (changed) await saveStore();
  // Admin and manager access requires a verified (Google) email.
  if (!user.isActive || (user.role !== 'customer' && !verified)) return null;
  return user;
}
