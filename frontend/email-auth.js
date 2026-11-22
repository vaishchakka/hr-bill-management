export function normalizeGtEmail(value) {
  const email = String(value).trim().toLowerCase();
  // Temporary exact-address exception for the member test account.
  if (email !== 'vaishnavidc8@gmail.com' && !/^[^\s@]+@gatech\.edu$/.test(email)) throw new Error('Enter your @gatech.edu email address.');
  return email;
}
export async function sendEmailLink(client, value, redirectTo) {
  const email = normalizeGtEmail(value);
  const target = new URL(redirectTo);
  if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Invalid sign-in return URL.');
  const { error } = await client.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true, emailRedirectTo: target.origin + '/' },
  });
  if (error) throw new Error(error.message);
  return email;
}
