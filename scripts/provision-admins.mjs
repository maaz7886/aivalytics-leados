// scripts/provision-admins.mjs
// Safe CLI helper to create/update Supabase Auth admin accounts and sync leados_access_roster.
// Requires SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY in environment.
//
// Usage example:
//   $env:SUPABASE_SERVICE_ROLE_KEY="<your-service-role-key>"
//   node scripts/provision-admins.mjs --email naeemnaikwadi32@gmail.com --password "<password>" --name "Naeem Naikwadi"
//   node scripts/provision-admins.mjs --email maazapatel123@gmail.com --password "<password>" --name "Maaz Patel"

import { createClient } from '@supabase/supabase-js';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : 'true';
      args[key] = val;
      if (val !== 'true') i += 1;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const email = (args.email || '').trim().toLowerCase();
  const password = args.password || '';
  const name = (args.name || '').trim();

  if (!email || !password) {
    console.error('Usage: node scripts/provision-admins.mjs --email <email> --password <password> [--name "<Full Name>"]');
    process.exitCode = 1;
    return;
  }

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || 'https://rremewvutfmfkawuuckl.supabase.co';
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!serviceKey || serviceKey.includes('your-service-role-key')) {
    console.error('Missing real SUPABASE_SERVICE_ROLE_KEY. Copy your "service_role" secret key from Supabase Dashboard -> Project Settings -> API Keys.');
    process.exitCode = 1;
    return;
  }

  const supabase = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });

  // Look up existing user by email across pages
  let existingUser = null;
  let page = 1;
  while (!existingUser) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const users = data?.users || [];
    existingUser = users.find((u) => (u.email || '').toLowerCase() === email) || null;
    if (users.length < 200) break;
    page += 1;
  }

  if (existingUser) {
    const { error: updateErr } = await supabase.auth.admin.updateUserById(existingUser.id, {
      password,
      email_confirm: true,
      user_metadata: {
        ...(existingUser.user_metadata || {}),
        ...(name ? { full_name: name } : {}),
        role: 'admin'
      }
    });
    if (updateErr) throw updateErr;
    console.log(`Updated password and confirmed admin Auth user: ${email} (${existingUser.id})`);
  } else {
    const { data: created, error: createErr } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        ...(name ? { full_name: name } : {}),
        role: 'admin'
      }
    });
    if (createErr) throw createErr;
    console.log(`Created confirmed admin Auth user: ${email} (${created.user?.id})`);
  }

  const { error: rosterErr } = await supabase
    .from('leados_access_roster')
    .upsert({ email, role: 'admin', assigned_salesperson: null }, { onConflict: 'email' });

  if (rosterErr) {
    console.error('Auth updated, but roster upsert returned error:', rosterErr.message);
    process.exitCode = 1;
    return;
  }

  console.log(`Synced ${email} as 'admin' in public.leados_access_roster.`);
}

main().catch((err) => {
  console.error('Failed to provision admin:', err?.message || err);
  process.exitCode = 1;
});
