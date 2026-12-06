import { createClient } from '@supabase/supabase-js'
import readline from 'node:readline/promises'

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
})

const email = (await rl.question('Enter admin email: ')).trim().toLowerCase()
const password = await rl.question('Enter the new admin password: ')
rl.close()

const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!url || !serviceRoleKey || !email || !password) {
  console.error('Missing Supabase URL, service-role key, email, or password.')
  process.exit(1)
}

const supabase = createClient(url, serviceRoleKey, {
  auth: { persistSession: false },
})

const { data, error } = await supabase.auth.admin.listUsers()

if (error) {
  console.error('Error:', error.message)
  process.exit(1)
}

const user = data.users.find(u => u.email?.toLowerCase() === email)

if (!user) {
  console.error('Admin user not found.')
  process.exit(1)
}

const { error: updateError } = await supabase.auth.admin.updateUserById(
  user.id,
  { password },
)

if (updateError) {
  console.error('Password update failed:', updateError.message)
  process.exit(1)
}

console.log('Admin password updated successfully.')
