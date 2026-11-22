import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGtEmail, sendEmailLink } from '../../frontend/email-auth.js';
test('GT email validation normalizes case but rejects lookalike domains', () => {
 assert.equal(normalizeGtEmail(' Person@GATECH.edu '),'person@gatech.edu');
 for (const value of ['person@example.com','person@gatech.edu.evil','person@@gatech.edu','@gatech.edu']) assert.throws(()=>normalizeGtEmail(value));
});
test('email links return to app origin without copying tokens or query strings', async () => {
 let actual;
 const client = {auth:{signInWithOtp:async input=>{actual=input;return {error:null};}}};
 assert.equal(await sendEmailLink(client,'Person@gatech.edu','http://localhost:4317/anything?token=private#ignored'),'person@gatech.edu');
 assert.deepEqual(actual,{email:'person@gatech.edu',options:{shouldCreateUser:true,emailRedirectTo:'http://localhost:4317/'}});
 await assert.rejects(sendEmailLink(client,'person@gatech.edu','javascript:alert(1)'),/Invalid sign-in/);
});
test('email delivery errors surface to the user',async()=>{
 await assert.rejects(sendEmailLink({auth:{signInWithOtp:async()=>({error:{message:'Rate limit'}})}},'person@gatech.edu','http://localhost:4317'),/Rate limit/);
});
test('only the exact temporary Gmail address is allowed',async()=>{
 assert.equal(normalizeGtEmail(' Vaishnavidc8@GMAIL.com '),'vaishnavidc8@gmail.com');
 for (const value of ['vaishnacidc8@gmail.com','other@gmail.com','vaishnavidc8+test@gmail.com','vaishnavidc8@gmail.com.evil']) assert.throws(()=>normalizeGtEmail(value));
 let calls=0;
 await sendEmailLink({auth:{signInWithOtp:async({email})=>{assert.equal(email,'vaishnavidc8@gmail.com');calls++;return {error:null};}}},'vaishnavidc8@gmail.com','http://localhost:4317');
 assert.equal(calls,1);
});
