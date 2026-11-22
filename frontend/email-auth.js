export function normalizeGtEmail(value) {
  const email = String(value).trim().toLowerCase();
  // Temporary exact-address exception for the member test account.
  if (email !== 'vaishnavidc8@gmail.com' && !/^[^\s@]+@gatech\.edu$/.test(email)) throw new Error('Enter your @gatech.edu email address.');
  return email;
}
function returnUrl(value) {
 const url = new URL(value);
 if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid return URL.');
 return url.origin + '/';
}
export async function signUpWithPassword(client, value, password, redirectTo) {
 const email = normalizeGtEmail(value);
 if (password.length < 8) throw new Error('Use at least 8 characters for your password.');
 const { error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: returnUrl(redirectTo) } });
 if (error) throw new Error(error.message);
 return email;
}
export async function signInWithPassword(client, value, password) {
 const { error } = await client.auth.signInWithPassword({ email: normalizeGtEmail(value), password });
 if (error) throw new Error(error.message);
}
export async function requestPasswordReset(client, value, redirectTo) {
 const email = normalizeGtEmail(value);
 const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: returnUrl(redirectTo) });
 if (error) throw new Error(error.message);
 return email;
}
