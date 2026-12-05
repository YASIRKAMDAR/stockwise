import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client, setupWorld, staffClient, pwClient, type World } from './helpers.ts';

describe('passkey security boundaries', () => {
  let w: World;
  const headers = { origin: 'http://localhost:5173' };
  beforeEach(async () => { w = await setupWorld(); });
  afterEach(async () => { await w.app.close(); await w.db.end(); });
  it('requires a valid signed-in session, recent primary authentication, and personal device consent', async () => {
    const anon = new Client(w.app);
    expect((await anon.req('POST','/auth/passkeys/register/options',{personalDevice:true},{headers})).status).toBe(401);
    const shared = await staffClient(w,'S1A',0);
    expect((await shared.req('POST','/auth/passkeys/register/options',{personalDevice:true},{headers})).status).toBe(403);
    const owner = await pwClient(w,'OWNER');
    expect((await owner.req('POST','/auth/passkeys/register/options',{personalDevice:false},{headers})).status).toBe(400);
    const options = await owner.req('POST','/auth/passkeys/register/options',{personalDevice:true},{headers});
    expect(options.status).toBe(200);
    expect(options.body.authenticatorSelection.userVerification).toBe('required');
    await w.db.query("UPDATE sessions SET created_at=now()-interval '6 minutes' WHERE user_id=$1",[w.ownerId]);
    expect((await owner.req('POST','/auth/passkeys/register/options',{personalDevice:true},{headers})).status).toBe(403);
  });
  it('rejects an untrusted origin and consumes challenges exactly once even on bad assertions', async () => {
    const c = new Client(w.app);
    expect((await c.req('POST','/auth/passkeys/login/options',{}, {headers:{origin:'https://evil.example'}})).status).toBe(403);
    const options = await c.req('POST','/auth/passkeys/login/options',{}, {headers});
    expect(options.status).toBe(200);
    expect(options.body.userVerification).toBe('required');
    const challenge = options.body.challenge;
    const body = {challenge,response:{id:'invalid'}};
    expect((await c.req('POST','/auth/passkeys/login/verify',body,{headers})).status).toBe(401);
    expect((await w.db.query('SELECT 1 FROM passkey_challenges WHERE challenge=$1',[challenge])).rowCount).toBe(0);
    expect((await c.req('POST','/auth/passkeys/login/verify',body,{headers})).status).toBe(401);
    expect((await c.get('/me')).status).toBe(401);
  });
  it('rejects expired challenges', async () => {
    const c = new Client(w.app);
    const options = await c.req('POST','/auth/passkeys/login/options',{}, {headers});
    await w.db.query("UPDATE passkey_challenges SET expires_at=now()-interval '1 second' WHERE challenge=$1",[options.body.challenge]);
    expect((await c.req('POST','/auth/passkeys/login/verify',{challenge:options.body.challenge,response:{id:'invalid'}},{headers})).status).toBe(401);
  });
});
