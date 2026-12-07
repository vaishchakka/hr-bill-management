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
export async function signUpWithPassword(client, value, password, redirectTo, profile) {
 const email = normalizeGtEmail(value);
 if (password.length < 8) throw new Error('Use at least 8 characters for your password.');
 const options = { emailRedirectTo: returnUrl(redirectTo) };
 if (profile) {
   if (!/^[a-z]+[0-9]+@gatech\.edu$/.test(email)) {
     throw new Error('Use your GT username email, such as gburdell3@gatech.edu.');
   }
   options.data = { house_signup_profile: profile };
 }
 const { error } = await client.auth.signUp({ email, password, options });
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

export async function readSignupProfile(values, { requirePhoto = true } = {}) {
  const full_name = values.get('full_name').trim();
  const phone = values.get('phone').trim();
  const office_hours = values.get('office_hours').trim();
  const committees = values.get('committees').trim();
  if (!full_name || !office_hours || !committees) {
    throw new Error('Enter your full name, office hours, and committee involvement.');
  }
  if (!/^\+?[\d ().-]+$/.test(phone) || phone.replace(/\D/g, '').length < 7) {
    throw new Error('Enter a valid phone number.');
  }
  const photo = values.get('photo');
  if (!photo?.size && !requirePhoto) return { full_name, phone, office_hours, committees };
  if (!photo?.size || photo.size > 5_000_000 || !['image/jpeg', 'image/png', 'image/webp'].includes(photo.type)) {
    throw new Error('Choose a JPEG, PNG, or WebP profile picture up to 5 MB.');
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(photo);
  } catch {
    throw new Error('Could not read that picture. Choose another image.');
  }
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { full_name, phone, office_hours, committees, photo: canvas.toDataURL('image/jpeg', 0.8) };
  } finally {
    bitmap.close();
  }
}
