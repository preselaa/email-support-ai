// Supabase connection. The publishable key is meant to be public (it is safe in the browser):
// it opens nothing by itself. Every table needs a logged-in, invited person with their second code.
// NEVER put the secret / service_role key, or any other key, in this file. This repo is public.
window.CONFIG = {
  SUPABASE_URL: 'https://hlhnbdgstbrhlhojadsy.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_ecrKXE3XUdCaiNsb2uhE2A_QrvP2nmf',
};
// Invitation and password-reset links arrive with their details after the # in the address. Remembered here before anything clears it.
window.__FIRST_HASH = location.hash;
