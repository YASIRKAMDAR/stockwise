import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse, type RegistrationResponseJSON, type AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { Db } from '../db/pool.ts';
import { withTx } from '../db/pool.ts';
import type { Config } from '../config.ts';
import { err } from '../errors.ts';
import { parse, requireActor } from '../app.ts';
import { createSession, SESSION_COOKIE } from '../auth/auth.ts';

const responseSchema = z.object({
  challenge: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/),
  response: z.object({ id: z.string().min(1).max(2048) }).passthrough(),
});
const version = (hash: string) => createHash('sha256').update(hash).digest('hex');

export function registerPasskeyRoutes(app: FastifyInstance, db: Db, cfg: Config) {
  // Never derive the RP ID or origin from an incoming Host header.
  const url = new URL(process.env.PASSKEY_ORIGIN || (cfg.NODE_ENV === 'production' ? 'https://stockwise-ten-ivory.vercel.app' : 'http://localhost:5173'));
  const origin = url.origin, rpID = url.hostname;
  const limit = { config: { rateLimit: { max: cfg.AUTH_RATE_LIMIT_PER_MIN, timeWindow: '1 minute' } } };
  const fail = () => err('UNAUTHENTICATED', 'Passkey verification failed. Sign in with your usual credentials.');
  const checkOrigin = (req: FastifyRequest) => {
    if (req.headers.origin !== origin) throw err('FORBIDDEN', 'Passkeys are unavailable on this address');
  };
  async function remember(challenge: string, purpose: 'register' | 'login', sessionId: string | null) {
    await db.query('DELETE FROM passkey_challenges WHERE expires_at <= now()');
    await db.query("INSERT INTO passkey_challenges(challenge,purpose,session_id,expires_at) VALUES ($1,$2,$3,now()+interval '3 minutes')", [challenge,purpose,sessionId]);
  }
  async function consume(challenge: string, purpose: 'register' | 'login', sessionId: string | null) {
    const r = await db.query('DELETE FROM passkey_challenges WHERE challenge=$1 AND purpose=$2 AND session_id IS NOT DISTINCT FROM $3::uuid AND expires_at>now() RETURNING challenge', [challenge,purpose,sessionId]);
    if (!r.rowCount) throw fail();
  }
  async function eligibleRegistration(req: FastifyRequest) {
    checkOrigin(req);
    const actor = requireActor(req);
    if (actor.deviceId) throw err('FORBIDDEN', 'Shared hotel devices must use individual sign-in');
    const s = await db.query("SELECT 1 FROM sessions WHERE id=$1 AND revoked_at IS NULL AND expires_at>now() AND passkey_credential_id IS NULL AND created_at>now()-interval '5 minutes'", [actor.sessionId]);
    if (!s.rowCount) throw err('FORBIDDEN', 'Sign in again before managing passkeys');
    const user = (await db.query('SELECT * FROM users WHERE id=$1 AND active', [actor.userId])).rows[0];
    const hash = actor.authMethod === 'PIN' ? user?.pin_hash : user?.password_hash;
    if (!hash) throw fail();
    return { actor, user, hash: hash as string };
  }
  app.post('/auth/passkeys/register/options', limit, async (req) => {
    const { actor } = await eligibleRegistration(req);
    parse(z.object({ personalDevice: z.literal(true) }), req.body);
    const existing = await db.query('SELECT credential_id FROM passkey_credentials WHERE user_id=$1', [actor.userId]);
    const options = await generateRegistrationOptions({
      rpName: 'Stockwise', rpID, userID: new TextEncoder().encode(actor.userId),
      userName: actor.employeeCode, userDisplayName: actor.displayName,
      attestationType: 'none', timeout: 120000,
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
      excludeCredentials: existing.rows.map(r => ({ id: r.credential_id })),
    });
    await remember(options.challenge, 'register', actor.sessionId);
    return options;
  });
  app.post('/auth/passkeys/register/verify', limit, async (req) => {
    const { actor, hash } = await eligibleRegistration(req);
    const b = parse(responseSchema, req.body);
    await consume(b.challenge, 'register', actor.sessionId);
    const result = await verifyRegistrationResponse({ response: b.response as unknown as RegistrationResponseJSON, expectedChallenge: b.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }).catch(() => { throw fail(); });
    if (!result.verified || !result.registrationInfo) throw fail();
    const c = result.registrationInfo.credential;
    await db.query('INSERT INTO passkey_credentials(credential_id,user_id,public_key,counter,auth_method,secret_version) VALUES ($1,$2,$3,$4,$5,$6)', [c.id,actor.userId,Buffer.from(c.publicKey),c.counter,actor.authMethod,version(hash)]);
    return { ok: true };
  });
  app.post('/auth/passkeys/login/options', limit, async (req) => {
    checkOrigin(req);
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', timeout: 120000 });
    await remember(options.challenge, 'login', null);
    return options;
  });
  app.post('/auth/passkeys/login/verify', limit, async (req, reply) => {
    checkOrigin(req);
    const b = parse(responseSchema, req.body);
    await consume(b.challenge, 'login', null);
    const session = await withTx(db, async tx => {
      const c = (await tx.query('SELECT p.*,u.active,u.locked_until,u.org_role,u.pin_hash,u.password_hash,u.organization_id FROM passkey_credentials p JOIN users u ON u.id=p.user_id WHERE p.credential_id=$1 FOR UPDATE OF p,u', [b.response.id])).rows[0];
      if (!c?.active || (c.locked_until && new Date(c.locked_until)>new Date())) throw fail();
      const hash = c.auth_method === 'PIN' ? c.pin_hash : c.password_hash;
      if (!hash || version(hash)!==c.secret_version) throw fail();
      const result = await verifyAuthenticationResponse({ response: b.response as unknown as AuthenticationResponseJSON, expectedChallenge: b.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true, credential: { id: c.credential_id, publicKey: new Uint8Array(c.public_key), counter: Number(c.counter) } }).catch(() => { throw fail(); });
      if (!result.verified) throw fail();
      const response = b.response as unknown as AuthenticationResponseJSON;
      if (response.response.userHandle !== Buffer.from(c.user_id).toString('base64url')) throw fail();
      const role = c.auth_method === 'PIN' ? 'STAFF' : 'MANAGER';
      const membership = await tx.query('SELECT m.hotel_id FROM hotel_memberships m JOIN hotels h ON h.id=m.hotel_id WHERE m.user_id=$1 AND m.role=$2 AND h.active ORDER BY h.code LIMIT 1', [c.user_id,role]);
      if (!membership.rowCount && !(c.auth_method === 'PASSWORD' && c.org_role === 'OWNER')) throw fail();
      await tx.query('UPDATE passkey_credentials SET counter=$2 WHERE credential_id=$1', [c.credential_id,result.authenticationInfo.newCounter]);
      await tx.query("INSERT INTO audit_events(organization_id,actor_user_id,action,entity_type,entity_id,details) VALUES ($1,$2,'LOGIN_PASSKEY','user',$2,'{}')", [c.organization_id,c.user_id]);
      return createSession(tx,cfg,c.user_id,c.auth_method,null,membership.rows[0]?.hotel_id ?? null,c.credential_id);
    });
    reply.setCookie(SESSION_COOKIE,session.token,{path:'/',httpOnly:true,sameSite:'strict',secure:cfg.NODE_ENV==='production',signed:true,maxAge:session.maxAgeSeconds});
    return { ok:true };
  });
  app.post('/auth/passkeys/revoke-all', limit, async (req) => {
    const { actor } = await eligibleRegistration(req);
    await withTx(db, async tx => {
      await tx.query('DELETE FROM passkey_credentials WHERE user_id=$1',[actor.userId]);
      await tx.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND passkey_credential_id IS NOT NULL AND revoked_at IS NULL',[actor.userId]);
    });
    return { ok:true };
  });
}
