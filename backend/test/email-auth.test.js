import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGtEmail, signUpWithPassword, signInWithPassword, requestPasswordReset } from '../../frontend/email-auth.js';
test('only GT emails and the exact test address are accepted',()=>{
 assert.equal(normalizeGtEmail(' VCHAKKA3@GATECH.EDU '),'vchakka3@gatech.edu');
 assert.equal(normalizeGtEmail('vaishnavidc8@gmail.com'),'vaishnavidc8@gmail.com');
 for(const email of ['other@gmail.com','vaishnacidc8@gmail.com','a@gatech.edu.evil']) assert.throws(()=>normalizeGtEmail(email));
});
test('signup sends password with confirmation return URL and no role metadata',async()=>{
 let actual; const client={auth:{signUp:async x=>{actual=x;return {error:null};}}};
 const profile = { full_name: 'George Burdell', phone: '4045551234', office_hours: 'Monday 2–3', committees: 'None', photo: 'data:image/jpeg;base64,AAAA' };
 await signUpWithPassword(client,'GBURDELL3@gatech.edu','example-password','http://localhost:4317/?secret=x',profile);
 assert.deepEqual(actual,{
   email:'gburdell3@gatech.edu',
   password:'example-password',
   options:{emailRedirectTo:'http://localhost:4317/',data:{house_signup_profile:profile}}
 });
 for (const email of ['george.burdell@gatech.edu', 'vaishnavidc8@gmail.com']) {
   await assert.rejects(signUpWithPassword(client,email,'example-password','http://localhost:4317',profile),/GT username email/);
 }
 await assert.rejects(signUpWithPassword(client,'gburdell3@gatech.edu','short','http://localhost:4317',profile),/8 characters/);
});
test('repeat sign-in uses password without email sending',async()=>{
 let actual;await signInWithPassword({auth:{signInWithPassword:async x=>{actual=x;return {error:null};}}},'person@gatech.edu','password');
 assert.deepEqual(actual,{email:'person@gatech.edu',password:'password'});
});
test('recovery supports existing passwordless accounts and surfaces errors',async()=>{
 let actual;await requestPasswordReset({auth:{resetPasswordForEmail:async(...x)=>{actual=x;return {error:null};}}},'vaishnavidc8@gmail.com','http://localhost:4317');
 assert.deepEqual(actual,['vaishnavidc8@gmail.com',{redirectTo:'http://localhost:4317/'}]);
 await assert.rejects(signInWithPassword({auth:{signInWithPassword:async()=>({error:{message:'Invalid login credentials'}})}},'person@gatech.edu','wrong'),/Invalid login/);
});
