import { api } from './api';

const decode = (v: string): ArrayBuffer => Uint8Array.from(atob(v.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4-v.length%4)%4)), c=>c.charCodeAt(0)).buffer;
const encode = (v: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(v))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
export async function supportsPasskeys() {
  return Boolean(window.isSecureContext && window.PublicKeyCredential &&
    await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(()=>false));
}
export async function enrollPasskey() {
  const options = await api('POST','/auth/passkeys/register/options',{ personalDevice:true });
  const publicKey: PublicKeyCredentialCreationOptions = {
    ...options, challenge:decode(options.challenge), user:{...options.user,id:decode(options.user.id)},
    excludeCredentials:options.excludeCredentials?.map((c:any)=>({...c,id:decode(c.id)})),
  };
  const c = await navigator.credentials.create({publicKey}) as PublicKeyCredential | null;
  if (!c) throw new Error('Passkey creation cancelled');
  const a = c.response as AuthenticatorAttestationResponse;
  await api('POST','/auth/passkeys/register/verify',{challenge:options.challenge,response:{
    id:c.id,rawId:encode(c.rawId),type:c.type,clientExtensionResults:c.getClientExtensionResults(),
    authenticatorAttachment:c.authenticatorAttachment ?? undefined,
    response:{clientDataJSON:encode(a.clientDataJSON),attestationObject:encode(a.attestationObject),transports:a.getTransports?.() ?? []},
  }});
}
export async function signInPasskey() {
  const options = await api('POST','/auth/passkeys/login/options',{});
  const publicKey: PublicKeyCredentialRequestOptions = {...options,challenge:decode(options.challenge),allowCredentials:options.allowCredentials?.map((c:any)=>({...c,id:decode(c.id)}))};
  const c = await navigator.credentials.get({publicKey}) as PublicKeyCredential | null;
  if (!c) throw new Error('Passkey sign-in cancelled');
  const a = c.response as AuthenticatorAssertionResponse;
  await api('POST','/auth/passkeys/login/verify',{challenge:options.challenge,response:{
    id:c.id,rawId:encode(c.rawId),type:c.type,clientExtensionResults:c.getClientExtensionResults(),
    authenticatorAttachment:c.authenticatorAttachment ?? undefined,
    response:{clientDataJSON:encode(a.clientDataJSON),authenticatorData:encode(a.authenticatorData),signature:encode(a.signature),userHandle:a.userHandle ? encode(a.userHandle) : undefined},
  }});
}
