import { createClient } from '@supabase/supabase-js'
import { prepareInitialAuthCallbackInWindow } from './auth-callback.js'
import { isPhpBackend } from './backend-mode.js'

if (!isPhpBackend && typeof window !== 'undefined') {
  prepareInitialAuthCallbackInWindow(window, window.localStorage)
}

const supabaseUrl =
  import.meta.env?.VITE_SUPABASE_URL ||
  import.meta.env?.NEXT_PUBLIC_SUPABASE_URL ||
  ''

const supabasePublishableKey =
  import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env?.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  ''

export const isSupabaseConfigured = !isPhpBackend && Boolean(supabaseUrl && supabasePublishableKey)

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'mitaller_supabase_auth'
      }
    })
  : null
